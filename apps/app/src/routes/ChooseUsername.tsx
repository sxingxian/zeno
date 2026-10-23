import { ApiRequestError, AuthScreen, errorMessage } from '@zeno/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { MailScene } from '../components/Scenes';
import { ErrorNote } from '../components/ui';
import { api } from '../lib/clients';
import { titleCaseInput } from '../lib/format';
import { useSession } from '../lib/session';

export const USERNAME_RE = /^[a-z0-9]{5,20}$/;

/** Live availability for a username being typed (debounced). */
export function useUsernameCheck(value: string, current?: string | null) {
  const u = value.trim().replace(/^@/, '').toLowerCase();
  const valid = USERNAME_RE.test(u);
  const [state, setState] = useState<'idle' | 'checking' | 'available' | 'taken' | 'error'>('idle');
  useEffect(() => {
    if (!valid || u === current) {
      setState(u === current && valid ? 'available' : 'idle');
      return;
    }
    setState('checking');
    let live = true;
    const t = setTimeout(() => {
      api
        .get<{ available: boolean }>(`/v1/me/username/${encodeURIComponent(u)}`)
        .then((r) => live && setState(r.available ? 'available' : 'taken'))
        .catch(() => live && setState('error'));
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [u, valid, current]);
  return { username: u, valid, state };
}

/** "Alicia_Tan!" → "AliciaTan": only letters and digits can be typed. */
export function cleanUsernameInput(v: string): string {
  return v.replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
}

export function UsernameHelp({
  valid,
  state,
  username,
}: {
  valid: boolean;
  state: ReturnType<typeof useUsernameCheck>['state'];
  username: string;
}) {
  return (
    <span className="z-help" aria-live="polite">
      {username.length > 0 && !valid ? (
        username.length < 5 ? (
          'At least 5 letters or numbers.'
        ) : (
          'Letters and numbers only.'
        )
      ) : state === 'checking' ? (
        'Checking…'
      ) : state === 'available' ? (
        <span className="ok-ink">✓ @{username} is available</span>
      ) : state === 'taken' ? (
        <span className="warn-ink">@{username} is taken. Try another.</span>
      ) : state === 'error' ? (
        'Couldn’t check just now.'
      ) : (
        '5 to 20 letters or numbers. No spaces or symbols.'
      )}
    </span>
  );
}

/**
 * Shown once to every account without a username (new accounts after their
 * first sign-in, and existing accounts the next time they open Zeno). Friends
 * add each other to bills with it.
 */
export function ChooseUsername() {
  const { me, refreshMe, signOut } = useSession();
  const [name, setName] = useState(me?.profile?.display_name ?? '');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = useUsernameCheck(value);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!check.valid || check.state === 'taken' || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.patch('/v1/me', { displayName: name.trim(), username: check.username });
      await refreshMe();
    } catch (err) {
      setError(errorMessage(err instanceof ApiRequestError ? err.code : 'network'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="screen auth-page">
      <AuthScreen
        label="Last step · Your profile"
        art={<MailScene />}
        onSubmit={submit}
        actions={
          <div className="btn-pair">
            <button type="button" className="z-btn z-btn--lg z-btn--soft" onClick={() => void signOut()}>
              Sign out
            </button>
            <button
              className="z-btn z-btn--lg"
              aria-busy={busy}
              disabled={busy || !check.valid || check.state === 'taken' || !name.trim()}
            >
              {busy ? 'Saving…' : 'Continue'}
            </button>
          </div>
        }
      >
        <div className="z-auth-heading">
          <h2 className="z-display z-auth-title">Pick a username</h2>
          <p className="z-muted z-auth-lede">
            Friends add you to bills with it. You can change it later in Account › Profile.
          </p>
        </div>
        <label className="z-field" htmlFor="onb-name">
          Your name
          <input
            id="onb-name"
            className="z-input"
            maxLength={60}
            autoComplete="name"
            autoCapitalize="words"
            value={name}
            onChange={(e) => titleCaseInput(e, setName)}
          />
        </label>
        <label className="z-field" htmlFor="onb-username">
          Username
          <span className="at-input">
            <span aria-hidden="true">@</span>
            <input
              id="onb-username"
              className="z-input"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="username"
              maxLength={20}
              value={value}
              onChange={(e) => setValue(cleanUsernameInput(e.target.value))}
            />
          </span>
          <UsernameHelp valid={check.valid} state={check.state} username={check.username} />
        </label>
        <ErrorNote message={error} />
      </AuthScreen>
    </div>
  );
}
