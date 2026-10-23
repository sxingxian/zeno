import { formatMoney } from '@zeno/core';
import { errorMessage, mfaState } from '@zeno/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { CodeInput, ErrorNote, FlowHeader } from '../components/ui';
import { api, supabase } from '../lib/clients';
import { toBillInput } from '../lib/draft';
import { maskEmail } from '../lib/format';
import { deleteLocalBill, listLocalBills, type LocalBill } from '../lib/guest-store';
import { useSession } from '../lib/session';
import { useTurnstile } from '../lib/turnstile';

type Step = 'email' | 'code' | 'totp' | 'import';

/** Only allow in-app paths as the post-sign-in destination (no open redirects). */
function safeNext(next: string | null): string {
  return next && /^\/[a-z0-9/_-]*$/i.test(next) && !next.startsWith('//') ? next : '/history';
}

export function SignIn() {
  const { needsMfa, refreshMe } = useSession();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const navigate = useNavigate();
  const { element, getToken } = useTurnstile(true);

  const [step, setStep] = useState<Step>(needsMfa ? 'totp' : 'email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [local, setLocal] = useState<LocalBill[]>([]);

  useEffect(() => {
    if (needsMfa) setStep('totp');
  }, [needsMfa]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(t);
  }, [cooldown]);

  async function sendCode(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setError('Please enter a valid email address.');
      return;
    }
    setBusy(true);
    try {
      const captchaToken = (await getToken()) || undefined;
      const { error: err } = await supabase.auth.signInWithOtp({
        email: clean,
        options: { shouldCreateUser: true, captchaToken },
      });
      if (err) throw err;
      setEmail(clean);
      setStep('code');
      setCode('');
      setCooldown(60);
    } catch (err) {
      const status = (err as { status?: number }).status;
      setError(status === 429 ? errorMessage('rate_limited') : 'We couldn’t send a code. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    await refreshMe();
    const bills = await listLocalBills();
    if (bills.length > 0) {
      setLocal(bills);
      setStep('import');
    } else {
      navigate(next, { replace: true });
    }
  }

  async function verifyEmail(e: FormEvent) {
    e.preventDefault();
    if (code.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      const { error: err } = await supabase.auth.verifyOtp({ email, token: code, type: 'email' });
      if (err) throw err;
      const mfa = await mfaState(supabase);
      if (mfa.required) {
        setCode('');
        setStep('totp');
        return;
      }
      await finish();
    } catch {
      setError('That code didn’t work. Check the latest email, or send a new code.');
    } finally {
      setBusy(false);
    }
  }

  async function verifyTotp(e: FormEvent) {
    e.preventDefault();
    if (code.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      const mfa = await mfaState(supabase);
      if (!mfa.factorId) throw new Error('no_factor');
      const { error: err } = await supabase.auth.mfa.challengeAndVerify({ factorId: mfa.factorId, code });
      if (err) throw err;
      await finish();
    } catch {
      setError('That code didn’t work. Use the newest code in your authenticator app.');
    } finally {
      setBusy(false);
    }
  }

  async function importBills() {
    setBusy(true);
    setError(null);
    let failed = 0;
    for (const b of local) {
      try {
        const owner = b.draft.people.findIndex((p) => p.isOwner);
        const draft = {
          ...b.draft,
          people: b.draft.people.map((p, i) => ({ ...p, isOwner: i === (owner < 0 ? 0 : owner) })),
        };
        await api.post('/v1/bills', toBillInput(draft));
        await deleteLocalBill(b.id);
      } catch {
        failed += 1;
      }
    }
    setBusy(false);
    if (failed > 0)
      setError(`${failed} bill${failed === 1 ? '' : 's'} could not be moved. They are still on this phone.`);
    else navigate(next, { replace: true });
  }

  return (
    <div className="screen">
      <FlowHeader title={step === 'import' ? 'Your guest bills' : 'Sign in'} backTo="/" />
      <main className="screen-main narrow">
        {/* Kept mounted across steps so "send a new code" can get a fresh token. */}
        {element}
        {step === 'email' && (
          <form className="z-stack" onSubmit={sendCode} noValidate>
            <p className="z-eyebrow">Step 1 of 2</p>
            <h2 className="z-display big-title">Sign in with email</h2>
            <p className="z-muted">We’ll email you a 6-digit code. No password to remember.</p>
            <label className="z-field" htmlFor="email">
              Email
              <input
                id="email"
                className="z-input"
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </label>
            <ErrorNote message={error} />
            <button className="z-btn z-btn--block z-btn--lg" disabled={busy || !email}>
              {busy ? 'Sending…' : 'Email me a code'}
            </button>
          </form>
        )}

        {step === 'code' && (
          <form className="z-stack" onSubmit={verifyEmail}>
            <p className="z-eyebrow">Step 2 of 2 · Confirm it’s you</p>
            <h2 className="z-display big-title">Check your email</h2>
            <p className="z-muted">
              We sent a 6-digit code to <strong>{maskEmail(email)}</strong>. It works once and expires in 10
              minutes.
            </p>
            <CodeInput id="code" label="Sign-in code" value={code} onChange={setCode} />
            <ErrorNote message={error} />
            <button className="z-btn z-btn--block z-btn--lg" disabled={busy || code.length !== 6}>
              {busy ? 'Checking…' : 'Verify and continue'}
            </button>
            <p className="z-muted small center">
              Didn’t get it?{' '}
              {cooldown > 0 ? (
                <span>Resend in 0:{String(cooldown).padStart(2, '0')}</span>
              ) : (
                <button type="button" className="link-btn" onClick={() => sendCode()}>
                  Send a new code
                </button>
              )}
            </p>
            <p className="z-note small">
              Want sign-in without waiting for email? Turn on an authenticator app any time in Account ›
              Security.
            </p>
          </form>
        )}

        {step === 'totp' && (
          <form className="z-stack" onSubmit={verifyTotp}>
            <p className="z-eyebrow">Authenticator</p>
            <h2 className="z-display big-title">Enter your code</h2>
            <p className="z-muted">Open your authenticator app and enter the 6-digit code for Zeno.</p>
            <CodeInput id="totp" label="Authenticator code" value={code} onChange={setCode} />
            <ErrorNote message={error} />
            <button className="z-btn z-btn--block z-btn--lg" disabled={busy || code.length !== 6}>
              {busy ? 'Checking…' : 'Continue'}
            </button>
            <button
              type="button"
              className="z-btn z-btn--block z-btn--ghost"
              onClick={async () => {
                await supabase.auth.signOut();
                setStep('email');
              }}
            >
              Use a different account
            </button>
          </form>
        )}

        {step === 'import' && (
          <div className="z-stack">
            <h2 className="z-display big-title">Move your guest bills?</h2>
            <p className="z-muted">
              You have {local.length} bill{local.length === 1 ? '' : 's'} saved on this phone. Move them into
              your account to keep them if you change phones.
            </p>
            <ul className="plain-list card-list">
              {local.slice(0, 6).map((b) => (
                <li key={b.id} className="z-between">
                  <span>{b.merchant ?? 'Receipt'}</span>
                  <span className="z-mono">{formatMoney(b.totalCents, b.currency)}</span>
                </li>
              ))}
            </ul>
            <ErrorNote message={error} />
            <button
              type="button"
              className="z-btn z-btn--block z-btn--lg"
              onClick={importBills}
              disabled={busy}
            >
              {busy ? 'Moving…' : 'Move to my account'}
            </button>
            <button
              type="button"
              className="z-btn z-btn--block z-btn--ghost"
              onClick={() => navigate(next, { replace: true })}
            >
              Keep them on this phone
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
