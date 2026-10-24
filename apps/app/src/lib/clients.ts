import { createApi, createBrowserSupabase } from '@zeno/ui';
import { config } from './config';

export const supabase = createBrowserSupabase(config.supabaseUrl, config.supabaseKey, 'zeno-app-auth');

/**
 * Screen size and time zone are the same in every browser on one phone, so the
 * API can keep guest scans to one allowance per device. Sent only with scan
 * requests; the API hashes them with the network address and stores neither.
 */
function deviceHint(): string {
  try {
    const s = window.screen;
    const w = Math.max(s.width, s.height);
    const h = Math.min(s.width, s.height);
    const dpr = Math.round((window.devicePixelRatio || 1) * 100) / 100;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
    return `${w}x${h}@${dpr}|${tz}`;
  } catch {
    return '';
  }
}

export const api = createApi(
  config.apiUrl,
  async () => {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  },
  // The guest device hint goes only where the scan allowance is worked out (scans, and scans earned from ads).
  (path): Record<string, string> =>
    path.startsWith('/v1/scans') || path.startsWith('/v1/ads/reward')
      ? { 'X-Zeno-Device': deviceHint() }
      : {},
);
