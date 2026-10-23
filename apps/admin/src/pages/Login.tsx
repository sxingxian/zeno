import { AuthFlow, Monkey, mfaState } from '@zeno/ui';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, supabase, turnstileSiteKey } from '../lib/clients';
import { useAdmin, type Problem } from '../lib/admin';
import { apiError } from '../lib/errors';

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <p className="auth-host">zeno.midnightpoetry.studio/admin</p>
      <main className="auth-card">
        <p className="brand">
          <Monkey width={30} height={30} />
          <span className="z-logo-word">zeno</span>
          <span className="brand-tag">Admin</span>
        </p>
        {children}
        <p className="auth-foot">
          For authorised Zeno staff only. Every sign-in and action is logged. Lost your phone? Ask an Owner to
          reset your authenticator.
        </p>
      </main>
    </div>
  );
}

function Code({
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
        className="z-input code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
        autoFocus
      />
    </label>
  );
}

function Challenge() {
  const { refresh, signOut } = useAdmin();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const m = await mfaState(supabase);
      if (!m.factorId) throw new Error('no factor');
      const { error: err } = await supabase.auth.mfa.challengeAndVerify({ factorId: m.factorId, code });
      if (err) throw err;
      await refresh();
    } catch {
      setError('That code didn’t work. Use the newest code in your app.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="z-stack auth-form" onSubmit={submit}>
      <h1 className="z-display auth-title">Welcome back</h1>
      <p className="z-muted">Enter the code from your authenticator app.</p>
      <Code id="totp" label="Authenticator code" value={code} onChange={setCode} />
      {error && (
        <p className="z-error" role="alert">
          {error}
        </p>
      )}
      <button className="z-btn z-btn--block" disabled={busy || code.length !== 6}>
        Sign in
      </button>
      <button type="button" className="z-btn z-btn--block z-btn--quiet" onClick={signOut}>
        Sign out
      </button>
    </form>
  );
}

function Enrol() {
  const { refresh, email, signOut } = useAdmin();
  const [factor, setFactor] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      const { data: list } = await supabase.auth.mfa.listFactors();
      for (const f of list?.all ?? [])
        if (f.status === 'unverified') await supabase.auth.mfa.unenroll({ factorId: f.id });
      const { data, error: err } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: 'Zeno admin',
        issuer: 'Zeno Admin',
      });
      if (err || !data) setError('Could not start set-up. Refresh to try again.');
      else setFactor({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    })();
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!factor) return;
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
    setBusy(false);
    if (err) setError('That code didn’t work. Check your phone’s clock and try the newest code.');
    else await refresh();
  }

  return (
    <form className="z-stack auth-form" onSubmit={submit}>
      <h1 className="z-display auth-title">Set up your authenticator</h1>
      <p className="z-muted">First sign-in for {email}. Admin accounts always use an authenticator app.</p>
      <ol className="steps">
        <li>
          <strong>Scan this code with your authenticator app</strong>
          {factor ? (
            <span className="qr-row">
              <img
                src={factor.qr}
                alt="Authenticator set-up QR code"
                width={120}
                height={120}
                className="qr"
              />
              <span className="small">
                Can’t scan? Enter this key:
                <code className="z-mono secret">{factor.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
              </span>
            </span>
          ) : (
            <span className="z-spinner" role="status" aria-label="Preparing" />
          )}
        </li>
        <li>
          <Code id="enrol-code" label="Enter the 6-digit code" value={code} onChange={setCode} />
        </li>
      </ol>
      <p className="z-note small">
        Add the same key to a second device or your password manager, so a lost phone doesn’t lock you out.
      </p>
      {error && (
        <p className="z-error" role="alert">
          {error}
        </p>
      )}
      <button className="z-btn z-btn--block" disabled={busy || !factor || code.length !== 6}>
        Verify and continue
      </button>
      <button type="button" className="z-btn z-btn--block z-btn--quiet" onClick={signOut}>
        Sign out
      </button>
    </form>
  );
}

