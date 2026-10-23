import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Notice, PageTitle } from '../components';
import { api } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';
import { apiError } from '../lib/errors';

interface Overview {
  users: number;
  paid: number;
  paid_test?: number;
  lifetime?: number;
  bills_7d: number;
  scans_today: Record<string, number>;
  outcomes_7d: Record<string, number>;
  median_latency_ms_7d: number | null;
  open_pdpa: number;
}

const OUTCOME: { key: string; label: string; tone: '' | 'is-warn' | 'is-muted' }[] = [
  { key: 'ok', label: 'Read cleanly', tone: '' },
  { key: 'needs_review', label: 'Read, totals to check', tone: '' },
  { key: 'unreadable', label: 'Couldn’t read', tone: 'is-warn' },
  { key: 'error', label: 'Reader failed (not counted)', tone: 'is-warn' },
  { key: 'limited', label: 'Over the limit', tone: 'is-muted' },
];

const n = (v: number) => v.toLocaleString('en-SG');
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—');

export function OverviewPage() {
  const { role } = useAdmin();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState<Date | null>(null);
  useEffect(() => {
    api
      .get<Overview>('/v1/admin/overview')
      .then((d) => {
        setData(d);
        setAt(new Date());
      })
      .catch((e) => setError(apiError(e)));
  }, []);

  const scans = data ? Object.values(data.scans_today).reduce((a, b) => a + b, 0) : 0;
  const total7 = data ? Object.values(data.outcomes_7d).reduce((a, b) => a + b, 0) : 0;
  const read7 = data ? (data.outcomes_7d.ok ?? 0) + (data.outcomes_7d.needs_review ?? 0) : 0;
  const attempted7 = total7 - (data?.outcomes_7d.limited ?? 0);
  const failed7 = data ? (data.outcomes_7d.unreadable ?? 0) + (data.outcomes_7d.error ?? 0) : 0;
  const latency = data?.median_latency_ms_7d;

  const alerts: { tone: 'warn' | ''; title: string; body: string; to?: string }[] = [];
  if (data) {
    if (data.open_pdpa > 0)
      alerts.push({
        tone: 'warn',
        title: `${data.open_pdpa} open PDPA ${data.open_pdpa === 1 ? 'request' : 'requests'}`,
        body: 'Each must be answered within 30 days of receipt.',
        to: can(role, 'owner', 'compliance') ? '/compliance' : undefined,
      });
    if (attempted7 > 20 && failed7 / attempted7 > 0.1)
      alerts.push({
        tone: 'warn',
        title: 'Many receipts couldn’t be read this week',
        body: `${pct(failed7, attempted7)} of scans failed. Failed scans don’t use anyone’s allowance; check the Workers AI model and quota.`,
      });
    if ((data.paid_test ?? 0) > 0)
      alerts.push({
        tone: '',
        title: `${data.paid_test} Plus ${data.paid_test === 1 ? 'account is' : 'accounts are'} on Stripe test mode`,
        body: 'Test purchases are left out of the Plus count above.',
        to: '/pricing',
      });
    if (alerts.length === 0)
      alerts.push({
        tone: '',
        title: 'Nothing needs you right now',
        body: 'No open requests and scans are healthy.',
      });
  }

  return (
    <div className="page">
      <PageTitle
        title="Overview"
        sub={
          <>
            Live counts
            {at
              ? ` · updated ${at.toLocaleTimeString('en-SG', { timeZone: 'Asia/Singapore', hour: '2-digit', minute: '2-digit', hour12: false })} SGT`
              : ''}
            . No receipt contents are shown anywhere in the admin portal.
          </>
        }
      />
      <Notice error={error} />
      {!data && !error && <span className="z-spinner" role="status" aria-label="Loading" />}
      {data && (
        <>
          <div className="kpis">
            <div className="z-card kpi">
              <span className="kpi-label">Scans today</span>
              <span className="kpi-value">{n(scans)}</span>
              <span className="kpi-sub">
                Web {n(data.scans_today.pwa ?? 0)} · iOS {n(data.scans_today.ios ?? 0)} · Android{' '}
                {n(data.scans_today.android ?? 0)}
              </span>
            </div>
            <div className="z-card kpi">
              <span className="kpi-label">Read successfully</span>
              <span className="kpi-value">{pct(read7, attempted7)}</span>
              <span className="kpi-sub">of scans, last 7 days</span>
            </div>
            <div className="z-card kpi">
              <span className="kpi-label">Scan time, median</span>
              <span className="kpi-value">{latency != null ? `${(latency / 1000).toFixed(1)} s` : '—'}</span>
              <span className="kpi-sub">last 7 days</span>
            </div>
            <div className="z-card kpi">
              <span className="kpi-label">Accounts</span>
              <span className="kpi-value">{n(data.users)}</span>
              <span className="kpi-sub">guests not counted</span>
            </div>
            <div className="z-card kpi">
              <span className="kpi-label">Plus members</span>
              <span className="kpi-value">{n(data.paid)}</span>
              <span className="kpi-sub">
                {pct(data.paid, data.users)} of accounts
                {data.lifetime ? ` · ${n(data.lifetime)} lifetime` : ''}
              </span>
            </div>
            <div className="z-card kpi">
              <span className="kpi-label">Bills saved</span>
              <span className="kpi-value">{n(data.bills_7d)}</span>
              <span className="kpi-sub">last 7 days</span>
            </div>
          </div>

          <div className="grid2 wide-left">
            <section className="z-card">
              <div className="card-head">
                <h2 className="card-title">Scan outcomes</h2>
                <span className="card-note">last 7 days · {n(total7)} scans</span>
              </div>
              {total7 === 0 ? (
                <p className="z-muted small">No scans yet.</p>
              ) : (
                <ul className="bars">
                  {OUTCOME.map((o) => {
                    const v = data.outcomes_7d[o.key] ?? 0;
                    const share = total7 ? (v / total7) * 100 : 0;
                    return (
                      <li key={o.key}>
                        <div className="bar-top">
                          <span>{o.label}</span>
                          <strong>
                            {n(v)} <span className="z-muted">· {share.toFixed(1)}%</span>
                          </strong>
                        </div>
                        <div
                          className="bar"
                          role="meter"
                          aria-label={o.label}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(share)}
                        >
                          <i className={o.tone} style={{ width: `${Math.max(share, v ? 1 : 0)}%` }} />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            <section className="z-card">
              <div className="card-head">
                <h2 className="card-title">Needs attention</h2>
              </div>
              {alerts.map((a) => (
                <div key={a.title} className={`alert ${a.tone ? 'alert--warn' : ''}`}>
                  <strong>{a.title}</strong>
                  {a.body}
                  {a.to && (
                    <>
                      {' '}
                      <Link to={a.to}>Open</Link>
                    </>
                  )}
                </div>
              ))}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
