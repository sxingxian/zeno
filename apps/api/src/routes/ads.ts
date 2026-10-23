import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { requireUser } from '../lib/auth';
import { ApiError, parseJson } from '../lib/http';
import { burst } from '../lib/limits';
import { serviceClient } from '../lib/supabase';
import { effectiveTier, loadEntitlement } from '../lib/tier';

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
};

export async function loadAdSettings(env: Env): Promise<AdSettingsRow> {
  const { data } = await serviceClient(env)
    .from('ad_settings')
    .select(
      'enabled, impressions_per_session, placements, network_enabled, adsense_client, adsense_slots, consent_version, updated_at',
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

  return app;
}
