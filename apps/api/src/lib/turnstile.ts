import type { Env } from '../env';

/** Verify a Cloudflare Turnstile token (used for guest scans and sign-up abuse protection). */
export async function verifyTurnstile(
  env: Env,
  token: string | null | undefined,
  ip: string | null,
): Promise<boolean> {
  if (!token || token.length > 2048) return false;
  const body = new FormData();
  body.append('secret', env.TURNSTILE_SECRET_KEY);
  body.append('response', token);
  if (ip) body.append('remoteip', ip);
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body,
    });
    if (!res.ok) return false;
    const out = (await res.json()) as { success?: boolean };
    return out.success === true;
  } catch {
    return false;
  }
}
