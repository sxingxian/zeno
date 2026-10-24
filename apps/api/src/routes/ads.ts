import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { assertMfa, requireUser } from '../lib/auth';
import { ApiError, parseJson } from '../lib/http';
import { burst } from '../lib/limits';
import { serviceClient } from '../lib/supabase';
import { effectiveTier, loadEntitlement, resolveTier } from '../lib/tier';
import { quotaSubject, quotaWithBonus } from './scans';

/**
 * Ads for free and guest users (same model as Zyra): an on/off switch and a
 * per-session cap set in the admin portal, Zeno's own Plus promotion by
 * default, and Google AdSense only when it's switched on and the person has
 * answered the privacy question. Plus and Lifetime never see ads.
 */
export const PLACEMENTS = ['history', 'share'] as const;
export type Placement = (typeof PLACEMENTS)[number];

export interface AdSettingsRow {
  enabled: boolean;
  impressions_per_session: number;
  placements: string[];
  network_enabled: boolean;
  adsense_client: string | null;
  adsense_slots: Record<string, string>;
  consent_version: number;
  rewarded_enabled: boolean;
  rewarded_ad_unit: string | null;
  rewarded_publisher_id: string | null;
  rewarded_ip_daily: number;
  updated_at?: string;
}

const DEFAULTS: AdSettingsRow = {
  enabled: false,
  impressions_per_session: 1,
  placements: ['history'],
  network_enabled: false,
  adsense_client: null,
  adsense_slots: {},
  consent_version: 1,
  rewarded_enabled: false,
  rewarded_ad_unit: null,
  rewarded_publisher_id: null,
  rewarded_ip_daily: 10,
};

/** Seconds an ad must have been running before its scans can be claimed. */
export const REWARD_MIN_SECONDS = 8;

export async function loadAdSettings(env: Env): Promise<AdSettingsRow> {
  const { data } = await serviceClient(env)
    .from('ad_settings')
    .select(
      'enabled, impressions_per_session, placements, network_enabled, adsense_client, adsense_slots, consent_version, rewarded_enabled, rewarded_ad_unit, rewarded_publisher_id, rewarded_ip_daily, updated_at',
    )
    .maybeSingle();
  return { ...DEFAULTS, ...((data as Partial<AdSettingsRow> | null) ?? {}) };
}

/** What the app (and the app's Worker, for ads.txt and its security policy) may know. */
export function publicAdConfig(s: AdSettingsRow) {
  const network = !!(s.enabled && s.network_enabled && s.adsense_client);
  return {
    enabled: s.enabled,
    perSession: s.impressions_per_session,
    placements: s.placements.filter((p): p is Placement => (PLACEMENTS as readonly string[]).includes(p)),
    network,
    client: network ? s.adsense_client : null,
    slots: network ? s.adsense_slots : {},
    consentVersion: s.consent_version,
    // Scans for watching a Google rewarded ad (Ad Manager), separate from the slots above.
    rewarded: !!(s.rewarded_enabled && s.rewarded_ad_unit),
    rewardedAdUnit: s.rewarded_enabled ? s.rewarded_ad_unit : null,
    // For ads.txt (the app's Worker).
    rewardedPublisher: s.rewarded_enabled ? s.rewarded_publisher_id : null,
  };
}

interface Offer {
  status: string;
  scans?: number;
  leftToday?: number;
  leftThisMonth?: number;
  id?: string;
}

function offerBody(o: Offer) {
  return {
    available: o.status === 'ok',
    reason: o.status === 'ok' ? null : o.status,
    scans: o.scans ?? 0,
    leftToday: o.leftToday ?? 0,
    leftThisMonth: o.leftThisMonth ?? 0,
  };
}

