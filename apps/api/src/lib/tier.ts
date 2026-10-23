import type { Tier } from '@zeno/core';
import type { AuthUser, Env } from '../env';
import { serviceClient } from './supabase';

export interface Entitlement {
  tier: 'free' | 'paid';
  source: string | null;
  status: string;
  current_period_end: string | null;
  stripe_customer_id: string | null;
  stripe_mode?: 'test' | 'live' | null;
  /** Lifetime Plus: never expires. */
  lifetime?: boolean;
}

export function effectiveTier(e: Entitlement | null, now = Date.now()): 'free' | 'paid' {
  if (!e || e.tier !== 'paid') return 'free';
  if (!['active', 'trialing', 'past_due'].includes(e.status)) return 'free';
  if (e.lifetime) return 'paid';
  if (e.current_period_end && Date.parse(e.current_period_end) < now) return 'free';
  return 'paid';
}

export async function loadEntitlement(env: Env, userId: string): Promise<Entitlement | null> {
  const { data } = await serviceClient(env)
    .from('entitlements')
    .select('tier, source, status, current_period_end, stripe_customer_id, stripe_mode, lifetime')
    .eq('user_id', userId)
    .maybeSingle();
  return (data as Entitlement | null) ?? null;
}

export async function resolveTier(env: Env, user: AuthUser): Promise<Tier> {
  if (user.isAnonymous) return 'guest';
  return effectiveTier(await loadEntitlement(env, user.id));
}
