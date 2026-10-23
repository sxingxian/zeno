import { AuthFlow, Monkey, mfaState } from '@zeno/ui';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, apiUrl, supabase, turnstileSiteKey } from '../lib/clients';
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
        <p className="auth-build">Build {__BUILD__}</p>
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
            apiUrl={apiUrl}
            authenticatorFirst="always"
            onSignedIn={refresh}
            intro={
              <>
                <h1 className="z-display auth-title">Staff sign-in</h1>
                <p className="z-muted">
                  Your email, then the code from your authenticator app. New here? Email yourself a code, then
                  set up your authenticator.
                </p>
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
            apiUrl={apiUrl}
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

/** Plain-language cause for each failure the staff check can hit, naming the setting to fix. */
const CHECK = 'Open zenoapi.midnightpoetry.studio/v1/health/config to see which setting is off.';
function problemText(p: Problem): string {
  switch (p.code) {
    case 'network':
      return 'The Zeno API didn’t answer. Check the zeno-api Worker is deployed at zenoapi.midnightpoetry.studio and its ADMIN_ORIGIN is https://zeno.midnightpoetry.studio.';
    case 'jwt_secret_needed':
      return `This Supabase project signs sign-ins with its legacy JWT secret. Add it to the zeno-api Worker as the secret SUPABASE_JWT_SECRET (Supabase → Project Settings → JWT Keys → Legacy JWT Secret), then sign in again.`;
    case 'jwt_secret_mismatch':
      return `The API’s SUPABASE_JWT_SECRET isn’t this project’s legacy JWT secret. Copy it again from Supabase → Project Settings → JWT Keys, then sign in again.`;
    case 'token_wrong_project':
      return `Your sign-in is from a different Supabase project than the API’s SUPABASE_URL. Make SUPABASE_URL on the zeno-api Worker the same https://<ref>.supabase.co as the admin build’s VITE_SUPABASE_URL. ${CHECK}`;
    case 'jwks_unavailable':
    case 'jwks_no_matching_key':
      return `The API couldn’t load this project’s signing keys. Check SUPABASE_URL on the zeno-api Worker. ${CHECK}`;
    case 'token_expired':
      return 'Your sign-in expired. Sign out and sign in again.';
    case 'invalid_token':
    case 'missing_token':
      return `The API couldn’t verify your sign-in. ${CHECK}`;
    case 'staff_check_failed':
      return `The API couldn’t read the staff list. Check SUPABASE_SERVICE_ROLE_KEY on the zeno-api Worker is this project’s secret key. ${CHECK}`;
    case 'server_not_configured':
      return `A setting is missing on the zeno-api Worker. ${CHECK}`;
    case 'mfa_required':
      return 'Your authenticator code is needed. Sign out and sign in again.';
    default:
      return p.status === 429
        ? 'Too many tries. Wait a minute, then try again.'
        : 'Something went wrong on the server. Try again in a moment.';
  }
}
