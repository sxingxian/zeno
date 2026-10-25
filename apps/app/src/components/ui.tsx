import { Monkey } from '@zeno/ui';
import { personColour, personColourVar } from '@zeno/tokens';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { Icon, type IconName } from './Icon';
import { useDeskTop, useInDesk } from './desk';
import { knownQuota } from '../lib/quota';
import { handOverPhoto } from '../lib/receipt-detect';
import type { Quota } from '../lib/types';
import { OutOfScansSheet } from './EarnScans';

export function initialOf(name: string): string {
  return (name.trim()[0] ?? '?').toUpperCase();
}

/**
 * Profile picture, or a coloured initial when there is none (or it fails to
 * load). Colour is never the only cue: the name is always shown nearby.
 */
export function Avatar({
  name,
  colourIndex,
  size = 34,
  src,
  onZeno = false,
  paid = false,
}: {
  name: string;
  colourIndex: number;
  size?: number;
  src?: string | null;
  /** Adds the Zeno badge on the corner: this person has a Zeno account. */
  onZeno?: boolean;
  /** Adds the card badge on the top-left corner: this person paid the bill. */
  paid?: boolean;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const showImg = !!src && broken !== src;
  const face = (
    <span
      className={`z-avatar${showImg ? ' z-avatar--img' : ''}`}
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.53,
        background: personColourVar(colourIndex),
      }}
    >
      {showImg ? (
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setBroken(src)}
        />
      ) : (
        initialOf(name)
      )}
    </span>
  );
  if (!onZeno && !paid) return face;
  const badge = Math.round(Math.max(16, size * 0.55));
  return (
    <span className="z-avatar-wrap" style={{ width: size, height: size }}>
      {face}
      {paid && <PaidBadge size={badge} />}
      {onZeno && <ZenoBadge size={badge} />}
    </span>
  );
}

/**
 * The little card on the top-left of someone's picture: they paid the bill, so
 * everyone else owes them. Kept opposite the Zeno badge so the two never clash.
 */
export function PaidBadge({ size = 18, inline = false }: { size?: number; inline?: boolean }) {
  return (
    <span
      className={`paid-badge${inline ? ' paid-badge--inline' : ''}`}
      role="img"
      aria-label="Paid the bill"
      title="Paid the bill"
      style={{ width: size, height: size }}
    >
      <Icon name="card" size={Math.round(size * 0.62)} stroke={2.4} />
    </span>
  );
}

/**
 * The little Zeno monkey on the corner of someone's picture: they have a Zeno
 * account, so the bill shows up in their app. Deliberately not a tick, so it
 * never reads as "paid" or "verified".
 */
export function ZenoBadge({ size = 18, inline = false }: { size?: number; inline?: boolean }) {
  const art = size - 3;
  return (
    <span
      className={`zeno-badge${inline ? ' zeno-badge--inline' : ''}`}
      role="img"
      aria-label="On Zeno"
      title="On Zeno"
      style={{ width: size, height: size }}
    >
      <Monkey width={art} height={art} className="only-day" />
      <Monkey width={art} height={art} night className="only-night" />
    </span>
  );
}

/**
 * The paid tick at the end of a "who owes what" row: an empty circle until
 * they've paid, then filled green with a tick. Read-only when `onToggle` is
 * left out (someone viewing a bill they don't own). The payer's is always
 * ticked and can't be undone (`payer`).
 */
export function PaidTick({
  paid,
  name,
  onToggle,
  payer = false,
}: {
  paid: boolean;
  name: string;
  onToggle?: () => void;
  payer?: boolean;
}) {
  if (payer || !onToggle) {
    return paid || payer ? (
      <span
        className="paid-tick is-paid is-static"
        role="img"
        aria-label={payer ? `${name} paid the bill` : `${name} has paid`}
        title={payer ? 'Paid the bill' : 'Paid'}
      >
        <Icon name="check" size={20} stroke={2.4} />
      </span>
    ) : (
      <span className="paid-tick-space" aria-hidden="true" />
    );
  }
  return (
    <button
      type="button"
      className={`paid-tick${paid ? ' is-paid' : ''}`}
      aria-pressed={paid}
      aria-label={`${name} paid`}
      title={paid ? 'Paid. Tap to undo' : 'Mark as paid'}
      onClick={onToggle}
    >
      {paid ? <Icon name="check" size={20} stroke={2.4} /> : null}
    </button>
  );
}

