import { Hono } from 'hono';
import { z } from 'zod';
import { MAX_PHOTOS, MAX_UPLOAD_PICTURES, ScanLimitSchema } from '@zeno/core';
import type { AppEnv, Env } from '../env';
import { requireAdmin, requireUser } from '../lib/auth';
import { promoCode, randomToken, sha256Hex } from '../lib/crypto';
import { esc, layout, sendEmail } from '../lib/email';
import { ApiError, badRequest, forbidden, notFound, parseJson, parseQuery } from '../lib/http';
import { burst } from '../lib/limits';
import {
  billingSetting,
  configuredModes,
  lifetimeSale,
  loadPrices,
  priceIdFor,
  stripeKey,
  syncPrice,
  webhookSecret,
  type PlanPrice,
  type StripeMode,
} from '../lib/pricing';
import { rebuildSite } from '../lib/site-rebuild';
import { serviceClient } from '../lib/supabase';
import { stopRenewal } from './billing';
import { loadAdSettings, PLACEMENTS } from './ads';

const Reason = z.string().trim().min(3).max(500);

export async function audit(
  env: Env,
  e: {
    actor_id: string;
    actor_role: string;
    action: string;
    target_type?: string;
    target_id?: string;
    reason?: string;
    ip_hash?: string;
  },
) {
  const { error } = await serviceClient(env).from('audit_log').insert(e);
  if (error) {
    console.error('audit_failed', e.action, error.code, error.message);
    throw new ApiError(500, 'audit_failed'); // no audit, no change
  }
}

function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const [name, domain] = email.split('@');
  if (!name || !domain) return '•••';
  return `${name.slice(0, 1)}${'•'.repeat(Math.max(2, Math.min(6, name.length - 1)))}@${domain}`;
}

/**
 * Emails of staff and other actors, for the staff list and audit log (owner and
 * compliance only). Few distinct people, so looked up one by one, capped.
 */
export async function emailsFor(env: Env, ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))].slice(0, 25);
  const svc = serviceClient(env);
  const out = new Map<string, string>();
  await Promise.all(
    unique.map(async (id) => {
      const { data } = await svc.auth.admin.getUserById(id).catch(() => ({ data: null }));
      if (data?.user?.email) out.set(id, data.user.email);
    }),
  );
  return out;
}

/**
 * Mirror saved prices into every Stripe mode that has a key (live and test).
 * The saved amount stands even if Stripe is unreachable; sync can be retried.
 */
async function pushPrices(env: Env, periods: string[]) {
  const rows = (await loadPrices(env)).filter((r) => periods.includes(r.period));
  const modes = configuredModes(env);
  if (modes.length === 0) return { ok: true, stripe: 'not_configured' as const, failed: [], prices: rows };
  const failed: string[] = [];
  for (const mode of modes) {
    for (const row of rows) {
      try {
        await syncPrice(env, row, mode);
      } catch (e) {
        console.error('stripe price sync failed', mode, row.period, (e as Error).message);
        failed.push(`${row.period} (${mode})`);
      }
    }
  }
  return {
    ok: failed.length === 0,
    stripe: failed.length ? ('failed' as const) : ('synced' as const),
    failed,
    prices: await loadPrices(env),
  };
}

/** What each Stripe mode has: key, webhook secret, and how many saved prices exist there. */
function stripeStatus(env: Env, prices: PlanPrice[]) {
  const status = (mode: StripeMode) => ({
    key: !!stripeKey(env, mode),
    webhook: !!webhookSecret(env, mode),
    pricesSynced: prices.filter((p) => priceIdFor(p, mode)).length,
    pricesTotal: prices.length,
  });
  return { live: status('live'), test: status('test') };
}

