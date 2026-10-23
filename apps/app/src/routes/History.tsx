import { formatMoney } from '@zeno/core';
import { ApiRequestError, Monkey, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate } from 'react-router';
import { Icon } from '../components/Icon';
import { Avatar, ErrorNote, PageHeader, TabBar } from '../components/ui';
import { api } from '../lib/clients';
import { monthKey, monthLabel, shortDay } from '../lib/format';
import { listLocalBills, type LocalBill } from '../lib/guest-store';
import { useSession } from '../lib/session';
import type { MyBill, Quota } from '../lib/types';
import { quotaText } from './Scan';

interface Row {
  id: string;
  href: string;
  merchant: string;
  when: string;
  sortKey: string;
  sub: string;
  amount: string;
  chip?: { text: string; tone: 'good' | 'warn' | 'plain' };
}

export function History({ sharedOnly = false }: { sharedOnly?: boolean }) {
  const { ready, session, signedIn, isGuest, me } = useSession();
  const [bills, setBills] = useState<MyBill[] | null>(null);
  const [local, setLocal] = useState<LocalBill[] | null>(null);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [query, setQuery] = useState('');
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      .then(setQuota)
      .catch(() => undefined);
    if (signedIn)
      load().catch((e) => setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network')));
    listLocalBills().then(setLocal);
  }, [session, signedIn, load]);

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
      out.push({
        id: b.bill_id,
        href: `/bills/${b.bill_id}`,
        merchant: b.merchant ?? 'Receipt',
        when: day,
        sortKey: b.created_at,
        sub: b.is_owner
          ? `${shortDay(day)} · ${people === 1 ? 'just you' : `${people} people`}`
          : `${shortDay(day)} · shared with you`,
        amount: formatMoney(b.is_owner ? Number(b.total_cents) : Number(b.my_share_cents ?? 0), b.currency),
        chip:
          b.status === 'settled'
            ? { text: 'Settled', tone: 'good' }
            : !b.is_owner
              ? b.my_paid_at
                ? { text: 'Paid', tone: 'good' }
                : { text: 'To pay', tone: 'warn' }
              : people > 1
                ? { text: 'Open', tone: 'plain' }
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
          amount: formatMoney(l.totalCents, l.currency),
        });
      }
    }
    const q = query.trim().toLowerCase();
    return out
      .filter((r) => !q || r.merchant.toLowerCase().includes(q))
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

  if (ready && !session) return <Navigate to="/" replace />;
  const loading = (signedIn && bills === null) || local === null;
  const name = me?.profile?.display_name ?? me?.email ?? 'Guest';

  return (
    <div className="screen with-tabbar">
      <PageHeader title={sharedOnly ? 'Shared with you' : 'History'}>
        <Link to="/settings" aria-label="Account">
          <Avatar name={name} colourIndex={0} size={40} />
        </Link>
      </PageHeader>
      <main className="screen-main">
        <label className="search">
          <span className="z-sr">Search receipts</span>
          <input
            className="z-input"
            type="search"
            placeholder="Search receipts"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>

        {quota && (
          <div className="plan-banner z-between">
            <span>
              <strong>{isGuest ? 'Guest' : me?.tier === 'paid' ? 'Plus' : 'Free plan'}</strong>
              <span className="z-muted small block">{quotaText(quota, me?.tier)}</span>
            </span>
            {isGuest ? (
              <Link to="/signin" className="z-btn z-btn--sm">
                Create account
              </Link>
            ) : me?.tier !== 'paid' ? (
              <Link to="/settings/plan" className="z-btn z-btn--sm">
                Upgrade
              </Link>
            ) : null}
          </div>
        )}
        {isGuest && (
          <p className="z-note small">
            Guest bills stay on this phone only. Create a free account to keep them if you change phones.
          </p>
        )}
        <ErrorNote message={error} />

        {pending.map((b) => (
          <section key={b.bill_id} className="z-card invite-card" aria-label="Bill shared with you">
            <p className="z-eyebrow">Added you to a bill</p>
            <h2 className="z-display invite-title">{b.merchant ?? 'Receipt'}</h2>
            <p className="z-muted small">
              {shortDay(b.receipt_date ?? b.created_at)} · {Number(b.people)} people ·{' '}
              {formatMoney(Number(b.total_cents), b.currency)}
            </p>
            <div className="z-between invite-share">
              <span>Your share</span>
              <span className="z-display">{formatMoney(Number(b.my_share_cents ?? 0), b.currency)}</span>
            </div>
            <p className="z-muted small">
              Accept to keep it in your history. Only your share counts toward your spending.
            </p>
            <div className="two-col">
              <button
                type="button"
                className="z-btn z-btn--ghost"
                onClick={() => respond(b.my_participant_id!, 'decline')}
              >
                Not me
              </button>
              <button type="button" className="z-btn" onClick={() => respond(b.my_participant_id!, 'accept')}>
                Accept
              </button>
            </div>
            <Link to={`/bills/${b.bill_id}`} className="small">
              See the bill
            </Link>
          </section>
        ))}

        {loading ? (
          <span className="z-spinner center-block" role="status" aria-label="Loading bills" />
        ) : rows.length === 0 ? (
          <div className="empty">
            <Monkey width={96} height={96} />
            <p className="z-display empty-title">{query ? 'No match' : 'No bills yet'}</p>
            {!query && <p className="z-muted">Scan your first receipt and split it in under a minute.</p>}
            {!query && (
              <Link to="/scan" className="z-btn">
                <Icon name="camera" /> Scan a receipt
              </Link>
            )}
          </div>
        ) : (
          groups.map(([k, list]) => (
            <section key={k} aria-label={monthLabel(k)}>
              <h2 className="z-eyebrow month">{monthLabel(k)}</h2>
              <ul className="plain-list bill-list">
                {list.map((r) => (
                  <li key={r.id}>
                    <Link to={r.href} className="bill-row">
                      <span className="bill-main">
                        <strong>{r.merchant}</strong>
                        <span className="z-muted small">{r.sub}</span>
                      </span>
                      <span className="bill-side">
                        <span className="z-mono strong">{r.amount}</span>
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
                ))}
              </ul>
            </section>
          ))
        )}
        {more && signedIn && bills && (
          <button
            type="button"
            className="z-btn z-btn--ghost z-btn--block"
            onClick={() => load(bills[bills.length - 1]?.created_at)}
          >
            Load older bills
          </button>
        )}
      </main>
      <TabBar />
    </div>
  );
}
