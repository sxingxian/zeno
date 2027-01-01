import type { Cents } from './money';

/**
 * Several bills, one total each. Works out who owes whom across all of them,
 * leaves out what's already paid, and nets it down to the fewest payments.
 * Different currencies are never added together.
 */

export interface CombinePerson {
  /** Unique across the chosen bills. */
  ref: string;
  /** Same value = same Zeno account (an opaque label, not an id). Null for name-only people. */
  account: string | null;
  name: string;
  colourIndex: number;
  isMe: boolean;
  isPayer: boolean;
  /** Their share, in the currency the bill is settled in. */
  cents: Cents;
  paid: boolean;
}
export interface CombineBill {
  id: string;
  label: string;
  date: string | null;
  currency: string;
  totalCents: Cents;
  people: CombinePerson[];
}

export interface PersonGroup {
  id: string;
  name: string;
  colourIndex: number;
  isMe: boolean;
  refs: string[];
  billIds: string[];
}
/** Answers to "is this the same person?", by any ref of each side. */
export interface MatchAnswers {
  same: [string, string][];
  different: [string, string][];
}
export interface Matching {
  groups: PersonGroup[];
  /** Names close enough to ask about. Empty once everyone is settled. */
  questions: [PersonGroup, PersonGroup][];
}

const plain = (s: string) =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase().replace(/\s+/g, ' ');

/** One letter added, missing, swapped for another or swapped round. */
function oneSlip(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const [x, y] = [a.slice(i, a.length - j), b.slice(i, b.length - j)];
  return (
    (x.length <= 1 && y.length <= 1) || (x.length === 2 && y.length === 2 && x[0] === y[1] && x[1] === y[0])
  );
}

/** "Mei" and "Mei Ling", or "Priya" and "Prya". */
export function similarNames(a: string, b: string): boolean {
  const [x, y] = [plain(a), plain(b)];
  if (x === y) return true;
  if (x.startsWith(`${y} `) || y.startsWith(`${x} `)) return true;
  return Math.min(x.length, y.length) >= 4 && oneSlip(x, y);
}

/**
 * Who is who across the bills. Zeno accounts match by account and everyone
 * else by the same name. Two people on one bill are never merged, and nor are
 * two different accounts.
 */
