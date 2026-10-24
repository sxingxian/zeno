import { Hono } from 'hono';
import { z } from 'zod';
import { checkArithmetic, ParsedReceiptSchema, Platform, type Tier } from '@zeno/core';
import type { Context } from 'hono';
import type { AppEnv, AuthUser, Env } from '../env';
import { hmacHex, secretOr } from '../lib/crypto';
import { assertMfa, requireUser } from '../lib/auth';
import { ApiError, badRequest, parseJson, parseQuery } from '../lib/http';
import { burst } from '../lib/limits';
import { serviceClient } from '../lib/supabase';
import { resolveTier } from '../lib/tier';
import { MAX_IMAGE_BYTES, sniffImage, WorkersAiOcr, type OcrProvider } from '../ocr/workers-ai';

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
    const quota = await quotaWithBonus(c.env, await quotaSubject(c, user, tier), tier, platform);
    return c.json({ tier, platform, ...quota });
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

    const tier = await resolveTier(c.env, user);

    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = sniffImage(bytes);
    if (!mime) throw new ApiError(415, 'unsupported_image');

    // 1. Check only. Nothing is counted yet, so a failed or abandoned scan is free.
    const subject = await quotaSubject(c, user, tier);
    const before = await checkAllowed(c.env, subject, tier, 'pwa', c.get('ipHash'));
    if (!before.allowed) {
      c.executionCtx.waitUntil(
        logEvent(c.env, { user_id: user.id, platform: 'pwa', tier, outcome: 'limited' }),
      );
      throw new ApiError(429, 'scan_limit_reached', undefined, { quota: quotaBody(before), tier });
    }

    // 2. Read the receipt.
    const result = await makeOcr(c.env).extract(bytes, mime);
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
      throw new ApiError(
        422,
        result.reason === 'unreadable' ? 'receipt_unreadable' : 'ocr_failed',
        undefined,
        {
          quota: quotaBody(before),
          ...(result.reason !== 'unreadable' && result.detail ? { detail: result.detail } : {}),
        },
      );
    }

    // 3. Count it now that it worked. If a parallel scan used the last one meanwhile,
    //    this one is still returned (the work is done); the burst limit bounds this.
    const quota = await consume(c.env, subject, tier, 'pwa', c.get('ipHash')).catch(() => ({
      ...before,
      used: before.used + 1,
    }));

    c.executionCtx.waitUntil(
      logEvent(c.env, {
        user_id: user.id,
        platform: 'pwa',
        tier,
        outcome: result.check.ok ? 'ok' : 'needs_review',
        model: result.model,
        latency_ms: result.latencyMs,
      }),
    );
    return c.json({ receipt: result.receipt, check: result.check, quota: quotaBody(quota), tier });
  });

  /**
   * Native scan (Phase 2 apps): OCR ran on the phone (Apple Vision
   * RecognizeDocumentsRequest / ML Kit Text Recognition v2). The app sends the
   * parsed receipt; the API counts it against that platform's limit and
   * re-checks the maths. No image ever reaches the server.
   */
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
