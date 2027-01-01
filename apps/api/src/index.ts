import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { requestId } from 'hono/request-id';
import { secureHeaders } from 'hono/secure-headers';
import { ZodError } from 'zod';
import type { AppEnv, Env } from './env';
import { hmacHex, secretOr } from './lib/crypto';
import { ApiError } from './lib/http';
import { burst, clientIp } from './lib/limits';
import { lifetimeSale, loadPrices, publicPrices } from './lib/pricing';
import { serviceClient, supabaseOrigin } from './lib/supabase';
import { adminRoutes } from './routes/admin';
import { adminLegalRoutes, meLegalRoutes, publicLegalRoutes, resendWebhook } from './routes/legal';
import { legalTick } from './lib/legal';
import { billingRoutes, stripeWebhook } from './routes/billing';
import { billRoutes, participantRoutes } from './routes/bills';
import { balanceRoutes } from './routes/balances';
import { spendingRoutes } from './routes/spending';
import { translateRoutes } from './routes/translate';
import { joinRoutes, linkRoutes } from './routes/links';
import { meRoutes } from './routes/me';
import { meNikoRoutes, nikoRoutes } from './routes/niko';
import { adRoutes } from './routes/ads';
import { authRoutes } from './routes/auth';
import { fxRoutes } from './routes/fx';
import { scanRoutes } from './routes/scans';
import { reportRoutes, sendMonthlyReports } from './reports';

const DEV_ORIGINS = ['http://localhost:5173', 'http://localhost:5174', 'http://localhost:4321'];

