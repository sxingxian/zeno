import { createApi, createBrowserSupabase } from '@zeno/ui';
import { config } from './config';

export const supabase = createBrowserSupabase(config.supabaseUrl, config.supabaseKey, 'zeno-app-auth');

export const api = createApi(config.apiUrl, async () => {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
});