/** Someone in a draft who has (or will be linked to) a Zeno account. */
export function isOnZeno(p: {
  isOwner?: boolean;
  linked?: boolean;
  friendId?: string;
  username?: string;
}): boolean {
  return !p.isOwner && !!(p.linked || p.friendId || p.username);
}

export function tintVar(colourIndex: number): string {
  return personColourVar(colourIndex, true);
}

export { personColour };

const STEPS = ['Scan', 'Check', 'Split', 'Share'] as const;

/** Top bar for the scan → check → split → share flow. */
export function FlowHeader({
  title,
  step,
  backTo,
  onBack,
  action,
}: {
  title: string;
  step?: number;
  backTo?: string;
  /** Custom Back (e.g. return to the bill being edited). */
  onBack?: () => void;
  action?: ReactNode;
}) {
  const navigate = useNavigate();
  const desk = useInDesk();
  if (desk)
    return (
      <DeskFlowHead
        title={title}
        step={step}
        action={action}
        onBack={() => (onBack ? onBack() : backTo ? navigate(backTo) : navigate(-1))}
      />
    );
  return (
    <header className="flow-header">
      <div className="z-between">
        <button
          type="button"
          className="z-icon-btn glass"
          aria-label="Back"
          onClick={() => (onBack ? onBack() : backTo ? navigate(backTo) : navigate(-1))}
        >
          <Icon name="back" />
        </button>
        <h1 className="flow-title">{title}</h1>
        {action ?? <span style={{ width: 44 }} />}
      </div>
      {step != null && <Steps step={step} />}
    </header>
  );
}

/** Desktop form of the flow header: breadcrumb and steps in the top bar, the standard page header below. */
function DeskFlowHead({
  title,
  step,
  action,
  onBack,
}: {
  title: string;
  step?: number;
  action?: ReactNode;
  onBack: () => void;
}) {
  useDeskTop(
    [{ label: 'Receipts', to: '/receipts' }, { label: title }],
    step != null ? <Steps step={step} skipScan /> : undefined,
  );
  return (
    <header className="desk-head desk-flow-head">
      <div className="desk-head-text">
        <button type="button" className="desk-back" onClick={onBack}>
          <Icon name="back" size={16} /> Back
        </button>
        <h1 className="z-display desk-title">{title}</h1>
      </div>
      {action && <div className="desk-actions">{action}</div>}
    </header>
  );
}

/** The 4-step bar (Scan · Check · Split · Share), the same on every step screen. */
export function Steps({
  step,
  onDark = false,
  skipScan = false,
}: {
  step: number;
  onDark?: boolean;
  /** Desktop: there is no camera, so the steps are Check · Split · Share. */
  skipScan?: boolean;
}) {
  const list = skipScan ? STEPS.slice(1) : STEPS;
  const at = skipScan ? step - 1 : step;
  return (
    <ol
      className={`steps${onDark ? ' steps--dark' : ''}${skipScan ? ' steps--3' : ''}`}
      aria-label="Progress"
    >
      {list.map((s, i) => (
        <li key={s} aria-current={i === at ? 'step' : undefined} data-done={i <= at}>
          <span />
          {s}
        </li>
      ))}
    </ol>
  );
}

/** Settings sub-pages: "‹ Settings" and a large serif title, as in the Appearance mockup. */
export function SubHeader({
  title,
  back = '/settings',
  backLabel = 'Settings',
}: {
  title: string;
  back?: string;
  backLabel?: string;
}) {
  const desk = useInDesk();
  // On desktop the account section list and breadcrumb replace "‹ Settings".
  if (desk) return <h2 className="acc-title">{title}</h2>;
  return (
    <header className="sub-header">
      <Link to={back} className="sub-back">
        <Icon name="back" size={18} />
        {backLabel}
      </Link>
      <h1 className="z-display sub-title">{title}</h1>
    </header>
  );
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="page-header z-between">
      <h1 className="z-display page-title">{title}</h1>
      {children}
    </header>
  );
}

