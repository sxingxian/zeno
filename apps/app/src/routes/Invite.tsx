import { ApiRequestError, errorMessage } from '@zeno/ui';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { FlowHeader, Spinner } from '../components/ui';
import { api } from '../lib/clients';
import { useSession } from '../lib/session';

const KEY = 'zeno-invite';

/**
 * Email invite link: /invite#<token>. The token lives in the URL fragment so it
 * never reaches servers or logs; we move it to sessionStorage and clear the URL.
 */
export function Invite() {
  const { ready, signedIn } = useSession();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const claimed = useRef(false);

  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (hash) {
      try {
        sessionStorage.setItem(KEY, hash);
      } catch {
        /* storage blocked: claim straight from memory below */
      }
      window.history.replaceState(null, '', '/invite');
      (window as unknown as { __zenoInvite?: string }).__zenoInvite = hash;
    }
  }, []);

  useEffect(() => {
    if (!ready || !signedIn || claimed.current) return;
    let token: string | null = null;
    try {
      token = sessionStorage.getItem(KEY);
    } catch {
      token = null;
    }
    token = token ?? (window as unknown as { __zenoInvite?: string }).__zenoInvite ?? null;
    if (!token || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) {
      setError(errorMessage('invite_invalid'));
      return;
    }
    claimed.current = true;
    api
      .post<{ billId: string }>('/v1/invites/claim', { token })
      .then((r) => {
        try {
          sessionStorage.removeItem(KEY);
        } catch {
          /* ignore */
        }
        navigate(`/bills/${r.billId}`, { replace: true });
      })
      .catch((e) => setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network')));
  }, [ready, signedIn, navigate]);

  if (!ready) return <Spinner />;
  return (
    <div className="screen">
      <FlowHeader title="Bill invite" backTo="/" />
      <main className="screen-main narrow z-stack">
        {error ? (
          <>
            <p className="z-note z-note--warn">{error}</p>
            <Link to="/history" className="z-btn z-btn--block">
              Go to history
            </Link>
          </>
        ) : signedIn ? (
          <Spinner label="Opening the bill" />
        ) : (
          <>
            <h2 className="z-display big-title">Someone added you to a bill</h2>
            <p className="z-muted">
              Sign in or create a free account to see it. You choose whether to keep it in your history.
            </p>
            <Link to="/signin?next=/invite" className="z-btn z-btn--block z-btn--lg">
              Continue with email
            </Link>
          </>
        )}
      </main>
    </div>
  );
}
