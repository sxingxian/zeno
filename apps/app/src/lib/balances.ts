import { combineBills, formatMoney, matchPeople, sum, type Combined, type PersonGroup } from '@zeno/core';
import type { Reminder } from '../components/claim';
import { api } from './clients';
import { countWord, type ChosenBill } from './combine';
import { computeShares } from './draft';
import { getLocalBill, listLocalBills, saveLocalBill, type LocalBill } from './guest-store';

/** One bill between you and a friend. */
export interface FriendLine {
  id: string;
  billId: string;
  /** Kept on this phone only. */
  local?: boolean;
  merchant: string | null;
  category: string | null;
  date: string;
  currency: string;
  totalCents: number;
  /** More than 0: they owe you. Less than 0: you owe them. */
  cents: number;
  youPaid: boolean;
  /** You may tick it off. */
  canMark: boolean;
  settledAt?: string | null;
  /** They tapped "I’ve paid" on the link; you haven’t confirmed it yet. */
  saidPaid?: boolean;
}
export interface FriendFace {
  ref: string;
  /** Every line that is this friend, so an old link to them still works. */
  refs: string[];
  name: string;
  colourIndex: number;
  onZeno: boolean;
  avatarUrl?: string | null;
}
export interface Friend extends FriendFace {
  lines: FriendLine[];
}
export interface Balances {
  friends: Friend[];
  /** Nothing open with them. */
  settled: FriendFace[];
}

const plain = (s: string) =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase().replace(/\s+/g, ' ');

type LocalLine = FriendLine & { face: FriendFace; paid: boolean };

/** What bills kept on this phone say about each friend. */
export function localLines(bills: readonly LocalBill[]): LocalLine[] {
  return bills.flatMap((b) => {
    const { shares, fx } = computeShares(b.draft);
    const payer = b.draft.payerIndex;
    const me = b.draft.people.findIndex((p) => p.isOwner);
    if (me < 0) return [];
    return shares.flatMap((s): LocalLine[] => {
      const youPaid = payer === me;
      // You paid: everyone else's line. A friend paid: just your own.
      if (s.index === payer || (!youPaid && s.index !== me)) return [];
      const share = fx ? (s.convertedCents ?? s.shareCents) : s.shareCents;
      const friend = b.draft.people[youPaid ? s.index : payer];
      if (share === 0 || !friend) return [];
      const ref = `local-${b.id}-${youPaid ? s.index : payer}`;
      return [
        {
          id: `${b.id}:${s.index}`,
          billId: b.id,
          local: true,
          merchant: b.merchant,
          category: b.draft.category ?? null,
          date: b.draft.receipt.date ?? b.createdAt.slice(0, 10),
          currency: fx?.to ?? b.currency,
          totalCents: fx?.totalCents ?? b.totalCents,
          cents: youPaid ? share : -share,
          youPaid,
          canMark: true,
          settledAt: null,
          paid: !!s.person.paid,
          face: { ref, refs: [ref], name: friend.name, colourIndex: friend.colourIndex, onZeno: false },
        },
      ];
    });
  });
}

const line = ({ face: _face, paid: _paid, ...l }: LocalLine): FriendLine => l;
const newestFirst = (a: FriendLine, b: FriendLine) => b.date.localeCompare(a.date);

/** Bills on this phone join the friend of the same name, unless two friends share it. */
export function withLocal(server: Balances, local: readonly LocalLine[]): Balances {
  const friends = server.friends.map((f) => ({ ...f, refs: [...f.refs], lines: [...f.lines] }));
  const settled = server.settled.map((f) => ({ ...f, refs: [...f.refs] }));
  const named = (name: string) => {
    const same = [...friends, ...settled].filter((f) => plain(f.name) === plain(name));
    return same.length === 1 ? same[0] : same.find((f) => f.ref.startsWith('local-'));
  };
  // Open lines first, so a friend with something open never lands among the settled.
  for (const l of [...local].sort((a, b) => Number(a.paid) - Number(b.paid))) {
    const found = named(l.face.name);
    if (found) found.refs.push(...l.face.refs);
    if (l.paid) {
      if (!found) settled.push({ ...l.face, refs: [...l.face.refs] });
      continue;
    }
    const open = friends.find((f) => f === found);
    if (open) open.lines.push(line(l));
    else {
      if (found) settled.splice(settled.indexOf(found), 1);
      friends.push({ ...(found ?? { ...l.face, refs: [...l.face.refs] }), lines: [line(l)] });
    }
  }
  for (const f of friends) f.lines.sort(newestFirst);
  return { friends, settled };
}

