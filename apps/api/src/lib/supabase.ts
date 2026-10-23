import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../env';

const noSession = {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
} as const;

/**
 * Service-role client. Bypasses RLS, so only use it after the route has
 * authorised the caller, and only for the narrow operation that needs it.
 */
export function serviceClient(env: Env): SupabaseClient {
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, noSession);
}

/** Client acting as the signed-in user: every query goes through RLS. */
export function userClient(env: Env, accessToken: string): SupabaseClient {
  return createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    ...noSession,
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}