export function matchPeople(
  bills: readonly CombineBill[],
  answers: MatchAnswers = { same: [], different: [] },
): Matching {
  const people = bills.flatMap((b) => b.people.map((p) => ({ ...p, billId: b.id })));
  const byRef = new Map(people.map((p) => [p.ref, p]));
  const parent = new Map(people.map((p) => [p.ref, p.ref]));
  const find = (r: string): string => {
    let x = r;
    while (parent.get(x) !== x) x = parent.get(x)!;
    return x;
  };
  const members = (root: string) => people.filter((p) => find(p.ref) === root);
  const canJoin = (a: string, b: string): boolean => {
    const [x, y] = [find(a), find(b)];
    if (x === y) return false;
    const [mx, my] = [members(x), members(y)];
    const inX = new Set(mx.map((p) => p.billId));
    if (my.some((p) => inX.has(p.billId))) return false;
    const accounts = new Set([...mx, ...my].map((p) => p.account).filter(Boolean));
    if (accounts.size > 1) return false;
    return !answers.different.some(([d, e]) => {
      if (!byRef.has(d) || !byRef.has(e)) return false;
      const [f, g] = [find(d), find(e)];
      return (f === x && g === y) || (f === y && g === x);
    });
  };
  const join = (a: string, b: string) => {
    if (canJoin(a, b)) parent.set(find(b), find(a));
  };

  const me = people.filter((p) => p.isMe);
  me.slice(1).forEach((p) => join(me[0]!.ref, p.ref));
  const first = new Map<string, string>();
  for (const p of people) {
    if (!p.account) continue;
    const seen = first.get(p.account);
    if (seen) join(seen, p.ref);
    else first.set(p.account, p.ref);
  }
  for (const [a, b] of answers.same) if (byRef.has(a) && byRef.has(b)) join(a, b);
  // Same name: merged, unless two accounts go by it. Then a typed name could be either, so ask.
  const accountsNamed = new Map<string, Set<string>>();
  for (const p of people)
    if (p.account) {
      const k = plain(p.name);
      accountsNamed.set(k, (accountsNamed.get(k) ?? new Set()).add(p.account));
    }
  const hasAccount = (ref: string) => members(find(ref)).some((q) => q.account);
  for (const p of people) {
    const shared = (accountsNamed.get(plain(p.name))?.size ?? 0) > 1;
    if (shared && hasAccount(p.ref)) continue;
    for (const q of people)
      if (plain(q.name) === plain(p.name) && !(shared && hasAccount(q.ref))) join(p.ref, q.ref);
  }

  const used = new Set<number>();
  const groups: PersonGroup[] = [];
  for (const p of people) {
    const root = find(p.ref);
    if (groups.some((g) => g.id === root)) continue;
    const list = members(root);
    const count = new Map<string, number>();
    for (const q of list) count.set(q.name, (count.get(q.name) ?? 0) + 1);
    const name = [...count.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    // Keep people's colours, but never give two people the same one while there are others.
    let colour = list[0]!.colourIndex % 10;
    for (let k = 0; k < 10 && used.has(colour); k++) colour = (colour + 1) % 10;
    used.add(colour);
    groups.push({
      id: root,
      name,
      colourIndex: colour,
      isMe: list.some((q) => q.isMe),
      refs: list.map((q) => q.ref),
      billIds: list.map((q) => q.billId),
    });
  }
  const questions: [PersonGroup, PersonGroup][] = [];
  groups.forEach((a, i) =>
    groups.slice(i + 1).forEach((b) => {
      if (
        canJoin(a.id, b.id) &&
        a.refs.some((r) => b.refs.some((q) => similarNames(byRef.get(r)!.name, byRef.get(q)!.name)))
      )
        questions.push([a, b]);
    }),
  );
  return { groups, questions };
}

export interface CombineLine {
  billId: string;
  /** owes: to `other`; owed: by `other`, taken off; paid: settled already, left out. */
  kind: 'owes' | 'owed' | 'paid';
  other: string;
  cents: Cents;
}
export interface CombinedPerson {
  group: string;
  /** More than 0: still to pay. Less than 0: to get back. */
  netCents: Cents;
  lines: CombineLine[];
}
export interface Combined {
  currency: string;
  billIds: string[];
  totalCents: Cents;
  people: CombinedPerson[];
  /** The fewest payments that settle everything. */
  payments: { from: string; to: string; cents: Cents }[];
  /** How many it would take one bill at a time. */
  separatePayments: number;
}

/** One result per currency, most bills first. */
export function combineBills(bills: readonly CombineBill[], groups: readonly PersonGroup[]): Combined[] {
  const groupOf = new Map(groups.flatMap((g) => g.refs.map((r) => [r, g.id] as const)));
  const out: Combined[] = [];
  for (const currency of [...new Set(bills.map((b) => b.currency))]) {
    const mine = bills.filter((b) => b.currency === currency);
    const people = new Map<string, CombinedPerson>();
    const at = (id: string) => {
      let p = people.get(id);
      if (!p) people.set(id, (p = { group: id, netCents: 0, lines: [] }));
      return p;
    };
    const pairs = new Set<string>();
    const direct = new Map<string, Cents>();
    for (const b of mine) {
      const payer = b.people.find((p) => p.isPayer);
      for (const p of b.people) at(groupOf.get(p.ref)!);
      if (!payer) continue;
      const to = groupOf.get(payer.ref)!;
      for (const p of b.people) {
        const from = groupOf.get(p.ref)!;
        if (from === to || p.cents === 0) continue;
        if (p.paid) {
          at(from).lines.push({ billId: b.id, kind: 'paid', other: to, cents: p.cents });
          continue;
        }
        // A refund (less than 0) is owed the other way.
        const [debtor, creditor, cents] = p.cents > 0 ? [from, to, p.cents] : [to, from, -p.cents];
        at(debtor).lines.push({ billId: b.id, kind: 'owes', other: creditor, cents });
        at(creditor).lines.push({ billId: b.id, kind: 'owed', other: debtor, cents });
        at(debtor).netCents += cents;
        at(creditor).netCents -= cents;
        pairs.add(`${debtor}>${creditor}`);
        const back = `${creditor}>${debtor}`;
        if (direct.has(back)) direct.set(back, direct.get(back)! - cents);
        else direct.set(`${debtor}>${creditor}`, (direct.get(`${debtor}>${creditor}`) ?? 0) + cents);
      }
    }
    out.push({
      currency,
      billIds: mine.map((b) => b.id),
      totalCents: mine.reduce((s, b) => s + b.totalCents, 0),
      people: [...people.values()].sort((a, b) => b.netCents - a.netCents),
      payments: payments(
        [...people.values()].map((p) => ({ id: p.group, cents: p.netCents })),
        direct,
      ),
      separatePayments: pairs.size,
    });
  }
  return out.sort((a, b) => b.billIds.length - a.billIds.length);
}

/**
 * People pay whoever they actually owe, unless passing it along takes fewer
 * payments. Nobody is asked to pay a stranger to the debt for no gain.
 */
function payments(nets: { id: string; cents: Cents }[], direct: Map<string, Cents>): Combined['payments'] {
  const plainWay = [...direct].flatMap(([k, cents]) => {
    const [a, b] = k.split('>') as [string, string];
    return cents === 0 ? [] : [cents > 0 ? { from: a, to: b, cents } : { from: b, to: a, cents: -cents }];
  });
  const fewest = fewestPayments(nets);
  return (plainWay.length <= fewest.length ? plainWay : fewest).sort((a, b) => b.cents - a.cents);
}

/** Exact matches first, then the biggest debt against the biggest credit. At most people − 1 payments. */
function fewestPayments(nets: { id: string; cents: Cents }[]): Combined['payments'] {
  const owe = nets.filter((n) => n.cents > 0).map((n) => ({ ...n }));
  const due = nets.filter((n) => n.cents < 0).map((n) => ({ id: n.id, cents: -n.cents }));
  const out: Combined['payments'] = [];
  for (const d of due) {
    const same = owe.find((o) => o.cents === d.cents);
    if (!same) continue;
    out.push({ from: same.id, to: d.id, cents: d.cents });
    same.cents = 0;
    d.cents = 0;
  }
  for (;;) {
    const o = owe.filter((x) => x.cents > 0).sort((a, b) => b.cents - a.cents)[0];
    const d = due.filter((x) => x.cents > 0).sort((a, b) => b.cents - a.cents)[0];
    if (!o || !d) break;
    const cents = Math.min(o.cents, d.cents);
    out.push({ from: o.id, to: d.id, cents });
    o.cents -= cents;
    d.cents -= cents;
  }
  return out.sort((a, b) => b.cents - a.cents);
}
