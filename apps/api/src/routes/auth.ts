import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { hmacHex, safeEqual, secretOr } from '../lib/crypto';
import { esc, sendEmail } from '../lib/email';
import { ApiError, badRequest, parseJson, tooMany } from '../lib/http';
import { burst, clientIp } from '../lib/limits';
import { serviceClient } from '../lib/supabase';

/**
 * Sign-in codes sent by Zeno (as Zyra does), not by Supabase.
 *
 * Supabase only ever sends its own templates: a "Confirm signup" email to an
 * address that isn't confirmed yet, and a magic-link email otherwise. Here the
 * API makes the 6-digit code, emails it through Resend, checks it, and then
 * asks Supabase for a one-time sign-in token (no email sent) that the app
 * swaps for a session. The authenticator step still follows as before.
 *
 * - Turnstile is checked here, before any email goes out.
 * - Only HMACs are stored. Codes last 10 minutes, allow 5 tries and work once.
 * - Codes go only to accounts whose email is confirmed (and not banned). New
 *   accounts confirm with the link in the Confirm signup email first, so a
 *   code can never confirm an address someone else signed up with.
 * - Answers are the same whether or not an address has such an account, and
 *   the email is sent after the response, so timing doesn't tell either.
 */

const CODE_TTL_SECONDS = 600;
const RESEND_GAP_SECONDS = 30;

const Email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const SendBody = z.object({ email: Email, captchaToken: z.string().max(4096).optional() });
const VerifyBody = z.object({ email: Email, code: z.string().regex(/^\d{6}$/) });

/** Key for code and address HMACs: CODE_HMAC_SECRET, else IP_HASH_SECRET, else derived. */
async function codeSecret(env: Env): Promise<string> {
  const own = env.CODE_HMAC_SECRET?.trim();
  if (own) return own;
  if (env.IP_HASH_SECRET?.trim()) return hmacHex(env.IP_HASH_SECRET.trim(), 'zeno:sign-in-codes:v1');
  return secretOr(undefined, env, 'sign-in-codes');
}

export const emailHash = async (secret: string, email: string) => hmacHex(secret, `email:${email}`);
export const codeHash = async (secret: string, email: string, code: string) =>
  hmacHex(secret, `code:${email}:${code}`);

/** Six digits, uniformly (rejection sampling, so no digit is more likely). */
export function sixDigits(): string {
  const limit = 4_294_000_000; // largest multiple of 1,000,000 below 2^32
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0]! < limit) return String(buf[0]! % 1_000_000).padStart(6, '0');
  }
}

async function turnstileOk(c: Context<AppEnv>, token: string | undefined): Promise<boolean> {
  const secret = c.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return c.env.ENVIRONMENT !== 'production';
  if (!token) return false;
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  const ip = clientIp(c);
  if (ip) form.append('remoteip', ip);
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form,
    });
    if (!r.ok) return false;
    const out = (await r.json()) as { success?: boolean; hostname?: string };
    if (out.success !== true) return false;
    if (c.env.ENVIRONMENT !== 'production') return true;
    const hosts = [c.env.APP_ORIGIN, c.env.ADMIN_ORIGIN].map((o) => {
      try {
        return new URL(o).hostname;
      } catch {
        return '';
      }
    });
    return !!out.hostname && hosts.includes(out.hostname);
  } catch {
    return false;
  }
}

/** Same look as the other Zeno emails (supabase/templates/sign-in-code.html). */
export function codeEmail(code: string) {
  const c = esc(code);
  const html = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Your Zeno sign-in code</title></head>
  <body style="margin:0;padding:24px;background:#F6F1E7;font-family:Helvetica,Arial,sans-serif;color:#1F1D1A">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" style="max-width:480px;background:#FFFDF8;border-radius:24px;padding:32px" cellpadding="0" cellspacing="0">
            <tr><td style="font-family:Georgia,serif;font-size:28px">zeno</td></tr>
            <tr><td style="padding-top:20px;font-size:16px;line-height:1.5">Your Zeno sign-in code is:</td></tr>
            <tr><td style="padding:16px 0;font-family:'Courier New',monospace;font-size:34px;font-weight:bold;letter-spacing:8px">${c}</td></tr>
            <tr><td style="font-size:14px;line-height:1.5;color:#5A544A">It works once and expires in 10 minutes. If you didn't try to sign in, you can ignore this email. Zeno will never ask you for this code.</td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
  const text = `Your Zeno sign-in code is ${code}.\n\nIt works once and expires in 10 minutes. If you didn't try to sign in, you can ignore this email. Zeno will never ask you for this code.`;
  return { subject: `${code} is your Zeno sign-in code`, html, text };
}

