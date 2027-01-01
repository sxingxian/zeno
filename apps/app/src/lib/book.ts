import { formatMoney, sum } from '@zeno/core';
import { ApiRequestError, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { colourVar, tintOf } from '../components/people';
import { loadBalances, type Balances, type FriendLine } from './balances';
import { categorySearchText } from './categories';
import { api } from './clients';
import { computeShares } from './draft';
import { listLocalBills, type LocalBill } from './guest-store';
import type { OpenLink } from './links';
import { useSession } from './session';
import type { MyBill } from './types';

/** A stretch of a bill's bar: somebody's part, strong while it's still owed. */
export interface Stretch {
  weight: number;
  colour: string;
}
/** A bill as every list shows it. */
export interface BillRow {
  id: string;
  href: string;
  name: string;
  /** Day on the receipt, YYYY-MM-DD. */
  day: string;
  sortKey: string;
  amount: string;
  /** Your own part, in words; null when you're not on it. */
  mine: string | null;
  status: string;
  /** in: money coming to you. out: money you owe. done: nothing left. */
  way: 'in' | 'out' | 'done' | 'wait';
  strip: Stretch[];
  category: string | null;
  /** More than one person, so it can be added up with others. */
  shared: boolean;
  find: string;
}

/** Something about a bill changed: lists on screen beside it read again. */
const CHANGED = 'zeno:bills';
export const changed = () => window.dispatchEvent(new Event(CHANGED));

const REST = 'var(--z-surface-2)';

type Owed = FriendLine & { friend: string; colourIndex: number };

/** What's still open on each bill, from the friends' balances. */
export function openByBill(b: Balances | null): Map<string, Owed[]> {
  const m = new Map<string, Owed[]>();
  for (const f of b?.friends ?? [])
    for (const l of f.lines)
      m.set(l.billId, [...(m.get(l.billId) ?? []), { ...l, friend: f.name, colourIndex: f.colourIndex }]);
  return m;
}

/** The bar and the words for a bill, from who still owes what. */
export function standing(
  open: readonly Owed[],
  bill: { totalCents: number; mineCents: number; currency: string; people: number; settled: boolean },
): Pick<BillRow, 'status' | 'way' | 'strip'> {
  const me = (c: string) => ({ weight: Math.max(0, bill.mineCents), colour: c });
  if (bill.people <= 1) return { status: 'Just you', way: 'done', strip: [{ weight: 1, colour: tintOf(0) }] };
  const owing = open.filter((l) => l.youPaid && l.cents > 0);
  const mine = open.filter((l) => !l.youPaid && l.cents < 0);
  const coming = sum(owing.map((l) => l.cents));
  const due = -sum(mine.map((l) => l.cents));
  const left = Math.max(0, bill.totalCents - bill.mineCents - coming);
  const others = Math.max(1, bill.people - 1 - owing.length);
  // Everyone who has paid, in even pale stretches: who they are is on the bill itself.
  const paid =
    left > 0 ? Array.from({ length: others }, () => ({ weight: left / others, colour: REST })) : [];
  if (due > 0)
    return {
      status: `You owe ${formatMoney(due, bill.currency)}`,
      way: 'out',
      strip: [me(colourVar(0)), ...paid],
    };
  const strip = [
    me(tintOf(0)),
    ...owing.map((l) => ({ weight: l.cents, colour: colourVar(l.colourIndex) })),
    ...paid,
  ].filter((s) => s.weight > 0);
  if (coming > 0) return { status: `${formatMoney(coming, bill.currency)} to come`, way: 'in', strip };
  return { status: 'Settled', way: 'done', strip };
}

function accountRow(b: MyBill, open: readonly Owed[]): BillRow {
  const fx = b.fx_currency && b.fx_total_cents != null;
  const currency = fx ? b.fx_currency! : b.currency;
  const totalCents = Number(fx ? b.fx_total_cents : b.total_cents);
  const mineCents = Number((fx ? b.my_fx_share_cents : b.my_share_cents) ?? 0);
  const day = b.receipt_date ?? b.created_at.slice(0, 10);
  const pending = !b.is_owner && b.my_invite_status === 'pending';
  const stand = standing(open, {
    totalCents,
    mineCents,
    currency,
    people: Number(b.people),
    settled: b.status === 'settled',
  });
  // The balances say what's open. Without them, the bill's own status does.
  const known =
    stand.way !== 'done' || b.status === 'settled' || Number(b.people) <= 1 || Number(b.to_settle ?? 0) === 0;
  return {
    id: b.bill_id,
    href: `/bills/${b.bill_id}`,
    name: b.merchant ?? 'Receipt',
    day,
    sortKey: b.created_at,
    amount: formatMoney(totalCents, currency),
    mine: b.my_share_cents == null ? null : formatMoney(mineCents, currency),
    ...stand,
    ...(pending
      ? { status: `New from ${b.owner_name ?? 'a friend'}`, way: 'out' as const }
      : known
        ? {}
        : !b.is_owner && b.my_paid_at
          ? {}
          : { status: 'Open', way: 'wait' as const }),
    category: b.category ?? null,
    shared: Number(b.people) > 1 && (b.is_owner || b.my_invite_status === 'accepted'),
    find: [b.merchant, b.owner_name, ...open.map((l) => l.friend), categorySearchText(b.category)]
      .filter(Boolean)
      .join(' ')
      .toLowerCase(),
  };
}

function localRow(l: LocalBill, open: readonly Owed[]): BillRow {
  const { shares, fx } = computeShares(l.draft);
  const me = shares.find((s) => s.person.isOwner);
  const currency = fx?.to ?? l.currency;
  const totalCents = fx?.totalCents ?? l.totalCents;
  const mineCents = me ? (fx ? (me.convertedCents ?? me.shareCents) : me.shareCents) : 0;
  return {
    id: l.id,
    href: `/local/${l.id}`,
    name: l.merchant ?? 'Receipt',
    day: l.draft.receipt.date ?? l.createdAt.slice(0, 10),
    sortKey: l.createdAt,
    amount: formatMoney(totalCents, currency),
    mine: me ? formatMoney(mineCents, currency) : null,
    ...standing(open, { totalCents, mineCents, currency, people: l.people, settled: false }),
    category: l.draft.category ?? null,
    shared: l.people > 1,
    find: [l.merchant, ...l.draft.people.map((p) => p.name), categorySearchText(l.draft.category)]
      .filter(Boolean)
      .join(' ')
      .toLowerCase(),
  };
}

const PAGE = 30;

/** Every bill you're on, what's open between you and your friends, and links still being tapped. */
export function useBook() {
  const { session, signedIn } = useSession();
  const [bills, setBills] = useState<MyBill[] | null>(null);
  const [local, setLocal] = useState<LocalBill[] | null>(null);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [owedError, setOwedError] = useState(false);
  const [links, setLinks] = useState<OpenLink[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const page = useCallback(async (before?: string) => {
    const r = await api.get<{ bills: MyBill[] }>(
      `/v1/bills?scope=all&limit=${PAGE}${before ? `&before=${encodeURIComponent(before)}` : ''}`,
    );
    setBills((prev) => (before && prev ? [...prev, ...r.bills] : r.bills));
    setMore(r.bills.length === PAGE);
  }, []);

  const load = useCallback(async () => {
    if (!session) return;
    setError(null);
    await Promise.all([
      signedIn
        ? page().catch((e) => setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network')))
        : undefined,
      loadBalances(signedIn)
        .then((b) => {
          setBalances(b);
          setOwedError(false);
        })
        .catch(() => setOwedError(true)),
      // Bills friends are still tapping: extra to the list, so a failure here stays quiet.
      signedIn
        ? api
            .get<{ links: OpenLink[] }>('/v1/links')
            .then((r) => setLinks(r.links))
            .catch(() => undefined)
        : undefined,
      listLocalBills().then(setLocal),
    ]);
  }, [session, signedIn, page]);
  useEffect(() => {
    void load();
    const again = () => void load();
    window.addEventListener(CHANGED, again);
    return () => window.removeEventListener(CHANGED, again);
  }, [load]);

  const rows = useMemo(() => {
    const open = openByBill(balances);
    return [
      ...(bills ?? [])
        .filter((b) => b.is_owner || b.my_invite_status === 'accepted' || b.my_invite_status === 'pending')
        .map((b) => accountRow(b, open.get(b.bill_id) ?? [])),
      ...(local ?? []).map((l) => localRow(l, open.get(l.id) ?? [])),
    ].sort((a, b) => b.sortKey.localeCompare(a.sortKey));
  }, [bills, local, balances]);

  const respond = useCallback(
    async (participant: string, action: 'accept' | 'decline') => {
      try {
        await api.post(`/v1/participants/${participant}/respond`, { action });
        await load();
        return true;
      } catch (e) {
        setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
        return false;
      }
    },
    [load],
  );

  return {
    rows,
    /** Bills someone added you to, waiting for an answer. */
    asked: (bills ?? []).filter((b) => !b.is_owner && b.my_invite_status === 'pending'),
    links,
    balances,
    owedError,
    loading: (signedIn && bills === null && !error) || local === null || (!balances && !owedError),
    error,
    more: more && signedIn,
    loadMore: () => {
      const last = bills?.[bills.length - 1];
      if (last) page(last.created_at).catch(() => setError(errorMessage('network')));
    },
    load,
    respond,
  };
}
export type Book = ReturnType<typeof useBook>;
