import { Monkey, errorMessage } from '@zeno/ui';
import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { MidnightScene, OnsenScene } from '../components/Scenes';
import { ErrorNote } from '../components/ui';
import { config } from '../lib/config';
import { usePublicPlans } from '../lib/plans';
import { useSession } from '../lib/session';
import { useTurnstile } from '../lib/turnstile';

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

  if (ready && session) return <Navigate to="/history" replace />;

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
      setError(guestError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="welcome">
      <div className="welcome-scene welcome-scene--day" aria-hidden="true">
        <OnsenScene />
        <div className="welcome-chips">
          <span className="float-chip">
            <span className="p1" />
            S$55.93
          </span>
          <span className="float-chip float-chip--late">
            <span className="p2" />
            S$36.51
          </span>
        </div>
      </div>
      <div className="welcome-scene welcome-scene--night" aria-hidden="true">
        <MidnightScene />
      </div>

      <div className="welcome-brand">
        <Monkey width={28} height={28} className="only-day" />
        <Monkey width={28} height={28} night className="only-night" />
        <span className="z-logo-word">zeno</span>
      </div>

      <h1 className="z-display welcome-title only-day">
        Split the bill.
        <br />
        Keep the <em>calm.</em>
      </h1>
      <h1 className="z-display welcome-title only-night">
        Settle up,
        <br />
        <em>softly.</em>
      </h1>

      <div className="welcome-sheet">
        <button
          type="button"
          className="z-btn z-btn--block z-btn--lg"
          onClick={guest}
          disabled={busy}
          aria-busy={busy}
        >
          {busy ? 'Starting…' : 'Start as a guest'}
        </button>
        <p className="welcome-sub">{allowance} · bills stay on this phone</p>
        {element}
        <ErrorNote message={error?.text ?? null} />
        {error && <p className="welcome-sub">Error code: {error.code}</p>}
        <div className="divider">
          <span>OR KEEP YOUR HISTORY</span>
        </div>
        <div className="welcome-options">
          <Link to="/signup" className="z-btn z-btn--block z-btn--soft welcome-option">
            Create a free account
          </Link>
          <Link to="/signin" className="z-btn z-btn--block z-btn--soft welcome-option">
            Sign in with email
          </Link>
        </div>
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

/**
 * Why guest mode didn't start. The code is shown under the message so the
 * owner can match it to a setting (see docs/deployment.md, Supabase).
 */
function guestError(e: unknown): { text: string; code: string } {
  const err = (e ?? {}) as { code?: string; status?: number; message?: string; name?: string };
  const msg = err.message ?? '';
  if (msg === 'challenge_failed' || /captcha/i.test(msg) || err.code === 'captcha_failed')
    return {
      text: 'The quick security check didn’t go through. Refresh the page and try again.',
      code: err.code ?? (msg === 'challenge_failed' ? 'turnstile_failed' : 'captcha_failed'),
    };
  if (err.code === 'anonymous_provider_disabled' || /anonymous sign-ins are disabled/i.test(msg))
    return {
      text: 'Guest mode is switched off right now. Create a free account to start scanning.',
      code: 'anonymous_provider_disabled',
    };
  if (err.status === 429 || /rate limit/i.test(msg))
    return { text: errorMessage('rate_limited'), code: err.code ?? 'rate_limited' };
  if (err.name === 'AuthRetryableFetchError' || e instanceof TypeError)
    return { text: errorMessage('network'), code: 'network' };
  return { text: errorMessage('request_failed'), code: err.code ?? (msg.slice(0, 60) || 'unknown') };
}
