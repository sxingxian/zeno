import { Monkey } from '@zeno/ui';
import { personColour, personColourVar } from '@zeno/tokens';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { Icon } from './Icon';
import { useInDesk } from './desk';
import { tintOf } from './people';
import { useGoBack } from '../lib/back';
import { useSession } from '../lib/session';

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
  return tintOf(colourIndex);
}

export { personColour };

const STEPS = ['Scan', 'Check', 'Split', 'Share'] as const;

/** The top of every page below the main ones: Back, where you are in making a bill, one action, then the title. */
export function FlowHeader({
  title,
  sub,
  step,
  backTo,
  onBack,
  action,
  above,
  children,
}: {
  title?: string;
  sub?: ReactNode;
  step?: number;
  backTo?: string;
  /** Custom Back (e.g. return to the bill being edited). */
  onBack?: () => void;
  action?: ReactNode;
  /** More of the top, under the title. */
  children?: ReactNode;
  /** Over the title, such as who added you. */
  above?: ReactNode;
}) {
  const navigate = useNavigate();
  const backToScreen = useGoBack();
  const goBack = () => (onBack ? onBack() : backTo ? backToScreen(backTo) : navigate(-1));
  const desk = useInDesk();
  if (desk)
    return (
      <DeskFlowHead title={title ?? ''} sub={sub} step={step} action={action} onBack={goBack}>
        {children}
      </DeskFlowHead>
    );
  return (
    <header className="flow-header">
      <div className="head-row">
        <button type="button" className="z-icon-btn" aria-label="Back" onClick={goBack}>
          <Icon name="back" size={21} />
        </button>
        {step != null && <Steps step={step} />}
        {action ?? <span style={{ width: 44 }} />}
      </div>
      {title && (
        <div className="head-title">
          {above}
          <h1>{title}</h1>
          {sub && <p>{sub}</p>}
          {children}
        </div>
      )}
    </header>
  );
}

/** The same on a computer: inside the page, beside the sidebar. */
function DeskFlowHead({
  title,
  sub,
  step,
  action,
  onBack,
  children,
}: {
  title: string;
  sub?: ReactNode;
  step?: number;
  action?: ReactNode;
  onBack: () => void;
  children?: ReactNode;
}) {
  return (
    <header className="desk-head desk-flow-head">
      <div className="desk-head-text">
        <button type="button" className="desk-back" onClick={onBack}>
          <Icon name="back" size={16} /> Back
        </button>
        <h1 className="z-display desk-title">{title}</h1>
        {sub && <p className="desk-sub">{sub}</p>}
        {children}
      </div>
      <div className="desk-actions">
        {step != null && <Steps step={step} />}
        {action}
      </div>
    </header>
  );
}

/** How far along a bill is (Scan, Check, Split, Share), as four marks. */
export function Steps({ step, onDark = false }: { step: number; onDark?: boolean }) {
  return (
    <ol className={`steps${onDark ? ' steps--dark' : ''}`} aria-label="Progress">
      {STEPS.map((s, i) => (
        <li key={s} aria-current={i === step ? 'step' : undefined} data-done={i <= step}>
          <span />
          {s}
        </li>
      ))}
    </ol>
  );
}

/** Account pages: Back and a large title. */
export function SubHeader({
  title,
  sub,
  back = '/settings',
  onBack,
  side,
  children,
}: {
  title: string;
  sub?: ReactNode;
  back?: string;
  /** Back to an earlier step on the same page. */
  onBack?: () => void;
  /** Beside the title, such as the Plus badge. */
  side?: ReactNode;
  children?: ReactNode;
}) {
  const desk = useInDesk();
  // On a computer the list of sections replaces Back.
  if (desk)
    return (
      <header className="acc-head">
        <div>
          <h2 className="acc-title">{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        {side}
      </header>
    );
  const arrow = <Icon name="back" size={21} />;
  return (
    <header className="flow-header">
      <div className="head-row">
        {onBack ? (
          <button type="button" className="z-icon-btn" aria-label="Back" onClick={onBack}>
            {arrow}
          </button>
        ) : (
          <Link to={back} className="z-icon-btn" aria-label="Back">
            {arrow}
          </Link>
        )}
      </div>
      <div className={`head-title${side ? ' has-side' : ''}`}>
        <div>
          <h1>{title}</h1>
          {sub && <p>{sub}</p>}
          {children}
        </div>
        {side}
      </div>
    </header>
  );
}

/** The top of Bills and Friends: a large title and the way to your account. */
export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="page-header z-between">
      <h1 className="z-display page-title">{title}</h1>
      {children ?? <MeLink />}
    </header>
  );
}

/** Your picture, in the corner of every main page: opens Account. */
export function MeLink() {
  const { me, signedIn } = useSession();
  const name = me?.profile?.display_name ?? me?.email ?? 'You';
  return (
    <Link
      to="/settings"
      className={`me-link${signedIn ? '' : ' is-guest'}`}
      aria-label={signedIn ? 'Your account' : 'Guest account'}
    >
      {signedIn ? (
        <Avatar name={name} colourIndex={0} size={40} src={me?.profile?.avatar_url} />
      ) : (
        <Icon name="user" size={21} />
      )}
    </Link>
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

/** Full-screen wait: Zeno breathing, with words saying what's happening. */
/** Something to turn on or off, with the words on the left. */
export function SwitchRow({
  label,
  sub,
  on,
  busy = false,
  onChange,
}: {
  label: string;
  sub?: ReactNode;
  on: boolean;
  busy?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="switch-row">
      <span className="tick-text">
        <strong>{label}</strong>
        {sub && <span>{sub}</span>}
      </span>
      <button
        type="button"
        role="switch"
        className="z-switch"
        aria-checked={on}
        aria-label={label}
        disabled={busy}
        onClick={() => onChange(!on)}
      />
    </div>
  );
}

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
