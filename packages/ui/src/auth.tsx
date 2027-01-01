import type { SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTurnstile } from './turnstile';

/**
 * Zeno sign-in, shared by the app and the admin portal.
 *
 * Sign-in codes come only from the Zeno API (`apiUrl`), which emails its own
 * code through Resend and checks Turnstile, as Zyra does. Supabase is never
 * asked to send one (it would send its magic-link or confirm email instead).
 * Passwords, sign-up and resets stay on Supabase Auth, which checks Turnstile
 * for those.
 *
 * - Sign in: a 6-digit email code by default; the password is the fallback
 *   when a code doesn't arrive.
 * - Create account: email + password, confirmed with the link we email.
 *   Codes only sign in accounts whose email is confirmed.
 * - Forgot password: a 6-digit code, then a new password.
 *
 * Messages never reveal whether an email address has an account.
 */

export type AuthStep =
  'signin' | 'code' | 'authenticator' | 'password' | 'signup' | 'signup-code' | 'forgot' | 'reset';

export const MIN_PASSWORD = 12;

export interface AuthFlowProps {
  supabase: SupabaseClient;
  turnstileSiteKey: string;
  initial?: 'signin' | 'signup';
  /** Show "Create an account" (the app, and staff accepting an invite). */
  allowSignUp?: boolean;
  /** Called once Supabase has a session. The caller checks the authenticator step. */
  onSignedIn: () => void | Promise<void>;
  /** Shown above the sign-in form instead of the default heading (card variant). */
  intro?: ReactNode;
  /** The first step's own words (screen variant). */
  opening?: { title: string; sub?: ReactNode; note?: ReactNode };
  termsNote?: ReactNode;
  /**
   * 'card' (admin): steps stack inside the caller's card.
   * 'screen' (app): full-screen steps, with the title on top and a sheet under it.
   */
  variant?: 'card' | 'screen';
  /** Peeks over the first step's sheet (screen variant). */
  art?: ReactNode;
  /** Back from the first step (screen variant), e.g. to the welcome screen. */
  onExit?: () => void;
  /**
   * Where the "confirm your email" link lands after Supabase confirms the
   * address (must be in Supabase Auth's redirect URLs). New accounts confirm
   * by link, then sign in.
   */
  emailRedirectTo?: string;
  /** The Zeno API, which sends and checks sign-in codes (Supabase never sends them). */
  apiUrl: string;
  /**
   * Which code comes first after the email:
   * - 'always' (admin portal): the authenticator app;
   * - 'remembered' (app, default): an email code, unless this device has seen
   *   the account sign in with an authenticator set up.
   * Either way the other one is a tap away.
   */
  authenticatorFirst?: 'always' | 'remembered';
}

/** POST to the Zeno API's sign-in code routes. */
async function postCode(
  apiUrl: string,
  path: string,
  body: unknown,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${apiUrl.replace(/\/+$/, '')}/v1/auth/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'omit',
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

// ---- "This account uses an authenticator", remembered on this device only.
// Never asked of the server: that would tell anyone which emails have accounts.
const TOTP_MEMO = 'zeno:auth:authenticator';

async function emailKey(email: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`zeno:${email.trim().toLowerCase()}`),
  );
  return [...new Uint8Array(digest)]
    .slice(0, 12)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
function readMemo(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(TOTP_MEMO) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 20) : [];
  } catch {
    return [];
  }
}
/** Remember (or forget) that this email signs in with an authenticator on this device. */
export async function rememberAuthenticator(email: string | null | undefined, on: boolean): Promise<void> {
  if (!email) return;
  try {
    const key = await emailKey(email);
    const rest = readMemo().filter((k) => k !== key);
    localStorage.setItem(TOTP_MEMO, JSON.stringify(on ? [key, ...rest].slice(0, 20) : rest));
  } catch {
    // Private mode or storage off: the email code simply comes first.
  }
}
async function remembersAuthenticator(email: string): Promise<boolean> {
  try {
    return readMemo().includes(await emailKey(email));
  } catch {
    return false;
  }
}

const BACK: Partial<Record<AuthStep, AuthStep>> = {
  code: 'signin',
  authenticator: 'signin',
  password: 'signin',
  'signup-code': 'signup',
  forgot: 'password',
  reset: 'forgot',
};