export function adRoutes() {
  const app = new Hono<AppEnv>();

  app.get('/config', async (c) => {
    const body = publicAdConfig(await loadAdSettings(c.env));
    return c.json(body, 200, { 'Cache-Control': 'public, max-age=300' });
  });

  /** One ad shown (counted per day, placement and tier; no personal data). */
  app.post('/impression', requireUser({ allowGuest: true }), burst('API_BURST'), async (c) => {
    const user = c.get('user');
    const { placement } = await parseJson(c, z.object({ placement: z.enum(PLACEMENTS) }));
    let tier: 'guest' | 'free' | 'paid' = 'guest';
    if (!user.isAnonymous)
      tier = effectiveTier(await loadEntitlement(c.env, user.id)) === 'paid' ? 'paid' : 'free';
    if (tier === 'paid') return c.body(null, 204); // Plus never sees ads
    const { error } = await serviceClient(c.env).rpc('record_ad_impression', {
      p_placement: placement,
      p_tier: tier,
    });
    if (error) throw new ApiError(500, 'database_error');
    return c.body(null, 204);
  });

  /** The answer to the privacy question, kept for accountability. */
  app.post('/consent', requireUser({ allowGuest: true }), burst('API_BURST'), async (c) => {
    const user = c.get('user');
    const body = await parseJson(
      c,
      z.object({ version: z.number().int().min(1).max(10_000), personalised: z.boolean() }),
    );
    const { error } = await serviceClient(c.env)
      .from('ad_consents')
      .insert({ user_id: user.id, version: body.version, personalised: body.personalised });
    if (error) throw new ApiError(500, 'database_error');
    return c.body(null, 204);
  });

  /**
   * Scans for watching an ad. The person must be signed in (a guest session is
   * fine). Their allowance subject is the same as for scans, so a guest's
   * reward lands on the same device allowance.
   */
  app.get('/reward', requireUser({ allowGuest: true }), burst('API_BURST'), async (c) => {
    const user = c.get('user');
    const tier = await resolveTier(c.env, user);
    if (tier === 'paid') return c.json(offerBody({ status: 'off' }));
    const { data, error } = await serviceClient(c.env).rpc('ad_reward_offer', {
      p_subject: await quotaSubject(c, user, tier),
      p_tier: tier,
      p_ip_hash: c.get('ipHash'),
    });
    if (error) throw new ApiError(503, 'unavailable');
    return c.json(offerBody(data as Offer));
  });

  /** About to show a rewarded ad: note it, so its scans can be claimed once, by this person only. */
  app.post('/reward/start', requireUser({ allowGuest: true }), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const tier = await resolveTier(c.env, user);
    if (tier === 'paid') throw new ApiError(409, 'reward_off');
    const settings = await loadAdSettings(c.env);
    if (!settings.rewarded_enabled || !settings.rewarded_ad_unit) throw new ApiError(409, 'reward_off');
    const { data, error } = await serviceClient(c.env).rpc('start_ad_reward', {
      p_subject: await quotaSubject(c, user, tier),
      p_tier: tier,
      p_ip_hash: c.get('ipHash'),
    });
    if (error) throw new ApiError(503, 'unavailable');
    const out = data as Offer;
    if (out.status !== 'ok' || !out.id)
      throw new ApiError(409, `reward_${out.status}`, undefined, offerBody(out));
    return c.json({
      id: out.id,
      scans: out.scans,
      adUnit: settings.rewarded_ad_unit,
      minSeconds: REWARD_MIN_SECONDS,
    });
  });

  /** Google said the ad was watched to the end: add the scans. */
  app.post('/reward/claim', requireUser({ allowGuest: true }), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const { id } = await parseJson(c, z.object({ id: z.string().uuid() }));
    const tier = await resolveTier(c.env, user);
    const subject = await quotaSubject(c, user, tier);
    const { data, error } = await serviceClient(c.env).rpc('grant_ad_reward', {
      p_id: id,
      p_subject: subject,
      p_min_seconds: REWARD_MIN_SECONDS,
    });
    if (error) throw new ApiError(503, 'unavailable');
    const out = data as Offer;
    if (out.status !== 'ok') throw new ApiError(409, `reward_${out.status}`);
    return c.json({ scans: out.scans ?? 0, quota: await quotaWithBonus(c.env, subject, tier, 'pwa') });
  });

  return app;
}
