import { formatMoney } from '@zeno/core';
import { ApiRequestError, DateField, Logo, Monkey, errorMessage } from '@zeno/ui';
import { Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Link,
  NavLink,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router';
import { BillLine } from '../components/BillLine';
import { DeskProvider, SectionError, SkeletonCard, ToastHost, toast } from '../components/desk';
import { Icon, type IconName } from '../components/Icon';
import { PhotoInput } from '../components/PhotoInput';
import { PlusBadge } from '../components/PlusBadge';
import { Strip } from '../components/people';
import { Avatar, Sheet, SwitchRow } from '../components/ui';
import { Way } from '../components/Way';
import { moneyList, nets, currencyOrder } from '../lib/balances';
import { useBook } from '../lib/book';
import { api } from '../lib/clients';
import { addMonths, downloadBlob, maskEmail, monthKey, shortDay, todaySg } from '../lib/format';
import { useManualEntry } from '../lib/quota';
import { useSession } from '../lib/session';
import {
  addMonth,
  against,
  currenciesIn,
  loadSpending,
  monthName,
  monthsTo,
  sumOf,
  type Spending,
} from '../lib/spending';
import { useUpload } from '../lib/upload';
import { BillDetail } from '../routes/BillDetail';
import { WAYS, findBills } from '../routes/Bills';
import { LinesLoading, NeedsYou, OwedBar, owedSides } from '../routes/Home';
import { Bars } from '../routes/Spending';

const apiError = (e: unknown) => errorMessage(e instanceof ApiRequestError ? e.code : 'network');

const NAV: { to: string; label: string; icon: IconName; also?: RegExp }[] = [
  { to: '/home', label: 'Home', icon: 'home' },
  // Adding or sending a bill belongs to Bills.
  {
    to: '/bills',
    label: 'Bills',
    icon: 'receipt',
    also: /^\/(check|split|share|send|tap|combine|upload|scan)\b/,
  },
  { to: '/friends', label: 'Friends', icon: 'people' },
  { to: '/spending', label: 'Spending', icon: 'trend' },
  { to: '/reports', label: 'Reports', icon: 'chart' },
];

const pictures = (list: FileList | undefined | null) =>
  [...(list ?? [])].filter((f) => f.type.startsWith('image/'));

/** Pictures dropped or pasted anywhere go to the upload page. */
function useDropAnywhere(): boolean {
  const upload = useUpload();
  const { pathname } = useLocation();
  const [over, setOver] = useState(false);
  const go = useRef<(f: File[]) => void>(() => undefined);
  go.current = (files) => {
    if (files.length === 0) return;
    if (pathname === '/upload') window.dispatchEvent(new CustomEvent('zeno:pictures', { detail: files }));
    else upload(files);
  };
  useEffect(() => {
    const has = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      // Out of the window altogether, not onto something inside it.
      if (!e.relatedTarget) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      setOver(false);
      go.current(pictures(e.dataTransfer?.files));
    };
    const paste = (e: ClipboardEvent) => {
      const files = pictures(e.clipboardData?.files);
      if (files.length === 0) return;
      e.preventDefault();
      go.current(files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('paste', paste);
    };
  }, []);
  return over;
}

/** Zeno on a computer (Plus): the sidebar, and the page beside it. */
export function DesktopLayout() {
  const { me } = useSession();
  const { pathname } = useLocation();
  const over = useDropAnywhere();
  const name = me?.profile?.display_name ?? me?.email ?? 'You';
  return (
    <DeskProvider value>
      <div className="desk">
        <aside className="desk-side">
          <Link to="/home" className="desk-logo" aria-label="Zeno home">
            <Logo size={36} />
          </Link>
          <nav aria-label="Main" className="desk-nav">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                className={({ isActive }) =>
                  `desk-link${isActive || n.also?.test(pathname) ? ' active' : ''}`
                }
              >
                <Icon name={n.icon} size={19} />
                {n.label}
              </NavLink>
            ))}
          </nav>
          <NavLink to="/settings/profile" className="desk-me">
            <Avatar name={name} colourIndex={0} size={42} src={me?.profile?.avatar_url} />
            <span>
              <strong>{name}</strong>
              <span>{me?.entitlement?.lifetime ? 'Lifetime Plus' : 'Plus'}</span>
            </span>
          </NavLink>
        </aside>
        <main className="desk-content">
          <Suspense
            fallback={
              <div className="desk-page">
                <SkeletonCard lines={8} />
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </main>
        {over && (
          <div className="drop-veil" aria-hidden="true">
            <div className="drop-zone">
              <Monkey eyes="open" width={130} height={130} />
              <strong>Drop your receipts here</strong>
              <span>One picture or several.</span>
            </div>
          </div>
        )}
        <ToastHost />
      </div>
    </DeskProvider>
  );
}