export function adminRoutes() {
  const app = new Hono<AppEnv>();

  /**
   * Accept a staff invite. Runs before AAL2 is possible: the new admin signs
   * in with the email code, claims the role here, then must enrol an
   * authenticator (the admin portal forces it) before any admin endpoint works.
   */
  app.post('/invites/accept', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    const { token } = await parseJson(c, z.object({ token: z.string().min(20).max(100) }));
    const svc = serviceClient(c.env);
    const { data: inv } = await svc
      .from('admin_invites')
      .select('id, email, role, expires_at, used_at')
      .eq('token_hash', await sha256Hex(token))
      .maybeSingle();
    if (!inv || inv.used_at || Date.parse(inv.expires_at) < Date.now()) throw notFound('invite_invalid');
    if (!user.email || user.email.toLowerCase() !== String(inv.email).toLowerCase())
      throw forbidden('invite_email_mismatch');
    const { error } = await svc
      .from('admin_roles')
      .upsert({ user_id: user.id, role: inv.role, created_by: null });
    if (error) throw new ApiError(500, 'database_error');
    await svc.from('admin_invites').update({ used_at: new Date().toISOString() }).eq('id', inv.id);
    await audit(c.env, {
      actor_id: user.id,
      actor_role: inv.role,
      action: 'admin.invite_accepted',
      target_type: 'admin',
      target_id: user.id,
      ip_hash: c.get('ipHash'),
    });
    return c.json({ role: inv.role, next: 'enrol_authenticator' });
  });

  /**
   * Before AAL2: tells a signed-in person whether their account is staff, so
   * the portal only asks staff to set up an authenticator. Reveals nothing
   * about anyone else.
   */
  app.get('/status', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    const { data, error } = await serviceClient(c.env)
      .from('admin_roles')
      .select('role')
      .eq('user_id', user.id)
      .maybeSingle();
    if (error) throw new ApiError(503, 'staff_check_failed');
    // The signed-in account's own email, so the portal can show which account was checked.
    return c.json({ staff: !!data, aal: user.aal, email: user.email });
  });

  /** Who am I (used by the portal after sign-in). */
  app.get('/session', requireAdmin(['owner', 'support', 'compliance', 'viewer']), (c) =>
    c.json({ role: c.get('adminRole'), email: c.get('user').email }),
  );

  app.get('/overview', requireAdmin(['owner', 'support', 'compliance', 'viewer']), async (c) => {
    const { data, error } = await serviceClient(c.env).rpc('admin_overview');
    if (error) throw new ApiError(500, 'database_error');
    return c.json(data);
  });

  // ---- Scan limits: PWA (Workers AI) and native iOS/Android (on-device OCR) are set separately
  app.get('/limits', requireAdmin(['owner', 'support', 'compliance', 'viewer']), async (c) => {
    const { data, error } = await serviceClient(c.env)
      .from('scan_limits')
      .select('platform, tier, max_scans, period, updated_at')
      .order('platform')
      .order('tier');
    if (error) throw new ApiError(500, 'database_error');
    return c.json({ limits: data });
  });

  app.put('/limits', requireAdmin(['owner']), async (c) => {
    const body = await parseJson(
      c,
      z.object({ limits: z.array(ScanLimitSchema).min(1).max(9), reason: Reason }),
    );
    const user = c.get('user');
    const svc = serviceClient(c.env);
    const rows = body.limits.map((l) => ({
      platform: l.platform,
      tier: l.tier,
      max_scans: l.maxScans,
      period: l.period,
      updated_by: user.id,
      updated_at: new Date().toISOString(),
    }));
    await audit(c.env, {
      actor_id: user.id,
      actor_role: c.get('adminRole'),
      action: 'limits.update',
      target_type: 'scan_limits',
      target_id: body.limits
        .map((l) => `${l.platform}:${l.tier}=${l.maxScans ?? '∞'}/${l.period}`)
        .join(',')
        .slice(0, 80),
      reason: body.reason,
      ip_hash: c.get('ipHash'),
    });
    const { error } = await svc.from('scan_limits').upsert(rows, { onConflict: 'platform,tier' });
    if (error) throw new ApiError(500, 'database_error');
    return c.json({ ok: true });
  });

  // ---- Ads for free and guest users (Zyra's model)
  app.get('/ads', requireAdmin(['owner', 'support', 'compliance', 'viewer']), async (c) => {
    const svc = serviceClient(c.env);
    const since = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
    const [settings, impressions, consents, rules, stats, limits] = await Promise.all([
      loadAdSettings(c.env),
      svc.from('ad_impressions_daily').select('day, placement, tier, count').gte('day', since),
      svc
        .from('ad_consents')
        .select('personalised')
        .gte('created_at', new Date(Date.now() - 30 * 86_400_000).toISOString())
        .limit(50_000),
      svc.from('ad_reward_rules').select('tier, scans_per_ad, per_day, per_month'),
      svc.rpc('ad_reward_stats'),
      svc.from('scan_limits').select('tier, max_scans, period').eq('platform', 'pwa'),
    ]);
    const rows = (consents.data ?? []) as { personalised: boolean }[];
    return c.json({
      settings,
      impressions: impressions.data ?? [],
      consent: { total: rows.length, personalised: rows.filter((r) => r.personalised).length },
      rewarded: {
        rules: rules.data ?? [],
        stats: stats.data ?? null,
        // The base allowances, so the page can show "10 + 6 = 16 scans".
        limits: limits.data ?? [],
      },
    });
  });

  app.put('/ads', requireAdmin(['owner']), async (c) => {
    const body = await parseJson(
      c,
      z.object({
        enabled: z.boolean(),
        perSession: z.number().int().min(0).max(6),
        placements: z.array(z.enum(PLACEMENTS)).max(PLACEMENTS.length),
        network: z.boolean(),
        client: z
          .string()
          .trim()
          .regex(/^ca-pub-[0-9]{10,20}$/)
          .nullable(),
        slots: z.partialRecord(z.enum(PLACEMENTS), z.string().regex(/^[0-9]{6,20}$/)),
        askAgain: z.boolean().default(false),
        reason: Reason,
      }),
    );
    if (body.network && !body.client) throw new ApiError(400, 'adsense_client_required');
    const current = await loadAdSettings(c.env);
    const user = c.get('user');
    await audit(c.env, {
      actor_id: user.id,
      actor_role: c.get('adminRole'),
      action: 'ads.update',
      target_type: 'ad_settings',
      target_id:
        `on=${body.enabled},n=${body.perSession},net=${body.network}${body.askAgain ? ',ask' : ''}`.slice(
          0,
          80,
        ),
      reason: body.reason,
      ip_hash: c.get('ipHash'),
    });
    const { error } = await serviceClient(c.env)
      .from('ad_settings')
      .update({
        enabled: body.enabled,
        impressions_per_session: body.perSession,
        placements: [...new Set(body.placements)],
        network_enabled: body.network,
        adsense_client: body.client,
        adsense_slots: body.slots,
        consent_version: current.consent_version + (body.askAgain ? 1 : 0),
        updated_by: user.id,
        updated_at: new Date().toISOString(),
      })
      .eq('id', true);
    if (error) throw new ApiError(500, 'database_error');
    return c.json({ ok: true });
  });

  /** Scans for watching a rewarded ad: switch, ad unit, network cap and the per-plan rules. */
  app.put('/ads/rewarded', requireAdmin(['owner']), async (c) => {
    const Rule = z.object({
      scansPerAd: z.number().int().min(1).max(50),
      perDay: z.number().int().min(0).max(20),
      perMonth: z.number().int().min(0).max(100),
    });
    const body = await parseJson(
      c,
      z.object({
        enabled: z.boolean(),
        adUnit: z
          .string()
          .trim()
          .regex(/^\/[0-9]{3,20}(\/[A-Za-z0-9_.-]{1,100}){1,5}$/)
          .nullable(),
        publisherId: z
          .string()
          .trim()
          .regex(/^pub-[0-9]{10,20}$/)
          .nullable(),
        ipDaily: z.number().int().min(0).max(1000),
        rules: z.object({ guest: Rule, free: Rule }),
        reason: Reason,
      }),
    );
    if (body.enabled && !body.adUnit) throw new ApiError(400, 'ad_unit_required');
    const user = c.get('user');
    const g = body.rules.guest;
    const f = body.rules.free;
    await audit(c.env, {
      actor_id: user.id,
      actor_role: c.get('adminRole'),
      action: 'ads.rewarded.update',
      target_type: 'ad_settings',
      target_id:
        `on=${body.enabled},g=${g.scansPerAd}/${g.perDay}/${g.perMonth},f=${f.scansPerAd}/${f.perDay}/${f.perMonth},ip=${body.ipDaily}`.slice(
          0,
          80,
        ),
      reason: body.reason,
      ip_hash: c.get('ipHash'),
    });
    const svc = serviceClient(c.env);
    const { error } = await svc
      .from('ad_settings')
      .update({
        rewarded_enabled: body.enabled,
        rewarded_ad_unit: body.adUnit,
        rewarded_publisher_id: body.publisherId,
        rewarded_ip_daily: body.ipDaily,
        updated_by: user.id,
        updated_at: new Date().toISOString(),
      })
      .eq('id', true);
    if (error) {
      console.error('rewarded_update_failed', error.code, error.message);
      throw new ApiError(500, 'database_error');
    }
    const now = new Date().toISOString();
    const { error: rulesErr } = await svc.from('ad_reward_rules').upsert(
      [
        {
          tier: 'guest',
          scans_per_ad: g.scansPerAd,
          per_day: g.perDay,
          per_month: g.perMonth,
          updated_at: now,
        },
        {
          tier: 'free',
          scans_per_ad: f.scansPerAd,
          per_day: f.perDay,
          per_month: f.perMonth,
          updated_at: now,
        },
      ],
      { onConflict: 'tier' },
    );
    if (rulesErr) {
      console.error('rewarded_rules_failed', rulesErr.code, rulesErr.message);
      throw new ApiError(500, 'database_error');
    }
    return c.json({ ok: true });
  });

  app.put('/settings/:key', requireAdmin(['owner']), async (c) => {
    const key = z
      .enum([
        'history_days_free',
        'history_days_paid',
        'guest_ip_daily_scans',
        'legal_email_daily_cap',
        'scan_max_photos',
        'upload_max_pictures',
      ])
      .parse(c.req.param('key'));
    const max =
      key === 'scan_max_photos' ? MAX_PHOTOS : key === 'upload_max_pictures' ? MAX_UPLOAD_PICTURES : 36500;
    const body = await parseJson(c, z.object({ value: z.number().int().min(1).max(max), reason: Reason }));
    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: 'settings.update',
      target_type: 'app_settings',
      target_id: `${key}=${body.value}`,
      reason: body.reason,
      ip_hash: c.get('ipHash'),
    });
    const { error } = await serviceClient(c.env)
      .from('app_settings')
      .upsert({ key, value: body.value, updated_by: c.get('user').id, updated_at: new Date().toISOString() });
    if (error) throw new ApiError(500, 'database_error');
    return c.json({ ok: true });
  });

  app.get('/settings', requireAdmin(['owner', 'support', 'compliance', 'viewer']), async (c) => {
    const { data } = await serviceClient(c.env).from('app_settings').select('key, value, updated_at');
    return c.json({ settings: data ?? [] });
  });

  // ---- Plus pricing: set here, mirrored to Stripe automatically
  app.get('/prices', requireAdmin(['owner', 'support', 'compliance', 'viewer']), async (c) => {
    const prices = await loadPrices(c.env);
    return c.json({
      prices,
      lifetimeSale: await lifetimeSale(c.env),
      stripe: { setting: await billingSetting(c.env), modes: stripeStatus(c.env, prices) },
    });
  });

  /**
   * When Lifetime Plus can be bought. Checkout refuses outside this window and
   * the app and landing page only show lifetime inside it. `null` closes it.
   */
  app.put('/lifetime-sale', requireAdmin(['owner']), async (c) => {
    const body = await parseJson(
      c,
      z.object({
        window: z
          .object({
            startsAt: z.string().datetime({ offset: true }),
            endsAt: z.string().datetime({ offset: true }).nullable(),
          })
          .refine((w) => !w.endsAt || Date.parse(w.endsAt) > Date.parse(w.startsAt), {
            message: 'The sale must end after it starts',
          })
          .nullable(),
        reason: Reason,
      }),
    );
    if (body.window) {
      const lifetimePrice = (await loadPrices(c.env)).find((p) => p.period === 'lifetime');
      if (!lifetimePrice) throw new ApiError(409, 'price_not_set', 'Set the lifetime price first');
    }
    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: body.window ? 'lifetime_sale.update' : 'lifetime_sale.close',
      target_type: 'app_settings',
      target_id: body.window ? `${body.window.startsAt}..${body.window.endsAt ?? 'open'}` : 'closed',
      reason: body.reason,
      ip_hash: c.get('ipHash'),
    });
    const svc = serviceClient(c.env);
    const { error } = body.window
      ? await svc.from('app_settings').upsert({
          key: 'lifetime_sale',
          value: {
            starts_at: new Date(body.window.startsAt).toISOString(),
            ends_at: body.window.endsAt ? new Date(body.window.endsAt).toISOString() : null,
          },
          updated_by: c.get('user').id,
          updated_at: new Date().toISOString(),
        })
      : await svc.from('app_settings').delete().eq('key', 'lifetime_sale');
    if (error) throw new ApiError(500, 'database_error');
    c.executionCtx.waitUntil(rebuildSite(c.env));
    return c.json({ ok: true, lifetimeSale: await lifetimeSale(c.env) });
  });

  /**
   * Choose which Stripe mode new checkouts use: Live or Test, for everyone or
   * for staff only (rehearsals). A mode can only be chosen once its key,
   * webhook secret and prices are all in place.
   */
  app.put('/stripe-mode', requireAdmin(['owner']), async (c) => {
    const body = await parseJson(
      c,
      z.object({ mode: z.enum(['live', 'test']), audience: z.enum(['everyone', 'staff']), reason: Reason }),
    );
    const prices = await loadPrices(c.env);
    const st = stripeStatus(c.env, prices)[body.mode];
    if (!st.key || !st.webhook)
      throw new ApiError(
        409,
        'stripe_mode_not_ready',
        `Add the ${body.mode} Stripe key and webhook secret first`,
      );
    if (st.pricesTotal === 0 || st.pricesSynced < st.pricesTotal) {
      throw new ApiError(409, 'stripe_mode_not_ready', `Sync the prices to Stripe ${body.mode} mode first`);
    }
    const audience = body.mode === 'live' ? 'everyone' : body.audience;
    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: 'stripe.mode',
      target_type: 'app_settings',
      target_id: `${body.mode}/${audience}`,
      reason: body.reason,
      ip_hash: c.get('ipHash'),
    });
    const { error } = await serviceClient(c.env)
      .from('app_settings')
      .upsert({
        key: 'stripe_mode',
        value: { mode: body.mode, audience },
        updated_by: c.get('user').id,
        updated_at: new Date().toISOString(),
      });
    if (error) throw new ApiError(500, 'database_error');
    return c.json({ ok: true, setting: { mode: body.mode, audience } });
  });

  app.put('/prices', requireAdmin(['owner']), async (c) => {
    const body = await parseJson(
      c,
      z.object({
        prices: z
          .array(
            z.object({
              period: z.enum(['monthly', 'yearly', 'lifetime']),
              amountCents: z.number().int().min(100).max(10_000_000),
            }),
          )
          .min(1)
          .max(3),
        reason: Reason,
      }),
    );
    const user = c.get('user');
    await audit(c.env, {
      actor_id: user.id,
      actor_role: c.get('adminRole'),
      action: 'prices.update',
      target_type: 'plan_prices',
      target_id: body.prices.map((p) => `${p.period}=${p.amountCents}`).join(','),
      reason: body.reason,
      ip_hash: c.get('ipHash'),
    });
    const now = new Date().toISOString();
    const { error } = await serviceClient(c.env)
      .from('plan_prices')
      .upsert(
        body.prices.map((p) => ({
          period: p.period,
          amount_cents: p.amountCents,
          currency: 'SGD',
          updated_by: user.id,
          updated_at: now,
        })),
        { onConflict: 'period' },
      );
    if (error) throw new ApiError(500, 'database_error');
    // The landing page shows prices and puts them in its search data: rebuild it.
    c.executionCtx.waitUntil(rebuildSite(c.env));
    return c.json(
      await pushPrices(
        c.env,
        body.prices.map((p) => p.period),
      ),
    );
  });

  /** Re-create anything missing in Stripe (e.g. after switching from test to live keys). */
  app.post('/prices/sync', requireAdmin(['owner']), async (c) => {
    const { reason } = await parseJson(c, z.object({ reason: Reason }));
    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: 'prices.sync',
      target_type: 'plan_prices',
      reason,
      ip_hash: c.get('ipHash'),
    });
    return c.json(await pushPrices(c.env, ['monthly', 'yearly', 'lifetime']));
  });

  // ---- Users (support never sees receipt contents; emails masked unless owner/compliance)
  app.get('/users', requireAdmin(['owner', 'support', 'compliance']), async (c) => {
    const q = parseQuery(
      c,
      z.object({
        email: z.string().trim().email().optional(),
        page: z.coerce.number().int().min(1).max(500).default(1),
      }),
    );
    const svc = serviceClient(c.env);
    const reveal = c.get('adminRole') !== 'support';
    let users: { id: string; email?: string | null; created_at: string; last_sign_in_at?: string | null }[] =
      [];
    let hasMore = false;
    if (q.email) {
      const { data: id } = await svc.rpc('find_user_id_by_email', { p_email: q.email });
      if (id) {
        const { data } = await svc.auth.admin.getUserById(id as string);
        if (data.user) users = [data.user];
      }
    } else {
      const { data } = await svc.auth.admin.listUsers({ page: q.page, perPage: 50 });
      // A full page means there may be more (guests are filtered out after counting).
      hasMore = (data?.users ?? []).length === 50;
      users = (data?.users ?? []).filter((u) => !u.is_anonymous);
    }
    const ids = users.map((u) => u.id);
    const { data: ents } = ids.length
      ? await svc
          .from('entitlements')
          .select('user_id, tier, source, status, current_period_end, stripe_mode, lifetime')
          .in('user_id', ids)
      : { data: [] };
    const byId = new Map((ents ?? []).map((e) => [e.user_id, e]));
    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: q.email ? 'users.lookup' : 'users.list',
      target_type: 'user',
      ip_hash: c.get('ipHash'),
    });
    return c.json({
      hasMore,
      users: users.map((u) => ({
        id: u.id,
        email: reveal ? u.email : maskEmail(u.email),
        createdAt: u.created_at,
        lastSignInAt: u.last_sign_in_at ?? null,
        entitlement: byId.get(u.id) ?? null,
      })),
    });
  });

  /** Grant or remove Plus manually (support cases, partners). */
  app.post('/users/:id/entitlement', requireAdmin(['owner']), async (c) => {
    const id = z.string().uuid().parse(c.req.param('id'));
    const body = await parseJson(
      c,
      z.object({
        tier: z.enum(['free', 'paid']),
        months: z.number().int().min(1).max(36).optional(),
        /** Plus for good (partners, founders). Ignores months. */
        lifetime: z.boolean().optional(),
        reason: Reason,
      }),
    );
    const lifetime = body.tier === 'paid' && !!body.lifetime;
    const svc = serviceClient(c.env);
    const { data: target, error: findErr } = await svc.auth.admin.getUserById(id);
    if (findErr || !target?.user) throw notFound('user_not_found');
    if (target.user.is_anonymous) throw badRequest('guest_account');
    // Older accounts can be missing their profile row, which the entitlement hangs off.
    const { error: profileErr } = await svc
      .from('profiles')
      .upsert({ id }, { onConflict: 'id', ignoreDuplicates: true });
    if (profileErr) {
      console.error('entitlement_profile_failed', profileErr.code, profileErr.message);
      throw new ApiError(500, 'database_error');
    }
    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: 'entitlement.set',
      target_type: 'user',
      target_id: id,
      reason: `${body.tier}${lifetime ? ' lifetime' : body.months ? ` ${body.months}m` : ''}: ${body.reason}`,
      ip_hash: c.get('ipHash'),
    });
    const end =
      body.tier === 'paid' && body.months && !lifetime
        ? new Date(Date.now() + body.months * 30 * 86400_000).toISOString()
        : null;
    const { error } = await svc.from('entitlements').upsert(
      {
        user_id: id,
        tier: body.tier,
        source: 'admin',
        status: 'active',
        current_period_end: end,
        lifetime,
        lifetime_payment_ref: null,
      },
      { onConflict: 'user_id' },
    );
    if (error) {
      console.error('entitlement_set_failed', error.code, error.message);
      throw new ApiError(500, 'database_error');
    }
    if (lifetime) await stopRenewal(c.env, id);
    return c.json({ ok: true });
  });

  /** Remove a person's authenticator after an identity check (lost phone). Owner only. */
  app.post('/users/:id/reset-mfa', requireAdmin(['owner']), async (c) => {
    const id = z.string().uuid().parse(c.req.param('id'));
    const { reason } = await parseJson(c, z.object({ reason: Reason }));
    if (id === c.get('user').id) throw badRequest('cannot_reset_self');
    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: 'mfa.reset',
      target_type: 'user',
      target_id: id,
      reason,
      ip_hash: c.get('ipHash'),
    });
    const svc = serviceClient(c.env);
    const { data, error } = await svc.auth.admin.mfa.listFactors({ userId: id });
    if (error) throw new ApiError(500, 'mfa_reset_failed');
    for (const f of data?.factors ?? []) {
      const { error: delErr } = await svc.auth.admin.mfa.deleteFactor({ id: f.id, userId: id });
      if (delErr) throw new ApiError(500, 'mfa_reset_failed');
    }
    return c.json({ ok: true, removed: data?.factors?.length ?? 0 });
  });

  // ---- Promo codes (the code is shown once; only its hash is stored)
  app.get('/promos', requireAdmin(['owner', 'support', 'viewer']), async (c) => {
    const { data } = await serviceClient(c.env)
      .from('promo_codes')
      .select(
        'id, code_hint, label, kind, value, max_redemptions, redeemed_count, expires_at, active, created_at',
      )
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(200);
    return c.json({ promos: data ?? [] });
  });

  app.post('/promos', requireAdmin(['owner']), async (c) => {
    const body = await parseJson(
      c,
      z.object({
        label: z.string().trim().min(2).max(80),
        // 'bonus_scans' exists in the database enum for later; not offered until quotas support it.
        kind: z.enum(['months_free', 'tier_upgrade', 'lifetime']),
        // Months of Plus (ignored for lifetime).
        value: z.number().int().min(1).max(36).default(1),
        maxRedemptions: z.number().int().min(1).max(100000).nullable().default(null),
        expiresAt: z.string().datetime().nullable().default(null),
        reason: Reason,
      }),
    );
    const code = promoCode();
    const { data, error } = await serviceClient(c.env)
      .from('promo_codes')
      .insert({
        code_hash: await sha256Hex(code),
        code_hint: `${code.slice(0, 7)}…`,
        label: body.label,
        kind: body.kind,
        value: body.kind === 'lifetime' ? 1 : body.value,
        max_redemptions: body.maxRedemptions,
        expires_at: body.expiresAt,
        created_by: c.get('user').id,
      })
      .select('id')
      .single();
    if (error) throw new ApiError(500, 'database_error');
    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: 'promo.create',
      target_type: 'promo',
      target_id: data.id,
      reason: body.reason,
      ip_hash: c.get('ipHash'),
    });
    return c.json({ id: data.id, code }, 201);
  });

  /**
   * Change a code: pause or resume it, or edit its name, months, max uses and
   * last day. What it gives and the code itself never change (only a hash is
   * stored); max uses can't go below the uses so far.
   */
  app.patch('/promos/:id', requireAdmin(['owner']), async (c) => {
    const id = z.string().uuid().parse(c.req.param('id'));
    const body = await parseJson(
      c,
      z
        .object({
          active: z.boolean().optional(),
          label: z.string().trim().min(2).max(80).optional(),
          value: z.number().int().min(1).max(36).optional(),
          maxRedemptions: z.number().int().min(1).max(100000).nullable().optional(),
          expiresAt: z.string().datetime().nullable().optional(),
          reason: Reason,
        })
        .refine(
          (b) =>
            b.active !== undefined ||
            b.label !== undefined ||
            b.value !== undefined ||
            b.maxRedemptions !== undefined ||
            b.expiresAt !== undefined,
          { message: 'nothing to change' },
        ),
    );
    const svc = serviceClient(c.env);
    const { data: promo, error: findErr } = await svc
      .from('promo_codes')
      .select('id, kind, redeemed_count, deleted_at')
      .eq('id', id)
      .maybeSingle();
    if (findErr) throw new ApiError(500, 'database_error');
    if (!promo || promo.deleted_at) throw notFound('promo_not_found');
    if (body.value !== undefined && promo.kind === 'lifetime') throw badRequest('lifetime_has_no_months');
    if (body.maxRedemptions != null && body.maxRedemptions < promo.redeemed_count)
      throw new ApiError(400, 'max_below_used', undefined, { used: promo.redeemed_count });

    const patch: Record<string, unknown> = {};
    if (body.active !== undefined) patch.active = body.active;
    if (body.label !== undefined) patch.label = body.label;
    if (body.value !== undefined) patch.value = body.value;
    if (body.maxRedemptions !== undefined) patch.max_redemptions = body.maxRedemptions;
    if (body.expiresAt !== undefined) patch.expires_at = body.expiresAt;
    const onlyToggle = Object.keys(patch).length === 1 && 'active' in patch;

    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: onlyToggle ? (body.active ? 'promo.activate' : 'promo.deactivate') : 'promo.edit',
      target_type: 'promo',
      target_id: id,
      reason: onlyToggle ? body.reason : `${Object.keys(patch).join(', ')}: ${body.reason}`.slice(0, 500),
      ip_hash: c.get('ipHash'),
    });
    const { error } = await svc.from('promo_codes').update(patch).eq('id', id).is('deleted_at', null);
    if (error) {
      console.error('promo_edit_failed', error.code, error.message);
      throw new ApiError(500, 'database_error');
    }
    return c.json({ ok: true });
  });

  /**
   * Delete a code. Never used: removed outright. Used: it stops working and
   * leaves the list, and the record of who redeemed it is kept. Plus already
   * given is not taken back.
   */
  app.delete('/promos/:id', requireAdmin(['owner']), async (c) => {
    const id = z.string().uuid().parse(c.req.param('id'));
    const { reason } = await parseJson(c, z.object({ reason: Reason }));
    const svc = serviceClient(c.env);
    const { data: promo, error: findErr } = await svc
      .from('promo_codes')
      .select('id, redeemed_count, deleted_at')
      .eq('id', id)
      .maybeSingle();
    if (findErr) throw new ApiError(500, 'database_error');
    if (!promo || promo.deleted_at) throw notFound('promo_not_found');
    const used = promo.redeemed_count > 0;
    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: used ? 'promo.archive' : 'promo.delete',
      target_type: 'promo',
      target_id: id,
      reason,
      ip_hash: c.get('ipHash'),
    });
    const archive = () =>
      svc.from('promo_codes').update({ active: false, deleted_at: new Date().toISOString() }).eq('id', id);
    let removed: 'archived' | 'deleted' = used ? 'archived' : 'deleted';
    let { error } = used ? await archive() : { error: null };
    if (!used) {
      // Only while still unused: if someone redeemed it in between, archive instead so the record stays.
      const del = await svc
        .from('promo_codes')
        .delete({ count: 'exact' })
        .eq('id', id)
        .eq('redeemed_count', 0);
      error = del.error;
      if (!error && del.count === 0) {
        removed = 'archived';
        ({ error } = await archive());
      }
    }
    if (error) {
      console.error('promo_delete_failed', error.code, error.message);
      throw new ApiError(500, 'database_error');
    }
    return c.json({ ok: true, removed });
  });

  // ---- PDPA requests and audit log
  app.get('/pdpa', requireAdmin(['owner', 'compliance']), async (c) => {
    const { data } = await serviceClient(c.env)
      .from('pdpa_requests')
      .select('id, user_id, contact_email, kind, status, due_at, notes, created_at, closed_at')
      .order('created_at', { ascending: false })
      .limit(200);
    return c.json({ requests: data ?? [] });
  });

  app.patch('/pdpa/:id', requireAdmin(['owner', 'compliance']), async (c) => {
    const id = z.string().uuid().parse(c.req.param('id'));
    const body = await parseJson(
      c,
      z.object({
        status: z.enum(['received', 'in_progress', 'done', 'rejected']),
        notes: z.string().trim().max(2000).optional(),
        reason: Reason,
      }),
    );
    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: `pdpa.${body.status}`,
      target_type: 'pdpa_request',
      target_id: id,
      reason: body.reason,
      ip_hash: c.get('ipHash'),
    });
    const closed = body.status === 'done' || body.status === 'rejected' ? new Date().toISOString() : null;
    await serviceClient(c.env)
      .from('pdpa_requests')
      .update({ status: body.status, notes: body.notes, closed_at: closed })
      .eq('id', id);
    return c.json({ ok: true });
  });

  app.get('/audit', requireAdmin(['owner', 'compliance']), async (c) => {
    const q = parseQuery(c, z.object({ before: z.coerce.number().int().positive().optional() }));
    let query = serviceClient(c.env)
      .from('audit_log')
      .select('id, actor_id, actor_role, action, target_type, target_id, reason, created_at')
      .order('id', { ascending: false })
      .limit(100);
    if (q.before) query = query.lt('id', q.before);
    const { data } = await query;
    const emails = await emailsFor(
      c.env,
      (data ?? []).map((e) => e.actor_id),
    );
    return c.json({
      entries: (data ?? []).map((e) => ({
        ...e,
        actor_email: e.actor_id ? (emails.get(e.actor_id) ?? null) : null,
      })),
    });
  });

  // ---- Staff invites (owner only); first owner is created with SQL, see docs/deployment.md
  app.post('/invites', requireAdmin(['owner']), async (c) => {
    const body = await parseJson(
      c,
      z.object({
        email: z.string().trim().email().max(254),
        role: z.enum(['owner', 'support', 'compliance', 'viewer']),
        reason: Reason,
      }),
    );
    const token = randomToken(32);
    const svc = serviceClient(c.env);
    const { error } = await svc.from('admin_invites').insert({
      email: body.email.toLowerCase(),
      role: body.role,
      token_hash: await sha256Hex(token),
      created_by: c.get('user').id,
    });
    if (error) throw new ApiError(500, 'database_error');
    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: 'admin.invite',
      target_type: 'admin_invite',
      target_id: body.role,
      reason: body.reason,
      ip_hash: c.get('ipHash'),
    });
    const link = `${c.env.ADMIN_ORIGIN}/admin/accept#${token}`;
    const sent = await sendEmail(c.env, {
      to: body.email,
      subject: 'Your Zeno admin invite',
      text: `You've been invited to the Zeno admin portal as ${body.role}. This link works once and expires in 24 hours: ${link}. You'll set up an authenticator app when you first sign in.`,
      html: layout(
        'Zeno admin invite',
        `<p style="font-size:16px;line-height:1.5">You've been invited to the Zeno admin portal as <strong>${esc(body.role)}</strong>.</p>
         <p><a href="${link}" style="display:inline-block;background:#1F1D1A;color:#FFFDF8;padding:12px 18px;border-radius:999px;text-decoration:none">Accept invite</a></p>
         <p style="font-size:13px;color:#5A544A">The link works once and expires in 24 hours. You'll set up an authenticator app when you first sign in.</p>`,
      ),
    });
    if (!sent) throw new ApiError(502, 'email_failed');
    return c.json({ ok: true }, 201);
  });

  app.get('/staff', requireAdmin(['owner']), async (c) => {
    const { data } = await serviceClient(c.env).from('admin_roles').select('user_id, role, created_at');
    const emails = await emailsFor(
      c.env,
      (data ?? []).map((r) => r.user_id),
    );
    return c.json({ staff: (data ?? []).map((r) => ({ ...r, email: emails.get(r.user_id) ?? null })) });
  });

  app.delete('/staff/:id', requireAdmin(['owner']), async (c) => {
    const id = z.string().uuid().parse(c.req.param('id'));
    if (id === c.get('user').id) throw badRequest('cannot_remove_self');
    const { reason } = await parseJson(c, z.object({ reason: Reason }));
    await audit(c.env, {
      actor_id: c.get('user').id,
      actor_role: c.get('adminRole'),
      action: 'admin.remove',
      target_type: 'admin',
      target_id: id,
      reason,
      ip_hash: c.get('ipHash'),
    });
    await serviceClient(c.env).from('admin_roles').delete().eq('user_id', id);
    return c.body(null, 204);
  });

  return app;
}
