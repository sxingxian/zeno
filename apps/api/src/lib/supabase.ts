import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../env';

const noSession = {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
} as const;

/**
 * The project URL as an origin. Tolerates a trailing slash or a pasted path
 * (e.g. ".../rest/v1/"), which would otherwise break token checks.
 */
export function supabaseOrigin(env: Env): string {
  try {
    return new URL((env.SUPABASE_URL ?? '').trim()).origin;
  } catch {
    return (env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  }
}

/**
 * Service-role client. Bypasses RLS, so only use it after the route has
 * authorised the caller, and only for the narrow operation that needs it.
 */
export function serviceClient(env: Env): SupabaseClient {
  return createClient(supabaseOrigin(env), (env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim(), noSession);
}

/** Client acting as the signed-in user: every query goes through RLS. */
export function userClient(env: Env, accessToken: string): SupabaseClient {
  return createClient(supabaseOrigin(env), (env.SUPABASE_PUBLISHABLE_KEY ?? '').trim(), {
    ...noSession,
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}
