import { useEffect, useState } from 'react';
import { PageTitle, Notice } from '../components';
import { api } from '../lib/clients';
import { apiError } from '../lib/errors';

interface Overview {
  users: number;
  paid: number;
  paid_test?: number;
  bills_7d: number;
  scans_today: Record<string, number>;
  outcomes_7d: Record<string, number>;
  median_latency_ms_7d: number | null;
  open_pdpa: number;
}

const OUTCOME: Record<string, string> = {
  ok: 'Read OK',
  needs_review: 'Read, totals to check',
  unreadable: 'Unreadable',
  limited: 'Over limit',
  error: 'Error',
};

export function OverviewPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .get<Overview>('/v1/admin/overview')
      .then(setData)
      .catch((e) => setError(apiError(e)));
  }, []);
  const scans = data ? Object.values(data.scans_today).reduce((a, b) => a + b, 0) : 0;
  const outcomes = data ? Object.entries(data.outcomes_7d) : [];
  const total7 = outcomes.reduce((a, [, n]) => a + n, 0);
  return (
    <div className="page">
      <PageTitle
        title="Overview"
        sub="Live counts. No receipt contents are shown anywhere in the admin portal."
      />
      <Notice error={error} />
      {data && (
        <>
          <div className="kpis">
            <div className="z-card kpi">
              <span className="z-muted small">Accounts</span>
              <span className="z-display kpi-value">{data.users.toLocaleString('en-SG')}</span>
            </div>
            <div className="z-card kpi">
              <span className="z-muted small">Plus subscribers</span>
              <span className="z-display kpi-value">{data.paid.toLocaleString('en-SG')}</span>
              <span className="z-muted small">
                {data.users ? ((data.paid / data.users) * 100).toFixed(1) : '0'}% of accounts
              </span>
            </div>
            <div className="z-card kpi">
              <span className="z-muted small">Scans today (SGT)</span>
              <span className="z-display kpi-value">{scans.toLocaleString('en-SG')}</span>
              <span className="z-muted small">
                PWA {data.scans_today.pwa ?? 0} · iOS {data.scans_today.ios ?? 0} · Android{' '}
                {data.scans_today.android ?? 0}
              </span>
            </div>
            <div className="z-card kpi">
              <span className="z-muted small">Bills saved, 7 days</span>
              <span className="z-display kpi-value">{data.bills_7d.toLocaleString('en-SG')}</span>
            </div>
          </div>
          <div className="grid2">
            <section className="z-card z-stack">
              <h2 className="card-title">Scan outcomes, last 7 days</h2>
              {total7 === 0 ? (
                <p className="z-muted small">No scans yet.</p>
              ) : (
                <table className="z-table">
                  <thead>
                    <tr>
                      <th scope="col">Outcome</th>
                      <th scope="col" className="num">
                        Scans
                      </th>
                      <th scope="col" className="num">
                        Share
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {outcomes.map(([k, n]) => (
                      <tr key={k}>
                        <td>{OUTCOME[k] ?? k}</td>
                        <td className="num z-mono">{n}</td>
                        <td className="num z-mono">{((n / total7) * 100).toFixed(1)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="z-muted small">
                Median OCR time:{' '}
                {data.median_latency_ms_7d != null
                  ? `${(data.median_latency_ms_7d / 1000).toFixed(1)} s`
                  : '—'}
              </p>
            </section>
            <section className="z-card z-stack">
              <h2 className="card-title">Needs attention</h2>
              <p>
                <strong>{data.open_pdpa}</strong> open PDPA {data.open_pdpa === 1 ? 'request' : 'requests'}.
                Each must be answered within 30 days.
              </p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
