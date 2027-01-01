import { formatMoney } from '@zeno/core';
import { AuthFlow, AuthScreen, CodeBoxes, Monkey, mfaState, type AuthFlowProps } from '@zeno/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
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
      : '/home';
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
      opening={{
        title: failed ? 'That link has expired' : 'Your email is confirmed',
        sub: failed
          ? 'Sign in with your email and password. If your email still needs confirming, we’ll send a new link.'
          : 'Now sign in. We’ll send a 6-digit code.',
      }}
    />
  );
}

export function SignIn({
  mode = 'signin',
  opening,
  then,
}: {
  mode?: 'signin' | 'signup';
  opening?: AuthFlowProps['opening'];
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

  return (
    <div className="screen auth-page">
      {step === 'auth' && (
        <AuthFlow
          supabase={supabase}
          turnstileSiteKey={config.turnstileSiteKey}
          apiUrl={config.apiUrl}
          initial={mode}
          opening={opening}
          emailRedirectTo={`${window.location.origin}${CONFIRMED_PATH}`}
          allowSignUp
          variant="screen"
          art={<Monkey eyes="open" width={150} height={150} />}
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
          title="Open your authenticator"
          sub="Type the 6-digit code it shows for Zeno."
          onBack={async () => {
            await supabase.auth.signOut();
            setStep('auth');
          }}
          onSubmit={verifyTotp}
          actions={
            <button className="z-btn z-btn--block" disabled={busy || code.length !== 6}>
              {busy ? 'Checking…' : 'Continue'}
            </button>
          }
        >
          <CodeBoxes id="totp" label="Authenticator code" value={code} onChange={setCode} />
          <ErrorNote message={error} />
          <p className="z-muted z-small">
            Lost your phone? Email zeno-support@app.midnightpoetry.studio. Wrong account?{' '}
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
          title={local.length === 1 ? 'Move your bill in?' : `Move your ${local.length} bills in?`}
          sub="They’re only on this phone. In your account they’re safe if you change phones."
          actions={
            <div className="btn-pair">
              <button
                type="button"
                className="z-btn z-btn--block z-btn--ghost"
                onClick={() => navigate(next, { replace: true })}
              >
                Leave on this phone
              </button>
              <button
                type="button"
                className="z-btn z-btn--block"
                onClick={importBills}
                disabled={busy}
                aria-busy={busy}
              >
                {busy ? 'Moving…' : 'Move to my account'}
              </button>
            </div>
          }
        >
          <ul className="plain-list move-list">
            {local.slice(0, 6).map((b) => (
              <li key={b.id} className="z-between">
                <strong>{b.merchant ?? 'Receipt'}</strong>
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