export function createApp(
  deps: { scans?: ReturnType<typeof scanRoutes>; fx?: ReturnType<typeof fxRoutes> } = {},
) {
  const app = new Hono<AppEnv>();

  app.use('*', requestId());
  app.use(
    '*',
    secureHeaders({
      contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      strictTransportSecurity: 'max-age=63072000; includeSubDomains; preload',
      referrerPolicy: 'no-referrer',
      crossOriginResourcePolicy: 'same-site',
      xFrameOptions: 'DENY',
      permissionsPolicy: { camera: [], microphone: [], geolocation: [] },
    }),
  );
  app.use('*', async (c, next) => {
    const allowed = [
      c.env.APP_ORIGIN,
      c.env.ADMIN_ORIGIN,
      ...(c.env.ENVIRONMENT === 'production' ? [] : DEV_ORIGINS),
    ];
    return cors({
      origin: (origin) => (allowed.includes(origin) ? origin : null),
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Authorization', 'Content-Type', 'X-Zeno-Device'],
      exposeHeaders: ['X-Request-Id'],
      maxAge: 600,
      credentials: false,
    })(c, next);
  });
  app.use('*', async (c, next) => {
    const ip = clientIp(c) ?? 'unknown';
    // IP_HASH_SECRET, else a key derived from the service-role key (never a fixed fallback).
    const salt = await secretOr(c.env.IP_HASH_SECRET, c.env, 'ip-hash').catch(() => 'dev-only');
    c.set('ipHash', (await hmacHex(salt, ip)).slice(0, 32));
    await next();
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
    // An API is never a search result (or AI answer source).
    c.header('X-Robots-Tag', 'noindex, nofollow');
  });

  // Crawlers: nothing here to read. The public pages are on zeno.midnightpoetry.studio.
  app.get('/robots.txt', (c) => {
    c.header('Cache-Control', 'public, max-age=86400');
    return c.text('User-agent: *\nDisallow: /\n');
  });

  // A missing Worker setting gets a clear 503 naming it (names only, never values),
  // instead of an unexplained crash further down.
  app.use('/v1/*', async (c, next) => {
    if (!c.req.path.startsWith('/v1/health')) {
      const missing = missingSettings(c.env, c.req.path);
      if (missing.length) {
        console.error('server_not_configured', missing.join(','));
        throw new ApiError(503, 'server_not_configured', undefined, { missing });
      }
    }
    await next();
  });

  app.get('/v1/health', (c) => c.json({ ok: true }));

  /**
   * Settings self-check for the owner (open it in a browser after deploying).
   * Yes/no answers only; no keys, secrets or user data.
   */
  app.get('/v1/health/config', burst('API_BURST'), async (c) => {
    const env = c.env;
    const origin = supabaseOrigin(env);
    c.header('Cache-Control', 'no-store');
    const check = async <T>(fn: () => Promise<T>): Promise<T | null> => {
      try {
        return await fn();
      } catch {
        return null;
      }
    };
    const [keys, settings, service] = await Promise.all([
      check(async () => {
        const r = await fetch(`${origin}/auth/v1/.well-known/jwks.json`);
        if (!r.ok) return null;
        const body = (await r.json()) as { keys?: { alg?: string }[] };
        return (body.keys ?? []).map((k) => k.alg ?? '?');
      }),
      check(async () => {
        const r = await fetch(`${origin}/auth/v1/settings`, {
          headers: { apikey: (env.SUPABASE_PUBLISHABLE_KEY ?? '').trim() },
        });
        if (!r.ok) return { ok: false, status: r.status } as const;
        const body = (await r.json()) as { external?: { anonymous_users?: boolean; email?: boolean } };
        return {
          ok: true,
          anonymous: !!body.external?.anonymous_users,
          email: !!body.external?.email,
        } as const;
      }),
      check(async () => {
        const { error } = await serviceClient(env).from('app_settings').select('key').limit(1);
        return !error;
      }),
    ]);
    const signingKeys = keys ?? [];
    return c.json({
      supabaseUrl: origin,
      supabaseUrlNeededCleanup: origin !== env.SUPABASE_URL,
      publishableKeyWorks: settings?.ok === true,
      serviceRoleKeyWorks: service === true,
      anonymousSignInsOn: settings?.ok ? settings.anonymous : null,
      emailSignInsOn: settings?.ok ? settings.email : null,
      signingKeys: signingKeys.length ? signingKeys : 'none published (project uses the legacy JWT secret)',
      legacyJwtSecretSet: !!env.SUPABASE_JWT_SECRET,
      siteDeployHookSet: !!env.SITE_DEPLOY_HOOK_URL?.trim(),
      resendWebhookSecretSet: !!env.RESEND_WEBHOOK_SECRET?.trim(),
      missingSettings: missingSettings(env, '/v1/scans'),
      signInCodes: {
        turnstileSecretSet: !!env.TURNSTILE_SECRET_KEY?.trim(),
        codeSecret: env.CODE_HMAC_SECRET?.trim()
          ? 'CODE_HMAC_SECRET'
          : env.IP_HASH_SECRET?.trim()
            ? 'derived from IP_HASH_SECRET'
            : 'derived from the service-role key (fine; set CODE_HMAC_SECRET to use your own)',
        ipHashSecretSet: !!env.IP_HASH_SECRET?.trim(),
        missing: missingSettings(env, '/v1/auth/code').filter((m) => !m.startsWith('SUPABASE_')),
      },
      // Names (never values) of every setting and binding this Worker can see.
      settingsSeenByWorker: Object.keys(env).sort(),
      workersAiBound: !!env.AI,
      ocrModel: env.OCR_MODEL ?? null,
      tokenCheck:
        signingKeys.length > 0
          ? 'signing keys (JWKS)'
          : env.SUPABASE_JWT_SECRET
            ? 'legacy JWT secret'
            : 'NOT POSSIBLE: set SUPABASE_JWT_SECRET (Supabase → Settings → JWT Keys → Legacy JWT secret)',
    });
  });

  /**
   * Public: Plus prices and the web app's scan allowances, so the landing page
   * and the app always show what's set in the admin portal.
   */
  app.get('/v1/public/plans', burst('API_BURST'), async (c) => {
    const svc = serviceClient(c.env);
    const [limits, prices, history, sale] = await Promise.all([
      svc.from('scan_limits').select('tier, max_scans, period').eq('platform', 'pwa'),
      loadPrices(c.env),
      svc.from('app_settings').select('value').eq('key', 'history_days_free').maybeSingle(),
      lifetimeSale(c.env).catch(() => null),
    ]);
    if (limits.error) throw new ApiError(503, 'unavailable');
    const days = Number(history.data?.value);
    // Visitor's country from Cloudflare, so pages can use the local name for tax (GST, VAT…).
    const cc = String((c.req.raw as Request & { cf?: { country?: string } }).cf?.country ?? '');
    c.header('Cache-Control', 'private, max-age=300');
    return c.json({
      country: /^[A-Z]{2}$/.test(cc) && cc !== 'XX' && cc !== 'T1' ? cc : null,
      pwa: Object.fromEntries(
        (limits.data ?? []).map((r) => [r.tier, { max: r.max_scans, period: r.period }]),
      ),
      prices: publicPrices(prices, sale),
      historyDaysFree: Number.isInteger(days) && days > 0 ? days : null,
    });
  });

  app.use(
    '/v1/scans',
    bodyLimit({
      maxSize: 7 * 1024 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );
  app.use(
    '/v1/scans/:id/photos',
    bodyLimit({
      maxSize: 7 * 1024 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );
  app.use(
    '/v1/translate',
    bodyLimit({
      maxSize: 128 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );
  // Note: '/v1/scans/*' would also match '/v1/scans' in Hono, so the small limit targets /native only.
  app.use(
    '/v1/scans/native',
    bodyLimit({
      maxSize: 512 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );
  app.use(
    '/v1/me/*',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );
  app.use(
    '/v1/bills/*',
    bodyLimit({
      maxSize: 256 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );
  app.use(
    '/v1/links/*',
    bodyLimit({
      maxSize: 256 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );
  app.use(
    '/v1/join/*',
    bodyLimit({
      maxSize: 8 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );
  app.use(
    '/v1/ads/*',
    bodyLimit({
      maxSize: 8 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );
  app.use(
    '/v1/auth/*',
    bodyLimit({
      maxSize: 8 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );
  app.use(
    '/v1/niko/*',
    bodyLimit({
      maxSize: 8 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );
  app.use(
    '/v1/webhooks/resend',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );
  app.use(
    '/v1/admin/*',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large');
      },
    }),
  );

  app.route('/v1/public', publicLegalRoutes());
  app.route('/v1/scans', deps.scans ?? scanRoutes());
  app.route('/v1/auth', authRoutes());
  app.route('/v1/me/legal', meLegalRoutes());
  app.route('/v1/me/niko', meNikoRoutes());
  app.route('/v1/me', meRoutes());
  // Before '/v1' (participantRoutes), which asks for a session on every path under it.
  app.route('/v1/niko', nikoRoutes());
  app.route('/v1/bills', billRoutes());
  app.route('/v1/links', linkRoutes());
  app.route('/v1/balances', balanceRoutes());
  app.route('/v1/spending', spendingRoutes());
  app.route('/v1/translate', translateRoutes());
  app.route('/v1/join', joinRoutes());
  app.route('/v1/fx', deps.fx ?? fxRoutes());
  app.route('/v1/ads', adRoutes());
  app.route('/v1', participantRoutes());
  app.route('/v1/billing', billingRoutes());
  app.route('/v1/webhooks/stripe', stripeWebhook());
  app.route('/v1/reports', reportRoutes());
  app.route('/v1/webhooks/resend', resendWebhook());
  app.route('/v1/admin', adminLegalRoutes());
  app.route('/v1/admin', adminRoutes());

  app.notFound((c) => c.json({ error: 'not_found' }, 404));

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json({ error: err.code, message: err.message, ...(err.extra ?? {}) }, err.status);
    }
    if (err instanceof ZodError) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    if (err instanceof HTTPException) {
      return c.json({ error: 'http_error' }, err.status);
    }
    const e = err as Error;
    console.error(
      'unhandled',
      c.req.method,
      c.req.path,
      c.get('requestId'),
      e.name,
      e.message,
      e.stack?.split('\n')[1]?.trim(),
    );
    return c.json({ error: 'internal_error', requestId: c.get('requestId') }, 500);
  });

  return app;
}

/** Worker settings a request needs. Scans also need Workers AI. */
export function missingSettings(env: Env, path: string): string[] {
  const has = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  const missing: string[] = (
    ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SERVICE_ROLE_KEY'] as const
  ).filter((k) => !has(env[k]));
  if (path === '/v1/translate' && !env.AI) missing.push('AI (Workers AI binding)');
  if (path === '/v1/scans' || path === '/v1/scans/' || /^\/v1\/scans\/[^/]+\/photos$/.test(path)) {
    if (!env.AI) missing.push('AI (Workers AI binding)');
    if (!has(env.OCR_MODEL)) missing.push('OCR_MODEL');
  }
  if (path.startsWith('/v1/auth/')) {
    if (!has(env.RESEND_API_KEY)) missing.push('RESEND_API_KEY');
    if (
      (path === '/v1/auth/code' || path === '/v1/auth/authenticator') &&
      env.ENVIRONMENT === 'production' &&
      !has(env.TURNSTILE_SECRET_KEY)
    )
      missing.push('TURNSTILE_SECRET_KEY');
  }
  return missing;
}

const app = createApp();

/**
 * Accept the setting names used by the Zyra project too (SUPABASE_ANON_KEY,
 * SUPABASE_SECRET_KEY), so either naming works. Bindings pass through unchanged.
 */
export function withAliases(raw: Env): Env {
  const r = raw as Env & Record<string, unknown>;
  const pick = (...names: string[]) => {
    for (const n of names) {
      const v = r[n];
      if (typeof v === 'string' && v.trim()) return { name: n, value: v };
    }
    return null;
  };
  const pub = pick('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY', 'SUPABASE_KEY');
  const svc = pick('SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_KEY');
  const used = [pub, svc].filter(
    (x) => x && !['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SERVICE_ROLE_KEY'].includes(x.name),
  );
  if (!used.length) return raw;
  return Object.assign(Object.create(raw) as Env, raw, {
    ...(pub ? { SUPABASE_PUBLISHABLE_KEY: pub.value } : {}),
    ...(svc ? { SUPABASE_SERVICE_ROLE_KEY: svc.value } : {}),
  });
}

export default {
  fetch: (req: Request, env: Env, ctx: ExecutionContext) => app.fetch(req, withAliases(env), ctx),
  async scheduled(controller: ScheduledController, rawEnv: Env, ctx: ExecutionContext) {
    const env = withAliases(rawEnv);
    if (controller.cron === '10 1 1 * *') {
      ctx.waitUntil(sendMonthlyReports(env).then((n) => console.warn('reports_sent', n)));
      return;
    }
    // Every 10 minutes: legal notice emails, and a site rebuild when a new version starts.
    ctx.waitUntil(legalTick(env).catch((e) => console.error('legal_tick_failed', (e as Error).message)));
    // Once a day, 03:10 Singapore time (19:10 UTC): retention purge.
    const at = new Date(controller.scheduledTime);
    if (!(at.getUTCHours() === 19 && at.getUTCMinutes() === 10)) return;
    ctx.waitUntil(
      (async () => {
        const svc = serviceClient(env);
        const { data, error } = await svc.rpc('purge_expired');
        if (error) console.error('purge_failed', error.code);
        else console.warn('purge', JSON.stringify(data));
        const tries = await svc.rpc('purge_authenticator_attempts');
        if (tries.error) console.error('purge_attempts_failed', tries.error.code);
        const rewards = await svc.rpc('purge_ad_rewards');
        if (rewards.error) console.error('purge_rewards_failed', rewards.error.code);
        const links = await svc.rpc('purge_bill_links');
        if (links.error) console.error('purge_links_failed', links.error.code);
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
