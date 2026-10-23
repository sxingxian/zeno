import { formatMoney } from '@zeno/core';
import { ApiRequestError, DateField, Logo, errorMessage } from '@zeno/ui';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { Icon, type IconName } from '../components/Icon';
import { ErrorNote, Spinner } from '../components/ui';
import { api } from '../lib/clients';
import { addMonths, downloadBlob, formatDate, maskEmail, shortDay, todaySg } from '../lib/format';
import { useSession } from '../lib/session';
import type { BillDetail, MyBill } from '../lib/types';

interface ReportRow {
  date: string;
  place: string;
  category: string;
  currency: string;
  billTotalCents: number;
  myShareCents: number;
  paidByMe: boolean;
  status: string;
}

function apiError(e: unknown) {
  return errorMessage(e instanceof ApiRequestError ? e.code : 'network');
}

const NAV: { to: string; label: string; icon: IconName }[] = [
  { to: '/overview', label: 'Overview', icon: 'grid' },
  { to: '/receipts', label: 'Receipts', icon: 'receipt' },
  { to: '/splits', label: 'Splits', icon: 'people' },
  { to: '/reports', label: 'Reports', icon: 'chart' },
  { to: '/settings', label: 'Settings and privacy', icon: 'cog' },
];

/** Plus desktop frame: sidebar + content. */
export function DesktopLayout() {
  const { me, theme, setTheme } = useSession();
  const dark =
    theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  return (
    <div className="desk">
      <aside className="desk-side">
        <Link to="/overview" className="desk-logo" aria-label="Zeno overview">
          <Logo size={34} />
        </Link>
        <nav aria-label="Main" className="desk-nav">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} className="desk-link">
              <Icon name={n.icon} />
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="desk-plan z-card">
          <div className="z-between">
            <strong>Plus</strong>
            <span className="z-chip z-chip--good">Active</span>
          </div>
          {me?.entitlement?.currentPeriodEnd && (
            <p className="z-muted small">Renews {formatDate(me.entitlement.currentPeriodEnd)}</p>
          )}
          <Link to="/settings/plan" className="small">
            Manage plan
          </Link>
        </div>
        <button
          type="button"
          className="z-btn z-btn--sm z-btn--ghost"
          onClick={() => setTheme(dark ? 'light' : 'dark')}
          aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          <Icon name={dark ? 'sun' : 'moon'} size={18} /> {dark ? 'Light' : 'Dark'}
        </button>
      </aside>
      <main className="desk-main">
        <Outlet />
      </main>
    </div>
  );
}

/** Shown on a computer to accounts without Plus. */
export function DesktopGate() {
  const { me, isGuest, signedIn, signOut } = useSession();
  const navigate = useNavigate();
  return (
    <div className="gate">
      <header className="gate-top z-between">
        <Logo size={34} />
        {signedIn ? (
          <span className="z-muted small">
            Signed in as {maskEmail(me?.email)} · Free ·{' '}
            <button
              type="button"
              className="link-btn"
              onClick={async () => {
                await signOut();
                navigate('/', { replace: true });
              }}
            >
              Sign out
            </button>
          </span>
        ) : null}
      </header>
      <div className="gate-body">
        <section className="gate-copy">
          <h1 className="z-display gate-title">
            Zeno on your computer is part of <em>Plus</em>
          </h1>
          <p className="z-muted">
            {isGuest
              ? 'Zeno is made for your phone: scan a receipt with the camera and split it at the table.'
              : 'Your Free account works fully on your phone. Plus adds this desktop app for your dashboard, reports and longer history.'}
          </p>
          <div className="z-card gate-phone">
            <strong>Continue on your phone</strong>
            <p className="z-muted small">
              Visit <span className="z-mono">zenoapp.midnightpoetry.studio</span> on your phone.{' '}
              {signedIn ? 'Your history is already there.' : ''}
            </p>
          </div>
        </section>
        <section className="z-card gate-plus z-stack">
          <p className="z-eyebrow">Plus</p>
          <ul className="tick-list">
            <li>Desktop dashboard and spending insights</li>
            <li>PDF and CSV reports, emailed monthly</li>
            <li>More scans and longer history</li>
          </ul>
          {signedIn ? (
            <Link to="/settings/plan" className="z-btn z-btn--block">
              Upgrade to Plus
            </Link>
          ) : (
            <Link to="/signin?next=/settings/plan" className="z-btn z-btn--block">
              Sign in to upgrade
            </Link>
          )}
          {signedIn && (
            <Link to="/settings/plan" className="small center">
              Have a promo code?
            </Link>
          )}
        </section>
      </div>
    </div>
  );
}

