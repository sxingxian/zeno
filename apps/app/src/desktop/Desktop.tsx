import { formatMoney } from '@zeno/core';
import { ApiRequestError, DateField, Logo, errorMessage } from '@zeno/ui';
import { Suspense, useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router';
import {
  Breadcrumbs,
  DeskPage,
  DeskProvider,
  SectionError,
  SkeletonCard,
  SkeletonKpis,
  SkeletonTable,
  ToastHost,
  toast,
  type Crumb,
} from '../components/desk';
import { Icon, type IconName } from '../components/Icon';
import { Avatar, Spinner } from '../components/ui';
import { categoryLabel, categorySearchText, categoryStyle } from '../lib/categories';
import { api } from '../lib/clients';
import { billName, emptyReceipt, newDraft, useDraft } from '../lib/draft';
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
  { to: '/friends', label: 'Friends', icon: 'people' },
  { to: '/splits', label: 'Splits', icon: 'divide' },
  { to: '/spending', label: 'Spending', icon: 'trend' },
  { to: '/reports', label: 'Reports', icon: 'chart' },
];

/** Requests waiting for you (badge on Splits), refreshed as you move around. */
function usePendingCount(): number {
  const { pathname } = useLocation();
  const [n, setN] = useState(0);
  useEffect(() => {
    api
      .get<{ bills: MyBill[] }>('/v1/bills?scope=shared&limit=50')
      .then((r) => setN(r.bills.filter((b) => b.my_invite_status === 'pending').length))
      .catch(() => undefined);
  }, [pathname]);
  return n;
}

function TopSearch() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  function submit(e: FormEvent) {
    e.preventDefault();
    navigate(q.trim() ? `/receipts?q=${encodeURIComponent(q.trim())}` : '/receipts');
  }
  return (
    <form role="search" className="desk-search" onSubmit={submit}>
      <Icon name="search" size={16} />
      <label htmlFor="desk-q" className="z-sr">
        Search receipts
      </label>
      <input
        id="desk-q"
        type="search"
        placeholder="Search receipts"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
    </form>
  );
}

/** Loading a desktop page (code or data): the shape of a page, never a full-screen spinner. */
function DeskLoading() {
  return (
    <div className="desk-page" role="status" aria-label="Loading">
      <div className="desk-head">
        <div className="desk-head-text">
          <span className="skel" style={{ width: 280, height: 40, borderRadius: 10 }} />
        </div>
      </div>
      <SkeletonKpis />
      <div className="z-card">
        <SkeletonTable rows={5} />
      </div>
    </div>
  );
}

/** Plus desktop frame: sidebar, top bar (breadcrumb, search) and the page. */
export function DesktopLayout() {
  const { me, theme, setTheme } = useSession();
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  const [topExtra, setTopExtra] = useState<ReactNode>(null);
  const chrome = useMemo(() => ({ setCrumbs, setTopExtra }), []);
  const pending = usePendingCount();
  const dark =
    theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const name = me?.profile?.display_name ?? me?.email ?? 'You';
  const lifetime = !!me?.entitlement?.lifetime;

  return (
    <DeskProvider value={chrome}>
      <div className="desk">
        <aside className="desk-side">
          <Link to="/overview" className="desk-logo" aria-label="Zeno overview">
            <Logo size={34} />
          </Link>
          <nav aria-label="Main" className="desk-nav">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} className="desk-link">
                <Icon name={n.icon} />
                <span>{n.label}</span>
                {n.to === '/splits' && pending > 0 && (
                  <span className="desk-badge" aria-label={`${pending} waiting`}>
                    {pending}
                  </span>
                )}
              </NavLink>
            ))}
            <span className="desk-nav-sep" aria-hidden="true" />
            <NavLink to="/settings" className="desk-link">
              <Icon name="user" />
              <span>Account</span>
            </NavLink>
          </nav>
          <div className="desk-foot">
            <Link to="/settings/profile" className="desk-me">
              <Avatar name={name} colourIndex={0} size={36} src={me?.profile?.avatar_url} />
              <span className="desk-me-text">
                <strong>{name}</strong>
                <span>{me?.profile?.username ? `@${me.profile.username}` : maskEmail(me?.email)}</span>
              </span>
              <span className="z-chip z-chip--good">{lifetime ? 'Lifetime' : 'Plus'}</span>
            </Link>
            <button
              type="button"
              className="desk-theme"
              onClick={() => setTheme(dark ? 'light' : 'dark')}
              aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              <Icon name={dark ? 'sun' : 'moon'} size={16} /> {dark ? 'Light mode' : 'Dark mode'}
            </button>
          </div>
        </aside>
        <div className="desk-main">
          <div className="desk-top">
            <Breadcrumbs crumbs={crumbs} />
            <div className="desk-top-right">
              {topExtra}
              <TopSearch />
            </div>
          </div>
          <main className="desk-content">
            <Suspense fallback={<DeskLoading />}>
              <Outlet />
            </Suspense>
          </main>
        </div>
        <ToastHost />
      </div>
    </DeskProvider>
  );
}

