const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(input: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(input)));
}

export async function hmacHex(secret: string, input: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(input)));
}

/** URL-safe random token with `bytes` of entropy. */
export function randomToken(bytes = 32): string {
  const arr = crypto.getRandomValues(new Uint8Array(bytes));
  let s = '';
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Human-friendly promo code, e.g. ZENO-7KQ2-M9XD (no ambiguous characters). */
export function promoCode(prefix = 'ZENO'): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const pick = crypto.getRandomValues(new Uint8Array(8));
  const chars = [...pick].map((b) => alphabet[b % alphabet.length]).join('');
  return `${prefix}-${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * A Worker secret, or, when it isn't set, a key derived from the Supabase
 * service-role key for that one purpose. The derived key can't be turned back
 * into the service-role key, and is never predictable like a fixed fallback.
 */
export async function secretOr(
  own: string | undefined,
  env: { SUPABASE_SERVICE_ROLE_KEY: string },
  purpose: string,
): Promise<string> {
  const v = own?.trim();
  if (v) return v;
  const base = (env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!base) throw new Error('no_secret');
  return hmacHex(base, `zeno:${purpose}:v1`);
}
