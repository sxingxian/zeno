import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router';
import { knownQuota, useManualEntry } from '../lib/quota';
import { useUpload } from '../lib/upload';
import type { Quota } from '../lib/types';
import { useInDesk } from './desk';
import { OutOfScansSheet } from './EarnScans';
import { Icon, type IconName } from './Icon';
import { PhotoInput } from './PhotoInput';

const TABS: { to: string; icon: IconName; label: string }[] = [
  { to: '/home', icon: 'home', label: 'Home' },
  { to: '/bills', icon: 'bill', label: 'Bills' },
  { to: '/friends', icon: 'people', label: 'Friends' },
];

/** The three main pages, and the round button that adds a bill. */
export function TabBar() {
  const { pathname } = useLocation();
  if (useInDesk()) return null; // the desktop sidebar is the navigation
  const at = TABS.findIndex((t) => pathname.startsWith(t.to));
  return (
    <>
      <div className="tab-fade" aria-hidden="true" />
      <nav className="tabbar" aria-label="Main">
        {/* The glass lens under the current tab (iOS only; hidden elsewhere by CSS). */}
        <span
          className="tab-lens"
          aria-hidden="true"
          data-hidden={at < 0 ? '' : undefined}
          style={{ '--i': Math.max(0, at) } as CSSProperties}
        />
        {TABS.map((t) => (
          <NavLink key={t.to} to={t.to} className="tab">
            <Icon name={t.icon} size={22} />
            <span>{t.label}</span>
          </NavLink>
        ))}
      </nav>
      <AddButton />
    </>
  );
}

/** Scan, Upload or Type it in. */
function AddButton() {
  const navigate = useNavigate();
  const typeIn = useManualEntry();
  const upload = useUpload();
  const [open, setOpen] = useState(false);
  const [outOfScans, setOutOfScans] = useState<Quota | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const photos = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('button') ?? [])];
    items()[0]?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
      if (e.key === 'Tab') setOpen(false);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const list = items();
        const i = list.indexOf(document.activeElement as HTMLElement);
        list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  /** No scans left: offer the choices (an ad for more, Plus, type it in), never the camera. */
  function withScans(go: () => void) {
    setOpen(false);
    const q = knownQuota();
    if (q?.remaining === 0) setOutOfScans(q);
    else go();
  }

  return (
    <>
      {open && <div className="add-veil" onClick={() => setOpen(false)} />}
      {open && (
        <div ref={menu} id="add-menu" className="add-menu" role="menu" aria-label="Add a bill">
          <button
            type="button"
            role="menuitem"
            className="add-item"
            onClick={() => withScans(() => navigate('/scan'))}
          >
            <Icon name="frame" size={24} /> Scan
          </button>
          <button
            type="button"
            role="menuitem"
            className="add-item"
            onClick={() => withScans(() => photos.current?.click())}
          >
            <Icon name="gallery" size={24} /> Upload
          </button>
          <button
            type="button"
            role="menuitem"
            className="add-item"
            onClick={() => {
              setOpen(false);
              typeIn(null);
            }}
          >
            <Icon name="pencil" size={24} /> Type it in
          </button>
        </div>
      )}
      <button
        ref={button}
        type="button"
        className="add-btn"
        aria-label={open ? 'Close' : 'Add a bill'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? 'add-menu' : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="plus" size={27} stroke={2.2} />
      </button>
      <PhotoInput ref={photos} onPick={upload} />
      <OutOfScansSheet open={!!outOfScans} onClose={() => setOutOfScans(null)} quota={outOfScans} />
    </>
  );
}
