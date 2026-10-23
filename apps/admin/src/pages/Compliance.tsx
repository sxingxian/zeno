import { useEffect, useState } from 'react';
import { ACTION_LABEL, Notice, PageTitle, ReasonDialog, fmtDate, fmtDateTime } from '../components';
import { ROLE_LABEL, type Role } from '../lib/clients';
import { api } from '../lib/clients';
import { apiError } from '../lib/errors';

interface Req {
  id: string;
  user_id: string | null;
  contact_email: string | null;
  kind: 'access' | 'correction' | 'deletion' | 'withdrawal';
  status: 'received' | 'in_progress' | 'done' | 'rejected';
  due_at: string;
  notes: string | null;
  created_at: string;
  closed_at: string | null;
}
interface Entry {
  id: number;
  actor_id: string | null;
  actor_role: string | null;
  actor_email?: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  reason: string | null;
  created_at: string;
}

const KIND: Record<Req['kind'], string> = {
  access: 'How my data is used',
  correction: 'Correct my data',
  deletion: 'Delete my data',
  withdrawal: 'Withdraw consent',
};
const STATUS: Record<Req['status'], { label: string; tone: string }> = {
  received: { label: 'Received', tone: 'z-chip--warn' },
  in_progress: { label: 'In progress', tone: 'z-chip--warn' },
  done: { label: 'Done', tone: 'z-chip--good' },
  rejected: { label: 'Closed', tone: '' },
};

function actionLabel(a: string): string {
  if (a.startsWith('pdpa.')) return 'Updated a PDPA request';
  return ACTION_LABEL[a] ?? a;
}

