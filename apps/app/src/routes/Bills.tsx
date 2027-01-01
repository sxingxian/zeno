import { useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { BillLine } from '../components/BillLine';
import { Icon } from '../components/Icon';
import { PeekPage } from '../components/Peek';
import { TabBar } from '../components/TabBar';
import { ErrorNote, PageHeader } from '../components/ui';
import { Monkey } from '@zeno/ui';
import { useBook, type BillRow } from '../lib/book';
import { monthKey, todaySg } from '../lib/format';
import { usePublicPlans } from '../lib/plans';
import { useManualEntry } from '../lib/quota';
import { useSession } from '../lib/session';
import { monthName } from '../lib/spending';
import { LinesLoading } from './Home';

export const WAYS = [
  { id: 'all', label: 'All' },
  { id: 'in', label: 'Owed to you' },
  { id: 'out', label: 'You owe' },
  { id: 'done', label: 'Settled' },
] as const;
export type Way = (typeof WAYS)[number]['id'];

export function findBills(rows: readonly BillRow[], way: Way, query: string): BillRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => (way === 'all' || r.way === way) && (!q || r.find.includes(q)));
}

export function byMonth(rows: readonly BillRow[]): { month: string; rows: BillRow[] }[] {
  const m = new Map<string, BillRow[]>();
  for (const r of rows) m.set(monthKey(r.day), [...(m.get(monthKey(r.day)) ?? []), r]);
  return [...m.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([month, list]) => ({ month, rows: list }));
}

/** Every bill, newest first. */
export function Bills() {
  const { ready, session, isGuest, me } = useSession();
  const plans = usePublicPlans();
  const book = useBook();
  const typeIn = useManualEntry();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const way = WAYS.find((w) => w.id === params.get('show'))?.id ?? 'all';
  const now = monthKey(todaySg());
  const shown = useMemo(() => findBills(book.rows, way, query), [book.rows, way, query]);
  const months = useMemo(() => byMonth(shown), [shown]);
  if (ready && !session) return <Navigate to="/" replace />;

  if (!book.loading && !book.error && book.rows.length + book.links.length === 0)
    return (
      <div className="screen with-tabbar">
        <PageHeader title="Bills" />
        <PeekPage awake />
        <main className="screen-main">
          <h2>No bills yet</h2>
          <p>Scan a receipt and split it in under a minute.</p>
          <Link to="/scan" className="z-btn z-btn--block">
            <Icon name="frame" size={21} /> Scan a receipt
          </Link>
          <button type="button" className="z-btn z-btn--block z-btn--soft" onClick={() => typeIn(null)}>
            Type it in
          </button>
        </main>
        <TabBar />
      </div>
    );
  if (book.error && book.rows.length === 0)
    return (
      <div className="screen with-tabbar">
        <PageHeader title="Bills" />
        <PeekPage />
        <main className="screen-main">
          <h2>That didn’t load</h2>
          <p>{book.error}</p>
          <button type="button" className="z-btn z-btn--block" onClick={() => void book.load()}>
            Try again
          </button>
        </main>
        <TabBar />
      </div>
    );

  const canCombine = book.rows.filter((r) => r.shared).length > 1;
  const note = isGuest
    ? 'These bills stay on this phone only.'
    : me?.tier !== 'paid' && plans?.historyDaysFree
      ? `The free plan keeps bills for ${plans.historyDaysFree} days.`
      : null;
  return (
    <div className="screen with-tabbar">
      <PageHeader title="Bills" />
      <div className="bills-tools">
        <div className="find-row">
          <label className="find">
            <Icon name="search" size={19} />
            <input
              type="search"
              aria-label="Search bills"
              placeholder="Place, friend or category"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {canCombine && (
            <Link to="/combine" className="pill-btn" style={{ minHeight: 48 }}>
              Combine
            </Link>
          )}
        </div>
        <div className="filters" role="group" aria-label="Show">
          {WAYS.map((w) => (
            <button
              key={w.id}
              type="button"
              aria-pressed={w.id === way}
              onClick={() =>
                setParams(w.id === 'all' ? {} : { show: w.id }, { replace: true, preventScrollReset: true })
              }
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>
      <main className="screen-main">
        <ErrorNote message={book.error} />
        {way === 'all' && !query && book.links.length > 0 && (
          <section>
            <h2 className="h2">Friends are picking</h2>
            <ul className="plain-list">
              {book.links.map((l) => (
                <li key={l.id} className="bill-item">
                  <Link to={`/tap/${l.id}`} className="bill-line">
                    <span className="need-icon" aria-hidden="true">
                      <Icon name="people" size={20} />
                    </span>
                    <span className="bill-mid">
                      <strong>{l.merchant ?? 'Receipt'}</strong>
                      <span className="z-muted small">
                        {l.friends === 0 ? 'No one has joined yet' : `${l.done} of ${l.friends} done`}
                      </span>
                    </span>
                    <span className="chev-r">
                      <Icon name="back" size={16} stroke={2} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
        {book.loading ? (
          <LinesLoading rows={7} />
        ) : months.length === 0 ? (
          <div className="none">
            <Monkey width={80} height={80} />
            <p>{query ? `No bills match “${query.trim()}”` : 'Nothing here right now'}</p>
          </div>
        ) : (
          <div className="months">
            {months.map((m) => (
              <section key={m.month} aria-label={monthName(m.month, now)}>
                <div className="month-row">
                  <h2 className="h2">{monthName(m.month, now)}</h2>
                  <span>{m.rows.length === 1 ? '1 bill' : `${m.rows.length} bills`}</span>
                </div>
                <ul className="plain-list">
                  {m.rows.map((r) => (
                    <li key={r.id} className="bill-item">
                      <BillLine row={r} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
        {book.more && (
          <button type="button" className="z-btn z-btn--soft z-btn--block" onClick={book.loadMore}>
            Load older bills
          </button>
        )}
        {note && !book.loading && <p className="z-muted small center">{note}</p>}
      </main>
      <TabBar />
    </div>
  );
}