/** Bottom sheet built on <dialog>: focus trap, Esc to close and inert background for free. */
export function Sheet({
  open,
  onClose,
  title,
  hideTitle = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  /** The content brings its own heading; the title still names the dialog. */
  hideTitle?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-label={title}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {open && (
        <div className="sheet-body">
          <span className="grabber" aria-hidden="true" />
          {hideTitle ? (
            <button
              type="button"
              className="z-icon-btn sheet-close sheet-close--float"
              aria-label="Close"
              onClick={onClose}
            >
              <Icon name="close" />
            </button>
          ) : (
            <div className="z-between sheet-head">
              <h2 className="z-display sheet-title">{title}</h2>
              <button type="button" className="z-icon-btn sheet-close" aria-label="Close" onClick={onClose}>
                <Icon name="close" />
              </button>
            </div>
          )}
          {children}
        </div>
      )}
    </dialog>
  );
}

export function TabBar() {
  const { pathname } = useLocation();
  const desk = useInDesk();
  const [outOfScans, setOutOfScans] = useState<Quota | null>(null);
  const navigate = useNavigate();
  const photos = useRef<HTMLInputElement>(null);
  // The glass lens under the current tab (iOS only; hidden elsewhere by CSS).
  const at = pathname.startsWith('/history') ? 0 : -1;
  if (desk) return null; // the desktop sidebar is the navigation
  return (
    <nav className="tabbar" aria-label="Main">
      <span
        className="tab-lens"
        aria-hidden="true"
        data-hidden={at < 0 ? '' : undefined}
        style={{ '--i': Math.max(0, at) } as CSSProperties}
      />
      <TabLink to="/history" icon="bill" label="History" />
      <Link
        to="/scan"
        className="tab-scan"
        aria-label="Scan a receipt"
        onClick={(e) => {
          // No scans left: offer the choices (an ad for more, Plus, type it in), never the camera.
          const q = knownQuota();
          if (q?.remaining === 0) {
            e.preventDefault();
            setOutOfScans(q);
          }
        }}
      >
        <Icon name="frame" size={26} stroke={1.9} />
      </Link>
      {/* Photos: pick a receipt from the phone and read it straight away. */}
      <button
        type="button"
        className="tab tab-btn"
        aria-label="Scan a receipt from your photos"
        onClick={() => {
          const q = knownQuota();
          if (q?.remaining === 0) setOutOfScans(q);
          else photos.current?.click();
        }}
      >
        <Icon name="gallery" size={22} />
        <span>Photos</span>
      </button>
      <input
        ref={photos}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        className="z-sr"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          handOverPhoto(file);
          navigate('/scan');
        }}
      />
      <OutOfScansSheet open={!!outOfScans} onClose={() => setOutOfScans(null)} quota={outOfScans} />
    </nav>
  );
}

function TabLink({ to, icon, label }: { to: string; icon: IconName; label: string }) {
  return (
    <NavLink to={to} className="tab">
      <Icon name={icon} size={22} />
      <span>{label}</span>
    </NavLink>
  );
}

/** Full-screen wait: Zeno breathing, with words saying what's happening. */
export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="center-fill loader" role="status">
      <span className="loader-zeno" aria-hidden="true">
        <Monkey width={56} height={56} />
      </span>
      <span className="loader-dots">
        {label}
        <span aria-hidden="true">…</span>
      </span>
    </div>
  );
}

/** Placeholder rows shaped like the list that's loading (history, bills). */
export function SkeletonList({ rows = 5, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <ul className="plain-list skel-list" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="skel-item">
          <span className="skel skel--round" />
          <span className="skel-lines">
            <span className="skel" style={{ width: `${48 + ((i * 17) % 30)}%` }} />
            <span className="skel skel--sm" style={{ width: `${30 + ((i * 11) % 20)}%` }} />
          </span>
          <span className="skel skel--amt" />
        </li>
      ))}
    </ul>
  );
}

export function ErrorNote({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="z-note z-note--warn" role="alert">
      {message}
    </p>
  );
}

/** Six-digit code field (email or authenticator). */
export function CodeInput({
  value,
  onChange,
  label,
  id,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  id: string;
}) {
  return (
    <label className="z-field" htmlFor={id}>
      {label}
      <input
        id={id}
        className="z-input code-input"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={6}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
      />
    </label>
  );
}
