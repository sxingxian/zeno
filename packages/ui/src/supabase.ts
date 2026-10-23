import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Browser Supabase client. Sessions live in localStorage under an app-specific
 * key (the app and admin portal never share a session). A strict CSP on every
 * page is what keeps that storage safe from injected scripts.
 */
export function createBrowserSupabase(
  url: string,
  publishableKey: string,
  storageKey: string,
): SupabaseClient {
  return createClient(url, publishableKey, {
    auth: {
      storageKey,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      flowType: 'pkce',
    },
  });
}

export type MfaState = { required: boolean; enrolled: boolean; factorId: string | null };

/** Works out whether the current session still needs an authenticator code. */
export async function mfaState(supabase: SupabaseClient): Promise<MfaState> {
  const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  const { data: factors } = await supabase.auth.mfa.listFactors();
  const totp = factors?.totp?.find((f) => f.status === 'verified') ?? null;
  return {
    enrolled: !!totp,
    factorId: totp?.id ?? null,
    required: data?.nextLevel === 'aal2' && data.currentLevel !== 'aal2',
  };
}