function useReportRows(months: number) {
  const [rows, setRows] = useState<ReportRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const to = addMonths(todaySg(), 0);
    const tomorrow = new Date(`${to}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const toIso = tomorrow.toISOString().slice(0, 10);
    const from = `${addMonths(to, -(months - 1)).slice(0, 7)}-01`;
    api
      .get<{ rows: ReportRow[] }>(`/v1/reports?from=${from}&to=${toIso}&format=json`)
      .then((r) => setRows(r.rows))
      .catch((e) => {
        setError(apiError(e));
        setRows([]);
      });
  }, [months]);
  return { rows, error };
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: ReactNode }) {
  return (
    <div className="z-card kpi">
      <span className="z-muted small">{label}</span>
      <span className="z-display kpi-value">{value}</span>
      {sub && <span className="z-muted small">{sub}</span>}
    </div>
  );
}

/** One series, so no legend: the heading names it. Current month gets the only direct label. */
function MonthBars({
  data,
  currency,
}: {
  data: { key: string; label: string; cents: number }[];
  currency: string;
}) {
  const max = Math.max(1, ...data.map((d) => d.cents));
  const H = 160;
  return (
    <figure className="bars-fig">
      <div
        className="bars"
        role="img"
        aria-label={`Spending by month: ${data.map((d) => `${d.label} ${formatMoney(d.cents, currency)}`).join(', ')}`}
      >
        {data.map((d, i) => {
          const h = Math.max(d.cents > 0 ? 4 : 0, Math.round((d.cents / max) * H));
          const current = i === data.length - 1;
          return (
            <div
              key={d.key}
              className="bar-col"
              tabIndex={0}
              aria-label={`${d.label}: ${formatMoney(d.cents, currency)}`}
            >
              <span className="bar-tip" role="tooltip">
                {d.label}
                <strong>{formatMoney(d.cents, currency)}</strong>
              </span>
              {current && <span className="bar-value amt">{formatMoney(d.cents, currency)}</span>}
              <span className={`bar ${current ? 'is-current' : ''}`} style={{ height: h }} />
              <span className="bar-label">{d.label}</span>
            </div>
          );
        })}
      </div>
      <table className="z-sr">
        <caption>Spending by month</caption>
        <tbody>
          {data.map((d) => (
            <tr key={d.key}>
              <th scope="row">{d.label}</th>
              <td>{formatMoney(d.cents, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

export function Overview() {
  const { me } = useSession();
  const homeCur = me?.profile?.currency ?? 'SGD';
  const { rows, error } = useReportRows(6);
  const [owed, setOwed] = useState<{ cents: number; names: string[] } | null>(null);
  const [recent, setRecent] = useState<MyBill[] | null>(null);

  useEffect(() => {
    api
      .get<{ bills: MyBill[] }>('/v1/bills?scope=all&limit=8')
      .then((r) => setRecent(r.bills.filter((b) => b.is_owner || b.my_invite_status === 'accepted')))
      .catch(() => setRecent([]));
    // What people owe you on open bills you paid (most recent 10).
    api
      .get<{ bills: MyBill[] }>('/v1/bills?scope=mine&limit=30')
      .then(async (r) => {
        const open = r.bills.filter((b) => b.status === 'open' && Number(b.people) > 1).slice(0, 10);
        let cents = 0;
        const names = new Set<string>();
        for (const b of open) {
          const d = await api.get<BillDetail>(`/v1/bills/${b.bill_id}`);
          const payer = d.participants.find((p) => p.id === d.bill.payer_participant_id);
          if (!payer?.isMe) continue;
          // Only amounts in your own currency are added up (converted bills count in what they were settled in).
          const fxCur = d.bill.fx_currency && d.bill.fx_total_cents != null ? d.bill.fx_currency : null;
          const billCur = fxCur ?? d.bill.currency;
          if (billCur !== homeCur) continue;
          for (const p of d.participants) {
            if (p.id !== payer.id && !p.paid_at) {
              cents += Number(fxCur && p.fx_share_cents != null ? p.fx_share_cents : p.share_cents);
              names.add(p.display_name.split(' ')[0] ?? p.display_name);
            }
          }
        }
        setOwed({ cents, names: [...names] });
      })
      .catch(() => setOwed({ cents: 0, names: [] }));
  }, [homeCur]);

  const cur = me?.profile?.currency ?? 'SGD';
  const stats = useMemo(() => {
    if (!rows) return null;
    const today = todaySg();
    const thisMonth = today.slice(0, 7);
    const lastMonth = addMonths(`${thisMonth}-01`, -1).slice(0, 7);
    const mine = rows.filter((r) => r.currency === cur);
    const inMonth = (m: string) => mine.filter((r) => r.date.startsWith(m));
    const spent = inMonth(thisMonth).reduce((s, r) => s + r.myShareCents, 0);
    const prev = inMonth(lastMonth).reduce((s, r) => s + r.myShareCents, 0);
    const shared = inMonth(thisMonth).filter((r) => r.billTotalCents !== r.myShareCents).length;
    const months = Array.from({ length: 6 }, (_, i) => {
      const key = addMonths(`${thisMonth}-01`, i - 5).slice(0, 7);
      return {
        key,
        label: new Date(`${key}-01T00:00:00`).toLocaleDateString('en-SG', { month: 'short' }),
        cents: inMonth(key).reduce((s, r) => s + r.myShareCents, 0),
      };
    });
    const byCat = new Map<string, number>();
    for (const r of inMonth(thisMonth))
      byCat.set(r.category || 'Other', (byCat.get(r.category || 'Other') ?? 0) + r.myShareCents);
    const cats = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
    return { spent, prev, shared, months, cats };
  }, [rows, cur]);

  const hour = Number(
    new Intl.DateTimeFormat('en-SG', { hour: 'numeric', hour12: false, timeZone: 'Asia/Singapore' }).format(
      new Date(),
    ),
  );
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const first = me?.profile?.display_name?.split(' ')[0];

  if (!stats) return <Spinner />;
  const change = stats.prev > 0 ? ((stats.spent - stats.prev) / stats.prev) * 100 : null;

  return (
    <div className="desk-page">
      <header className="desk-head">
        <p className="z-muted">{formatDate(todaySg(), { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        <h1 className="z-display desk-title">
          {greet}
          {first ? `, ${first}` : ''}
        </h1>
      </header>
      <ErrorNote message={error} />
      <div className="kpis">
        <Kpi
          label="Spent this month"
          value={formatMoney(stats.spent, cur)}
          sub={
            change == null
              ? 'Your share of every bill'
              : `${change >= 0 ? '+' : ''}${change.toFixed(1)}% vs last month`
          }
        />
        <Kpi label="Shared bills" value={String(stats.shared)} sub="this month" />
        <Kpi
          label="Owed to you"
          value={owed ? formatMoney(owed.cents, cur) : '…'}
          sub={
            owed && owed.names.length
              ? `from ${owed.names.slice(0, 3).join(', ')}${owed.names.length > 3 ? ' and others' : ''}`
              : 'on bills you paid'
          }
        />
      </div>
      <div className="desk-grid">
        <section className="z-card">
          <h2 className="card-title">Your spending, last 6 months</h2>
          <MonthBars data={stats.months} currency={cur} />
        </section>
        <section className="z-card">
          <h2 className="card-title">Where it went this month</h2>
          {stats.cats.length === 0 ? (
            <p className="z-muted small">
              Nothing yet this month. Set a category on the Check screen to see a breakdown.
            </p>
          ) : (
            <ul className="plain-list cat-list">
              {stats.cats.map(([name, cents]) => {
                const pct = stats.spent > 0 ? Math.round((cents / stats.spent) * 100) : 0;
                return (
                  <li key={name}>
                    <div className="z-between">
                      <span>{name}</span>
                      <span>
                        <span className="amt">{formatMoney(cents, cur)}</span>{' '}
                        <span className="z-muted small">· {pct}%</span>
                      </span>
                    </div>
                    <span className="cat-track" aria-hidden="true">
                      <span className="cat-fill" style={{ width: `${pct}%` }} />
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
      <section className="z-card">
        <div className="z-between">
          <h2 className="card-title">Recent receipts</h2>
          <Link to="/receipts" className="small">
            View all
          </Link>
        </div>
        <BillTable bills={recent} />
      </section>
    </div>
  );
}

function BillTable({ bills, shared = false }: { bills: MyBill[] | null; shared?: boolean }) {
  if (!bills) return <span className="z-spinner" role="status" aria-label="Loading" />;
  if (bills.length === 0) return <p className="z-muted small">No bills yet.</p>;
  return (
    <div className="z-scroll-x">
      <table className="z-table">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Place</th>
            <th scope="col">People</th>
            <th scope="col" className="num">
              Your share
            </th>
            <th scope="col" className="num">
              Bill total
            </th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {bills.map((b) => (
            <tr key={b.bill_id}>
              <td>{shortDay(b.receipt_date ?? b.created_at)}</td>
              <td>
                <Link to={`/receipts/${b.bill_id}`}>{b.merchant ?? 'Receipt'}</Link>
                {shared && <span className="z-muted small block">shared with you</span>}
              </td>
              <td>{Number(b.people)}</td>
              <td className="num amt">{b.my_share_cents != null ? myShare(b) : '—'}</td>
              <td className="num amt">{billTotal(b)}</td>
              <td>
                {b.status === 'settled' ? (
                  <span className="z-chip z-chip--good">Settled</span>
                ) : !b.is_owner ? (
                  b.my_paid_at ? (
                    <span className="z-chip z-chip--good">Paid</span>
                  ) : (
                    <span className="z-chip z-chip--warn">To pay</span>
                  )
                ) : Number(b.people) === 1 ? (
                  <span className="z-chip">Personal</span>
                ) : (
                  <span className="z-chip">Open</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Receipts() {
  const [bills, setBills] = useState<MyBill[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const load = (before?: string) =>
    api
      .get<{ bills: MyBill[] }>(
        `/v1/bills?scope=mine&limit=50${before ? `&before=${encodeURIComponent(before)}` : ''}`,
      )
      .then((r) => {
        setBills((p) => (before && p ? [...p, ...r.bills] : r.bills));
        setMore(r.bills.length === 50);
      })
      .catch((e) => setError(apiError(e)));
  useEffect(() => {
    load();
  }, []);
  return (
    <div className="desk-page">
      <header className="desk-head">
        <h1 className="z-display desk-title">Receipts</h1>
        <p className="z-muted">Bills you scanned. Scan new receipts with Zeno on your phone.</p>
      </header>
      <ErrorNote message={error} />
      <section className="z-card">
        <BillTable bills={bills} />
        {more && bills && (
          <button
            type="button"
            className="z-btn z-btn--ghost z-btn--sm"
            onClick={() => load(bills[bills.length - 1]?.created_at)}
          >
            Load older
          </button>
        )}
      </section>
    </div>
  );
}

export function Splits() {
  const [bills, setBills] = useState<MyBill[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    api
      .get<{ bills: MyBill[] }>('/v1/bills?scope=shared&limit=100')
      .then((r) => setBills(r.bills))
      .catch((e) => setError(apiError(e)));
  useEffect(() => {
    load();
  }, []);
  const pending = (bills ?? []).filter((b) => b.my_invite_status === 'pending');
  const accepted = bills ? bills.filter((b) => b.my_invite_status === 'accepted') : null;

  async function respond(pid: string, action: 'accept' | 'decline') {
    try {
      await api.post(`/v1/participants/${pid}/respond`, { action });
      await load();
    } catch (e) {
      setError(apiError(e));
    }
  }

  return (
    <div className="desk-page">
      <header className="desk-head">
        <h1 className="z-display desk-title">Splits</h1>
        <p className="z-muted">Bills you’re part of, whoever scanned them.</p>
      </header>
      <ErrorNote message={error} />
      {pending.map((b) => (
        <section key={b.bill_id} className="z-card z-between invite-wide">
          <span>
            <strong>You were added to {b.merchant ?? 'a bill'}</strong>
            <span className="z-muted small block">
              {shortDay(b.receipt_date ?? b.created_at)} · {Number(b.people)} people · your share {myShare(b)}
            </span>
          </span>
          <span className="z-row">
            <button
              type="button"
              className="z-btn z-btn--sm z-btn--ghost"
              onClick={() => respond(b.my_participant_id!, 'decline')}
            >
              Not me
            </button>
            <button
              type="button"
              className="z-btn z-btn--sm"
              onClick={() => respond(b.my_participant_id!, 'accept')}
            >
              Accept
            </button>
          </span>
        </section>
      ))}
      <section className="z-card">
        <h2 className="card-title">Shared with me</h2>
        <BillTable bills={accepted} shared />
      </section>
      <p className="z-muted small">
        Your spending, insights and reports count your share only. The person who scanned a bill owns it; if
        they edit it, your share updates. Leaving removes it from your history only.
      </p>
    </div>
  );
}

export function Reports() {
  const { me, refreshMe } = useSession();
  const today = todaySg();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [format, setFormat] = useState<'pdf' | 'csv'>('pdf');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  const valid = days > 0 && days <= 186;

  function preset(months: number) {
    setTo(today);
    setFrom(`${addMonths(`${today.slice(0, 7)}-01`, -(months - 1)).slice(0, 10)}`);
  }

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const end = new Date(`${to}T00:00:00Z`);
      end.setUTCDate(end.getUTCDate() + 1);
      const blob = await api.download(
        `/v1/reports?from=${from}&to=${end.toISOString().slice(0, 10)}&format=${format}`,
      );
      downloadBlob(blob, `zeno-${from}-to-${to}.${format}`);
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="desk-page">
      <header className="desk-head">
        <h1 className="z-display desk-title">Reports</h1>
        <p className="z-muted">Download your spending as PDF or CSV, or have it emailed to you each month.</p>
      </header>
      <div className="desk-grid">
        <section className="z-card z-stack">
          <h2 className="card-title">New report</h2>
          <div className="two-col">
            <div className="z-field">
              <label htmlFor="r-from">From</label>
              <DateField
                id="r-from"
                label="Report from"
                value={from}
                max={to}
                onChange={(v) => v && setFrom(v)}
              />
            </div>
            <div className="z-field">
              <label htmlFor="r-to">To</label>
              <DateField
                id="r-to"
                label="Report to"
                value={to}
                min={from}
                max={today}
                onChange={(v) => v && setTo(v)}
              />
            </div>
          </div>
          <div className="chip-row">
            <button type="button" className="z-btn z-btn--sm z-btn--ghost" onClick={() => preset(1)}>
              This month
            </button>
            <button type="button" className="z-btn z-btn--sm z-btn--ghost" onClick={() => preset(3)}>
              Last 3 months
            </button>
            <button type="button" className="z-btn z-btn--sm z-btn--ghost" onClick={() => preset(6)}>
              Last 6 months
            </button>
          </div>
          <p className={valid ? 'z-muted small' : 'z-error'}>
            Each report covers up to 6 months. Selected: {Math.max(0, days)} days.
          </p>
          <div className="z-seg" role="group" aria-label="Format">
            <button type="button" aria-pressed={format === 'pdf'} onClick={() => setFormat('pdf')}>
              PDF
            </button>
            <button type="button" aria-pressed={format === 'csv'} onClick={() => setFormat('csv')}>
              CSV
            </button>
          </div>
          <ErrorNote message={error} />
          <button type="button" className="z-btn z-btn--block" onClick={download} disabled={!valid || busy}>
            <Icon name="download" /> {busy ? 'Preparing…' : `Download ${format.toUpperCase()}`}
          </button>
        </section>
        <section className="z-card z-stack">
          <h2 className="card-title">Scheduled email</h2>
          <div className="z-between">
            <span className="settings-text">
              <strong>Monthly summary</strong>
              <span className="z-muted small">1st of each month · PDF · to your account email</span>
            </span>
            <button
              type="button"
              role="switch"
              className="z-switch"
              aria-label="Monthly summary email"
              aria-checked={!!me?.profile?.report_opt_in}
              onClick={async () => {
                try {
                  await api.patch('/v1/me', { reportOptIn: !me?.profile?.report_opt_in });
                  await refreshMe();
                } catch (e) {
                  setError(apiError(e));
                }
              }}
            />
          </div>
          <p className="z-muted small">
            Reports count your share of each bill only. Your data, export and account deletion are in Settings
            and privacy.
          </p>
        </section>
      </div>
    </div>
  );
}

export function DesktopGuard({ children }: { children: ReactNode }) {
  const { me, ready } = useSession();
  if (!ready) return <Spinner />;
  if (me?.tier !== 'paid') return <DesktopGate />;
  return <>{children}</>;
}

/** Your share of a bill, in the currency it was settled in. */
function myShare(b: MyBill): string {
  return b.fx_currency && b.my_fx_share_cents != null
    ? formatMoney(Number(b.my_fx_share_cents), b.fx_currency)
    : formatMoney(Number(b.my_share_cents ?? 0), b.currency);
}

function billTotal(b: MyBill): string {
  return b.fx_currency && b.fx_total_cents != null
    ? formatMoney(Number(b.fx_total_cents), b.fx_currency)
    : formatMoney(Number(b.total_cents), b.currency);
}
