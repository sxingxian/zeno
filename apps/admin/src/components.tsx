import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Every change asks why. The reason goes into the append-only audit log. */
export function ReasonDialog({
  open,
  title,
  summary,
  confirmLabel = 'Save change',
  danger = false,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  summary?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => Promise<void> | void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setReason('');
      d.showModal();
    }
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="modal" onClose={onCancel} aria-label={title}>
      <form
        className="z-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (reason.trim().length < 3) return;
          setBusy(true);
          try {
            await onConfirm(reason.trim());
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2 className="modal-title">{title}</h2>
        {summary}
        <label className="z-field" htmlFor="reason">
          Reason (saved in the audit log)
          <textarea
            id="reason"
            className="z-textarea"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required
            autoFocus
          />
        </label>
        <div className="z-row modal-actions">
          <button type="button" className="z-btn z-btn--quiet" onClick={onCancel}>
            Cancel
          </button>
          <button
            className={`z-btn ${danger ? 'z-btn--danger' : ''}`}
            disabled={busy || reason.trim().length < 3}
          >
            {confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** A yes/no question before something that can't be undone. */
export function ConfirmDialog({
  open,
  title,
  confirm,
  danger,
  children,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  confirm: string;
  danger?: boolean;
  children?: ReactNode;
  onCancel: () => void;
  onConfirm: () => Promise<void> | void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="modal" onClose={onCancel} aria-label={title}>
      <div className="z-stack">
        <h2 className="modal-title">{title}</h2>
        {children}
        <div className="z-row modal-actions">
          <button type="button" className="z-btn z-btn--quiet" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className={`z-btn ${danger ? 'z-btn--danger' : ''}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirm}
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function PageTitle({
  title,
  sub,
  children,
}: {
  title: string;
  sub?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <h1 className="z-display page-title">{title}</h1>
        {sub && <p className="z-muted page-sub">{sub}</p>}
      </div>
      {children}
    </div>
  );
}

export function Notice({ error, ok }: { error?: string | null; ok?: string | null }) {
  if (error)
    return (
      <p className="z-note z-note--warn" role="alert">
        {error}
      </p>
    );
  if (ok)
    return (
      <p className="z-note z-note--good" role="status">
        {ok}
      </p>
    );
  return null;
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-SG', {
    timeZone: 'Asia/Singapore',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-SG', {
    timeZone: 'Asia/Singapore',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

const ICONS: Record<string, string> = {
  overview: 'M4 20h16M7 16V10M12 16V5M17 16v-4',
  users:
    'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c.6-3.4 3-5.5 6-5.5s5.4 2.1 6 5.5M16 4.5a3.3 3.3 0 0 1 0 6.4M18.5 14.8c1.4.8 2.3 2.4 2.5 5.2',
  tag: 'M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1.5 1.5 0 0 1 0 2.1l-6.2 6.2a1.5 1.5 0 0 1-2.1 0zM8 8h.01',
  card: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18M7 15h4',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4M4 12h14',
  shield: 'M12 3l7.5 3v5.5c0 4.6-3.2 8.3-7.5 9.5-4.3-1.2-7.5-4.9-7.5-9.5V6zM8.8 12.2l2.2 2.2 4.4-4.6',
  team: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 21c.8-4 3.8-6.5 7.5-6.5s6.7 2.5 7.5 6.5',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  check: 'M5 12.5l4.2 4.2L19 7',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  ad: 'M4 6h16v12H4zM7.5 15l2-6 2 6M8.2 13h2.6M14 9v6h1.5a3 3 0 0 0 0-6z',
  doc: 'M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h7',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  plus: 'M12 5v14M5 12h14',
};

/** Line icons for the admin (decorative). */
export function Icon({ name, size = 18 }: { name: keyof typeof ICONS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d={ICONS[name] ?? ''}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Staff-facing audit action names. */
export const ACTION_LABEL: Record<string, string> = {
  'limits.update': 'Changed scan limits',
  'settings.update': 'Changed a setting',
  'prices.update': 'Changed Plus prices',
  'prices.sync': 'Synced prices to Stripe',
  'stripe.mode': 'Changed Stripe mode',
  'lifetime_sale.update': 'Set the lifetime sale',
  'lifetime_sale.close': 'Closed the lifetime sale',
  'users.list': 'Listed accounts',
  'users.lookup': 'Looked up an account',
  'entitlement.set': 'Changed a plan',
  'mfa.reset': 'Reset two-factor',
  'promo.create': 'Created a promo code',
  'promo.activate': 'Turned on a promo code',
  'promo.deactivate': 'Paused a promo code',
  'pdpa.update': 'Updated a PDPA request',
  'admin.invite': 'Invited staff',
  'admin.invite_accepted': 'Accepted a staff invite',
  'admin.remove': 'Removed staff',
  'legal.draft_started': 'Started a legal page draft',
  'legal.draft_discarded': 'Discarded a legal page draft',
  'legal.publish': 'Published a legal page',
  'legal.emails_pause': 'Paused notice emails',
  'legal.emails_resume': 'Resumed notice emails',
  'legal.undelivered_export': 'Downloaded undelivered notices',
  'faq.publish': 'Published the FAQ',
  'faq.draft_discarded': 'Discarded FAQ changes',
};

/** Placeholder rows while a table loads (shapes, not a spinner). */
export function SkeletonRows({ rows = 5, cols = 4 }: { rows?: number; cols?: number }) {
  return (
    <div className="skel-table" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="skel-row">
          {Array.from({ length: cols }, (_, c) => (
            <span key={c} className="skel" style={{ width: `${c === 0 ? 34 : 14 + ((r + c) % 3) * 6}%` }} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Placeholder KPI cards for the overview. */
export function SkeletonKpis({ count = 6 }: { count?: number }) {
  return (
    <div className="kpis" role="status" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="z-card kpi">
          <span className="skel" style={{ width: '55%' }} />
          <span className="skel skel--lg" style={{ width: '42%' }} />
          <span className="skel" style={{ width: '70%' }} />
        </div>
      ))}
    </div>
  );
}
