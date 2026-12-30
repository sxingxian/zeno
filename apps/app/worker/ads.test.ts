import { describe, expect, it } from 'vitest';
import { adsTxt, csp, googleAds, nikoLinkHeaders } from './index';

const env = { API_URL: 'https://zenoapi.midnightpoetry.studio' } as Parameters<typeof csp>[0];
const off = { network: false, client: null, rewarded: false, rewardedPublisher: null };

describe('app worker: ads and security policy', () => {
  it('keeps the strict first-party policy while Google ads are off', () => {
    expect(googleAds(off)).toBe(false);
    const p = csp(env, off, 'n');
    expect(p).toContain("script-src 'self' https://challenges.cloudflare.com");
    expect(p).not.toContain('strict-dynamic');
    expect(adsTxt(off)).toBeNull();
  });

  it('allows Google scripts with a nonce while rewarded ads are on, and lists the Ad Manager publisher', () => {
    const on = { ...off, rewarded: true, rewardedPublisher: 'pub-1234567890123456' };
    expect(googleAds(on)).toBe(true);
    expect(csp(env, on, 'abc')).toContain("script-src 'nonce-abc' 'strict-dynamic'");
    expect(adsTxt(on)).toBe('google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\n');
    const both = { ...on, network: true, client: 'ca-pub-1234567890123456' };
    expect(adsTxt(both)).toBe('google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\n');
  });
});

describe('the page Superior Niko shows to link this app', () => {
  it('may be framed by Superior Niko alone, and can do less than the app', () => {
    const h = nikoLinkHeaders(env);
    expect(h['Content-Security-Policy']).toMatch(
      /^default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'[^;]*; frame-ancestors https:\/\/app\.midnightpoetry\.studio;/,
    );
    expect(h['X-Frame-Options']).toBeUndefined();
    // Without these two its frame stays empty.
    expect(h['Cross-Origin-Embedder-Policy']).toBe('require-corp');
    expect(h['Cross-Origin-Resource-Policy']).toBe('same-site');
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(csp(env, off, 'n')).toContain("frame-ancestors 'none'");
  });
});
