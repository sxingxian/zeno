import type { SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTurnstile } from './turnstile';

/**
 * Zeno sign-in, shared by the app and the admin portal.
 *
 * Sign-in codes come from the Zeno API (`apiUrl`), which emails its own code
 * through Resend and checks Turnstile, as Zyra does. Supabase only sends its
 * own templates (a "Confirm signup" email to unconfirmed addresses), so it no
 * longer sends sign-in codes. Passwords, sign-up and resets stay on Supabase
 * Auth, which checks Turnstile for those.
 *
 * - Sign in: a 6-digit email code by default; the password is the fallback
 *   when a code doesn't arrive.
 * - Create account: email + password, confirmed with the link we email.
 *   Codes only sign in accounts whose email is confirmed.
 * - Forgot password: a 6-digit code, then a new password.
 *
 * Messages never reveal whether an email address has an account.
 */

export type AuthStep = 'signin' | 'code' | 'password' | 'signup' | 'signup-code' | 'forgot' | 'reset';

export const MIN_PASSWORD = 12;

export interface AuthFlowProps {
  supabase: SupabaseClient;
  turnstileSiteKey: string;
  initial?: 'signin' | 'signup';
  /** Show "Create an account" (the app, and staff accepting an invite). */
  allowSignUp?: boolean;
  /** Called once Supabase has a session. The caller checks the authenticator step. */
  onSignedIn: () => void | Promise<void>;
  /** Shown above the sign-in form instead of the default heading. */
  intro?: ReactNode;
  termsNote?: ReactNode;
  /**
   * 'card' (admin): steps stack inside the caller's card.
   * 'screen' (app): full-screen steps as in the PWA mockups: back button and
   * step label on top, an illustration, and the main button pinned to the bottom.
   */
  variant?: 'card' | 'screen';
  /** Illustration shown at the top of each step (screen variant). */
  art?: ReactNode;
  /** Back from the first step (screen variant), e.g. to the welcome screen. */
  onExit?: () => void;
  /** Extra tip under the sign-in code (screen variant). */
  codeTip?: ReactNode;
  /**
   * Where the "confirm your email" link lands after Supabase confirms the
   * address (must be in Supabase Auth's redirect URLs). New accounts confirm
   * by link, then sign in.
   */
  emailRedirectTo?: string;
  /**
   * The Zeno API, which sends and checks sign-in codes. Without it (or while
   * the API isn't set up for codes yet) codes come from Supabase as before.
   */
  apiUrl?: string;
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

const STEP_LABEL: Record<AuthStep, string> = {
  signin: 'Step 1 of 2 · Your email',
  code: 'Step 2 of 2 · Confirm it’s you',
  password: 'Sign in with your password',
  signup: 'Step 1 of 2 · Create your account',
  'signup-code': 'Step 2 of 2 · Check your email',
  forgot: 'Step 1 of 2 · Reset your password',
  reset: 'Step 2 of 2 · Choose a new password',
};

const BACK: Partial<Record<AuthStep, AuthStep>> = {
  code: 'signin',
  password: 'signin',
  'signup-code': 'signup',
  forgot: 'password',
  reset: 'forgot',
};

/**
 * Layout for one sign-in step. In the screen variant the actions sit at the
 * bottom of the screen; in the card variant everything stacks.
 */
export function AuthScreen({
  variant = 'screen',
  label,
  onBack,
  art,
  onSubmit,
  children,
  actions,
  noValidate,
  check,
}: {
  variant?: 'card' | 'screen';
  label?: string;
  onBack?: () => void;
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
        {children}
        {check}
        {actions}
      </form>
    );
  }
  return (
    <form className="z-auth-screen" onSubmit={onSubmit} noValidate={noValidate}>
      <header className="z-auth-head">
        {onBack ? (
          <button type="button" className="z-icon-btn z-auth-back" aria-label="Back" onClick={onBack}>
            <svg
              width="20"
              height="20"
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
        ) : (
          <span className="z-auth-spacer" />
        )}
        {label && <p className="z-auth-label">{label}</p>}
        <span className="z-auth-spacer" />
      </header>
      <div className="z-auth-body">
        {art && <div className="z-auth-art">{art}</div>}
        {children}
        {check}
      </div>
      {actions && <div className="z-auth-actions">{actions}</div>}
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
  termsNote,
  variant = 'card',
  art,
  onExit,
  codeTip,
  emailRedirectTo,
  apiUrl,
}: AuthFlowProps) {
  const [step, setStep] = useState<AuthStep>(initial);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  // Who sends sign-in codes: the Zeno API, or Supabase as a fallback.
  const [codeVia, setCodeVia] = useState<'api' | 'supabase'>(apiUrl ? 'api' : 'supabase');
  const { element, getToken } = useTurnstile(turnstileSiteKey, true);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(t);
  }, [cooldown]);

  const cleanEmail = email.trim().toLowerCase();
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail);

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

  // ---- Sign in with a code (default)
  async function sendViaSupabase() {
    const { error: err } = await supabase.auth.signInWithOtp({
      email: cleanEmail,
      options: { shouldCreateUser: false, captchaToken: await captcha() },
    });
    if (err && !isNoAccount(err)) throw err;
    setCodeVia('supabase');
    setCooldown(60);
  }

  const sendCode = (e?: FormEvent) => {
    e?.preventDefault();
    if (!emailOk) return setError('Please enter a valid email address.');
    return run(async () => {
      if (apiUrl && codeVia === 'api') {
        const { status, data } = await postCode(apiUrl, 'code', {
          email: cleanEmail,
          captchaToken: await captcha(),
        });
        if (status === 503 && data.error === 'server_not_configured') {
          await sendViaSupabase();
        } else if (status === 429 && data.error === 'code_wait') {
          // A code went out moments ago: it's still the one to use.
          setCooldown(Number(data.retryAfter) || 30);
          if (step === 'code') setNote('Your newest code still works. You can ask for another in a moment.');
        } else if (status === 429 && data.error === 'too_many_codes') {
          setError('That’s a lot of codes. Wait an hour, or sign in with your password.');
          return;
        } else if (status === 400 && data.error === 'captcha_failed') {
          throw Object.assign(new Error('captcha'), { code: 'captcha_failed' });
        } else if (status !== 200) {
          throw Object.assign(new Error('send_failed'), { status, code: String(data.error ?? '') });
        } else {
          setCooldown(Number(data.resendIn) || 30);
          if (step === 'code') setNote('A new code is on its way. Earlier codes no longer work.');
        }
      } else {
        await sendViaSupabase();
      }
      setCode('');
      setStep('code');
    });
  };

  const verifyCode = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
      if (apiUrl && codeVia === 'api') {
        const { status, data } = await postCode(apiUrl, 'code/verify', { email: cleanEmail, code });
        if (status === 429 && data.error === 'too_many_attempts') {
          setError('Too many tries for this code. Send a new code, or sign in with your password.');
          return;
        }
        if (status !== 200 || typeof data.tokenHash !== 'string') {
          if (status === 400 || status === 429) {
            setError('That code didn’t work. Use the newest email, or sign in with your password.');
            return;
          }
          throw Object.assign(new Error('verify_failed'), { status });
        }
        const { error: err } = await supabase.auth.verifyOtp({
          token_hash: data.tokenHash,
          type: data.type === 'signup' ? 'signup' : 'magiclink',
        });
        if (err) {
          setError('That code didn’t work. Send a new code, or sign in with your password.');
          return;
        }
        await onSignedIn();
        return;
      }
      const { error: err } = await supabase.auth.verifyOtp({ email: cleanEmail, token: code, type: 'email' });
      if (err) {
        setError('That code didn’t work. Use the newest email, or sign in with your password.');
        return;
      }
      await onSignedIn();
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
      await onSignedIn();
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
        await onSignedIn();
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
      await onSignedIn();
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
    label: STEP_LABEL[step],
    art,
    onBack: back ? () => go(back) : onExit,
    // The security check sits under the fields, just above the buttons.
    check: element,
  };
  const heading = (title: string, body?: ReactNode) => (
    <div className="z-auth-heading">
      <h2 className="z-display z-auth-title">{title}</h2>
      {body && <p className="z-muted z-auth-lede">{body}</p>}
    </div>
  );
  const primary = (label: string, busyLabel: string, disabled: boolean) => (
    <button
      className={`z-btn z-btn--block${screen ? ' z-btn--lg' : ''}`}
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
      className={`z-btn z-btn--block ${screen ? 'z-btn--soft z-btn--lg' : 'z-btn--quiet'}`}
      onClick={onClick}
    >
      {label}
    </button>
  );

  return (
    <div className={`z-auth${screen ? ' z-auth--screen' : ''}`}>
      {step === 'signin' && (
        <AuthScreen
          {...frame}
          onSubmit={sendCode}
          noValidate
          actions={
            <>
              {pair(
                secondary('Use password', () => go('password')),
                primary('Email me a code', 'Sending…', !email),
              )}
            </>
          }
        >
          {intro ?? heading('Sign in', 'We’ll email you a 6-digit code. No password needed.')}
          {emailField}
          {messages}
          {allowSignUp && (
            <p className={`z-muted z-small${screen ? '' : ' z-center'}`}>
              New to Zeno?{' '}
              <button type="button" className="z-link" onClick={() => go('signup')}>
                Create an account
              </button>
            </p>
          )}
        </AuthScreen>
      )}

      {step === 'code' && (
        <AuthScreen
          {...frame}
          onSubmit={verifyCode}
          actions={primary('Verify and continue', 'Checking…', code.length !== 6)}
        >
          {heading(
            'Check your email',
            <>
              If <strong>{maskEmail(cleanEmail)}</strong> has a Zeno account, a 6-digit code is on its way. It
              works once and expires in 10 minutes. Just created your account? Confirm your email with the
              link we sent first, then ask for a code.
            </>,
          )}
          <div>
            <CodeField id="auth-code" label="Sign-in code" value={code} onChange={setCode} />
            {resendLine(
              () => sendCode(),
              <>
                {' · '}
                <button type="button" className="z-link" onClick={() => go('password')}>
                  Use your password
                </button>
              </>,
            )}
          </div>
          {messages}
          {codeTip}
        </AuthScreen>
      )}

      {step === 'password' && (
        <AuthScreen
          {...frame}
          onSubmit={signInPassword}
          noValidate
          actions={
            <>
              {pair(
                secondary('Email a code', () => go('signin')),
                primary('Sign in', 'Signing in…', !email || !password),
              )}
            </>
          }
        >
          {heading('Sign in with your password', 'Use this when an email code doesn’t arrive.')}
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
              Forgot your password?
            </button>
          </p>
        </AuthScreen>
      )}

      {step === 'signup' && (
        <AuthScreen
          {...frame}
          onSubmit={signUp}
          noValidate
          actions={
            <>
              {primary('Create account', 'Creating…', !email || !password || !confirm)}
              {termsNote}
            </>
          }
        >
          {heading(
            'Create your account',
            'You’ll sign in with an email code. Your password is the backup if a code doesn’t arrive.',
          )}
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
          {heading(
            'Confirm your email',
            <>
              We sent a link to <strong>{maskEmail(cleanEmail)}</strong>. Open the email and tap{' '}
              <strong>Confirm my email</strong>, then come back here and sign in with your email and password.
            </>,
          )}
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
          {heading('Reset your password', 'We’ll email you a 6-digit code to choose a new password.')}
          {emailField}
          {messages}
        </AuthScreen>
      )}

      {step === 'reset' && (
        <AuthScreen
          {...frame}
          onSubmit={resetPassword}
          noValidate
          actions={primary('Save and sign in', 'Saving…', code.length !== 6 || !password || !confirm)}
        >
          {heading(
            'Choose a new password',
            <>If {maskEmail(cleanEmail)} has a Zeno account, a code is on its way.</>,
          )}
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
