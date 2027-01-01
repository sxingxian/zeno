import {
  KIND_LABEL,
  formatMoney,
  spendLines,
  type ItemKind,
  type KindRule,
  type SpendBill,
  type SpendKind,
  type SpendLine,
} from '@zeno/core';
import type { IconName } from '../components/Icon';
import { api } from './clients';
import { computeShares } from './draft';
import { listLocalBills, type LocalBill } from './guest-store';
import { addMonths, formatDate, monthKey } from './format';

export interface MonthTotal {
  month: string;
  currency: string;
  mineCents: number;
  billsCents: number;
  bills: number;
}
export interface Spending {
  plus: boolean;
  totals: MonthTotal[];
  /** What you had, with Plus. */
  lines: SpendLine[];
}
interface Answer {
  plus: boolean;
  totals: MonthTotal[];
  bills?: SpendBill[];
  rules?: KindRule[];
}

export const KIND_STYLE: Record<SpendKind, { icon: IconName; colour: string }> = {
  meals: { icon: 'fork', colour: 'p1' },
  groceries: { icon: 'basket', colour: 'p3' },
  coffee: { icon: 'cup', colour: 'p4' },
  alcohol: { icon: 'glass', colour: 'p2' },
  dessert: { icon: 'cake', colour: 'p8' },
  soft: { icon: 'drop', colour: 'p7' },
  transport: { icon: 'car', colour: 'p5' },
  travel: { icon: 'send', colour: 'p10' },
  household: { icon: 'home', colour: 'p9' },
  clothes: { icon: 'bag', colour: 'p6' },
  fun: { icon: 'star', colour: 'p5' },
  other: { icon: 'tag', colour: 'p4' },
  treats: { icon: 'gift', colour: 'p6' },
};

const NOUN: Partial<Record<SpendKind, [string, string]>> = {
  meals: ['dish', 'dishes'],
  coffee: ['drink', 'drinks'],
  soft: ['drink', 'drinks'],
  alcohol: ['drink', 'drinks'],
  transport: ['ride', 'rides'],
  treats: ['bill', 'bills'],
};
export function counted(kind: SpendKind, n: number): string {
  const [one, many] = NOUN[kind] ?? ['item', 'items'];
  return `${n} ${n === 1 ? one : many}`;
}

export const isKind = (v: string | undefined): v is SpendKind => !!v && v in KIND_LABEL;

// ------------------------------------------------------------- months

export const addMonth = (month: string, n: number) => monthKey(addMonths(`${month}-01`, n));
/** "December", with the year once there could be another one since. */
export function monthName(month: string, now: string): string {
  return formatDate(
    `${month}-01`,
    month > addMonth(now, -12) ? { month: 'long' } : { month: 'long', year: 'numeric' },
  );
}
/** "Dec" */
export const monthShort = (month: string) => monthName(month, month).slice(0, 3);
/** The months up to and including this one, oldest first. */
export const monthsTo = (month: string, n: number) =>
  Array.from({ length: n }, (_, i) => addMonth(month, i - n + 1));

// ------------------------------------------------------------- bills on this phone

/** A bill kept on this phone, as the server would describe one. Null when you're not on it. */
export function localSpendBill(l: LocalBill): SpendBill | null {
  const d = l.draft;
  const me = d.people.findIndex((p) => p.isOwner);
  const { shares, fx } = computeShares(d);
  const share = shares[me];
  if (!share) return null;
  const rate = fx && share.shareCents ? (share.convertedCents ?? share.shareCents) / share.shareCents : 1;
  const treating = share.extras
    .filter((e) => e.kind === 'treating')
    .reduce((n, e) => n + Math.abs(e.cents), 0);
  return {
    id: l.id,
    merchant: l.merchant,
    date: d.receipt.date ?? l.createdAt.slice(0, 10),
    category: d.category ?? null,
    currency: fx?.to ?? l.currency,
    totalCents: fx?.totalCents ?? l.totalCents,
    mineCents: Math.max(0, fx ? (share.convertedCents ?? share.shareCents) : share.shareCents),
    treatingCents: Math.round(treating * rate),
    receiptCurrency: l.currency,
    lines: d.receipt.items.flatMap((it, i): SpendBill['lines'] => {
      const each = Math.round((it.totalCents + (it.discountCents ?? 0)) / Math.max(1, it.qty));
      const base = { name: it.name, qty: it.qty, eachCents: each };
      if (d.mode === 'even')
        return [
          {
            ...base,
            cents: Math.round(it.totalCents / d.people.length),
            alone: d.people.length === 1,
            count: null,
          },
        ];
      const mine = share.lines.find((s) => s.itemIndex === i);
      if (!mine) return [];
      const p = mine.portion;
      return [
        {
          ...base,
          cents: Math.max(0, mine.cents),
          alone: mine.sharedBy === 1,
          count: p && p.den === it.qty ? p.num : null,
        },
      ];
    }),
  };
}