export function Login() {
  const { stage, refresh, signOut, email, problem } = useAdmin();
  return (
    <Card>
      {stage === 'signed-out' && (
        <div className="auth-form">
          <AuthFlow
            supabase={supabase}
            turnstileSiteKey={turnstileSiteKey}
            onSignedIn={refresh}
            intro={
              <>
                <h1 className="z-display auth-title">Staff sign-in</h1>
                <p className="z-muted">We’ll email you a 6-digit code. Then your authenticator app.</p>
              </>
            }
          />
        </div>
      )}
      {stage === 'challenge' && <Challenge />}
      {stage === 'enrol' && <Enrol />}
      {stage === 'not-staff' && (
        <div className="z-stack auth-form">
          <h1 className="z-display auth-title">No admin access</h1>
          <p className="z-muted">
            You’re signed in as <strong>{email ?? 'this account'}</strong>, which isn’t on the staff list. If
            you were invited, open the link in your invite email. Setting up the first owner? Check the email
            in the SQL matches this one exactly, then try again.
          </p>
          <button type="button" className="z-btn z-btn--block" onClick={refresh}>
            Try again
          </button>
          <button type="button" className="z-btn z-btn--block z-btn--quiet" onClick={signOut}>
            Sign out and use another account
          </button>
        </div>
      )}
      {stage === 'problem' && problem && (
        <div className="z-stack auth-form">
          <h1 className="z-display auth-title">Couldn’t check your access</h1>
          <p className="z-muted">
            Signed in as <strong>{email ?? 'this account'}</strong>. {problemText(problem)}
          </p>
          <p className="z-muted small">
            Error: <code>{problem.code}</code>
            {problem.status != null && <> ({problem.status})</>}
          </p>
          <button type="button" className="z-btn z-btn--block" onClick={refresh}>
            Try again
          </button>
          <button type="button" className="z-btn z-btn--block z-btn--quiet" onClick={signOut}>
            Sign out
          </button>
        </div>
      )}
    </Card>
  );
}

/** /admin/accept#token — staff invite. */
export function Accept() {
  const { stage, refresh, session } = useAdmin();
  const [token] = useState(() => {
    const t = window.location.hash.slice(1);
    if (t) window.history.replaceState(null, '', '/admin/accept');
    return /^[A-Za-z0-9_-]{20,100}$/.test(t) ? t : null;
  });
  const [error, setError] = useState<string | null>(null);
  const [claimed, setClaimed] = useState(false);

  useEffect(() => {
    if (!token || !session || claimed || stage === 'loading') return;
    setClaimed(true);
    api
      .post('/v1/admin/invites/accept', { token })
      .then(() => refresh().then(() => window.location.replace('/admin/')))
      .catch((e) => setError(apiError(e)));
  }, [token, session, claimed, stage, refresh]);

  return (
    <Card>
      {!token ? (
        <p className="z-error">This invite link is incomplete. Open it again from your email.</p>
      ) : error ? (
        <p className="z-error" role="alert">
          {error}
        </p>
      ) : !session ? (
        <div className="z-stack auth-form">
          <h1 className="z-display auth-title">Join Zeno admin</h1>
          <p className="z-muted">
            Use the email address the invite was sent to. New here? Create your login with a password. Next,
            you’ll set up an authenticator app.
          </p>
          <AuthFlow
            supabase={supabase}
            turnstileSiteKey={turnstileSiteKey}
            initial="signup"
            allowSignUp
            onSignedIn={refresh}
          />
        </div>
      ) : (
        <span className="z-spinner" role="status" aria-label="Accepting invite" />
      )}
    </Card>
  );
}

/** Plain-language cause for each failure the staff check can hit. */
function problemText(p: Problem): string {
  if (p.code === 'network')
    return 'The Zeno API didn’t answer. Check that the zeno-api Worker is deployed at zenoapi.midnightpoetry.studio and that its ADMIN_ORIGIN is https://zeno.midnightpoetry.studio.';
  if (p.code === 'invalid_token' || p.code === 'missing_token')
    return 'The API couldn’t verify your sign-in. Check the API’s SUPABASE_URL matches this Supabase project, then sign out and in again.';
  if (p.code === 'staff_check_failed')
    return 'The API couldn’t read the staff list. Check the API’s SUPABASE_SERVICE_ROLE_KEY is this project’s secret key.';
  if (p.code === 'rate_limited' || p.status === 429) return 'Too many tries. Wait a minute, then try again.';
  if (p.code === 'mfa_required') return 'Your authenticator code is needed. Sign out and sign in again.';
  return 'Something went wrong on the server. Try again in a moment.';
}