/**
 * Layout for one sign-in step. In the screen variant the title is at the top,
 * and the fields and actions are on the sheet below it; in the card variant
 * everything stacks.
 */
export function AuthScreen({
  variant = 'screen',
  title,
  sub,
  onBack,
  art,
  onSubmit,
  children,
  actions,
  noValidate,
  check,
}: {
  variant?: 'card' | 'screen';
  title?: ReactNode;
  sub?: ReactNode;
  onBack?: () => void;
  /** Peeks over the top of the sheet. */
  art?: ReactNode;
  onSubmit?: (e: FormEvent) => void;
  children: ReactNode;
  actions?: ReactNode;
  noValidate?: boolean;
  /** Turnstile (shown only when Cloudflare needs an interaction), under the fields. */
  check?: ReactNode;
}) {
  if (variant === 'card') {
    return (
      <form className="z-stack" onSubmit={onSubmit} noValidate={noValidate}>
        {title && (
          <div className="z-auth-heading">
            <h2 className="z-display z-auth-title">{title}</h2>
            {sub && <p className="z-muted z-auth-lede">{sub}</p>}
          </div>
        )}
        {children}
        {check}
        {actions}
      </form>
    );
  }
  return (
    <form className="z-auth-screen" onSubmit={onSubmit} noValidate={noValidate}>
      <header className="z-auth-top">
        {onBack && (
          <button type="button" className="z-icon-btn" aria-label="Back" onClick={onBack}>
            <svg
              width="21"
              height="21"
              viewBox="0 0 24 24"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M15 5l-7 7 7 7" />
            </svg>
          </button>
        )}
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </header>
      {art && <div className="z-auth-art">{art}</div>}
      <div className="z-auth-sheet">
        {children}
        {check}
        {actions && <div className="z-auth-actions">{actions}</div>}
      </div>
    </form>
  );
}

function maskEmail(email: string): string {
  const [user = '', domain = ''] = email.split('@');
  return `${user.slice(0, 1)}•••••@${domain}`;
}

/**
 * Six boxes, one real input: paste, SMS/email autofill and screen readers all
 * see a single field; the boxes only draw what has been typed.
 */
export function CodeBoxes({
  id,
  value,
  onChange,
  label,
  autoFocus = true,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  label: string;
  autoFocus?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <div className="z-code-field">
      <label className="z-code-label" htmlFor={id}>
        {label}
      </label>
      <div className="z-code-boxes">
        <input
          id={id}
          className="z-code-input"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={6}
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          autoFocus={autoFocus}
          spellCheck={false}
        />
        {Array.from({ length: 6 }, (_, i) => {
          const active = focused && i === Math.min(value.length, 5);
          return (
            <span key={i} className={`z-code-box${active ? ' is-active' : ''}`} aria-hidden="true">
              {value[i] ?? ''}
              {active && value.length < 6 && <span className="z-code-caret" />}
            </span>
          );
        })}
      </div>
    </div>
  );
}

const CodeField = CodeBoxes;

function PasswordField({
  id,
  value,
  onChange,
  label,
  autoComplete,
  hint,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  label: string;
  autoComplete: 'current-password' | 'new-password';
  hint?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <label className="z-field" htmlFor={id}>
      {label}
      <span className="z-password">
        <input
          id={id}
          className="z-input"
          type={show ? 'text' : 'password'}
          autoComplete={autoComplete}
          maxLength={128}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          className="z-link z-password-toggle"
          onClick={() => setShow((s) => !s)}
          aria-pressed={show}
        >
          {show ? 'Hide' : 'Show'}
        </button>
      </span>
      {hint && <span className="z-help">{hint}</span>}
    </label>
  );
}

function errorText(
  err: { status?: number; code?: string; message?: string } | null | undefined,
  fallback: string,
): string {
  if (!err) return fallback;
  if (
    err.status === 429 ||
    err.code === 'over_email_send_rate_limit' ||
    err.code === 'over_request_rate_limit'
  ) {
    return 'Too many tries. Please wait a minute and try again.';
  }
  if (/captcha/i.test(err.message ?? '') || err.code === 'captcha_failed')
    return 'Please complete the check and try again.';
  if (err.code === 'weak_password')
    return `Choose a stronger password: at least ${MIN_PASSWORD} characters, not a common one.`;
  return fallback;
}

