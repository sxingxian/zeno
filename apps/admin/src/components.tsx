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
