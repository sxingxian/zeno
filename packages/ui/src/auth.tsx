import type { SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTurnstile } from './turnstile';

/**
 * Zeno sign-in, shared by the app and the admin portal. Supabase Auth does
 * all the work (and checks Turnstile); this is only the UI.
 *
 * - Sign in: a 6-digit email code by default; the password is the fallback
 *   when a code doesn't arrive.
 * - Create account: email + password, confirmed with a 6-digit code.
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
}

function maskEmail(email: string): string {
  const [user = '', domain = ''] = email.split('@');
  return `${user.slice(0, 1)}•••••@${domain}`;
}

function CodeField({
  id,
  value,
  onChange,
  label,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  label: string;
}) {
  return (
    <label className="z-field" htmlFor={id}>
      {label}
      <input
        id={id}
        className="z-input z-code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={6}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
        autoFocus
      />
    </label>
  );
}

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
  const sendCode = (e?: FormEvent) => {
    e?.preventDefault();
    if (!emailOk) return setError('Please enter a valid email address.');
    return run(async () => {
      const { error: err } = await supabase.auth.signInWithOtp({
        email: cleanEmail,
        options: { shouldCreateUser: false, captchaToken: await captcha() },
      });
      if (err && !isNoAccount(err)) throw err;
      setCode('');
      setStep('code');
      setCooldown(60);
    });
  };

  const verifyCode = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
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
          setError('Please confirm your email first. We’ve sent you a new code.');
          await supabase.auth.resend({
            type: 'signup',
            email: cleanEmail,
            options: { captchaToken: await captcha() },
          });
          setStep('signup-code');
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
        options: { captchaToken: await captcha() },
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

  const verifySignup = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
      const { error: err } = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: code,
        type: 'signup',
      });
      if (err) {
        setError('That code didn’t work. Use the newest email, or send a new code.');
        return;
      }
      await onSignedIn();
    });
  };

  const resendSignup = () =>
    run(async () => {
      const { error: err } = await supabase.auth.resend({
        type: 'signup',
        email: cleanEmail,
        options: { captchaToken: await captcha() },
      });
      if (err) throw err;
      setCooldown(60);
      setNote('A new code is on its way.');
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

  const resendLine = (onResend: () => void) => (
    <p className="z-muted z-small z-center">
      Didn’t get it?{' '}
      {cooldown > 0 ? (
        <span>
          Send again in {Math.floor(cooldown / 60)}:{String(cooldown % 60).padStart(2, '0')}
        </span>
      ) : (
        <button type="button" className="z-link" onClick={onResend} disabled={busy}>
          Send a new code
        </button>
      )}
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

  return (
    <div className="z-auth">
      {/* Kept mounted across steps, so every request gets a fresh Turnstile token. */}
      {element}

      {step === 'signin' && (
        <form className="z-stack" onSubmit={sendCode} noValidate>
          {intro ?? (
            <>
              <h2 className="z-display z-auth-title">Sign in</h2>
              <p className="z-muted">We’ll email you a 6-digit code.</p>
            </>
          )}
          {emailField}
          {messages}
          <button className="z-btn z-btn--block" disabled={busy || !email}>
            {busy ? 'Sending…' : 'Email me a code'}
          </button>
          <button type="button" className="z-btn z-btn--block z-btn--quiet" onClick={() => go('password')}>
            Sign in with password instead
          </button>
          {allowSignUp && (
            <p className="z-muted z-small z-center">
              New to Zeno?{' '}
              <button type="button" className="z-link" onClick={() => go('signup')}>
                Create an account
              </button>
            </p>
          )}
        </form>
      )}

      {step === 'code' && (
        <form className="z-stack" onSubmit={verifyCode}>
          <h2 className="z-display z-auth-title">Check your email</h2>
          <p className="z-muted">
            If <strong>{maskEmail(cleanEmail)}</strong> has a Zeno account, a 6-digit code is on its way. It
            works once and expires in 10 minutes.
          </p>
          <CodeField id="auth-code" label="Sign-in code" value={code} onChange={setCode} />
          {messages}
          <button className="z-btn z-btn--block" disabled={busy || code.length !== 6}>
            {busy ? 'Checking…' : 'Continue'}
          </button>
          {resendLine(() => sendCode())}
          <button type="button" className="z-btn z-btn--block z-btn--quiet" onClick={() => go('password')}>
            No code? Use your password
          </button>
        </form>
      )}

      {step === 'password' && (
        <form className="z-stack" onSubmit={signInPassword} noValidate>
          <h2 className="z-display z-auth-title">Sign in with password</h2>
          {emailField}
          <PasswordField
            id="auth-password"
            label="Password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
          />
          {messages}
          <button className="z-btn z-btn--block" disabled={busy || !email || !password}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="z-muted z-small z-center">
            <button type="button" className="z-link" onClick={() => go('forgot')}>
              Forgot password?
            </button>
            {' · '}
            <button type="button" className="z-link" onClick={() => go('signin')}>
              Email me a code instead
            </button>
          </p>
        </form>
      )}

      {step === 'signup' && (
        <form className="z-stack" onSubmit={signUp} noValidate>
          <h2 className="z-display z-auth-title">Create your account</h2>
          <p className="z-muted">
            You’ll sign in with an email code. Your password is the backup if a code doesn’t arrive.
          </p>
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
          <button className="z-btn z-btn--block" disabled={busy || !email || !password || !confirm}>
            {busy ? 'Creating…' : 'Create account'}
          </button>
          {termsNote}
          <p className="z-muted z-small z-center">
            Already have an account?{' '}
            <button type="button" className="z-link" onClick={() => go('signin')}>
              Sign in
            </button>
          </p>
        </form>
      )}

      {step === 'signup-code' && (
        <form className="z-stack" onSubmit={verifySignup}>
          <h2 className="z-display z-auth-title">Confirm your email</h2>
          <p className="z-muted">
            We sent a 6-digit code to <strong>{maskEmail(cleanEmail)}</strong>. If this address already has an
            account, sign in instead.
          </p>
          <CodeField id="auth-signup-code" label="Confirmation code" value={code} onChange={setCode} />
          {messages}
          <button className="z-btn z-btn--block" disabled={busy || code.length !== 6}>
            {busy ? 'Checking…' : 'Confirm and continue'}
          </button>
          {resendLine(resendSignup)}
          <button type="button" className="z-btn z-btn--block z-btn--quiet" onClick={() => go('signin')}>
            I already have an account
          </button>
        </form>
      )}

      {step === 'forgot' && (
        <form className="z-stack" onSubmit={sendReset} noValidate>
          <h2 className="z-display z-auth-title">Reset your password</h2>
          <p className="z-muted">We’ll email you a 6-digit code to choose a new password.</p>
          {emailField}
          {messages}
          <button className="z-btn z-btn--block" disabled={busy || !email}>
            {busy ? 'Sending…' : 'Email me a code'}
          </button>
          <button type="button" className="z-btn z-btn--block z-btn--quiet" onClick={() => go('password')}>
            Back
          </button>
        </form>
      )}

      {step === 'reset' && (
        <form className="z-stack" onSubmit={resetPassword} noValidate>
          <h2 className="z-display z-auth-title">Choose a new password</h2>
          <p className="z-muted">If {maskEmail(cleanEmail)} has a Zeno account, a code is on its way.</p>
          <CodeField id="auth-reset-code" label="Code from the email" value={code} onChange={setCode} />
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
          <button
            className="z-btn z-btn--block"
            disabled={busy || code.length !== 6 || !password || !confirm}
          >
            {busy ? 'Saving…' : 'Save and sign in'}
          </button>
          {resendLine(() => sendReset({ preventDefault() {} } as FormEvent))}
        </form>
      )}
    </div>
  );
}