export async function loadBalances(signedIn: boolean): Promise<Balances> {
  const [server, local] = await Promise.all([
    signedIn ? api.get<Balances>('/v1/balances') : { friends: [], settled: [] },
    listLocalBills(),
  ]);
  return withLocal(server, localLines(local));
}

/** Bills you've settled with one friend (Plus), newest first. */
export async function loadSettled(f: FriendFace): Promise<FriendLine[]> {
  const ref = f.refs.find((r) => !r.startsWith('local-'));
  const server = ref ? (await api.get<{ lines: FriendLine[] }>(`/v1/balances/${ref}/settled`)).lines : [];
  const local = localLines(await listLocalBills()).filter((l) => l.paid && f.refs.includes(l.face.ref));
  return [...server, ...local.map(line)].sort(newestFirst);
}

/** Tick off these lines. */
export async function settleLines(lines: readonly FriendLine[]): Promise<void> {
  const can = lines.filter((l) => l.canMark);
  const server = can.filter((l) => !l.local).map((l) => l.id);
  if (server.length) await api.post('/v1/bills/mark-paid', { participants: server });
  for (const l of can.filter((x) => x.local)) {
    const saved = await getLocalBill(l.billId);
    if (!saved) continue;
    const index = Number(l.id.slice(l.id.lastIndexOf(':') + 1));
    await saveLocalBill({
      ...saved.draft,
      people: saved.draft.people.map((p, i) => (i === index ? { ...p, paid: true } : p)),
    });
  }
}

// ------------------------------------------------------------- adding up