function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function CompliancePage() {
  const [reqs, setReqs] = useState<Req[] | null>(null);
  const [log, setLog] = useState<Entry[]>([]);
  const [more, setMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Req | null>(null);
  const [next, setNext] = useState<Req['status']>('in_progress');
  const [notes, setNotes] = useState('');
  const [confirm, setConfirm] = useState(false);

  async function loadLog(before?: number) {
    const r = await api.get<{ entries: Entry[] }>(`/v1/admin/audit${before ? `?before=${before}` : ''}`);
    setLog((l) => (before ? [...l, ...r.entries] : r.entries));
    setMore(r.entries.length === 100);
  }
  async function load() {
    const r = await api.get<{ requests: Req[] }>('/v1/admin/pdpa');
    setReqs(r.requests);
    await loadLog();
  }
  useEffect(() => {
    load().catch((e) => setError(apiError(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function exportCsv() {
    const head = ['time_sgt', 'actor_role', 'actor', 'action', 'target_type', 'target_id', 'reason'];
    const lines = log.map((e) =>
      [
        fmtDateTime(e.created_at),
        e.actor_role ?? '',
        e.actor_email ?? e.actor_id ?? '',
        e.action,
        e.target_type ?? '',
        e.target_id ?? '',
        e.reason ?? '',
      ]
        .map(csvCell)
        .join(','),
    );
    const blob = new Blob([[head.join(','), ...lines].join('\r\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `zeno-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  return (
    <div className="page">
      <PageTitle
        title="PDPA and audit log"
        sub="Requests must be answered within 30 days. The audit log is append-only: entries can’t be edited or deleted, including by Owners."
      />
      <Notice error={error} />
      <div className="grid2 wide-left">
        <section className="z-card">
          <div className="card-head">
            <h2 className="card-title">Requests from users</h2>
          </div>
          {reqs === null ? (
            <span className="z-spinner" role="status" aria-label="Loading" />
          ) : reqs.length === 0 ? (
            <p className="z-muted">No requests.</p>
          ) : (
            <div className="z-scroll-x">
              <table className="z-table">
                <thead>
                  <tr>
                    <th scope="col">Request</th>
                    <th scope="col">Received</th>
                    <th scope="col">Due</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {reqs.map((r) => {
                    const overdue = !r.closed_at && Date.parse(r.due_at) < Date.now();
                    return (
                      <tr
                        key={r.id}
                        aria-selected={selected?.id === r.id}
                        className={`clickable${selected?.id === r.id ? ' is-selected' : ''}`}
                        onClick={() => {
                          setSelected(r);
                          setNotes(r.notes ?? '');
                          setNext(r.status === 'received' ? 'in_progress' : r.status);
                        }}
                      >
                        <td>
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => {
                              setSelected(r);
                              setNotes(r.notes ?? '');
                              setNext(r.status === 'received' ? 'in_progress' : r.status);
                            }}
                          >
                            {KIND[r.kind]}
                          </button>
                          <span className="sub">{r.contact_email ?? 'Deleted account'}</span>
                        </td>
                        <td>{fmtDate(r.created_at)}</td>
                        <td className={overdue ? 'warn' : ''}>{r.closed_at ? '—' : fmtDate(r.due_at)}</td>
                        <td>
                          <span className={`z-chip ${STATUS[r.status].tone}`}>{STATUS[r.status].label}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section className="z-card z-stack detail">
          {selected ? (
            <>
              <h2 className="card-title">{KIND[selected.kind]}</h2>
              <p className="small z-muted">
                From {selected.contact_email ?? 'a deleted account'} · received{' '}
                {fmtDateTime(selected.created_at)}
                {selected.user_id && <> · account {selected.user_id.slice(0, 8)}…</>}
              </p>
              {selected.kind === 'deletion' && (
                <p className="z-note small">
                  Users can delete their own account in Account › Your data. If they can’t, confirm who they
                  are first, then ask an engineer to run the deletion and record it here.
                </p>
              )}
              <label className="z-field" htmlFor="pdpa-status">
                Status
                <select
                  id="pdpa-status"
                  className="z-select"
                  value={next}
                  onChange={(e) => setNext(e.target.value as Req['status'])}
                >
                  <option value="received">Received</option>
                  <option value="in_progress">In progress</option>
                  <option value="done">Done</option>
                  <option value="rejected">Closed without action</option>
                </select>
              </label>
              <label className="z-field" htmlFor="pdpa-notes">
                Notes
                <textarea
                  id="pdpa-notes"
                  className="z-textarea"
                  maxLength={2000}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </label>
              <button type="button" className="z-btn z-btn--block" onClick={() => setConfirm(true)}>
                Update request
              </button>
            </>
          ) : (
            <p className="detail-empty">Choose a request to see and update it.</p>
          )}
        </section>
      </div>
      <section className="z-card">
        <div className="card-head">
          <h2 className="card-title">Audit log</h2>
          <button
            type="button"
            className="z-btn z-btn--xs z-btn--quiet"
            onClick={exportCsv}
            disabled={log.length === 0}
          >
            Export CSV
          </button>
        </div>
        <div className="z-scroll-x">
          <table className="z-table">
            <thead>
              <tr>
                <th scope="col">Time (SGT)</th>
                <th scope="col">Who</th>
                <th scope="col">Action</th>
                <th scope="col">Target</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {log.map((e) => (
                <tr key={e.id}>
                  <td className="nowrap">{fmtDateTime(e.created_at)}</td>
                  <td>
                    {e.actor_email ?? (e.actor_id ? `${e.actor_id.slice(0, 8)}…` : 'System')}
                    <span className="sub">
                      {e.actor_role ? (ROLE_LABEL[e.actor_role as Role] ?? e.actor_role) : 'Automatic'}
                    </span>
                  </td>
                  <td>{actionLabel(e.action)}</td>
                  <td className="small">
                    {e.target_type ?? ''}
                    {e.target_id && <span className="sub">{e.target_id}</span>}
                  </td>
                  <td className="small">{e.reason ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {more && log.length > 0 && (
          <button
            type="button"
            className="z-btn z-btn--sm z-btn--quiet"
            onClick={() => loadLog(log[log.length - 1]?.id).catch((e) => setError(apiError(e)))}
          >
            Load older
          </button>
        )}
      </section>
      <ReasonDialog
        open={confirm}
        title="Update PDPA request"
        onCancel={() => setConfirm(false)}
        onConfirm={async (reason) => {
          if (!selected) return;
          try {
            await api.patch(`/v1/admin/pdpa/${selected.id}`, {
              status: next,
              notes: notes.trim() || undefined,
              reason,
            });
            setConfirm(false);
            setSelected(null);
            await load();
          } catch (e) {
            setConfirm(false);
            setError(apiError(e));
          }
        }}
      />
    </div>
  );
}
