import { createApi, createBrowserSupabase } from '@zeno/ui';

const url = import.meta.env.VITE_SUPABASE_URL ?? '';
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY || '';
export const turnstileSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '';
export const apiUrl = import.meta.env.VITE_API_URL || 'https://zenoapi.midnightpoetry.studio';

/** Separate storage key: the admin session is never shared with the app. */
export const supabase = createBrowserSupabase(url, key, 'zeno-admin-auth');

export const api = createApi(apiUrl, async () => {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
});

export type Role = 'owner' | 'support' | 'compliance' | 'viewer';

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  support: 'Support',
  compliance: 'Compliance',
  viewer: 'Viewer',
};