export interface Net {
  currency: string;
  cents: number;
}
/** What it comes to, one total per currency. The currency on most bills is first. */
export function nets(lines: readonly FriendLine[], order: readonly string[] = []): Net[] {
  const by = new Map<string, FriendLine[]>();
  for (const l of lines) by.set(l.currency, [...(by.get(l.currency) ?? []), l]);
  const at = (c: string) => (order.includes(c) ? order.indexOf(c) : order.length);
  return [...by.entries()]
    .sort(([a, x], [b, y]) => at(a) - at(b) || y.length - x.length)
    .map(([currency, list]) => ({ currency, cents: sum(list.map((l) => l.cents)) }))
    .filter((n) => n.cents !== 0);
}
/** Currencies, most used first, so every friend's totals come in the same order. */
export function currencyOrder(friends: readonly Friend[]): string[] {
  const n = new Map<string, number>();
  for (const l of friends.flatMap((f) => f.lines)) n.set(l.currency, (n.get(l.currency) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
}

export const moneyList = (list: readonly Net[]) => {
  const t = list.map((n) => formatMoney(Math.abs(n.cents), n.currency));
  return t.length > 1 ? `${t.slice(0, -1).join(', ')} and ${t[t.length - 1]}` : (t[0] ?? '');
};

/** Everything coming back to you, and everything you owe. Never netted between friends. */
export function headline(friends: readonly Friend[]): { back: Net[]; owe: Net[]; backBills: FriendLine[] } {
  const order = currencyOrder(friends);
  const back = new Map<string, number>();
  const owe = new Map<string, number>();
  const backBills: FriendLine[] = [];
  for (const f of friends)
    for (const n of nets(f.lines, order)) {
      const to = n.cents > 0 ? back : owe;
      to.set(n.currency, (to.get(n.currency) ?? 0) + Math.abs(n.cents));
      if (n.cents > 0) backBills.push(...f.lines.filter((l) => l.currency === n.currency));
    }
  const list = (m: Map<string, number>) =>
    [...m.entries()]
      .map(([currency, cents]) => ({ currency, cents }))
      .sort((a, b) => order.indexOf(a.currency) - order.indexOf(b.currency));
  return { back: list(back), owe: list(owe), backBills };
}

export const owner = (name: string) => (/s$/i.test(name) ? `${name}’` : `${name}’s`);

/** "Mei owes you S$59.87" */
export function balanceTitle(name: string, list: readonly Net[], open: boolean): string {
  const n = list[0];
  if (!n) return open ? `You and ${name} are even` : `You and ${name} are all settled`;
  const amount = formatMoney(Math.abs(n.cents), n.currency);
  return n.cents > 0 ? `${name} owes you ${amount}` : `You owe ${name} ${amount}`;
}

/** "Three bills, with your share of Mei’s bill taken off." */
export function balanceNote(name: string, lines: readonly FriendLine[], list: readonly Net[]): string {
  const bills = `${countWord(lines.length)} ${lines.length === 1 ? 'bill' : 'bills'}`;
  const sign = Math.sign(list[0]?.cents ?? 0);
  const off = lines.filter((l) => l.currency === list[0]?.currency && Math.sign(l.cents) === -sign);
  const more = list
    .slice(1)
    .map(
      (n) =>
        `${n.cents > 0 ? `${name} also owes you` : `You also owe ${name}`} ${formatMoney(Math.abs(n.cents), n.currency)}.`,
    )
    .join(' ');
  const first =
    !sign || off.length === 0
      ? `${bills}.`
      : sign > 0
        ? off.every((l) => !l.youPaid)
          ? `${bills}, with your share of ${off.length === 1 ? `${owner(name)} bill` : `${owner(name)} bills`} taken off.`
          : `${bills}, with what you owe ${name} taken off.`
        : `${bills}, with what ${name} owes you taken off.`;
  return more ? `${first} ${more}` : first;
}

/** Whose share a line is: "Mei’s share", "your share", or money going back after a voucher. */
export function lineWhose(l: FriendLine, name: string): string {
  if (l.youPaid) return l.cents > 0 ? `${owner(name)} share` : `back to ${name}`;
  return l.cents < 0 ? 'your share' : 'back to you';
}

export function reminderFor(f: Friend, list: readonly Net[]): Reminder {
  const due = list.filter((n) => n.cents > 0);
  const lines = f.lines.filter((l) => due.some((n) => n.currency === l.currency));
  const label = (l: FriendLine) => l.merchant ?? 'a receipt';
  return {
    name: f.name,
    merchant: lines.length === 1 ? lines[0]!.merchant : null,
    bills: [...new Set(lines.filter((l) => l.cents > 0).map(label))],
    less: [...new Set(lines.filter((l) => l.cents < 0).map(label))],
    amount: moneyList(due),
  };
}

/** The open bills between you two, ready for the shared totals picture. */
export function pairTotals(
  f: Friend,
  myName: string,
): { bills: ChosenBill[]; groups: PersonGroup[]; results: Combined[] } {
  const bills = f.lines.map((l): ChosenBill => {
    const payer = { cents: 0, paid: true, isPayer: true };
    const other = { cents: l.youPaid ? l.cents : -l.cents, paid: false, isPayer: false };
    const base = { canMark: false, lineId: '' };
    return {
      id: l.id,
      local: !!l.local,
      label: l.merchant ?? 'Receipt',
      date: l.date,
      currency: l.currency,
      totalCents: l.totalCents,
      people: [
        {
          ...base,
          ref: `${l.id}:me`,
          account: 'me',
          name: myName || 'You',
          colourIndex: f.colourIndex + 1,
          isMe: true,
          ...(l.youPaid ? payer : other),
        },
        {
          ...base,
          ref: `${l.id}:them`,
          account: 'them',
          name: f.name,
          colourIndex: f.colourIndex,
          isMe: false,
          ...(l.youPaid ? other : payer),
        },
      ],
    };
  });
  bills.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
  const { groups } = matchPeople(bills);
  return { bills, groups, results: combineBills(bills, groups) };
}
