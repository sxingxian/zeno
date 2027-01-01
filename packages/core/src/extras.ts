import type { Adjustment, Credit, Treat } from './receipt';
import { applyRates, countedTotal, isCounted, notCountedFrom } from './fees';
import type { Cents } from './money';
import { largestRemainder, splitByItems, splitEvenly, type ShareLine, type SplitItem } from './split';

/**
 * The whole split of a bill: what everyone had, then whose discount it was,
 * then anyone being treated. Used by the app, the claim link and the server,
 * so a share is the same wherever it's worked out. Shares always add up to the
 * total that was paid.
 */
export interface BillSplitInput {
  items: readonly SplitItem[];
  adjustments: readonly Adjustment[];
  totalCents: Cents;
  even?: boolean;
  /** Participant ids in the order they're on the bill. */
  participants: readonly string[];
  payerId?: string;
  treat?: Treat | null;
}

/** Something on one person's share besides what they had. */
export interface ShareExtra {
  /**
   * voucher: a discount that was theirs. rest: what was left of someone else's.
   * treating: paying for others. treated: paid for by others.
   */
  kind: 'voucher' | 'rest' | 'treating' | 'treated';
  cents: Cents;
  /** The discount, by its place in the charges. */
  adjustment?: number;
  /** The people it's about: whose voucher, who is treated, who pays. */
  people: number[];
}

export interface BillShare {
  participantId: string;
  /** What they pay in the end. Less than 0: the payer gives this back to them. */
  shareCents: Cents;
  itemsCents: Cents;
  /** Their part of the charges everyone shares (service charge, tax, shared discounts). */
  feesCents: Cents;
  lines: ShareLine[];
  extras: ShareExtra[];
}

export interface BillSplit {
  shares: BillShare[];
  unassignedItemIndexes: number[];
  complete: boolean;
}

/** What a discount really saved: itself, plus the service charge and tax it took down with it. */
export function discountSaving(
  items: readonly { totalCents: Cents }[],
  adjustments: readonly Adjustment[],
  index: number,
): Cents {
  const d = adjustments[index];
  if (!d || d.kind !== 'discount') return 0;
  const notCounted = notCountedFrom([...adjustments]);
  const receipt = {
    items: items.map((i) => ({ name: '', qty: 1, totalCents: i.totalCents })),
    adjustments: [...adjustments],
    notCounted,
  };
  if (!isCounted(receipt, d) || d.amountCents >= 0) return 0;
  const without = { ...receipt, adjustments: adjustments.filter((_, i) => i !== index) };
  return Math.max(0, countedTotal(applyRates(without)) - countedTotal(applyRates(receipt)));
}

/** People who pay for a treat: the chosen ones, or everyone who isn't treated. */
export function treatPayers(t: Treat, people: number): number[] {
  const rest = Array.from({ length: people }, (_, i) => i).filter((i) => !t.who.includes(i));
  const by = t.by?.filter((i) => rest.includes(i));
  return by?.length ? by : rest;
}

/** A treat that still makes sense for this many people, or null. */
export function validTreat(t: Treat | null | undefined, people: number): Treat | null {
  if (!t) return null;
  const who = [...new Set(t.who)].filter((i) => i < people).sort((a, b) => a - b);
  if (who.length === 0 || who.length >= people) return null;
  const by = [...new Set(t.by ?? [])].filter((i) => i < people && !who.includes(i)).sort((a, b) => a - b);
  return by.length > 0 && by.length < people - who.length ? { who, by } : { who };
}

/** Someone's place on the bill was removed: everyone after them moves up one. Null = no longer applies. */
export function creditWithout(c: Credit | null | undefined, gone: number): Credit | null {
  if (!c || c.to === gone) return null;
  const move = (i: number) => (i > gone ? i - 1 : i);
  const rest = Array.isArray(c.rest) ? c.rest.filter((i) => i !== gone).map(move) : c.rest;
  return { to: move(c.to), ...(rest && rest.length ? { rest } : {}) };
}
export function treatWithout(t: Treat | null | undefined, gone: number): Treat | null {
  if (!t) return null;
  const list = (l: number[]) => l.filter((i) => i !== gone).map((i) => (i > gone ? i - 1 : i));
  const who = list(t.who);
  const by = t.by && list(t.by);
  return who.length ? { who, ...(by?.length ? { by } : {}) } : null;
}