/** Sign-in by code for an address with no account fails quietly, so we answer the same way. */
function isNoAccount(err: { code?: string; message?: string }): boolean {
  return (
    err.code === 'otp_disabled' ||
    err.code === 'signup_disabled' ||
    err.code === 'user_not_found' ||
    /signups? not allowed/i.test(err.message ?? '')
  );
}

export function AuthFlow({
  supabase,
  turnstileSiteKey,
  initial = 'signin',
  allowSignUp = false,
  onSignedIn,
  intro,
  opening,
  termsNote,
  variant = 'card',
  art,
  onExit,
  emailRedirectTo,
  apiUrl,
  authenticatorFirst = 'remembered',
}: AuthFlowProps) {
  const [step, setStep] = useState<AuthStep>(initial);
  const [totpFirst, setTotpFirst] = useState(authenticatorFirst === 'always');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const { element, getToken } = useTurnstile(turnstileSiteKey, true);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(t);
  }, [cooldown]);

  const cleanEmail = email.trim().toLowerCase();
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail);

  useEffect(() => {
    if (authenticatorFirst === 'always') return;
    let alive = true;
    if (!emailOk) {
      setTotpFirst(false);
      return;
    }
    void remembersAuthenticator(cleanEmail).then((on) => alive && setTotpFirst(on));
    return () => {
      alive = false;
    };
  }, [authenticatorFirst, cleanEmail, emailOk]);

  /** Signed in: note whether this account has an authenticator (for next time on this device), then hand over. */
  async function signedIn() {
    try {
      const { data } = await supabase.auth.mfa.listFactors();
      await rememberAuthenticator(cleanEmail, !!data?.totp?.some((f) => f.status === 'verified'));
    } catch {
      // Only a convenience.
    }
    await onSignedIn();
  }

  function go(next: AuthStep) {
    setError(null);
    setNote(null);
    setCode('');
    if (next !== 'password') setPassword('');
    setConfirm('');
    setStep(next);
  }

  async function captcha(): Promise<string | undefined> {
    try {
      return (await getToken()) || undefined;
    } catch {
      throw Object.assign(new Error('captcha'), { code: 'captcha_failed' });
    }
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(
        errorText(e as { code?: string; message?: string }, 'Something went wrong. Please try again.'),
      );
    } finally {
      setBusy(false);
    }
  }

  // ---- Sign in with a code (default). Always from the Zeno API, never Supabase.
  const codesUnavailable = 'Sign-in codes aren’t available right now. Please sign in with your password.';

  const sendCode = (e?: FormEvent) => {
    e?.preventDefault();
    if (!emailOk) return setError('Please enter a valid email address.');
    return run(async () => {
      const { status, data } = await postCode(apiUrl, 'code', {
        email: cleanEmail,
        captchaToken: await captcha(),
      });
      if (status === 429 && data.error === 'code_wait') {
        // A code went out moments ago: it's still the one to use.
        setCooldown(Number(data.retryAfter) || 30);
        if (step === 'code') setNote('Your newest code still works. You can ask for another in a moment.');
      } else if (status === 429 && data.error === 'too_many_codes') {
        setError('That’s a lot of codes. Wait an hour, or sign in with your password.');
        return;
      } else if (status === 400 && data.error === 'captcha_failed') {
        throw Object.assign(new Error('captcha'), { code: 'captcha_failed' });
      } else if (status === 503) {
        setError(codesUnavailable);
        return;
      } else if (status !== 200) {
        throw Object.assign(new Error('send_failed'), { status, code: String(data.error ?? '') });
      } else {
        setCooldown(Number(data.resendIn) || 30);
        if (step === 'code') setNote('A new code is on its way. Earlier codes no longer work.');
      }
      setCode('');
      setStep('code');
    });
  };

  const verifyCode = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
      const { status, data } = await postCode(apiUrl, 'code/verify', { email: cleanEmail, code });
      if (status === 429 && data.error === 'too_many_attempts') {
        setError('Too many tries for this code. Send a new code, or sign in with your password.');
        return;
      }
      if (status === 503) {
        setError(codesUnavailable);
        return;
      }
      if (status !== 200 || typeof data.tokenHash !== 'string') {
        if (status === 400 || status === 429) {
          setError('That code didn’t work. Use the newest email, or sign in with your password.');
          return;
        }
        throw Object.assign(new Error('verify_failed'), { status });
      }
      // A one-time token from the API (Supabase sends no email for it) becomes the session.
      const { error: err } = await supabase.auth.verifyOtp({
        token_hash: data.tokenHash,
        type: data.type === 'signup' ? 'signup' : 'magiclink',
      });
      if (err) {
        setError('That code didn’t work. Send a new code, or sign in with your password.');
        return;
      }
      await signedIn();
    });
  };

  // ---- Sign in with the authenticator app's code (no email code)
  const goAuthenticator = (e?: FormEvent) => {
    e?.preventDefault();
    if (!emailOk) return setError('Please enter a valid email address.');
    go('authenticator');
  };

  const signInAuthenticator = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
      const { status, data } = await postCode(apiUrl, 'authenticator', {
        email: cleanEmail,
        code,
        captchaToken: await captcha(),
      });
      if (status === 429) {
        setError(
          data.error === 'too_many_attempts'
            ? 'Too many tries. Wait 15 minutes, or email yourself a code instead.'
            : 'Too many tries. Please wait a minute and try again.',
        );
        return;
      }
      if (status === 400 && data.error === 'captcha_failed') {
        throw Object.assign(new Error('captcha'), { code: 'captcha_failed' });
      }
      if (status === 503) {
        setError('Authenticator sign-in isn’t available right now. Email yourself a code instead.');
        return;
      }
      if (status !== 200 || typeof data.accessToken !== 'string' || typeof data.refreshToken !== 'string') {
        if (status === 400) {
          setCode('');
          setError(
            'That code didn’t work. Use the newest code in your authenticator app (your phone’s clock must be set automatically), or email yourself a code.',
          );
          return;
        }
        throw Object.assign(new Error('totp_failed'), { status });
      }
      const { error: err } = await supabase.auth.setSession({
        access_token: data.accessToken,
        refresh_token: data.refreshToken,
      });
      if (err) throw err;
      await signedIn();
    });
  };

  // ---- Password (fallback)
  const signInPassword = (e: FormEvent) => {
    e.preventDefault();
    if (!emailOk || !password) return setError('Enter your email and password.');
    return run(async () => {
      const { error: err } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
        options: { captchaToken: await captcha() },
      });
      if (err) {
        if (err.code === 'email_not_confirmed') {
          await supabase.auth.resend({
            type: 'signup',
            email: cleanEmail,
            options: { captchaToken: await captcha(), emailRedirectTo },
          });
          setPassword('');
          setStep('signup-code');
          setCooldown(60);
          setNote('Your email isn’t confirmed yet. We’ve sent a new link.');
          return;
        }
        setError(
          err.status === 400
            ? 'That email and password don’t match.'
            : errorText(err, 'We couldn’t sign you in. Please try again.'),
        );
        return;
      }
      await signedIn();
    });
  };

  // ---- Create an account
  const signUp = (e: FormEvent) => {
    e.preventDefault();
    if (!emailOk) return setError('Please enter a valid email address.');
    if (password.length < MIN_PASSWORD)
      return setError(`Use at least ${MIN_PASSWORD} characters for your password.`);
    if (password !== confirm) return setError('The two passwords don’t match.');
    return run(async () => {
      const { data, error: err } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: { captchaToken: await captcha(), emailRedirectTo },
      });
      if (err) throw err;
      setPassword('');
      setConfirm('');
      if (data.session) {
        await signedIn();
        return;
      }
      setCode('');
      setStep('signup-code');
      setCooldown(60);
    });
  };

  const resendSignup = () =>
    run(async () => {
      const { error: err } = await supabase.auth.resend({
        type: 'signup',
        email: cleanEmail,
        options: { captchaToken: await captcha(), emailRedirectTo },
      });
      if (err) throw err;
      setCooldown(60);
      setNote('A new link is on its way.');
    });

  // ---- Forgot password
  const sendReset = (e: FormEvent) => {
    e.preventDefault();
    if (!emailOk) return setError('Please enter a valid email address.');
    return run(async () => {
      const { error: err } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        captchaToken: await captcha(),
      });
      if (err && !isNoAccount(err)) throw err;
      setCode('');
      setPassword('');
      setConfirm('');
      setStep('reset');
      setCooldown(60);
    });
  };

  const resetPassword = (e: FormEvent) => {
    e.preventDefault();
    if (password.length < MIN_PASSWORD)
      return setError(`Use at least ${MIN_PASSWORD} characters for your password.`);
    if (password !== confirm) return setError('The two passwords don’t match.');
    return run(async () => {
      const { error: err } = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: code,
        type: 'recovery',
      });
      if (err) {
        setError('That code didn’t work. Use the newest email, or send a new code.');
        return;
      }
      const { error: upd } = await supabase.auth.updateUser({ password });
      if (upd) throw upd;
      setPassword('');
      setConfirm('');
      await signedIn();
    });
  };

  const emailField = (
    <label className="z-field" htmlFor="auth-email">
      Email
      <input
        id="auth-email"
        className="z-input"
        type="email"
        inputMode="email"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={254}
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
      />
    </label>
  );

  const resendLine = (onResend: () => void, extra?: ReactNode, what = 'code') => (
    <p className={`z-muted z-small${screen ? '' : ' z-center'}`}>
      Didn’t get it?{' '}
      {cooldown > 0 ? (
        <span className="z-strong">
          Resend in {Math.floor(cooldown / 60)}:{String(cooldown % 60).padStart(2, '0')}
        </span>
      ) : (
        <button type="button" className="z-link" onClick={onResend} disabled={busy}>
          Send a new {what}
        </button>
      )}
      {extra}
    </p>
  );

  const messages = (
    <>
      {error && (
        <p className="z-note z-note--warn" role="alert">
          {error}
        </p>
      )}
      {note && !error && (
        <p className="z-note z-note--good" role="status">
          {note}
        </p>
      )}
    </>
  );

  const screen = variant === 'screen';
  const back = BACK[step];
  const frame = {
    variant,
    art: step === 'signin' ? art : undefined,
    onBack: back ? () => go(back) : onExit,
    // The security check sits under the fields, just above the buttons.
    check: element,
  };
  /** The app's shorter words, or the admin portal's. */
  const words = (app: [string, ReactNode?], card: [string, ReactNode?]) => {
    const [title, sub] = screen ? app : card;
    return { title, sub };
  };
  const primary = (label: string, busyLabel: string, disabled: boolean) => (
    <button
      className="z-btn z-btn--block"
      disabled={busy || disabled}
      aria-busy={busy}
    >
      {busy ? busyLabel : label}
    </button>
  );
  /** A second choice beside the main action: secondary on the left, primary on the right. */
  const pair = (left: ReactNode, right: ReactNode) => (
    <div className="btn-pair">
      {left}
      {right}
    </div>
  );
  const secondary = (label: string, onClick: () => void) => (
    <button
      type="button"
      className={`z-btn z-btn--block ${screen ? 'z-btn--ghost' : 'z-btn--quiet'}`}
      onClick={onClick}
    >
      {label}
    </button>
  );

  /** Other ways in, side by side under the code. */
  const others = (list: { label: string; go: () => void; off?: boolean }[]) => (
    <div className="z-auth-others">
      {list.map((o) => (
        <button key={o.label} type="button" onClick={o.go} disabled={busy || o.off}>
          {o.label}
        </button>
      ))}
    </div>
  );
  const again =
    cooldown > 0
      ? `New code in ${Math.floor(cooldown / 60)}:${String(cooldown % 60).padStart(2, '0')}`
      : 'Send a new code';

  return (
    <div className={`z-auth${screen ? ' z-auth--screen' : ''}`}>
      {step === 'signin' && (
        <AuthScreen
          {...frame}
          {...(screen
            ? (opening ?? {
                title: 'What’s your email?',
                sub: totpFirst
                  ? 'Next, type the code from your authenticator app.'
                  : 'We’ll send a 6-digit code to sign you in.',
              })
            : intro
              ? {}
              : {
                  title: 'Sign in',
                  sub: totpFirst
                    ? 'Next, enter the code from your authenticator app.'
                    : 'We’ll email you a 6-digit code. No password needed.',
                })}
          onSubmit={totpFirst ? goAuthenticator : sendCode}
          noValidate
          actions={
            screen
              ? primary(totpFirst ? 'Continue' : 'Send the code', 'Sending…', !email)
              : totpFirst
                ? pair(
                    secondary('Email me a code', () => void sendCode()),
                    primary('Next', 'Sending…', !email),
                  )
                : pair(
                    secondary('Use password', () => go('password')),
                    primary('Email me a code', 'Sending…', !email),
                  )
          }
        >
          {!screen && intro}
          {screen && opening?.note}
          {emailField}
          {messages}
          {screen ? (
            others([
              { label: 'Use a password', go: () => go('password') },
              totpFirst
                ? { label: 'Email me a code', go: () => void sendCode() }
                : { label: 'Use an authenticator', go: () => goAuthenticator() },
            ])
          ) : (
            <p className="z-muted z-small z-center">
              {totpFirst ? (
                <button type="button" className="z-link" onClick={() => go('password')}>
                  Use your password
                </button>
              ) : (
                <button type="button" className="z-link" onClick={() => goAuthenticator()}>
                  Use your authenticator app
                </button>
              )}
            </p>
          )}
          {allowSignUp && (
            <p className={`z-muted z-small${screen ? ' z-auth-new' : ' z-center'}`}>
              {screen ? 'New here?' : 'New to Zeno?'}{' '}
              <button type="button" className="z-link" onClick={() => go('signup')}>
                Create an account
              </button>
            </p>
          )}
        </AuthScreen>
      )}

      {step === 'authenticator' && (
        <AuthScreen
          {...frame}
          {...words(
            ['Open your authenticator', 'Type the 6-digit code it shows for Zeno.'],
            [
              'Open your authenticator',
              <>
                Enter the 6-digit code your authenticator app shows for Zeno, signing in as{' '}
                <strong>{maskEmail(cleanEmail)}</strong>.
              </>,
            ],
          )}
          onSubmit={signInAuthenticator}
          actions={primary(screen ? 'Continue' : 'Sign in', 'Checking…', code.length !== 6)}
        >
          <div>
            <CodeField id="auth-totp" label="Authenticator code" value={code} onChange={setCode} />
            {!screen && (
              <p className="z-muted z-small z-center">
                No phone to hand?{' '}
                <button type="button" className="z-link" onClick={() => void sendCode()} disabled={busy}>
                  Email me a code instead
                </button>
                {' · '}
                <button type="button" className="z-link" onClick={() => go('password')}>
                  Use your password
                </button>
              </p>
            )}
          </div>
          {screen &&
            others([
              { label: 'Email me a code', go: () => void sendCode() },
              { label: 'Use a password', go: () => go('password') },
            ])}
          {messages}
        </AuthScreen>
      )}

      {step === 'code' && (
        <AuthScreen
          {...frame}
          {...words(
            [
              'Check your email',
              <>If {maskEmail(cleanEmail)} has an account, a code is on its way. It works for 10 minutes.</>,
            ],
            [
              'Check your email',
              <>
                If <strong>{maskEmail(cleanEmail)}</strong> has a Zeno account, a 6-digit code is on its way. It
                works once and expires in 10 minutes. Just created your account? Confirm your email with the
                link we sent first, then ask for a code.
              </>,
            ],
          )}
          onSubmit={verifyCode}
          actions={primary(screen ? 'Continue' : 'Verify and continue', 'Checking…', code.length !== 6)}
        >
          <div>
            <CodeField
              id="auth-code"
              label={screen ? '6-digit code' : 'Sign-in code'}
              value={code}
              onChange={setCode}
            />
            {!screen &&
              resendLine(
                () => sendCode(),
                <>
                  {' · '}
                  <button type="button" className="z-link" onClick={() => go('password')}>
                    Use your password
                  </button>
                </>,
              )}
          </div>
          {screen &&
            others([
              { label: again, go: () => void sendCode(), off: cooldown > 0 },
              { label: 'Use a password', go: () => go('password') },
            ])}
          {messages}
          {screen && (
            <p className="z-muted z-small">
              Just created your account? Confirm your email with the link we sent first, then ask for a code.
            </p>
          )}
        </AuthScreen>
      )}

      {step === 'password' && (
        <AuthScreen
          {...frame}
          {...words(
            ['Use your password'],
            ['Sign in with your password', 'Use this when an email code doesn’t arrive.'],
          )}
          onSubmit={signInPassword}
          noValidate
          actions={pair(
            secondary(screen ? 'Email me a code instead' : 'Email a code', () => go('signin')),
            primary('Sign in', 'Signing in…', !email || !password),
          )}
        >
          {emailField}
          <PasswordField
            id="auth-password"
            label="Password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
          />
          {messages}
          <p className={`z-muted z-small${screen ? '' : ' z-center'}`}>
            <button type="button" className="z-link" onClick={() => go('forgot')}>
              {screen ? 'I forgot my password' : 'Forgot your password?'}
            </button>
          </p>
        </AuthScreen>
      )}

      {step === 'signup' && (
        <AuthScreen
          {...frame}
          {...words(
            ['Create your account', 'You’ll sign in with an email code. The password is your backup.'],
            [
              'Create your account',
              'You’ll sign in with an email code. Your password is the backup if a code doesn’t arrive.',
            ],
          )}
          onSubmit={signUp}
          noValidate
          actions={
            <>
              {primary('Create account', 'Creating…', !email || !password || !confirm)}
              {termsNote}
            </>
          }
        >
          {emailField}
          <PasswordField
            id="auth-new-password"
            label="Password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            hint={`At least ${MIN_PASSWORD} characters. A short phrase is easiest to remember.`}
          />
          <PasswordField
            id="auth-confirm"
            label="Password again"
            value={confirm}
            onChange={setConfirm}
            autoComplete="new-password"
          />
          {messages}
          <p className={`z-muted z-small${screen ? '' : ' z-center'}`}>
            Already have an account?{' '}
            <button type="button" className="z-link" onClick={() => go('signin')}>
              Sign in
            </button>
          </p>
        </AuthScreen>
      )}

      {step === 'signup-code' && (
        <AuthScreen
          {...frame}
          title="Confirm your email"
          sub={
            <>
              We sent a link to <strong>{maskEmail(cleanEmail)}</strong>. Open the email and tap{' '}
              <strong>Confirm my email</strong>, then come back here and sign in with your email and password.
            </>
          }
          onSubmit={(e) => {
            e.preventDefault();
            go('password');
          }}
          actions={
            <>
              {pair(
                secondary('Change email', () => go('signup')),
                primary('Sign in', 'Opening…', false),
              )}
            </>
          }
        >
          <p className="z-muted z-small">
            No email after a minute? Check spam or promotions. If this address already has an account, just
            sign in.
          </p>
          {resendLine(resendSignup, undefined, 'link')}
          {messages}
        </AuthScreen>
      )}

      {step === 'forgot' && (
        <AuthScreen
          {...frame}
          {...words(
            ['Get a new password', 'We’ll email you a 6-digit code first.'],
            ['Reset your password', 'We’ll email you a 6-digit code to choose a new password.'],
          )}
          onSubmit={sendReset}
          noValidate
          actions={
            <>
              {screen
                ? primary('Email me a code', 'Sending…', !email)
                : pair(
                    secondary('Back', () => go('password')),
                    primary('Email me a code', 'Sending…', !email),
                  )}
            </>
          }
        >
          {emailField}
          {messages}
        </AuthScreen>
      )}

      {step === 'reset' && (
        <AuthScreen
          {...frame}
          title="Choose a new password"
          sub={<>If {maskEmail(cleanEmail)} has a Zeno account, a code is on its way.</>}
          onSubmit={resetPassword}
          noValidate
          actions={primary('Save and sign in', 'Saving…', code.length !== 6 || !password || !confirm)}
        >
          <div>
            <CodeField id="auth-reset-code" label="Code from the email" value={code} onChange={setCode} />
            {resendLine(() => sendReset({ preventDefault() {} } as FormEvent))}
          </div>
          <PasswordField
            id="auth-reset-password"
            label="New password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            hint={`At least ${MIN_PASSWORD} characters.`}
          />
          <PasswordField
            id="auth-reset-confirm"
            label="New password again"
            value={confirm}
            onChange={setConfirm}
            autoComplete="new-password"
          />
          {messages}
        </AuthScreen>
      )}
    </div>
  );
}
