import { ApiRequestError, createApi, createBrowserSupabase, type ApiClient } from '@zeno/ui';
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

const base = createApi(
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

/** When the API says the updated terms must be accepted first, tell the app (it shows the accept screen). */
function watchTerms<T>(p: Promise<T>): Promise<T> {
  return p.catch((e: unknown) => {
    if (e instanceof ApiRequestError && e.status === 428 && e.code === 'terms_acceptance_required')
      window.dispatchEvent(new Event('zeno:terms-required'));
    throw e;
  });
}

export const api: ApiClient = {
  get: (p) => watchTerms(base.get(p)),
  post: (p, b) => watchTerms(base.post(p, b)),
  put: (p, b) => watchTerms(base.put(p, b)),
  patch: (p, b) => watchTerms(base.patch(p, b)),
  del: (p, b) => watchTerms(base.del(p, b)),
  upload: (p, f) => watchTerms(base.upload(p, f)),
  putFile: (p, f) => watchTerms(base.putFile(p, f)),
  download: (p) => watchTerms(base.download(p)),
};

export type ScanPhase = 'reading' | 'backup' | 'second_pass' | 'recheck';

/**
 * Send a receipt photo and wait for it to be read. The API streams one JSON
 * object per line: "wait" lines saying what it's doing (shown as progress),
 * then the result. A slow read keeps going instead of timing out.
 * Errors come back as ApiRequestError, the same as the other API calls.
 */
export async function scanReceipt<T>(
  form: FormData,
  onPhase: (p: ScanPhase) => void,
  path = '/v1/scans',
): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const headers: Record<string, string> = {
    Accept: 'application/x-ndjson',
    'X-Zeno-Device': deviceHint(),
  };
  if (data.session?.access_token) headers.Authorization = `Bearer ${data.session.access_token}`;
  const res = await fetch(`${config.apiUrl}${path}`, {
    method: 'POST',
    headers,
    body: form,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  const type = res.headers.get('Content-Type') ?? '';
  // Refused before reading started (limit, sign-in, bad photo): a plain JSON error.
  if (!type.includes('application/x-ndjson')) {
    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      if (res.status === 428) window.dispatchEvent(new Event('zeno:terms-required'));
      throw new ApiRequestError(res.status, String(payload.error ?? 'request_failed'), payload);
    }
    return payload as T;
  }
  const reader = res.body?.getReader();
  if (!reader) throw new Error('network');
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg: { type?: string; phase?: ScanPhase; status?: number; body?: Record<string, unknown> };
      try {
        msg = JSON.parse(line) as typeof msg;
      } catch {
        continue;
      }
      if (msg.type === 'wait' && msg.phase) onPhase(msg.phase);
      if (msg.type === 'done') {
        await reader.cancel().catch(() => undefined);
        const body = msg.body ?? {};
        if (msg.status === 200) return body as T;
        throw new ApiRequestError(msg.status ?? 500, String(body.error ?? 'request_failed'), body);
      }
    }
    if (done) break;
  }
  // The connection ended before a result.
  throw new Error('network');
}
