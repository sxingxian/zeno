import { describe, expect, it, vi } from 'vitest';

vi.mock('./clients', () => ({ api: {}, supabase: {} }));
import { forgetLinks, joinLater, laterToken } from './links';
import { guestError, isGuestLimit } from './guest-start';

describe('when a guest session won’t start', () => {
  it('knows the guest limit from everything else', () => {
    expect(isGuestLimit({ status: 429, code: 'over_request_rate_limit' })).toBe(true);
    expect(isGuestLimit({ message: 'Request rate limit reached' })).toBe(true);
    expect(isGuestLimit({ status: 400, code: 'captcha_failed' })).toBe(false);
    expect(isGuestLimit({ status: 422, code: 'anonymous_provider_disabled' })).toBe(false);
    expect(isGuestLimit(new TypeError('Failed to fetch'))).toBe(false);
    expect(isGuestLimit(undefined)).toBe(false);
  });
  it('blames the security check only when it was the security check', () => {
    expect(guestError(new Error('challenge_failed')).text).toContain('security check');
    expect(guestError(new TypeError('Failed to fetch')).text).not.toContain('security check');
  });
});

describe('a bill that waits while a friend signs up', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  const token = 'a'.repeat(43);
  it('is there for an hour, then gone', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    joinLater(token);
    expect(laterToken()).toBe(token);
    vi.advanceTimersByTime(60 * 60 * 1000 + 1);
    expect(laterToken()).toBeNull();
    expect(store.size).toBe(0);
    vi.useRealTimers();
  });
  it('goes when the bill opens or they sign out, and nothing odd is used', () => {
    joinLater(token);
    forgetLinks();
    expect(laterToken()).toBeNull();
    store.set('zeno-join-later', JSON.stringify({ token: '../evil', until: Date.now() + 1000 }));
    expect(laterToken()).toBeNull();
    store.set('zeno-join-later', '{oops');
    expect(laterToken()).toBeNull();
  });
});