/** Runs after the response when the runtime allows it, so timing never shows whether an email went out. */
function later(c: Context<AppEnv>, work: Promise<unknown>) {
  try {
    c.executionCtx.waitUntil(work);
  } catch {
    void work;
  }
}

export function authRoutes() {
  const r = new Hono<AppEnv>();

  r.post('/code', burst('SENSITIVE_BURST'), async (c) => {
    const { email, captchaToken } = await parseJson(c, SendBody);
    if (!(await turnstileOk(c, captchaToken))) throw badRequest('captcha_failed');

    const svc = serviceClient(c.env);
    const secret = await codeSecret(c.env);
    const { data: userId, error: lookupErr } = await svc.rpc('find_confirmed_user_id_by_email', {
      p_email: email,
    });
    if (lookupErr) {
      console.error('sign_in_lookup_failed', lookupErr.code);
      throw new ApiError(503, 'unavailable');
    }
    const code = sixDigits();
    const { data: issued, error } = await svc.rpc('issue_sign_in_code', {
      p_email_hash: await emailHash(secret, email),
      p_user_id: (userId as string | null) ?? null,
      p_code_hash: await codeHash(secret, email, code),
      p_ip_hash: c.get('ipHash'),
    });
    if (error) {
      console.error('sign_in_issue_failed', error.code);
      throw new ApiError(503, 'unavailable');
    }
    const out = issued as { status: string; retry_after?: number };
    if (out.status === 'wait')
      throw tooMany('code_wait', { retryAfter: out.retry_after ?? RESEND_GAP_SECONDS });
    if (out.status === 'hourly') throw tooMany('too_many_codes');
    if (out.status !== 'ok') throw tooMany('slow_down');

    if (userId) {
      const mail = codeEmail(code);
      later(
        c,
        sendEmail(c.env, { to: email, ...mail }).then((ok) => {
          if (!ok) console.error('sign_in_email_failed');
        }),
      );
    }
    return c.json({ ok: true, expiresIn: CODE_TTL_SECONDS, resendIn: RESEND_GAP_SECONDS });
  });

  r.post('/code/verify', burst('SENSITIVE_BURST'), async (c) => {
    const { email, code } = await parseJson(c, VerifyBody);
    const svc = serviceClient(c.env);
    const secret = await codeSecret(c.env);

    const { data: rows, error } = await svc.rpc('claim_sign_in_attempt', {
      p_email_hash: await emailHash(secret, email),
    });
    if (error) {
      console.error('sign_in_claim_failed', error.code);
      throw new ApiError(503, 'unavailable');
    }
    const row = (
      rows as
        | {
            id: string;
            code_hash: string | null;
            user_id: string | null;
            attempts: number;
            locked: boolean;
          }[]
        | null
    )?.[0];
    if (!row) throw badRequest('invalid_code');
    if (row.locked) throw tooMany('too_many_attempts');

    const matches = !!row.code_hash && safeEqual(await codeHash(secret, email, code), row.code_hash);
    if (!matches || !row.user_id) {
      throw new ApiError(400, 'invalid_code', undefined, { attemptsLeft: Math.max(0, 5 - row.attempts) });
    }
    const { data: consumedBy } = await svc.rpc('consume_sign_in_code', { p_id: row.id });
    if (!consumedBy || consumedBy !== row.user_id) throw badRequest('invalid_code');

    const { data: found, error: userErr } = await svc.auth.admin.getUserById(row.user_id);
    const user = found?.user;
    if (userErr || !user?.email || user.email.toLowerCase() !== email) throw badRequest('invalid_code');

    // Confirmed accounts only: a code never confirms an address.
    if (!user.email_confirmed_at) throw badRequest('invalid_code');
    if (user.banned_until && new Date(user.banned_until).getTime() > Date.now())
      throw badRequest('invalid_code');
    // A one-time token for this user. Supabase sends no email for generateLink.
    const { data: link, error: linkErr } = await svc.auth.admin.generateLink({
      type: 'magiclink',
      email: user.email,
    });
    const tokenHash = link?.properties?.hashed_token;
    if (linkErr || !tokenHash) {
      console.error('sign_in_link_failed', linkErr?.code ?? linkErr?.status);
      throw new ApiError(503, 'unavailable');
    }
    const type = link.properties.verification_type === 'signup' ? 'signup' : 'magiclink';
    return c.json({ tokenHash, type });
  });

  return r;
}