/** Account on desktop: section list on the left, the section on the right. Never the phone layout. */
const ACCOUNT: { to: string; label: string }[] = [
  { to: '/settings/profile', label: 'Profile' },
  { to: '/settings/appearance', label: 'Appearance' },
  { to: '/settings/security', label: 'Security' },
  { to: '/settings/plan', label: 'Plan' },
  { to: '/settings/data', label: 'Your data' },
];
export function AccountShell() {
  const { me, signOut } = useSession();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const section = ACCOUNT.find((a) => pathname.startsWith(a.to));
  if (pathname === '/settings' || pathname === '/settings/')
    return <Navigate to="/settings/profile" replace />;
  return (
    <DeskPage
      crumbs={[{ label: 'Account', to: '/settings/profile' }, { label: section?.label ?? '' }]}
      title="Account"
      sub={maskEmail(me?.email)}
      actions={
        <button
          type="button"
          className="z-btn z-btn--ghost"
          onClick={async () => {
            await signOut();
            navigate('/', { replace: true });
          }}
        >
          <Icon name="logout" size={18} /> Sign out
        </button>
      }
    >
      <div className="acc-layout">
        <nav className="acc-nav z-card" aria-label="Account">
          {ACCOUNT.map((a) => (
            <NavLink key={a.to} to={a.to} className="acc-link">
              {a.label}
              {a.to === '/settings/plan' && (
                <span className="z-chip z-chip--good">{me?.entitlement?.lifetime ? 'Lifetime' : 'Plus'}</span>
              )}
            </NavLink>
          ))}
          <span className="desk-nav-sep" aria-hidden="true" />
          <a
            className="acc-link acc-link--muted"
            href="https://zeno.midnightpoetry.studio/privacy"
            rel="noopener"
          >
            Privacy policy ↗
          </a>
          <a
            className="acc-link acc-link--muted"
            href="https://zeno.midnightpoetry.studio/terms"
            rel="noopener"
          >
            Terms ↗
          </a>
        </nav>
        <div className="acc-panel">
          <Outlet />
        </div>
      </div>
    </DeskPage>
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
  const [n, setN] = useState(0);
  useEffect(() => {
    setRows(null);
    setError(null);
    const to = addMonths(todaySg(), 0);
    const tomorrow = new Date(`${to}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const toIso = tomorrow.toISOString().slice(0, 10);
    const from = `${addMonths(to, -(months - 1)).slice(0, 7)}-01`;
    api
      .get<{ rows: ReportRow[] }>(`/v1/reports?from=${from}&to=${toIso}&format=json`)
      .then((r) => setRows(r.rows))
      .catch((e) => setError(apiError(e)));
  }, [months, n]);
  return { rows, error, retry: useCallback(() => setN((x) => x + 1), []) };
}

function useBills(scope: 'all' | 'mine' | 'shared', limit: number) {
  const [bills, setBills] = useState<MyBill[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    setError(null);
    api
      .get<{ bills: MyBill[] }>(`/v1/bills?scope=${scope}&limit=${limit}`)
      .then((r) => setBills(r.bills))
      .catch((e) => setError(apiError(e)));
  }, [scope, limit, n]);
  return { bills, error, retry: useCallback(() => setN((x) => x + 1), []), setBills };
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: ReactNode }) {
  return (
    <div className="z-card kpi">
      <span className="kpi-label">{label}</span>
      <span className="z-display kpi-value">{value}</span>
      {sub && <span className="kpi-sub">{sub}</span>}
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
  const cur = me?.profile?.currency ?? 'SGD';
  const { rows, error, retry } = useReportRows(6);
  const recent = useBills('all', 8);
  const shared = useBills('shared', 50);
  const [owed, setOwed] = useState<{ cents: number; names: string[] } | null>(null);

  useEffect(() => {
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
          if (billCur !== cur) continue;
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
  }, [cur]);

  const stats = useMemo(() => {
    if (!rows) return null;
    const thisMonth = todaySg().slice(0, 7);
    const lastMonth = addMonths(`${thisMonth}-01`, -1).slice(0, 7);
    const mine = rows.filter((r) => r.currency === cur);
    const inMonth = (m: string) => mine.filter((r) => r.date.startsWith(m));
    const spent = inMonth(thisMonth).reduce((s, r) => s + r.myShareCents, 0);
    const prev = inMonth(lastMonth).reduce((s, r) => s + r.myShareCents, 0);
    const sharedCount = inMonth(thisMonth).filter((r) => r.billTotalCents !== r.myShareCents).length;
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
    return { spent, prev, shared: sharedCount, months, cats };
  }, [rows, cur]);

  const hour = Number(
    new Intl.DateTimeFormat('en-SG', { hour: 'numeric', hour12: false, timeZone: 'Asia/Singapore' }).format(
      new Date(),
    ),
  );
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const first = me?.profile?.display_name?.split(' ')[0];
  const change = stats && stats.prev > 0 ? ((stats.spent - stats.prev) / stats.prev) * 100 : null;
  const waiting = shared.bills?.filter((b) => b.my_invite_status === 'pending').length ?? null;
  const recentRows = recent.bills?.filter((b) => b.is_owner || b.my_invite_status === 'accepted') ?? null;

  return (
    <DeskPage
      crumbs={[{ label: 'Overview' }]}
      eyebrow={formatDate(todaySg(), { weekday: 'long', day: 'numeric', month: 'long' })}
      title={`${greet}${first ? `, ${first}` : ''}`}
      actions={
        <Link to="/reports" className="z-btn z-btn--soft">
          <Icon name="download" size={18} /> Download report
        </Link>
      }
    >
      {error ? (
        <div className="z-card">
          <SectionError message={`Couldn’t load your spending. ${error}`} onRetry={retry} />
        </div>
      ) : !stats ? (
        <SkeletonKpis />
      ) : (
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
          <Kpi
            label="Waiting for you"
            value={waiting == null ? '…' : String(waiting)}
            sub={
              waiting ? (
                <Link to="/splits">{waiting === 1 ? 'request to accept' : 'requests to accept'}</Link>
              ) : (
                'no requests'
              )
            }
          />
        </div>
      )}
      <div className="desk-grid">
        <section className="z-card" aria-labelledby="ov-months">
          <h2 id="ov-months" className="card-title">
            Your spending, last 6 months
          </h2>
          {error ? (
            <SectionError message="Not available right now." onRetry={retry} />
          ) : stats ? (
            <MonthBars data={stats.months} currency={cur} />
          ) : (
            <SkeletonCard lines={5} />
          )}
        </section>
        <section className="z-card" aria-labelledby="ov-cats">
          <h2 id="ov-cats" className="card-title">
            Where it went this month
          </h2>
          {error ? (
            <SectionError message="Not available right now." onRetry={retry} />
          ) : !stats ? (
            <SkeletonCard lines={4} />
          ) : stats.cats.length === 0 ? (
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
                      <span>{categoryLabel(name)}</span>
                      <span>
                        <span className="amt">{formatMoney(cents, cur)}</span>{' '}
                        <span className="z-muted small">· {pct}%</span>
                      </span>
                    </div>
                    <span className="cat-track" aria-hidden="true">
                      <span
                        className="cat-fill"
                        style={{
                          width: `${pct}%`,
                          background: categoryStyle(name).tint.replace('-tint', ''),
                        }}
                      />
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
      <section className="z-card" aria-labelledby="ov-recent">
        <div className="card-head">
          <h2 id="ov-recent" className="card-title">
            Recent receipts
          </h2>
          <Link to="/receipts" className="small">
            View all
          </Link>
        </div>
        {recent.error ? (
          <SectionError message={recent.error} onRetry={recent.retry} />
        ) : (
          <BillTable bills={recentRows?.slice(0, 6) ?? null} rows={4} />
        )}
      </section>
    </DeskPage>
  );
}

function StatusChip({ b }: { b: MyBill }) {
  if (b.status === 'settled') return <span className="z-chip z-chip--good">Settled</span>;
  if (!b.is_owner)
    return b.my_paid_at ? (
      <span className="z-chip z-chip--good">Paid</span>
    ) : (
      <span className="z-chip z-chip--warn">To pay</span>
    );
  if (Number(b.people) === 1) return <span className="z-chip">Just you</span>;
  const n = Number(b.to_settle ?? 0);
  return n > 0 ? (
    <span className="z-chip z-chip--warn">{n} to settle</span>
  ) : (
    <span className="z-chip">Open</span>
  );
}

/** Every list of bills on desktop: the same columns, category tiles and status chips; rows open the bill. */
function BillTable({
  bills,
  shared = false,
  rows = 6,
  empty = 'No bills yet.',
}: {
  bills: MyBill[] | null;
  shared?: boolean;
  rows?: number;
  empty?: ReactNode;
}) {
  const navigate = useNavigate();
  if (!bills) return <SkeletonTable rows={rows} label="Loading bills" />;
  if (bills.length === 0) return <p className="desk-empty">{empty}</p>;
  return (
    <div className="z-scroll-x">
      <table className="z-table desk-table">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Place</th>
            <th scope="col">Category</th>
            <th scope="col" className="num">
              People
            </th>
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
          {bills.map((b) => {
            const st = categoryStyle(b.category);
            const to = `/receipts/${b.bill_id}`;
            return (
              <tr key={b.bill_id} className="is-link" onClick={() => navigate(to)}>
                <td className="nowrap">{shortDay(b.receipt_date ?? b.created_at)}</td>
                <td>
                  <span className="place-cell">
                    <span className="place-tile" style={{ background: st.tint }} aria-hidden="true">
                      <Icon name={st.icon} size={16} />
                    </span>
                    <span>
                      <Link to={to} onClick={(e) => e.stopPropagation()}>
                        {b.merchant ?? 'Receipt'}
                      </Link>
                      {shared && (
                        <span className="z-muted small block">
                          from {b.owner_name ?? 'a friend'}
                          {b.owner_username ? ` · @${b.owner_username}` : ''}
                        </span>
                      )}
                    </span>
                  </span>
                </td>
                <td className="z-muted">{b.category ? categoryLabel(b.category) : '—'}</td>
                <td className="num">{Number(b.people)}</td>
                <td className="num amt">{b.my_share_cents != null ? myShare(b) : '—'}</td>
                <td className="num amt">{billTotal(b)}</td>
                <td>
                  <StatusChip b={b} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Pager({
  page,
  pages,
  total,
  size,
  onPage,
}: {
  page: number;
  pages: number;
  total: number;
  size: number;
  onPage: (p: number) => void;
}) {
  if (total === 0) return null;
  return (
    <div className="desk-pager">
      <span>
        Showing {page * size + 1}–{Math.min(total, (page + 1) * size)} of {total}
      </span>
      {pages > 1 && (
        <span className="z-row">
          <button
            type="button"
            className="z-btn z-btn--sm z-btn--ghost"
            disabled={page === 0}
            onClick={() => onPage(page - 1)}
          >
            ‹ Previous
          </button>
          <button
            type="button"
            className="z-btn z-btn--sm z-btn--ghost"
            disabled={page >= pages - 1}
            onClick={() => onPage(page + 1)}
          >
            Next ›
          </button>
        </span>
      )}
    </div>
  );
}

const PAGE = 12;
const STATUS_FILTERS = [
  ['all', 'All'],
  ['open', 'Open'],
  ['settled', 'Settled'],
] as const;

export function Receipts() {
  const { me } = useSession();
  const { start } = useDraft();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim().toLowerCase();
  const { bills, error, retry } = useBills('mine', 100);
  const [status, setStatus] = useState<'all' | 'open' | 'settled'>('all');
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [q, status, category]);

  const filtered = useMemo(
    () =>
      (bills ?? []).filter(
        (b) =>
          (status === 'all' || b.status === status) &&
          (!category || (b.category ?? '') === category) &&
          (!q || `${(b.merchant ?? '').toLowerCase()} ${categorySearchText(b.category)}`.includes(q)),
      ),
    [bills, status, category, q],
  );
  const categories = [...new Set((bills ?? []).map((b) => b.category).filter(Boolean) as string[])].sort();
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));

  return (
    <DeskPage
      crumbs={[{ label: 'Receipts' }]}
      title="Receipts"
      sub="Bills you scanned. Scan new receipts with Zeno on your phone."
      actions={
        <>
          <Link to="/combine" className="z-btn z-btn--ghost">
            <Icon name="divide" size={18} /> Combine bills
          </Link>
          <button
            type="button"
            className="z-btn"
            onClick={() => {
              const d = newDraft(
                emptyReceipt(),
                undefined,
                billName(me?.profile?.display_name ?? '') || 'You',
              );
              start({ ...d, scannedAt: undefined });
              navigate('/check');
            }}
          >
            <Icon name="plus" size={18} /> Add a bill by hand
          </button>
        </>
      }
    >
      <div className="desk-filters">
        <div className="z-seg" role="group" aria-label="Status">
          {STATUS_FILTERS.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={status === k} onClick={() => setStatus(k)}>
              {label}
            </button>
          ))}
        </div>
        <label className="z-sr" htmlFor="cat-filter">
          Category
        </label>
        <select
          id="cat-filter"
          className="z-select desk-select"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {categoryLabel(c)}
            </option>
          ))}
        </select>
        {q && (
          <button type="button" className="z-chip desk-q" onClick={() => setParams({})}>
            “{q}” <Icon name="close" size={12} />
          </button>
        )}
        {bills && (
          <span className="desk-count">
            {filtered.length} {filtered.length === 1 ? 'receipt' : 'receipts'}
          </span>
        )}
      </div>
      <section className="z-card desk-table-card">
        {error ? (
          <SectionError message={error} onRetry={retry} />
        ) : (
          <BillTable
            bills={bills ? filtered.slice(page * PAGE, (page + 1) * PAGE) : null}
            rows={8}
            empty={q || category || status !== 'all' ? 'No receipts match.' : 'No receipts yet.'}
          />
        )}
      </section>
      <Pager page={page} pages={pages} total={filtered.length} size={PAGE} onPage={setPage} />
    </DeskPage>
  );
}

export function Splits() {
  const { bills, error, retry, setBills } = useBills('shared', 100);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const pending = (bills ?? []).filter((b) => b.my_invite_status === 'pending');
  const accepted = bills ? bills.filter((b) => b.my_invite_status === 'accepted') : null;

  async function respond(pid: string, action: 'accept' | 'decline') {
    setBusy(pid);
    setActionError(null);
    try {
      await api.post(`/v1/participants/${pid}/respond`, { action });
      setBills((cur) =>
        cur
          ? cur.map((b) =>
              b.my_participant_id === pid
                ? { ...b, my_invite_status: action === 'accept' ? 'accepted' : 'declined' }
                : b,
            )
          : cur,
      );
      toast(action === 'accept' ? 'Added to your history' : 'Request declined');
    } catch (e) {
      setActionError(apiError(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <DeskPage
      crumbs={[{ label: 'Splits' }]}
      title="Splits"
      sub="Bills you’re part of, whoever scanned them. Only your share counts toward your spending."
    >
      {actionError && <SectionError message={actionError} />}
      {pending.length > 0 && (
        <section className="z-card" aria-labelledby="sp-wait">
          <div className="card-head">
            <h2 id="sp-wait" className="card-title">
              Waiting for you
            </h2>
            <span className="z-chip z-chip--warn">{pending.length}</span>
          </div>
          <ul className="plain-list request-list">
            {pending.map((b) => (
              <li key={b.bill_id} className="request-row">
                <Avatar name={b.owner_name ?? '?'} colourIndex={1} size={36} />
                <span className="request-text">
                  <strong>
                    {b.owner_name ?? 'Someone'}
                    {b.owner_username && <span className="z-muted at-handle"> @{b.owner_username}</span>}{' '}
                    added you to {b.merchant ?? 'a bill'}
                  </strong>
                  <span className="z-muted small">
                    {shortDay(b.receipt_date ?? b.created_at)} · {Number(b.people)} people ·{' '}
                    <Link to={`/receipts/${b.bill_id}`}>See the bill</Link>
                  </span>
                </span>
                <span className="amt request-amt">{myShare(b)}</span>
                <span className="btn-pair request-actions">
                  <button
                    type="button"
                    className="z-btn z-btn--sm z-btn--ghost"
                    disabled={busy === b.my_participant_id}
                    onClick={() => respond(b.my_participant_id!, 'decline')}
                  >
                    Not me
                  </button>
                  <button
                    type="button"
                    className="z-btn z-btn--sm"
                    disabled={busy === b.my_participant_id}
                    aria-busy={busy === b.my_participant_id}
                    onClick={() => respond(b.my_participant_id!, 'accept')}
                  >
                    Accept
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="z-card desk-table-card" aria-labelledby="sp-shared">
        <div className="card-head">
          <h2 id="sp-shared" className="card-title">
            Shared with me
          </h2>
        </div>
        {error ? (
          <SectionError message={error} onRetry={retry} />
        ) : (
          <BillTable
            bills={accepted}
            shared
            empty="Nothing shared with you yet. When a friend adds you to a bill and you accept, it shows here."
          />
        )}
      </section>
    </DeskPage>
  );
}

export function Reports() {
  const { me, refreshMe } = useSession();
  const today = todaySg();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [format, setFormat] = useState<'pdf' | 'csv'>('pdf');
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  const valid = days > 0 && days <= 186;
  const presetMonths = (m: number) => `${addMonths(`${today.slice(0, 7)}-01`, -(m - 1)).slice(0, 10)}`;
  const PRESETS: [number, string][] = [
    [1, 'This month'],
    [3, 'Last 3 months'],
    [6, 'Last 6 months'],
  ];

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
      toast('Report downloaded');
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DeskPage
      crumbs={[{ label: 'Reports' }]}
      title="Reports"
      sub="Download your spending as PDF or CSV, or have it emailed to you each month."
    >
      <div className="desk-grid">
        <section className="z-card z-stack" aria-labelledby="rp-new">
          <h2 id="rp-new" className="card-title">
            New report
          </h2>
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
          <div className="z-seg" role="group" aria-label="Quick ranges">
            {PRESETS.map(([m, label]) => (
              <button
                key={m}
                type="button"
                aria-pressed={from === presetMonths(m) && to === today}
                onClick={() => {
                  setTo(today);
                  setFrom(presetMonths(m));
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <p className={valid ? 'z-muted small' : 'z-error'}>
            Each report covers up to 6 months. Selected: {Math.max(0, days)} days.
          </p>
          <div className="z-field">
            <span>Format</span>
            <div className="z-seg" role="group" aria-label="Format">
              <button type="button" aria-pressed={format === 'pdf'} onClick={() => setFormat('pdf')}>
                PDF
              </button>
              <button type="button" aria-pressed={format === 'csv'} onClick={() => setFormat('csv')}>
                CSV
              </button>
            </div>
          </div>
          {error && <SectionError message={error} onRetry={download} />}
          <div className="desk-card-foot">
            <button
              type="button"
              className="z-btn"
              onClick={download}
              disabled={!valid || busy}
              aria-busy={busy}
            >
              <Icon name="download" size={18} /> {busy ? 'Preparing…' : `Download ${format.toUpperCase()}`}
            </button>
          </div>
        </section>
        <section className="z-card z-stack" aria-labelledby="rp-mail">
          <h2 id="rp-mail" className="card-title">
            Scheduled email
          </h2>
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
              aria-busy={switching}
              disabled={switching}
              onClick={async () => {
                setSwitching(true);
                try {
                  const on = !me?.profile?.report_opt_in;
                  await api.patch('/v1/me', { reportOptIn: on });
                  await refreshMe();
                  toast(on ? 'Monthly email turned on' : 'Monthly email turned off');
                } catch (e) {
                  setError(apiError(e));
                } finally {
                  setSwitching(false);
                }
              }}
            />
          </div>
          <p className="z-muted small">
            Reports count your share of each bill only. Your data, export and account deletion are in{' '}
            <Link to="/settings/data">Account › Your data</Link>.
          </p>
        </section>
      </div>
    </DeskPage>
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
