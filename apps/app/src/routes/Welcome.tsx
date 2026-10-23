import { Monkey, errorMessage } from '@zeno/ui';
import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { ErrorNote } from '../components/ui';
import { config } from '../lib/config';
import { useSession } from '../lib/session';
import { useTurnstile } from '../lib/turnstile';

export function Welcome() {
  const { ready, session, startGuest } = useSession();
  const navigate = useNavigate();
  const { element, getToken } = useTurnstile(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (ready && session) return <Navigate to="/history" replace />;

  async function guest() {
    setBusy(true);
    setError(null);
    try {
      const token = await getToken();
      await startGuest(token || undefined);
      navigate('/scan');
    } catch (e) {
      setError(
        errorMessage(
          e instanceof Error && e.message.includes('captcha') ? 'challenge_failed' : 'request_failed',
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="welcome">
      <div className="welcome-scene" aria-hidden="true">
        <div className="welcome-sun" />
        <div className="welcome-hill welcome-hill--1" />
        <div className="welcome-hill welcome-hill--2" />
        <div className="welcome-pool" />
        <Monkey className="welcome-monkey" />
        <div className="welcome-chips">
          <span className="float-chip">
            <span style={{ background: 'var(--z-p1)' }} />
            S$55.93
          </span>
          <span className="float-chip float-chip--late">
            <span style={{ background: 'var(--z-p2)' }} />
            S$36.51
          </span>
        </div>
      </div>
      <div className="welcome-brand">
        <Monkey width={28} height={28} />
        <span className="z-logo-word">zeno</span>
      </div>
      <h1 className="z-display welcome-title">
        Split the bill.
        <br />
        Keep the <em>calm.</em>
      </h1>

      <div className="welcome-sheet">
        <button type="button" className="z-btn z-btn--block z-btn--lg" onClick={guest} disabled={busy}>
          {busy ? 'Starting…' : 'Start as a guest'}
        </button>
        <p className="welcome-sub">A few free scans · bills stay on this phone</p>
        {element}
        <ErrorNote message={error} />
        <div className="divider">
          <span>OR KEEP YOUR HISTORY</span>
        </div>
        <Link to="/signup" className="z-btn z-btn--block z-btn--quiet z-btn--lg">
          Create a free account
        </Link>
        <Link to="/signin" className="welcome-signin">
          I have an account · Sign in
        </Link>
        <p className="welcome-legal">
          By continuing you agree to the{' '}
          <a href={`${config.siteUrl}/terms`} rel="noopener">
            Terms
          </a>{' '}
          and{' '}
          <a href={`${config.siteUrl}/privacy`} rel="noopener">
            Privacy Policy
          </a>
          .
        </p>
      </div>
    </div>
  );
}