// ------------------------------------------------------------- home

export function HomeDesk() {
  const navigate = useNavigate();
  const book = useBook();
  const typeIn = useManualEntry();
  const upload = useUpload();
  const photos = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const friends = book.balances?.friends;
  const sides = useMemo(() => (friends ? owedSides(friends) : null), [friends]);
  const order = useMemo(() => currencyOrder(friends ?? []), [friends]);
  const amount = sides ? formatMoney(sides.top.cents, sides.top.currency) : null;
  const rows = book.rows.filter((r) => !book.asked.some((b) => b.bill_id === r.id)).slice(0, 6);
  // Only the first friend fits beside the bar; the rest are on Friends.
  const first = sides?.incoming ? sides.oweTo[0] : undefined;
  return (
    <div className="desk-page">
      <header className="home-desk-head">
        <h1>
          {book.loading ? (
            <span className="skel" style={{ width: 260, height: 58, borderRadius: 16 }} />
          ) : amount ? (
            <>
              <span>{amount}</span> {sides!.incoming ? 'coming back to you' : 'to pay back'}
              {sides!.also.length > 0 && `, and ${moneyList(sides!.also)}`}
            </>
          ) : book.owedError ? (
            'Home'
          ) : (
            <span>You’re all settled</span>
          )}
        </h1>
        <div className="desk-actions">
          <form
            role="search"
            className="find"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              navigate(q.trim() ? `/bills?q=${encodeURIComponent(q.trim())}` : '/bills');
            }}
          >
            <Icon name="search" size={18} />
            <input
              type="search"
              aria-label="Search bills"
              placeholder="Place, friend or category"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </form>
          <button type="button" className="pill-btn on-top" onClick={() => typeIn(null)}>
            <Icon name="pencil" size={17} /> Type it in
          </button>
          <button type="button" className="pill-btn is-on" onClick={() => photos.current?.click()}>
            <Icon name="gallery" size={18} /> Upload a receipt
          </button>
          <PhotoInput ref={photos} onPick={upload} />
        </div>
      </header>

      {sides && (
        <div className="home-desk-owed">
          <OwedBar inBar={sides.inBar} currency={sides.top.currency} most={6} />
          {first && (
            <Link to={`/friends/${first.ref}`} className="desk-card owe-card">
              <Avatar name={first.name} colourIndex={first.colourIndex} size={46} src={first.avatarUrl} />
              <span className="tile-text">
                <span>
                  You owe {first.name}
                  {sides.oweTo.length > 1 && ` and ${sides.oweTo.length - 1} more`}
                </span>
                <strong>
                  {moneyList(
                    sides.oweTo.length > 1
                      ? sides.owe
                      : nets(first.lines, order)
                          .filter((n) => n.cents < 0)
                          .map((n) => ({ ...n, cents: -n.cents })),
                  )}
                </strong>
              </span>
              <span className="link-btn">Settle up</span>
            </Link>
          )}
        </div>
      )}

      <div className="home-desk-pair">
        <div className="desk-card">
          {book.loading ? (
            <SkeletonCard lines={4} />
          ) : (
            <NeedsYou
              book={book}
              none={
                <div className="none">
                  <Monkey width={80} height={80} />
                  <p>Nothing needs you</p>
                </div>
              }
            />
          )}
        </div>
        <SpentCard />
      </div>

      <section className="desk-card" aria-labelledby="latest">
        <div className="h2-row">
          <h2 id="latest" className="h2">
            Latest bills
          </h2>
          <Link to="/bills">All bills</Link>
        </div>
        {book.error ? (
          <SectionError message={book.error} onRetry={() => void book.load()} />
        ) : book.loading ? (
          <LinesLoading rows={4} />
        ) : rows.length === 0 ? (
          <p className="z-muted">No bills yet. Upload a picture of a receipt, or drop one here.</p>
        ) : (
          <table className="z-table desk-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Place</th>
                <th scope="col">Still owed</th>
                <th scope="col" className="num">
                  Yours
                </th>
                <th scope="col" className="num">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="is-link" onClick={() => navigate(r.href)}>
                  <td className="nowrap">{shortDay(r.day)}</td>
                  <td>
                    <Link to={r.href} onClick={(e) => e.stopPropagation()}>
                      {r.name}
                    </Link>
                  </td>
                  <td className="owed-cell">
                    <Strip parts={r.strip} />
                    <span className={r.way === 'in' ? 'good-ink' : r.way === 'out' ? 'warn-ink' : 'z-muted'}>
                      {r.status}
                    </span>
                  </td>
                  <td className="num">{r.mine ?? '–'}</td>
                  <td className="num amt">{r.amount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

/** What was yours this month, with the five before it. */
function SpentCard() {
  const navigate = useNavigate();
  const [data, setData] = useState<Spending | null>(null);
  const [failed, setFailed] = useState(false);
  const now = monthKey(todaySg());
  useEffect(() => {
    let on = true;
    loadSpending(now, 7, true)
      .then((d) => on && setData(d))
      .catch(() => on && setFailed(true));
    return () => {
      on = false;
    };
  }, [now]);
  // A month that has only just begun says little: show the one before until there's something in it.
  const month = [now, addMonth(now, -1)].find((m) => data?.totals.some((t) => t.month === m)) ?? now;
  const range = monthsTo(month, 6);
  const currency = data ? (currenciesIn(data.totals, [month])[0] ?? 'SGD') : 'SGD';
  const sum = data ? sumOf(data.totals, [month], currency) : null;
  const before = addMonth(month, -1);
  const change =
    data && sum
      ? against(sum.mine, sumOf(data.totals, [before], currency).mine, currency, monthName(before, now))
      : null;
  return (
    <section className="desk-card spent-card" aria-labelledby="spent">
      {failed ? (
        <p className="z-muted">Your spending didn’t load. Check your connection.</p>
      ) : !data || !sum ? (
        <SkeletonCard lines={4} />
      ) : (
        <>
          <div className="h2-row">
            <h2 id="spent" className="h2">
              {formatMoney(sum.mine, currency)} was yours in {monthName(month, now)}
            </h2>
            <Link to={`/spending?month=${month}`}>See it all</Link>
          </div>
          <p className="z-muted small">
            Out of {formatMoney(sum.bills, currency)} on {sum.count === 1 ? '1 bill' : `${sum.count} bills`}.
            {change && ` ${change}`}
          </p>
          <div onClick={() => navigate(`/spending?month=${month}`)}>
            <Bars
              months={range}
              on={[month]}
              cents={range.map((m) => sumOf(data.totals, [m], currency).mine)}
              currency={currency}
              label="Last six months"
            />
          </div>
        </>
      )}
    </section>
  );
}

// ------------------------------------------------------------- bills

/** Every bill, with the chosen one open beside it. */
export function BillsDesk() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const book = useBook();
  const typeIn = useManualEntry();
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [adding, setAdding] = useState(false);
  const way = WAYS.find((w) => w.id === params.get('show'))?.id ?? 'all';
  const rows = useMemo(() => book.rows.filter((r) => r.href.startsWith('/bills/')), [book.rows]);
  const shown = useMemo(() => findBills(rows, way, query), [rows, way, query]);
  const open = id ?? shown[0]?.id;
  const keep = params.toString();
  return (
    <div className="desk-two">
      <div className="desk-list">
        <div className="h2-row">
          <h1 className="desk-h1">Bills</h1>
          <span className="head-side">
            {rows.filter((r) => r.shared).length > 1 && (
              <Link to="/combine" className="pill-btn">
                Combine
              </Link>
            )}
            <button
              type="button"
              className="z-icon-btn is-dark"
              aria-label="Add a bill"
              onClick={() => setAdding(true)}
            >
              <Icon name="plus" size={20} stroke={2.2} />
            </button>
          </span>
        </div>
        <label className="find">
          <Icon name="search" size={18} />
          <input
            type="search"
            aria-label="Search bills"
            placeholder="Place, friend or category"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="filters" role="group" aria-label="Show">
          {WAYS.map((w) => (
            <button
              key={w.id}
              type="button"
              aria-pressed={w.id === way}
              onClick={() => setParams(w.id === 'all' ? {} : { show: w.id }, { replace: true })}
            >
              {w.label}
            </button>
          ))}
        </div>
        {book.error && <SectionError message={book.error} onRetry={() => void book.load()} />}
        <ul className="plain-list desk-bills">
          {way === 'all' &&
            !query &&
            book.links.map((l) => (
              <li key={l.id}>
                <Link to={`/tap/${l.id}`} className="bill-line">
                  <span className="need-icon" aria-hidden="true">
                    <Icon name="people" size={19} />
                  </span>
                  <span className="bill-mid">
                    <strong>{l.merchant ?? 'Receipt'}</strong>
                    <span className="z-muted small">
                      {l.friends === 0 ? 'No one has joined yet' : `${l.done} of ${l.friends} have picked`}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          {shown.map((r) => (
            <li key={r.id} className={r.id === open ? 'is-on' : undefined}>
              <BillLine row={{ ...r, href: keep ? `${r.href}?${keep}` : r.href }} month />
            </li>
          ))}
        </ul>
        {book.loading && <LinesLoading rows={8} />}
        {!book.loading && shown.length === 0 && !book.error && (
          <p className="z-muted">
            {query
              ? `No bills match “${query.trim()}”.`
              : rows.length
                ? 'Nothing here right now.'
                : 'No bills yet.'}
          </p>
        )}
        {book.more && (
          <button type="button" className="z-btn z-btn--soft z-btn--sm" onClick={book.loadMore}>
            Load older bills
          </button>
        )}
      </div>
      <section className="desk-pane" aria-label="Bill">
        {open ? (
          <BillDetail desktop key={open} billId={open} />
        ) : (
          !book.loading && (
            <div className="none">
              <Monkey eyes="open" width={110} height={110} />
              <p>Drop a receipt here to add a bill</p>
            </div>
          )
        )}
      </section>
      <Sheet open={adding} onClose={() => setAdding(false)} title="Add a bill">
        <ul className="ways">
          <Way
            icon="gallery"
            title="Upload a picture"
            sub="Zeno reads it"
            to="/upload"
            onClick={() => setAdding(false)}
          />
          <Way
            icon="pencil"
            title="Type it in"
            sub="No scan needed"
            onClick={() => {
              setAdding(false);
              typeIn(null);
            }}
          />
        </ul>
      </Sheet>
    </div>
  );
}

// ------------------------------------------------------------- account

const ACCOUNT: { to: string; label: string; icon: IconName }[] = [
  { to: '/settings/profile', label: 'Profile', icon: 'user' },
  { to: '/settings/appearance', label: 'Appearance', icon: 'sun' },
  { to: '/settings/security', label: 'Security', icon: 'shield' },
  { to: '/settings/plan', label: 'Plus', icon: 'star' },
  { to: '/settings/data', label: 'Your data', icon: 'key' },
];
export function AccountShell() {
  const { me, signOut } = useSession();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  if (/^\/settings\/?$/.test(pathname)) return <Navigate to="/settings/profile" replace />;
  return (
    <div className="desk-two is-narrow">
      <div className="desk-list">
        <h1 className="desk-h1">Account</h1>
        <p className="z-muted small">{maskEmail(me?.email)}</p>
        <nav aria-label="Account" className="acc-nav">
          {ACCOUNT.map((a) => (
            <NavLink key={a.to} to={a.to} className="acc-link">
              <Icon name={a.icon} size={19} /> {a.label}
            </NavLink>
          ))}
        </nav>
        <button
          type="button"
          className="pill-btn acc-out"
          onClick={async () => {
            await signOut();
            navigate('/', { replace: true });
          }}
        >
          Sign out
        </button>
        <p className="two-links">
          <a href="https://zeno.midnightpoetry.studio/privacy" rel="noopener">
            Privacy policy
          </a>
          <a href="https://zeno.midnightpoetry.studio/terms" rel="noopener">
            Terms
          </a>
        </p>
      </div>
      <section className="desk-pane acc-panel">
        <Outlet />
      </section>
    </div>
  );
}

/** Shown on a computer to accounts without Plus. */
export function DesktopGate() {
  const { me, isGuest, signedIn, signOut } = useSession();
  const navigate = useNavigate();
  return (
    <div className="gate">
      <section className="gate-copy">
        <Logo size={36} />
        <div>
          <h1>Zeno on a computer comes with Plus</h1>
          <p>
            {signedIn && !isGuest
              ? 'Your free account works fully on your phone, and your bills are already there.'
              : 'Zeno is free on your phone. Open zenoapp.midnightpoetry.studio there to scan a receipt at the table.'}
          </p>
        </div>
        <p className="gate-foot">
          {signedIn && (
            <>
              Signed in as {maskEmail(me?.email)}.{' '}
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
            </>
          )}
        </p>
      </section>
      <section className="gate-plus">
        <div className="h2-row">
          <h2>Zeno Plus</h2>
          <PlusBadge size={84} />
        </div>
        <ul className="plain-list plus-list">
          {[
            'Zeno on your computer',
            'Upload receipts by dropping them in',
            'See what your money went on',
            'PDF and CSV reports',
            'More scans every month',
            'Bills kept for longer',
            'No ads',
          ].map((x) => (
            <li key={x}>
              <Icon name="check" size={18} stroke={2.2} /> {x}
            </li>
          ))}
        </ul>
        <span className="grow" />
        <Link to={signedIn ? '/settings/plan' : '/signin?next=/settings/plan'} className="z-btn z-btn--block">
          {signedIn ? 'See the prices' : 'Sign in to get Plus'}
        </Link>
        {signedIn && (
          <Link to="/settings/plan" className="z-btn z-btn--block z-btn--ghost">
            I have a promo code
          </Link>
        )}
      </section>
    </div>
  );
}

// ------------------------------------------------------------- reports

export function Reports() {
  const { me, refreshMe } = useSession();
  const today = todaySg();
  const start = (back: number) => addMonths(`${today.slice(0, 7)}-01`, -back);
  const [from, setFrom] = useState(start(0));
  const [to, setTo] = useState(today);
  const [format, setFormat] = useState<'pdf' | 'csv'>('pdf');
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  const valid = days > 0 && days <= 186;
  const PRESETS: [number, string][] = [
    [0, 'This month'],
    [2, 'Last 3 months'],
    [5, 'Last 6 months'],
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
    <div className="desk-page">
      <h1 className="desk-h1">Reports</h1>
      <div className="report-pair">
        <section className="desk-card z-stack" aria-labelledby="rp-new">
          <h2 id="rp-new" className="h2">
            Download your spending
          </h2>
          <div className="filters" role="group" aria-label="How long">
            {PRESETS.map(([m, label]) => (
              <button
                key={m}
                type="button"
                aria-pressed={from === start(m) && to === today}
                onClick={() => {
                  setTo(today);
                  setFrom(start(m));
                }}
              >
                {label}
              </button>
            ))}
          </div>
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
          <div className="filters" role="group" aria-label="What kind of file">
            {(['pdf', 'csv'] as const).map((f) => (
              <button key={f} type="button" aria-pressed={format === f} onClick={() => setFormat(f)}>
                {f.toUpperCase()}
              </button>
            ))}
          </div>
          {error && <SectionError message={error} onRetry={download} />}
          <button
            type="button"
            className="z-btn z-btn--block"
            onClick={download}
            disabled={!valid || busy}
            aria-busy={busy}
          >
            <Icon name="download" size={20} /> {busy ? 'Preparing…' : `Download the ${format.toUpperCase()}`}
          </button>
          <p className={valid ? 'z-muted small' : 'z-error'}>
            {valid ? 'Counts only your share of each bill.' : 'Choose 6 months or less.'} Up to 6 months at a
            time.
          </p>
        </section>
        <section className="desk-card" aria-labelledby="rp-mail">
          <h2 id="rp-mail" className="h2">
            Or get it by email
          </h2>
          <SwitchRow
            label="Every month"
            sub={`A PDF on the 1st, to ${maskEmail(me?.email)}`}
            on={!!me?.profile?.report_opt_in}
            busy={switching}
            onChange={async (on) => {
              setSwitching(true);
              try {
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
        </section>
      </div>
    </div>
  );
}
