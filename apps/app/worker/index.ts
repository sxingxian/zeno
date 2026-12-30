/**
 * Zeno PWA Worker (zenoapp.midnightpoetry.studio), in front of the static app.
 *
 * Pages get their Content-Security-Policy here, per request: the strict
 * first-party policy normally, and Google's nonce-based policy only while
 * Google ads are switched on in the admin portal: the AdSense network, or
 * scans for watching a rewarded ad (Ad Manager). A fresh nonce is added to
 * every <script>. It also serves /ads.txt while either is on.
 * Everything else is the static build, with headers from public/_headers.
 */
interface Env {
  ASSETS: Fetcher;
  /** The Zeno API, e.g. https://zenoapi.midnightpoetry.studio */
  API_URL: string;
}

interface AdState {
  network: boolean;
  client: string | null;
  /** Rewarded ads (Google Publisher Tag) for scans. */
  rewarded: boolean;
  /** Ad Manager publisher ID (pub-…) for ads.txt. */
  rewardedPublisher: string | null;
}

const NO_ADS: AdState = { network: false, client: null, rewarded: false, rewardedPublisher: null };

const TURNSTILE = 'https://challenges.cloudflare.com';

/** The ad network switch, from the API's public config (edge-cached for 5 minutes). */
async function adState(env: Env): Promise<AdState> {
  try {
    const res = await fetch(`${env.API_URL.replace(/\/$/, '')}/v1/ads/config`, {
      headers: { Accept: 'application/json' },
      cf: { cacheTtl: 300, cacheEverything: true },
    } as RequestInit);
    if (!res.ok) return NO_ADS;
    const body = (await res.json()) as {
      network?: boolean;
      client?: string | null;
      rewarded?: boolean;
      rewardedPublisher?: string | null;
    };
    const client =
      typeof body.client === 'string' && /^ca-pub-[0-9]{10,20}$/.test(body.client) ? body.client : null;
    const rewardedPublisher =
      typeof body.rewardedPublisher === 'string' && /^pub-[0-9]{10,20}$/.test(body.rewardedPublisher)
        ? body.rewardedPublisher
        : null;
    return { network: !!body.network && !!client, client, rewarded: !!body.rewarded, rewardedPublisher };
  } catch {
    return NO_ADS;
  }
}

export function csp(env: Env, ads: AdState, nonce: string): string {
  const api = env.API_URL.replace(/\/$/, '');
  const base = [
    "worker-src 'self'",
    "manifest-src 'self'",
    "media-src 'self' blob:",
    "base-uri 'none'",
    "form-action 'self'",
    // Superior Niko opens the app inside itself, as a browser would; nobody else may frame it. (X-Frame-Options can't name
    // an address: browsers that know frame-ancestors go by that, and older ones show nothing.)
    'frame-ancestors https://app.midnightpoetry.studio',
    "object-src 'none'",
    'upgrade-insecure-requests',
  ];
  if (!googleAds(ads)) {
    return [
      "default-src 'self'",
      `script-src 'self' ${TURNSTILE}`,
      "style-src 'self'",
      "img-src 'self' data: blob: https://*.supabase.co",
      "font-src 'self'",
      `connect-src 'self' ${api} https://*.supabase.co wss://*.supabase.co ${TURNSTILE}`,
      `frame-src ${TURNSTILE}`,
      ...base,
    ].join('; ');
  }
  // Google's strict CSP for AdSense (support.google.com/adsense/answer/16283098). 'unsafe-inline' and https:
  // are ignored by modern browsers when a nonce and 'strict-dynamic' are present; they only help very old ones.
  return [
    "default-src 'self'",
    `script-src 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval' 'unsafe-inline' https:`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' https:",
    `connect-src 'self' ${api} https://*.supabase.co wss://*.supabase.co https:`,
    'frame-src https:',
    ...base,
  ].join('; ');
}

/** Google's scripts may run: the AdSense network or rewarded ads is on. */
export function googleAds(ads: AdState): boolean {
  return ads.network || ads.rewarded;
}

/** ads.txt lines for whatever is on: the AdSense publisher and the Ad Manager publisher. */
export function adsTxt(ads: AdState): string | null {
  const ids = new Set<string>();
  if (ads.network && ads.client) ids.add(ads.client.replace(/^ca-/, ''));
  if (ads.rewarded && ads.rewardedPublisher) ids.add(ads.rewardedPublisher);
  if (!ids.size) return null;
  return [...ids].map((id) => `google.com, ${id}, DIRECT, f08c47fec0942fa0`).join('\n') + '\n';
}

function nonce(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...b));
}

class NonceScripts {
  constructor(private readonly n: string) {}
  element(el: Element) {
    el.setAttribute('nonce', this.n);
  }
}

const PAGE_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-cache',
  // The app is for people, not search results: the public pages are on zeno.midnightpoetry.studio.
  'X-Robots-Tag': 'noindex',
};

/**
 * /niko-link: the page that links this app to Superior Niko, which shows it in a frame. Only that address may frame it,
 * and it can do less than the app. The two Cross-Origin headers let an isolated page show it too.
 */
export const NIKO_LINK = '/niko-link';
export function nikoLinkHeaders(env: Env): Record<string, string> {
  const { 'X-Frame-Options': _, ...rest } = PAGE_HEADERS;
  return {
    ...rest,
    'Content-Security-Policy': [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      `connect-src 'self' ${env.API_URL.replace(/\/$/, '')} https://*.supabase.co`,
      'frame-ancestors https://app.midnightpoetry.studio',
      "base-uri 'none'",
      "form-action 'none'",
      'upgrade-insecure-requests',
    ].join('; '),
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-site',
    'Cache-Control': 'no-cache',
  };
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/ads.txt') {
      const txt = adsTxt(await adState(env));
      if (!txt) return new Response('Not found', { status: 404 });
      return new Response(txt, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
      });
    }

    let res = await env.ASSETS.fetch(request);
    // App routes (/history, /bills/…) are handled in the browser: serve the app shell.
    if (
      res.status === 404 &&
      request.method === 'GET' &&
      (request.headers.get('Accept') ?? '').includes('text/html')
    ) {
      res = await env.ASSETS.fetch(new Request(new URL('/', url), request));
    }
    if (!(res.headers.get('Content-Type') ?? '').includes('text/html')) return res;

    if (url.pathname === NIKO_LINK) {
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(nikoLinkHeaders(env))) headers.set(k, v);
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }

    const ads = await adState(env);
    const n = nonce();
    const out = googleAds(ads)
      ? new HTMLRewriter()
          .on('script', new NonceScripts(n))
          .on('link[rel="modulepreload"]', new NonceScripts(n))
          .transform(res)
      : res;
    const headers = new Headers(out.headers);
    for (const [k, v] of Object.entries(PAGE_HEADERS)) headers.set(k, v);
    headers.set('Content-Security-Policy', csp(env, ads, n));
    return new Response(out.body, { status: out.status, statusText: out.statusText, headers });
  },
} satisfies ExportedHandler<Env>;
