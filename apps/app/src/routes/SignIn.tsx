import { formatMoney } from '@zeno/core';
import { AuthFlow, mfaState } from '@zeno/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { CodeInput, ErrorNote, FlowHeader } from '../components/ui';
import { api, supabase } from '../lib/clients';
import { toBillInput } from '../lib/draft';
import { config } from '../lib/config';
import { deleteLocalBill, listLocalBills, type LocalBill } from '../lib/guest-store';
import { useSession } from '../lib/session';

type Step = 'auth' | 'totp' | 'import';

/** Only allow in-app paths as the post-sign-in destination (no open redirects). */
function safeNext(next: string | null): string {
  return next && /^\/[a-z0-9/_-]*$/i.test(next) && !next.startsWith('//') ? next : '/history';
}

export function SignIn({ mode = 'signin' }: { mode?: 'signin' | 'signup' }) {
  const { needsMfa, refreshMe } = useSession();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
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
    <div className="screen">
      <FlowHeader
        title={step === 'import' ? 'Your guest bills' : mode === 'signup' ? 'Create account' : 'Sign in'}
        backTo="/"
      />
      <main className="screen-main narrow">
        {step === 'auth' && (
          <AuthFlow
            supabase={supabase}
            turnstileSiteKey={config.turnstileSiteKey}
            initial={mode}
            allowSignUp
            onSignedIn={afterSignIn}
            termsNote={
              <p className="z-muted small center">
                By creating an account you agree to the <a href={`${config.siteUrl}/terms`}>Terms</a> and{' '}
                <a href={`${config.siteUrl}/privacy`}>Privacy Policy</a>.
              </p>
            }
          />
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
                setStep('auth');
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
