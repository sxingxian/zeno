import { Hono } from 'hono';
import { z } from 'zod';
import {
  checkArithmetic,
  MAX_PHOTOS,
  MAX_UPLOAD_PICTURES,
  ParsedReceiptSchema,
  Platform,
  type Tier,
} from '@zeno/core';
import type { Context } from 'hono';
import type { AppEnv, AuthUser, Env } from '../env';
import { hmacHex, secretOr } from '../lib/crypto';
import { assertMfa, requireUser } from '../lib/auth';
import { ApiError, badRequest, notFound, parseJson, parseQuery } from '../lib/http';
import { burst } from '../lib/limits';
import { serviceClient } from '../lib/supabase';
import { resolveTier } from '../lib/tier';
import {
  MAX_IMAGE_BYTES,
  sniffImage,
  WorkersAiOcr,
  type OcrHooks,
  type OcrPhase,
  type OcrProvider,
} from '../ocr/workers-ai';

/** A streamed scan reports progress as it goes, so it can wait longer for a slow reader. */
export const STREAMED_BUDGET_MS = 100_000;

interface QuotaRow {
  allowed: boolean;
  used: number;
  max_scans: number | null;
  period: 'day' | 'week' | 'month';
  resets_on: string;
}

async function guestIpCap(env: Env): Promise<number> {
  const { data } = await serviceClient(env)
    .from('app_settings')
    .select('value')
    .eq('key', 'guest_ip_daily_scans')
    .maybeSingle();
  const n = Number(data?.value);
  return Number.isFinite(n) && n > 0 ? n : 20;
}

/** The most photos one long receipt may take (1 = long receipts are off). */
async function maxPhotos(env: Env): Promise<number> {
  const { data } = await serviceClient(env)
    .from('app_settings')
    .select('value')
    .eq('key', 'scan_max_photos')
    .maybeSingle();
  const n = Number(data?.value ?? MAX_PHOTOS);
  return Number.isInteger(n) ? Math.min(MAX_PHOTOS, Math.max(1, n)) : MAX_PHOTOS;
}

/** How many pictures one upload may hold. Each is a scan of its own; this keeps one person from filling the queue. */
const UPLOAD_PICTURES = 4;
async function uploadMax(env: Env): Promise<number> {
  const { data } = await serviceClient(env)
    .from('app_settings')
    .select('value')
    .eq('key', 'upload_max_pictures')
    .maybeSingle();
  const n = Number(data?.value ?? UPLOAD_PICTURES);
  return Number.isInteger(n) ? Math.min(MAX_UPLOAD_PICTURES, Math.max(1, n)) : UPLOAD_PICTURES;
}

/** The photo in the form, checked by its bytes. The type the phone says is not trusted. */
async function photoFrom(c: Context<AppEnv>) {
  const len = Number(c.req.header('Content-Length') ?? '0');
  if (len > MAX_IMAGE_BYTES + 64 * 1024) throw new ApiError(413, 'image_too_large');
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    throw badRequest('invalid_form');
  }
  const file = form.get('image');
  if (!file || typeof file === 'string') throw badRequest('image_required');
  if (file.size > MAX_IMAGE_BYTES) throw new ApiError(413, 'image_too_large');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffImage(bytes);
  if (!mime) throw new ApiError(415, 'unsupported_image');
  return { form, bytes, mime };
}

type Run = (hooks: OcrHooks, stillWanted: () => boolean) => Promise<{ status: number; body: unknown }>;

/**
 * Answers with what `run` finds. When the app asks for NDJSON it's streamed:
 * one JSON object per line. "wait" lines every few seconds say what's happening
 * (and keep the connection busy); the last line is the result. A streamed scan
 * can wait longer than a plain request without anything timing out.
 */
