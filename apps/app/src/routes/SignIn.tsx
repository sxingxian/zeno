import { formatMoney } from '@zeno/core';
import { AuthFlow, AuthScreen, CodeBoxes, mfaState } from '@zeno/ui';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { MailScene } from '../components/Scenes';
import { Icon } from '../components/Icon';
import { ErrorNote } from '../components/ui';
import { api, supabase } from '../lib/clients';
import { toBillInput } from '../lib/draft';
import { config } from '../lib/config';
import { deleteLocalBill, listLocalBills, type LocalBill } from '../lib/guest-store';
import { laterToken } from '../lib/links';
import { useSession } from '../lib/session';
import { nikoAsked } from '../lib/superior-niko';

type Step = 'auth' | 'totp' | 'import';

/** Only allow in-app paths as the post-sign-in destination (no open redirects). */
function safeNext(next: string | null): string {
  return next && /^\/[a-z0-9/_-]*$/i.test(next) && !next.startsWith('//')
    ? next
    : nikoAsked()
      ? '/settings/data#superior-niko'
      : '/history';
}

/** Where the "Confirm my email" link lands (Supabase confirms, then redirects here). */
const CONFIRMED_PATH = '/auth/confirmed';

/**
 * Landing page for the confirmation link. Supabase has already confirmed the
 * address before redirecting here; the person signs in again (the code in the
 * URL is deliberately not exchanged for a session). Expired or reused links
 * arrive with an error instead.
 */
export function EmailConfirmed() {
  const [failed] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    const h = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    return Boolean(q.get('error') || q.get('error_code') || h.get('error') || h.get('error_code'));
  });
  // Keep codes and errors out of the address bar and history.
  useEffect(() => {
    window.history.replaceState(window.history.state, '', CONFIRMED_PATH);
  }, []);
  return (
    <SignIn
      // A friend who signed up on the way to a bill goes back to it.
      then={laterToken() ? '/join' : undefined}
      intro={
        <div className="z-auth-heading">
          <p className={`z-note small ${failed ? 'z-note--warn' : 'z-note--good'}`} role="status">
            {failed
              ? 'That link has expired or was already used.'
              : 'Your email is confirmed. Welcome to Zeno!'}
          </p>
          <h2 className="z-display z-auth-title">{failed ? 'Sign in to get a new link' : 'Now sign in'}</h2>
          <p className="z-muted z-auth-lede">
            {failed
              ? 'Sign in with your email and password. If your email still needs confirming, we’ll send a fresh link.'
              : 'Use the email you just confirmed. We’ll email you a 6-digit code, or use your password.'}
          </p>
        </div>
      }
    />
  );
}

export function SignIn({
  mode = 'signin',
  intro,
  then,
}: {
  mode?: 'signin' | 'signup';
  intro?: ReactNode;
  /** Where to go after signing in, unless the address says. */
  then?: string;
}) {
  const { needsMfa, refreshMe } = useSession();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next') ?? then ?? null);
  const navigate = useNavigate();

  const [step, setStep] = useState<Step>(needsMfa ? 'totp' : 'auth');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [local, setLocal] = useState<LocalBill[]>([]);

  useEffect(() => {
    if (needsMfa) setStep('totp');
  }, [needsMfa]);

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

  /** After Supabase signs the person in: authenticator step if they have one, then home. */
  async function afterSignIn() {
    const mfa = await mfaState(supabase);
    if (mfa.required) {
      setCode('');
      setStep('totp');
      return;
    }
    await finish();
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

  const codeTip = (
    <div className="tip-card">
      <Icon name="shieldcheck" size={22} />
      <p>
        Want sign-in without waiting for email? Switch to an <strong>authenticator app</strong> any time in{' '}
        <Link to="/settings/security">Settings › Security</Link>.
      </p>
    </div>
  );

  return (
    <div className="screen auth-page">
      {step === 'auth' && (
        <AuthFlow
          supabase={supabase}
          turnstileSiteKey={config.turnstileSiteKey}
          apiUrl={config.apiUrl}
          initial={mode}
          intro={intro}
          emailRedirectTo={`${window.location.origin}${CONFIRMED_PATH}`}
          allowSignUp
          variant="screen"
          art={<MailScene />}
          codeTip={codeTip}
          // Back returns to where they came from (e.g. a bill being checked), else the start.
          onExit={() =>
            ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0 ? navigate(-1) : navigate('/')
          }
          onSignedIn={afterSignIn}
          termsNote={
            <p>
              By creating an account you agree to the <a href={`${config.siteUrl}/terms`}>Terms</a> and{' '}
              <a href={`${config.siteUrl}/privacy`}>Privacy Policy</a>.
            </p>
          }
        />
      )}

      {step === 'totp' && (
        <AuthScreen
          label="Last step · Your authenticator"
          art={<MailScene />}
          onBack={async () => {
            await supabase.auth.signOut();
            setStep('auth');
          }}
          onSubmit={verifyTotp}
          actions={
            <button className="z-btn z-btn--block z-btn--lg" disabled={busy || code.length !== 6}>
              {busy ? 'Checking…' : 'Verify and continue'}
            </button>
          }
        >
          <div className="z-auth-heading">
            <h2 className="z-display z-auth-title">Open your authenticator</h2>
            <p className="z-muted z-auth-lede">Enter the 6-digit code it shows for Zeno.</p>
          </div>
          <CodeBoxes id="totp" label="Authenticator code" value={code} onChange={setCode} />
          <ErrorNote message={error} />
          <p className="z-muted z-small">
            Wrong account?{' '}
            <button
              type="button"
              className="z-link"
              onClick={async () => {
                await supabase.auth.signOut();
                setStep('auth');
              }}
            >
              Sign in with a different one
            </button>
          </p>
        </AuthScreen>
      )}

      {step === 'import' && (
        <AuthScreen
          label="Welcome to your account"
          actions={
            <>
              <div className="btn-pair">
                <button
                  type="button"
                  className="z-btn z-btn--block z-btn--soft z-btn--lg"
                  onClick={() => navigate(next, { replace: true })}
                >
                  Keep on phone
                </button>
                <button
                  type="button"
                  className="z-btn z-btn--block z-btn--lg"
                  onClick={importBills}
                  disabled={busy}
                >
                  {busy ? 'Moving…' : 'Move to account'}
                </button>
              </div>
            </>
          }
        >
          <div className="z-auth-heading">
            <h2 className="z-display z-auth-title">Move your guest bills?</h2>
            <p className="z-muted z-auth-lede">
              You have {local.length} bill{local.length === 1 ? '' : 's'} saved on this phone. Move them into
              your account to keep them if you change phones.
            </p>
          </div>
          <ul className="plain-list card-list">
            {local.slice(0, 6).map((b) => (
              <li key={b.id} className="z-between">
                <span>{b.merchant ?? 'Receipt'}</span>
                <span className="amt">{formatMoney(b.totalCents, b.currency)}</span>
              </li>
            ))}
          </ul>
          <ErrorNote message={error} />
        </AuthScreen>
      )}
    </div>
  );
}
