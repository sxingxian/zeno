import { formatMoney } from '@zeno/core';
import { ApiRequestError, Monkey, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { FriendsPanel } from './Friends';
import { SpendingPanel } from './Spending';
import { Icon } from '../components/Icon';
import { Avatar, ErrorNote, PageHeader, Sheet, SkeletonList, TabBar } from '../components/ui';
import { api } from '../lib/clients';
import { formatDate, monthKey, monthLabel, shortDay } from '../lib/format';
import { listLocalBills, type LocalBill } from '../lib/guest-store';
import { usePublicPlans } from '../lib/plans';
import type { OpenLink } from '../lib/links';
import { useSession } from '../lib/session';
import { CATEGORY_STYLE, OTHER_STYLE, categorySearchText } from '../lib/categories';
import { AdSlot, ConsentBanner } from '../lib/ads';
import { rememberQuota } from '../lib/quota';
import { EarnScansRow } from '../components/EarnScans';
import { AccountMenu } from '../components/AccountMenu';
import type { MyBill, Quota } from '../lib/types';
import { quotaText } from './Scan';
import { useCountry } from '../lib/tax';
import { computeShares, unfinished, useDraft } from '../lib/draft';
import { InstallHint } from '../components/InstallHint';
import { receiptTaxName } from '@zeno/core';

const SECTIONS = [
  { id: 'bills', label: 'Bills' },
  { id: 'friends', label: 'Friends' },
  { id: 'spending', label: 'Spending' },
] as const;

interface Row {
  id: string;
  href: string;
  merchant: string;
  when: string;
  sortKey: string;
  sub: string;
  amount: string;
  category: string | null;
  shared?: boolean;
  chip?: { text: string; tone: 'good' | 'warn' | 'plain' };
}

const CATEGORY_ICON = CATEGORY_STYLE;
const OTHER = OTHER_STYLE;

/** A bill left before it was saved (the Back button, mostly): carry on with it instead of scanning again. */
function UnfinishedBill() {
  const { draft, clear } = useDraft();
  const [asking, setAsking] = useState(false);
  if (!unfinished(draft)) return null;
  const { receipt } = draft;
  const count = receipt.items.length;
  return (
    <section className="request-card" aria-labelledby="unfinished">
      <h2 id="unfinished" className="request-title">
        Carry on with this bill?
      </h2>
      <div className="request-bill">
        <span>
          <strong>{receipt.merchant?.trim() || 'Receipt'}</strong>
          <span>
            {count} {count === 1 ? 'item' : 'items'} · not saved yet
          </span>
        </span>
        <strong className="z-mono">{formatMoney(receipt.totalCents, receipt.currency)}</strong>
      </div>
      {draft.scannedAt && (
        <p className="z-muted small">It’s already been read, so it won’t use another scan.</p>
      )}
      <div className="two-col">
        <button type="button" className="z-btn z-btn--ghost" onClick={() => setAsking(true)}>
          Discard
        </button>
        <Link to="/check" className="z-btn">
          Carry on
        </Link>
      </div>
      <Sheet open={asking} onClose={() => setAsking(false)} title="Discard this bill?">
        <div className="z-stack">
          <p className="z-muted">
            {draft.scannedAt
              ? 'It hasn’t been saved. Reading the receipt again uses another scan.'
              : 'It hasn’t been saved yet.'}
          </p>
          <div className="btn-pair">
            <button type="button" className="z-btn z-btn--block z-btn--soft z-btn--lg" onClick={clear}>
              Discard
            </button>
            <button type="button" className="z-btn z-btn--block z-btn--lg" onClick={() => setAsking(false)}>
              Keep it
            </button>
          </div>
        </div>
      </Sheet>
    </section>
  );
}

export function History({ sharedOnly = false }: { sharedOnly?: boolean }) {
  const { ready, session, signedIn, isGuest, me } = useSession();
  const plans = usePublicPlans();
  const country = useCountry();
  const [bills, setBills] = useState<MyBill[] | null>(null);
  const [local, setLocal] = useState<LocalBill[] | null>(null);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [query, setQuery] = useState('');
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [links, setLinks] = useState<OpenLink[]>([]);
  const [params, setParams] = useSearchParams();
  const asked = sharedOnly ? null : params.get('show');
  const show = SECTIONS.find((s) => s.id === asked)?.id ?? 'bills';

  const load = useCallback(
    async (before?: string) => {
      const scope = sharedOnly ? 'shared' : 'all';
      const q = `/v1/bills?scope=${scope}&limit=30${before ? `&before=${encodeURIComponent(before)}` : ''}`;
      const r = await api.get<{ bills: MyBill[] }>(q);
      setBills((prev) => (before && prev ? [...prev, ...r.bills] : r.bills));
      setMore(r.bills.length === 30);
    },
    [sharedOnly],
  );

  useEffect(() => {
    if (!session) return;
    api
      .get<Quota>('/v1/scans/quota?platform=pwa')
      .then((q) => {
        rememberQuota(q);
        setQuota(q);
      })
      .catch(() => undefined);
    // Bills friends are still tapping. Extra to the list, so a failure here stays quiet.
    if (signedIn && !sharedOnly)
      api
        .get<{ links: OpenLink[] }>('/v1/links')
        .then((r) => setLinks(r.links))
        .catch(() => undefined);
    if (signedIn)
      load().catch((e) => setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network')));
    listLocalBills().then(setLocal);
  }, [session, signedIn, load, sharedOnly]);

  async function respond(pid: string, action: 'accept' | 'decline') {
    try {
      await api.post(`/v1/participants/${pid}/respond`, { action });
      await load();
    } catch (e) {
      setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
    }
  }

  const pending = (bills ?? []).filter((b) => !b.is_owner && b.my_invite_status === 'pending');

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const b of bills ?? []) {
      if (!b.is_owner && b.my_invite_status !== 'accepted') continue;
      const day = b.receipt_date ?? b.created_at.slice(0, 10);
      const people = Number(b.people);
      const toSettle = Number(b.to_settle ?? 0);
      out.push({
        id: b.bill_id,
        href: `/bills/${b.bill_id}`,
        merchant: b.merchant ?? 'Receipt',
        when: day,
        sortKey: b.created_at,
        category: b.category ?? null,
        shared: !b.is_owner,
        sub: b.is_owner
          ? `${shortDay(day)} · ${people === 1 ? 'just you' : `${people} people`}`
          : `${shortDay(day)} · shared by ${b.owner_name ?? 'a friend'}`,
        // In the currency the bill was settled in, when it was converted.
        amount:
          b.fx_currency && b.fx_total_cents != null
            ? formatMoney(
                b.is_owner ? Number(b.fx_total_cents) : Number(b.my_fx_share_cents ?? 0),
                b.fx_currency,
              )
            : formatMoney(b.is_owner ? Number(b.total_cents) : Number(b.my_share_cents ?? 0), b.currency),
        chip:
          b.status === 'settled'
            ? { text: 'Settled', tone: 'good' }
            : !b.is_owner
              ? b.my_paid_at
                ? { text: 'Paid', tone: 'good' }
                : { text: 'To pay', tone: 'warn' }
              : people > 1
                ? toSettle > 0
                  ? { text: `${toSettle} to settle`, tone: 'warn' }
                  : { text: 'Settled', tone: 'good' }
                : undefined,
      });
    }
    if (!sharedOnly) {
      for (const l of local ?? []) {
        const day = l.draft.receipt.date ?? l.createdAt.slice(0, 10);
        out.push({
          id: l.id,
          href: `/local/${l.id}`,
          merchant: l.merchant ?? 'Receipt',
          when: day,
          sortKey: l.createdAt,
          sub: `${shortDay(day)} · ${l.people === 1 ? 'just you' : `${l.people} people`} · on this phone`,
          amount: localAmount(l),
          category: l.draft.category ?? null,
        });
      }
    }
    const q = query.trim().toLowerCase();
    return out
      .filter((r) => !q || r.merchant.toLowerCase().includes(q) || categorySearchText(r.category).includes(q))
      .sort((a, b) => b.sortKey.localeCompare(a.sortKey));
  }, [bills, local, query, sharedOnly]);

  const groups = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const r of rows) {
      const k = monthKey(r.sortKey);
      m.set(k, [...(m.get(k) ?? []), r]);
    }
    return [...m.entries()];
  }, [rows]);

  // Adding up needs two bills that were shared with someone.
  const canCombine =
    !sharedOnly &&
    (bills ?? []).filter((b) => Number(b.people) > 1 && (b.is_owner || b.my_invite_status === 'accepted'))
      .length +
      (local ?? []).filter((l) => l.people > 1).length >
      1;

  if (ready && !session) return <Navigate to="/" replace />;
  const loading = (signedIn && bills === null) || local === null;
  const used = quota?.max != null ? Math.max(0, quota.max - (quota.remaining ?? 0)) : 0;
  const usedPct = quota?.max ? Math.min(100, Math.round((used / quota.max) * 100)) : 0;

  return (
    <div className="screen with-tabbar">
      <PageHeader title={sharedOnly ? 'Shared with you' : 'History'}>
        <AccountMenu />
      </PageHeader>
      {!sharedOnly && (
        <div className="z-seg history-seg" role="group" aria-label="Show">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={s.id === show}
              onClick={() =>
                setParams(s.id === 'bills' ? {} : { show: s.id }, {
                  replace: true,
                  preventScrollReset: true,
                })
              }
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
      {show !== 'bills' ? (
        <main className="screen-main history-main">
          {show === 'friends' ? <FriendsPanel /> : <SpendingPanel />}
        </main>
      ) : (
        <main className="screen-main history-main">
          {!sharedOnly && <UnfinishedBill />}
          {!sharedOnly && <InstallHint />}
          <label className="search-pill history-search">
            <Icon name="search" size={18} />
            <span className="z-sr">Search receipts</span>
            <input
              type="search"
              placeholder="Search merchant or category"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>

          {quota && (
            <section className="plan-card" aria-label="Plan usage">
              <div className="z-between">
                <p className="strong">{isGuest ? 'Guest' : me?.tier === 'paid' ? 'Plus' : 'Free plan'}</p>
                {isGuest ? (
                  <Link to="/signup" className="plan-link">
                    Create account
                  </Link>
                ) : me?.tier !== 'paid' ? (
                  <Link to="/settings/plan" className="plan-link">
                    Upgrade
                  </Link>
                ) : null}
              </div>
              <p className="z-muted small">{quotaText(quota, me?.tier)}</p>
              {quota.max != null && (
                <div
                  className="usage"
                  role="progressbar"
                  aria-label="Scans used"
                  aria-valuemin={0}
                  aria-valuemax={quota.max}
                  aria-valuenow={used}
                >
                  <span style={{ width: `${usedPct}%` }} />
                </div>
              )}
              <EarnScansRow
                quota={quota}
                onEarned={(q) => {
                  rememberQuota(q);
                  setQuota(q);
                }}
              />
              {isGuest ? (
                <p className="z-muted tiny">Guest bills stay on this phone only.</p>
              ) : me?.tier !== 'paid' && plans?.historyDaysFree ? (
                <p className="z-muted tiny">Free history is kept for {plans.historyDaysFree} days.</p>
              ) : null}
            </section>
          )}
          <ErrorNote message={error} />

          {links.length > 0 && (
            <section className="tapping" aria-label="Friends are tapping">
              <h2 className="month">FRIENDS ARE TAPPING</h2>
              <ul className="plain-list bill-list">
                {links.map((l) => (
                  <li key={l.id}>
                    <Link to={`/tap/${l.id}`} className="bill-row">
                      <span
                        className="bill-icon"
                        style={{ background: 'var(--z-shared-tint)' }}
                        aria-hidden="true"
                      >
                        <Icon name="people" size={20} />
                      </span>
                      <span className="bill-main">
                        <strong>{l.merchant ?? 'Receipt'}</strong>
                        <span>
                          {l.friends === 0 ? 'No one has joined yet' : `${l.done} of ${l.friends} done`}
                        </span>
                      </span>
                      <span className="bill-side">
                        <span className="amt">{formatMoney(Number(l.totalCents), l.currency)}</span>
                        <span className="z-chip">Not locked</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {pending.map((b) => (
            <section key={b.bill_id} className="request-card" aria-labelledby={`req-${b.bill_id}`}>
              <div className="z-row">
                <Avatar name={b.owner_name ?? '?'} colourIndex={0} size={36} />
                <h2 id={`req-${b.bill_id}`} className="request-title">
                  {b.owner_name ?? 'Someone'}
                  {b.owner_username && <span className="z-muted at-handle"> @{b.owner_username}</span>} added
                  you to a bill
                </h2>
              </div>
              <div className="request-bill">
                <span>
                  <strong>{b.merchant ?? 'Receipt'}</strong>
                  <span>
                    {formatDate(b.receipt_date ?? b.created_at, {
                      weekday: 'short',
                      day: 'numeric',
                      month: 'short',
                    })}{' '}
                    · {Number(b.people)} people ·{' '}
                    {b.fx_currency && b.fx_total_cents != null
                      ? formatMoney(Number(b.fx_total_cents), b.fx_currency)
                      : formatMoney(Number(b.total_cents), b.currency)}
                  </span>
                </span>
                <span className="request-share">
                  <span>Your share</span>
                  <strong className="z-mono">
                    {b.fx_currency && b.my_fx_share_cents != null
                      ? formatMoney(Number(b.my_fx_share_cents), b.fx_currency)
                      : formatMoney(Number(b.my_share_cents ?? 0), b.currency)}
                  </strong>
                </span>
              </div>
              <p className="z-muted small">
                Your items plus your part of the fees and {receiptTaxName(b.currency, country)}.{' '}
                <Link to={`/bills/${b.bill_id}`}>See the bill</Link>. Accept to keep it in your history; only
                your share counts toward your spending.
              </p>
              <div className="two-col">
                <button
                  type="button"
                  className="z-btn z-btn--ghost"
                  onClick={() => respond(b.my_participant_id!, 'decline')}
                >
                  Not me
                </button>
                <button
                  type="button"
                  className="z-btn"
                  onClick={() => respond(b.my_participant_id!, 'accept')}
                >
                  Accept
                </button>
              </div>
            </section>
          ))}

          <AdSlot placement="history" />
          <ConsentBanner />

          {loading ? (
            <SkeletonList rows={6} label="Loading bills" />
          ) : rows.length === 0 && links.length > 0 && !query ? null : rows.length === 0 ? (
            <div className="empty">
              <Monkey width={96} height={96} />
              <p className="z-display empty-title">{query ? 'No match' : 'No bills yet'}</p>
              {!query && <p className="z-muted">Scan your first receipt and split it in under a minute.</p>}
              {!query && (
                <Link to="/scan" className="z-btn">
                  <Icon name="frame" /> Scan a receipt
                </Link>
              )}
            </div>
          ) : (
            groups.map(([k, list], i) => (
              <section key={k} aria-label={monthLabel(k)}>
                <div className="month-head">
                  <h2 className="month">{monthLabel(k)}</h2>
                  {i === 0 && canCombine && (
                    <Link to="/combine" className="combine-link">
                      <Icon name="divide" size={17} /> Combine bills
                    </Link>
                  )}
                </div>
                <ul className="plain-list bill-list">
                  {list.map((r) => {
                    const cat = (r.category && CATEGORY_ICON[r.category]) || OTHER;
                    return (
                      <li key={r.id}>
                        <Link to={r.href} className={`bill-row${r.shared ? ' is-shared' : ''}`}>
                          <span className="bill-icon" style={{ background: cat.tint }} aria-hidden="true">
                            <Icon name={cat.icon} size={20} />
                          </span>
                          <span className="bill-main">
                            <strong>{r.merchant}</strong>
                            <span>{r.sub}</span>
                          </span>
                          <span className="bill-side">
                            <span className="amt">{r.amount}</span>
                            {r.chip && (
                              <span
                                className={`z-chip ${r.chip.tone === 'good' ? 'z-chip--good' : r.chip.tone === 'warn' ? 'z-chip--warn' : ''}`}
                              >
                                {r.chip.text}
                              </span>
                            )}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
          {more && signedIn && bills && (
            <button
              type="button"
              className="z-btn z-btn--soft z-btn--block"
              onClick={() => load(bills[bills.length - 1]?.created_at)}
            >
              Load older bills
            </button>
          )}
        </main>
      )}
      <TabBar />
    </div>
  );
}

/** A bill kept on this phone, in the currency it was settled in. */
function localAmount(l: LocalBill): string {
  const fx = computeShares(l.draft).fx;
  return fx ? formatMoney(fx.totalCents, fx.to) : formatMoney(l.totalCents, l.currency);
}