export function splitBill(input: BillSplitInput): BillSplit {
  const ids = [...input.participants];
  const n = ids.length;
  const credits = input.adjustments.flatMap((a, index) =>
    a.credit && a.credit.to < n
      ? [{ ...a.credit, index, saving: discountSaving(input.items, input.adjustments, index) }]
      : [],
  );
  // Everyone first pays as if those discounts weren't there…
  const full = input.totalCents + credits.reduce((s, c) => s + c.saving, 0);
  let shares: BillShare[];
  let unassigned: number[] = [];
  if (input.even) {
    const even = splitEvenly(full, ids, input.payerId);
    shares = ids.map((id) => ({
      participantId: id,
      shareCents: even.get(id)!,
      itemsCents: 0,
      feesCents: 0,
      lines: [],
      extras: [],
    }));
  } else {
    const r = splitByItems({
      items: input.items,
      totalCents: full,
      participants: ids,
      payerId: input.payerId,
    });
    unassigned = r.unassignedItemIndexes;
    shares = r.shares.map((s) => ({
      participantId: s.participantId,
      shareCents: s.shareCents,
      itemsCents: s.itemsCents,
      feesCents: s.adjustmentsCents,
      lines: s.lines,
      extras: [],
    }));
  }
  const complete = unassigned.length === 0 && n > 0;

  // …then each discount goes to whoever it belonged to.
  const weight = shares.map((s) => BigInt(Math.max(0, input.even ? 1 : s.itemsCents)));
  for (const c of credits) {
    if (c.saving === 0) continue;
    const mine = shares[c.to]!;
    const own = Math.max(0, mine.shareCents);
    const others = Array.isArray(c.rest) ? c.rest.filter((i) => i < n && i !== c.to) : [];
    // While items are still open, only what fits their share so far.
    const used = Math.min(c.saving, own);
    let left = complete ? c.saving - used : 0;
    const extra: ShareExtra = { kind: 'voucher', cents: -used, adjustment: c.index, people: [c.to] };
    // Share the rest by what each of them had, never below nothing.
    const got = new Map<number, number>();
    let open = others.filter((i) => shares[i]!.shareCents > 0);
    while (left > 0 && open.length > 0) {
      const parts = largestRemainder(
        left,
        open.map((i) => weight[i]!),
        open.map((_, k) => k),
      );
      const before = left;
      open.forEach((i, k) => {
        const room = shares[i]!.shareCents - (got.get(i) ?? 0);
        const take = Math.min(room, parts[k]!);
        got.set(i, (got.get(i) ?? 0) + take);
        left -= take;
      });
      open = open.filter((i) => shares[i]!.shareCents > (got.get(i) ?? 0));
      if (left === before) break;
    }
    for (const [i, cents] of got) {
      if (cents === 0) continue;
      shares[i]!.shareCents -= cents;
      shares[i]!.extras.push({ kind: 'rest', cents: -cents, adjustment: c.index, people: [c.to] });
    }
    // Anything still over is theirs to get back.
    extra.cents -= left;
    mine.shareCents += extra.cents;
    if (extra.cents !== 0) mine.extras.push(extra);
  }

  // Last, the people being treated pay nothing and the others split their cost equally.
  const treat = validTreat(input.treat, n);
  if (treat) {
    const by = treatPayers(treat, n);
    let cost = 0;
    for (const i of treat.who) {
      const s = shares[i]!;
      // Money coming back to someone stays theirs.
      if (s.shareCents <= 0) continue;
      cost += s.shareCents;
      s.extras.push({ kind: 'treated', cents: -s.shareCents, people: by });
      s.shareCents = 0;
    }
    if (cost > 0) {
      const payer = by.findIndex((i) => ids[i] === input.payerId);
      const tie = by.map((_, k) => k).sort((a, b) => (a === payer ? -1 : b === payer ? 1 : a - b));
      const parts = largestRemainder(
        cost,
        by.map(() => 1n),
        tie,
      );
      by.forEach((i, k) => {
        if (!parts[k]) return;
        shares[i]!.shareCents += parts[k]!;
        shares[i]!.extras.push({ kind: 'treating', cents: parts[k]!, people: treat.who });
      });
    }
  }
  return { shares, unassignedItemIndexes: unassigned, complete };
}

/** Discounts worth asking about: a voucher, a card or a member's perk, not the shop's own promotion. */
const PERSONAL =
  /\b(e-?vouchers?|vouchers?|vchr?|coupons?|gift\s?cards?|credit\s?card|debit\s?card|cards?|dbs|posb|ocbc|uob|citi(bank)?|hsbc|maybank|scb|stanchart|amex|visa|master\s?card|unionpay|members?(hip)?|loyalty|points|rewards?|cash\s?back|rebate|cdc|chope|entertainer|burpple)\b/i;
export function isPersonalDiscount(a: Pick<Adjustment, 'kind' | 'label' | 'amountCents'>): boolean {
  return a.kind === 'discount' && a.amountCents < 0 && PERSONAL.test(a.label);
}