function addUp(totals: readonly MonthTotal[], local: readonly SpendBill[]): MonthTotal[] {
  const by = new Map(totals.map((t) => [`${t.month}|${t.currency}`, { ...t }]));
  for (const b of local) {
    const month = monthKey(b.date);
    const k = `${month}|${b.currency}`;
    const t = by.get(k) ?? { month, currency: b.currency, mineCents: 0, billsCents: 0, bills: 0 };
    t.mineCents += b.mineCents;
    t.billsCents += b.totalCents;
    t.bills += 1;
    by.set(k, t);
  }
  return [...by.values()];
}

/** The server answers six months at a time. */
const AT_ONCE = 6;

/** What was yours in the months up to `month`, from your account and this phone. */
export async function loadSpending(month: string, months: number, signedIn: boolean): Promise<Spending> {
  const asks = Array.from({ length: Math.ceil(months / AT_ONCE) }, (_, i) => addMonth(month, -i * AT_ONCE));
  const [got, saved] = await Promise.all([
    signedIn ? Promise.all(asks.map((m) => api.get<Answer>(`/v1/spending?month=${m}`))) : [],
    listLocalBills(),
  ]);
  const from = addMonth(month, 1 - Math.max(2, months));
  const inRange = (day: string) => monthKey(day) >= from && monthKey(day) <= month;
  const local = saved.flatMap((l) => localSpendBill(l) ?? []).filter((b) => inRange(b.date));
  const plus = got[0]?.plus ?? false;
  // Two answers can hold the same month without Plus (each adds the month before): keep it once.
  const totals = new Map(got.flatMap((g) => g.totals).map((t) => [`${t.month}|${t.currency}`, t]));
  const rules = got[0]?.rules ?? [];
  return {
    plus,
    totals: addUp([...totals.values()], local),
    lines: plus ? [...got.flatMap((g) => g.bills ?? []), ...local].flatMap((b) => spendLines(b, rules)) : [],
  };
}

/** The same lines once an item has moved: every one of them, or those on these bills. */
export function moveItem(
  lines: readonly SpendLine[],
  key: string,
  kind: ItemKind,
  bills: readonly string[] | null,
): SpendLine[] {
  return lines.map((l) =>
    l.key === key && l.kind !== 'treats' && (!bills || bills.includes(l.billId)) ? { ...l, kind } : l,
  );
}

export async function saveMove(name: string, kind: ItemKind, bills: readonly string[] | null) {
  if (!bills) await api.put('/v1/spending/kind', { name, kind, billId: null });
  else for (const billId of bills) await api.put('/v1/spending/kind', { name, kind, billId });
}

// ------------------------------------------------------------- what it went on

/** Currencies you spent in over these months, the one with the most bills first. */
export function currenciesIn(totals: readonly MonthTotal[], months: readonly string[]): string[] {
  const n = new Map<string, number>();
  for (const t of totals) if (months.includes(t.month)) n.set(t.currency, (n.get(t.currency) ?? 0) + t.bills);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c]) => c);
}

export function sumOf(totals: readonly MonthTotal[], months: readonly string[], currency: string) {
  return totals
    .filter((t) => t.currency === currency && months.includes(t.month))
    .reduce(
      (s, t) => ({ mine: s.mine + t.mineCents, bills: s.bills + t.billsCents, count: s.count + t.bills }),
      { mine: 0, bills: 0, count: 0 },
    );
}

export interface KindSum {
  kind: SpendKind;
  cents: number;
  times: number;
}
/** The most first; "Other" always last. */
export function byKind(lines: readonly SpendLine[]): KindSum[] {
  const m = new Map<SpendKind, KindSum>();
  for (const l of lines) {
    const k = m.get(l.kind) ?? { kind: l.kind, cents: 0, times: 0 };
    k.cents += l.cents;
    k.times += l.times;
    m.set(l.kind, k);
  }
  return [...m.values()].sort(
    (a, b) => Number(a.kind === 'other') - Number(b.kind === 'other') || b.cents - a.cents,
  );
}

export interface ItemSum {
  key: string;
  name: string;
  times: number;
  cents: number;
  places: string[];
  /** The latest price of one, and what it's printed in. */
  eachCents: number;
  eachCurrency: string;
  bills: string[];
}
export function byItem(lines: readonly SpendLine[]): ItemSum[] {
  const m = new Map<string, ItemSum & { date: string }>();
  for (const l of lines) {
    const i = m.get(l.key) ?? {
      ...{ key: l.key, name: l.name, times: 0, cents: 0, places: [], bills: [], date: '' },
      ...{ eachCents: 0, eachCurrency: l.eachCurrency },
    };
    i.times += l.times;
    i.cents += l.cents;
    if (l.merchant && !i.places.includes(l.merchant)) i.places.push(l.merchant);
    if (!i.bills.includes(l.billId)) i.bills.push(l.billId);
    if (l.date >= i.date)
      Object.assign(i, { name: l.name, date: l.date, eachCents: l.eachCents, eachCurrency: l.eachCurrency });
    m.set(l.key, i);
  }
  return [...m.values()].sort((a, b) => b.cents - a.cents);
}

/** "S$28.40 less than November." Null with nothing to compare. */
export function against(now: number, before: number, currency: string, name: string): string | null {
  if (before === 0) return null;
  const d = now - before;
  if (d === 0) return `The same as ${name}.`;
  return `${formatMoney(Math.abs(d), currency)} ${d < 0 ? 'less' : 'more'} than ${name}.`;
}