async function answer(c: Context<AppEnv>, run: Run): Promise<Response> {
  if (!(c.req.header('Accept') ?? '').includes('application/x-ndjson')) {
    const out = await run({}, () => true);
    if (out.status === 200) return c.json(out.body as Record<string, unknown>);
    const body = out.body as { error: string } & Record<string, unknown>;
    const { error, ...extra } = body;
    throw new ApiError(out.status === 499 ? 422 : (out.status as 422), error, undefined, extra);
  }

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  let gone = false;
  writer.closed.catch(() => {
    gone = true;
  });
  const started = Date.now();
  let phase: OcrPhase = 'reading';
  const send = (o: Record<string, unknown>) =>
    gone
      ? Promise.resolve()
      : writer.write(enc.encode(`${JSON.stringify(o)}\n`)).catch(() => {
          gone = true;
        });
  const wait = () => send({ type: 'wait', phase, elapsedMs: Date.now() - started });
  void wait();
  const beat = setInterval(() => void wait(), 4000);
  const work = (async () => {
    try {
      const out = await run(
        {
          budgetMs: STREAMED_BUDGET_MS,
          onPhase: (p) => {
            phase = p;
            void wait();
          },
        },
        () => !gone,
      );
      await send({ type: 'done', status: out.status, body: out.body });
    } catch (e) {
      console.error('scan_stream_failed', (e as Error).name, (e as Error).message);
      await send({ type: 'done', status: 500, body: { error: 'internal_error' } });
    } finally {
      clearInterval(beat);
      await writer.close().catch(() => undefined);
    }
  })();
  c.executionCtx.waitUntil(work);
  return new Response(readable, {
    status: 200,
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** Coarse device family from the User-Agent (the same in every browser on one phone). */
function osFamily(ua: string): string {
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  if (/Macintosh|Mac OS X/.test(ua)) return 'mac';
  if (/Windows/.test(ua)) return 'windows';
  if (/CrOS/.test(ua)) return 'chromeos';
  if (/Linux/.test(ua)) return 'linux';
  return 'other';
}

/**
 * Whose allowance a scan counts against. Signed-in people: their account.
 * Guests: their device, so opening another browser on the same phone doesn't
 * start a fresh allowance. The device key is a keyed one-way hash of the
 * network address (already hashed), the OS family, the screen size and the
 * time zone; none of these are stored. Used only for the free-scan limit.
 */
export async function quotaSubject(c: Context<AppEnv>, user: AuthUser, tier: Tier): Promise<string> {
  if (tier !== 'guest') return user.id;
  const raw = c.req.header('X-Zeno-Device') ?? '';
  const screen = /^\d{2,5}x\d{2,5}@\d(\.\d{1,2})?$/.exec(raw.split('|')[0] ?? '')?.[0] ?? '?';
  const tz = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.exec(raw.split('|')[1] ?? '')?.[0] ?? '?';
  const os = osFamily(c.req.header('User-Agent') ?? '');
  const key = `${c.get('ipHash')}|${os}|${screen}|${tz}`;
  const salt = await secretOr(c.env.IP_HASH_SECRET, c.env, 'guest-device').catch(() => 'dev-only');
  return `dev:${(await hmacHex(salt, key)).slice(0, 32)}`;
}

async function consume(
  env: Env,
  subject: string,
  tier: Tier,
  platform: 'pwa' | 'ios' | 'android',
  ipHash: string,
) {
  const isGuest = tier === 'guest';
  const { data, error } = await serviceClient(env).rpc('consume_scan', {
    p_user_subject: subject,
    p_extra_subjects: isGuest ? [`ip:${ipHash}`] : null,
    p_platform: platform,
    p_tier: tier,
    p_extra_daily_max: isGuest ? await guestIpCap(env) : null,
  });
  if (error) throw new ApiError(503, 'quota_unavailable');
  const row = (Array.isArray(data) ? data[0] : data) as QuotaRow | undefined;
  if (!row) throw new ApiError(503, 'quota_unavailable');
  return row;
}

/** Read-only: may this person scan now? Nothing is counted until a scan succeeds. */
async function checkAllowed(
  env: Env,
  subject: string,
  tier: Tier,
  platform: 'pwa' | 'ios' | 'android',
  ipHash: string,
) {
  const isGuest = tier === 'guest';
  const { data, error } = await serviceClient(env).rpc('scan_allowed', {
    p_user_subject: subject,
    p_extra_subjects: isGuest ? [`ip:${ipHash}`] : null,
    p_platform: platform,
    p_tier: tier,
    p_extra_daily_max: isGuest ? await guestIpCap(env) : null,
  });
  if (error) throw new ApiError(503, 'quota_unavailable');
  const row = (Array.isArray(data) ? data[0] : data) as QuotaRow | undefined;
  if (!row) throw new ApiError(503, 'quota_unavailable');
  return row;
}

async function logEvent(
  env: Env,
  e: { user_id: string; platform: string; tier: Tier; outcome: string; model?: string; latency_ms?: number },
) {
  await serviceClient(env).from('scan_events').insert(e);
}

function quotaBody(q: QuotaRow, bonus?: number) {
  return {
    used: q.used,
    max: q.max_scans,
    remaining: q.max_scans == null ? null : Math.max(0, q.max_scans - q.used),
    period: q.period,
    resetsOn: q.resets_on,
    /** Extra scans from watching ads this period (already in `max`); left out where not looked up. */
    ...(bonus === undefined ? {} : { bonus }),
  };
}

/** The current allowance, with the period's bonus scans from ads. */
export async function quotaWithBonus(
  env: Env,
  subject: string,
  tier: Tier,
  platform: 'pwa' | 'ios' | 'android',
) {
  const svc = serviceClient(env);
  const { data, error } = await svc.rpc('scan_quota', {
    p_subject: subject,
    p_platform: platform,
    p_tier: tier,
  });
  if (error) throw new ApiError(503, 'quota_unavailable');
  const row = (Array.isArray(data) ? data[0] : data) as Omit<QuotaRow, 'allowed'> | undefined;
  if (!row) throw new ApiError(503, 'quota_unavailable');
  let bonus = 0;
  if (row.max_scans != null) {
    const { data: b } = await svc
      .from('scan_bonus')
      .select('scans')
      .eq('subject', subject)
      .eq('platform', platform)
      .eq('period_start', periodStart(row.period, row.resets_on))
      .maybeSingle();
    bonus = Number((b as { scans?: number } | null)?.scans ?? 0) || 0;
  }
  return quotaBody({ allowed: true, ...row }, bonus);
}

/** First day of the period that ends on `resetsOn` (dates are Singapore time, YYYY-MM-DD). */
export function periodStart(period: 'day' | 'week' | 'month', resetsOn: string): string {
  const d = new Date(`${resetsOn}T00:00:00Z`);
  if (period === 'day') d.setUTCDate(d.getUTCDate() - 1);
  else if (period === 'week') d.setUTCDate(d.getUTCDate() - 7);
  else d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 10);
}

export function scanRoutes(makeOcr: (env: Env) => OcrProvider = (env) => new WorkersAiOcr(env)) {
  const app = new Hono<AppEnv>();

  /** Current allowance for the caller on a platform. */
  app.get('/quota', requireUser({ allowGuest: true }), async (c) => {
    const { platform } = parseQuery(c, z.object({ platform: Platform.default('pwa') }));
    const user = c.get('user');
    const tier = await resolveTier(c.env, user);
    const [quota, pictures] = await Promise.all([
      quotaSubject(c, user, tier).then((s) => quotaWithBonus(c.env, s, tier, platform)),
      uploadMax(c.env),
    ]);
    return c.json({ tier, platform, ...quota, uploadMax: pictures });
  });

  /**
   * PWA scan: multipart form with `image` (JPEG/PNG/WebP, EXIF already stripped
   * on the phone). Guests are already bot-checked by Supabase Auth (Turnstile on
   * anonymous sign-in) and are also capped per network. The image is read into memory,
   * sent to Workers AI and dropped. Nothing about its content is logged.
   */
  app.post('/', requireUser({ allowGuest: true }), burst('SCAN_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);

    const { form, bytes, mime } = await photoFrom(c);
    const tier = await resolveTier(c.env, user);

    // 1. Check only. Nothing is counted yet, so a failed or abandoned scan is free.
    const subject = await quotaSubject(c, user, tier);
    const before = await checkAllowed(c.env, subject, tier, 'pwa', c.get('ipHash'));
    if (!before.allowed) {
      c.executionCtx.waitUntil(
        logEvent(c.env, { user_id: user.id, platform: 'pwa', tier, outcome: 'limited' }),
      );
      throw new ApiError(429, 'scan_limit_reached', undefined, { quota: quotaBody(before), tier });
    }

    // 2. Read the receipt, then 3. count it.
    const ipHash = c.get('ipHash');
    // Apps that can take a long receipt in several photos say so; older ones get the same answers as before.
    const photos = form.get('long') === '1' ? await maxPhotos(c.env) : 1;
    // The person said this is the first of several parts, so it's read as one even if it looks complete.
    const first = photos > 1 && form.get('parts') === '1';
    const run: Run = async (hooks, stillWanted) => {
      const result = await makeOcr(c.env).extract(bytes, mime, {
        ...hooks,
        long: photos > 1,
        ...(first ? { part: true } : {}),
      });
      if (!result.ok) {
        c.executionCtx.waitUntil(
          logEvent(c.env, {
            user_id: user.id,
            platform: 'pwa',
            tier,
            outcome: result.reason === 'unreadable' ? 'unreadable' : 'error',
            model: result.model,
            latency_ms: result.latencyMs,
          }),
        );
        return {
          status: 422,
          body: {
            error: result.reason === 'unreadable' ? 'receipt_unreadable' : 'ocr_failed',
            quota: quotaBody(before),
            ...(result.reason !== 'unreadable' && result.detail ? { detail: result.detail } : {}),
          },
        };
      }
      // Nobody is waiting any more (the app was closed mid-scan): don't count it.
      if (!stillWanted()) return { status: 499, body: { error: 'client_gone' } };

      // Count it now that it worked. If a parallel scan used the last one meanwhile,
      // this one is still returned (the work is done); the burst limit bounds this.
      const quota = await consume(c.env, subject, tier, 'pwa', ipHash).catch(() => ({
        ...before,
        used: before.used + 1,
      }));
      c.executionCtx.waitUntil(
        logEvent(c.env, {
          user_id: user.id,
          platform: 'pwa',
          tier,
          outcome: result.ok === 'part' || !result.check.ok ? 'needs_review' : 'ok',
          model: result.model,
          latency_ms: result.latencyMs,
        }),
      );
      if (result.ok === 'part') {
        // The same scan covers the rest of the photos. Only a count is kept, never what was read.
        const { data: scanId, error } = await serviceClient(c.env).rpc('start_long_scan', {
          p_user: user.id,
          p_max: photos,
        });
        return {
          status: 200,
          body: {
            part: result.part,
            scanId: error ? null : scanId,
            photosLeft: error ? 0 : photos - 1,
            quota: quotaBody(quota),
            tier,
          },
        };
      }
      return {
        status: 200,
        body: { receipt: result.receipt, check: result.check, quota: quotaBody(quota), tier },
      };
    };

    return answer(c, run);
  });

  /**
   * The rest of a long receipt, one photo at a time. Part of a scan that was
   * already counted, so it's free, but only up to the photos that scan allows.
   */
  app.post('/:id/photos', requireUser({ allowGuest: true }), burst('SCAN_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const id = z.string().uuid().safeParse(c.req.param('id'));
    if (!id.success) throw notFound();
    const { bytes, mime } = await photoFrom(c);
    const svc = serviceClient(c.env);
    const args = { p_id: id.data, p_user: user.id };
    // Taken before reading, so sending many at once can't get more than the scan allows.
    const { data: left, error } = await svc.rpc('take_scan_photo', args);
    if (error) throw new ApiError(503, 'quota_unavailable');
    if (left == null) throw new ApiError(409, 'photos_used_up');
    return answer(c, async (hooks) => {
      const result = await makeOcr(c.env).extract(bytes, mime, { ...hooks, part: true });
      if (result.ok === 'part') return { status: 200, body: { part: result.part, photosLeft: Number(left) } };
      // The reader was down or too slow: that photo isn't used up. An unreadable one is, as it was read.
      const failed = result.ok === false && result.reason !== 'unreadable';
      if (failed) await svc.rpc('return_scan_photo', args);
      return {
        status: 422,
        body: {
          error: failed ? 'ocr_failed' : 'receipt_unreadable',
          ...(result.ok === false && failed && result.detail ? { detail: result.detail } : {}),
          photosLeft: Number(left) + (failed ? 1 : 0),
        },
      };
    });
  });

  app.post('/native', requireUser({ allowGuest: true }), burst('SCAN_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const body = await parseJson(
      c,
      z.object({ platform: z.enum(['ios', 'android']), receipt: ParsedReceiptSchema }),
    );
    const tier = await resolveTier(c.env, user);
    const quota = await consume(
      c.env,
      await quotaSubject(c, user, tier),
      tier,
      body.platform,
      c.get('ipHash'),
    );
    if (!quota.allowed) {
      c.executionCtx.waitUntil(
        logEvent(c.env, { user_id: user.id, platform: body.platform, tier, outcome: 'limited' }),
      );
      throw new ApiError(429, 'scan_limit_reached', undefined, { quota: quotaBody(quota), tier });
    }
    const check = checkArithmetic(body.receipt);
    c.executionCtx.waitUntil(
      logEvent(c.env, {
        user_id: user.id,
        platform: body.platform,
        tier,
        outcome: check.ok ? 'ok' : 'needs_review',
        model: 'on-device',
      }),
    );
    return c.json({ receipt: body.receipt, check, quota: quotaBody(quota), tier });
  });

  return app;
}
