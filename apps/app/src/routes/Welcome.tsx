import { Monkey } from '@zeno/ui';
import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { GuestLimit } from '../components/GuestLimit';
import { MidnightScene, OnsenScene } from '../components/Scenes';
import { ErrorNote } from '../components/ui';
import { config } from '../lib/config';
import { guestError, isGuestLimit } from '../lib/guest-start';
import { usePublicPlans } from '../lib/plans';
import { useSession } from '../lib/session';
import { useTurnstile } from '../lib/turnstile';
import { JoinShell } from './Join';

/**
 * 1A Onsen (light) and 1B Midnight (dark). Both scenes are rendered; CSS shows
 * the one for the current theme, so switching themes never re-mounts anything.
 */
export function Welcome() {
  const { ready, session, startGuest } = useSession();
  const navigate = useNavigate();
  const plans = usePublicPlans();
  const { element, getToken } = useTurnstile(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; code: string } | null>(null);
  const [full, setFull] = useState(false);

  if (ready && session) return <Navigate to="/home" replace />;

  const guestLimit = plans?.pwa?.guest;
  const allowance =
    guestLimit?.max == null
      ? guestLimit
        ? 'Unlimited free scans'
        : 'Free scans'
      : `${guestLimit.max} free scan${guestLimit.max === 1 ? '' : 's'}`;

  async function guest() {
    setBusy(true);
    setError(null);
    try {
      const token = await getToken();
      await startGuest(token || undefined);
      navigate('/scan');
    } catch (e) {
      if (isGuestLimit(e)) setFull(true);
      else {
        setFull(false);
        setError(guestError(e));
      }
    } finally {
      setBusy(false);
    }
  }

  if (full)
    return (
      <JoinShell>
        <GuestLimit toDo="start" next="/scan" busy={busy} onRetry={() => void guest()} />
        {element}
      </JoinShell>
    );

  return (
    <div className="welcome">
      <div className="welcome-scene welcome-scene--day" aria-hidden="true">
        <OnsenScene view="60 130 560 440" />
      </div>
      <div className="welcome-scene welcome-scene--night" aria-hidden="true">
        <MidnightScene />
      </div>

      <div className="welcome-brand">
        <Monkey width={34} height={34} className="only-day" />
        <Monkey width={34} height={34} night className="only-night" />
        <span className="z-logo-word">zeno</span>
      </div>

      <main className="welcome-sheet">
        <h1>
          Split the bill.
          <br />
          Keep the calm.
        </h1>
        <p className="welcome-sub">Scan a receipt, tap who had what, and send everyone their share.</p>
        <button type="button" className="z-btn z-btn--block" onClick={guest} disabled={busy} aria-busy={busy}>
          {busy ? 'Starting…' : 'Start without an account'}
        </button>
        {element}
        <ErrorNote message={error?.text ?? null} />
        {error && <p className="welcome-legal">Error code: {error.code}</p>}
        <div className="pill-pair">
          <Link to="/signup" className="pill-btn">
            Create an account
          </Link>
          <Link to="/signin" className="pill-btn">
            Sign in
          </Link>
        </div>
        <p className="welcome-legal">
          {allowance} to start with. By continuing you agree to the{' '}
          <a href={`${config.siteUrl}/terms`} rel="noopener">
            Terms
          </a>{' '}
          and{' '}
          <a href={`${config.siteUrl}/privacy`} rel="noopener">
            Privacy Policy
          </a>
          .
        </p>
      </main>
    </div>
  );
}
