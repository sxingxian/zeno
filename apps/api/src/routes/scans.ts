import { Hono } from 'hono';
import { z } from 'zod';
import { checkArithmetic, ParsedReceiptSchema, Platform, type Tier } from '@zeno/core';
import type { AppEnv, AuthUser, Env } from '../env';
import { assertMfa, requireUser } from '../lib/auth';
import { ApiError, badRequest, forbidden, parseJson, parseQuery } from '../lib/http';
import { burst, clientIp } from '../lib/limits';
import { serviceClient } from '../lib/supabase';
import { resolveTier } from '../lib/tier';
import { verifyTurnstile } from '../lib/turnstile';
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

async function consume(
  env: Env,
  user: AuthUser,
  tier: Tier,
  platform: 'pwa' | 'ios' | 'android',
  ipHash: string,
) {
  const isGuest = tier === 'guest';
  const { data, error } = await serviceClient(env).rpc('consume_scan', {
    p_user_subject: user.id,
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

function quotaBody(q: QuotaRow) {
  return {
    used: q.used,
    max: q.max_scans,
    remaining: q.max_scans == null ? null : Math.max(0, q.max_scans - q.used),
    period: q.period,
    resetsOn: q.resets_on,
  };
}

export function scanRoutes(makeOcr: (env: Env) => OcrProvider = (env) => new WorkersAiOcr(env)) {
  const app = new Hono<AppEnv>();

  /** Current allowance for the caller on a platform. */
  app.get('/quota', requireUser({ allowGuest: true }), async (c) => {
    const { platform } = parseQuery(c, z.object({ platform: Platform.default('pwa') }));
    const user = c.get('user');
    const tier = await resolveTier(c.env, user);
    const { data, error } = await serviceClient(c.env).rpc('scan_quota', {
      p_subject: user.id,
      p_platform: platform,
      p_tier: tier,
    });
    if (error) throw new ApiError(503, 'quota_unavailable');
    const row = (Array.isArray(data) ? data[0] : data) as Omit<QuotaRow, 'allowed'> | undefined;
    if (!row) throw new ApiError(503, 'quota_unavailable');
    return c.json({ tier, platform, ...quotaBody({ allowed: true, ...row }) });
  });

  /**
   * PWA scan: multipart form with `image` (JPEG/PNG/WebP, EXIF already stripped
   * on the phone) and, for guests, `turnstile`. The image is read into memory,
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
    if (tier === 'guest') {
      const ok = await verifyTurnstile(c.env, form.get('turnstile')?.toString(), clientIp(c));
      if (!ok) throw forbidden('challenge_failed');
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = sniffImage(bytes);
    if (!mime) throw new ApiError(415, 'unsupported_image');

    const quota = await consume(c.env, user, tier, 'pwa', c.get('ipHash'));
    if (!quota.allowed) {
      c.executionCtx.waitUntil(
        logEvent(c.env, { user_id: user.id, platform: 'pwa', tier, outcome: 'limited' }),
      );
      throw new ApiError(429, 'scan_limit_reached', undefined, { quota: quotaBody(quota), tier });
    }

    const result = await makeOcr(c.env).extract(bytes, mime);
    if (!result.ok) {
      // Failed reads are not the user's fault: give the scan back.
      const subjects = tier === 'guest' ? [user.id, `ip:${c.get('ipHash')}`] : [user.id];
      c.executionCtx.waitUntil(
        Promise.all([
          serviceClient(c.env).rpc('refund_scan', { p_subjects: subjects, p_platform: 'pwa' }),
          logEvent(c.env, {
            user_id: user.id,
            platform: 'pwa',
            tier,
            outcome: result.reason === 'unreadable' ? 'unreadable' : 'error',
            model: result.model,
            latency_ms: result.latencyMs,
          }),
        ]).then(() => undefined),
      );
      throw new ApiError(
        422,
        result.reason === 'unreadable' ? 'receipt_unreadable' : 'ocr_failed',
        undefined,
        {
          quota: quotaBody({ ...quota, used: Math.max(0, quota.used - 1) }),
        },
      );
    }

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
    const quota = await consume(c.env, user, tier, body.platform, c.get('ipHash'));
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
