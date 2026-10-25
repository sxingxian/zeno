import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useSession } from '../lib/session';
import { maskEmail } from '../lib/format';
import { Icon } from './Icon';
import { Avatar } from './ui';

/** The profile picture at the top of History: a small menu with Account and Sign out. */
export function AccountMenu() {
  const { me, signedIn, signOut } = useSession();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLAnchorElement>(null);
  const name = me?.profile?.display_name ?? (signedIn ? (me?.email ?? 'You') : 'Guest');

  useEffect(() => {
    if (!open) return;
    first.current?.focus();
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        root.current?.querySelector<HTMLButtonElement>('.acct-trigger')?.focus();
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
        const i = items.indexOf(document.activeElement as HTMLElement);
        const next = items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
        next?.focus();
        e.preventDefault();
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="acct" ref={root}>
      <button
        type="button"
        className="acct-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${name}: account menu`}
        onClick={() => setOpen((o) => !o)}
      >
        <Avatar name={name} colourIndex={0} size={40} src={me?.profile?.avatar_url} />
      </button>
      {open && (
        <div className="acct-menu" role="menu" aria-label="Account">
          <div className="acct-head">
            <strong>{name}</strong>
            <span>
              {signedIn
                ? me?.profile?.username
                  ? `@${me.profile.username}`
                  : maskEmail(me?.email)
                : 'Bills stay on this phone'}
            </span>
          </div>
          {signedIn ? (
            <>
              <Link
                ref={first}
                to="/settings"
                role="menuitem"
                className="acct-item"
                onClick={() => setOpen(false)}
              >
                <Icon name="user" size={18} /> Account
              </Link>
              <Link to="/settings/plan" role="menuitem" className="acct-item" onClick={() => setOpen(false)}>
                <Icon name="receipt" size={18} /> Plan
              </Link>
              <span className="acct-sep" aria-hidden="true" />
              <button
                type="button"
                role="menuitem"
                className="acct-item acct-item--danger"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  await signOut();
                  navigate('/', { replace: true });
                }}
              >
                <Icon name="logout" size={18} /> {busy ? 'Signing out…' : 'Sign out'}
              </button>
            </>
          ) : (
            <>
              <Link
                ref={first}
                to="/signin?next=/history"
                role="menuitem"
                className="acct-item"
                onClick={() => setOpen(false)}
              >
                <Icon name="key" size={18} /> Sign in
              </Link>
              <Link
                to="/signup?next=/history"
                role="menuitem"
                className="acct-item"
                onClick={() => setOpen(false)}
              >
                <Icon name="user" size={18} /> Create a free account
              </Link>
              <span className="acct-sep" aria-hidden="true" />
              <Link
                to="/settings?end=1"
                role="menuitem"
                className="acct-item acct-item--danger"
                onClick={() => setOpen(false)}
              >
                <Icon name="logout" size={18} /> End guest session
              </Link>
            </>
          )}
        </div>
      )}
    </div>
  );
}
