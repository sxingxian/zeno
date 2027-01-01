import type { Cents } from './money';

/**
 * Fair, itemised bill splitting.
 *
 * Every person pays for the items they had. Shared items divide equally among
 * the people who shared them. Discounts, service charge, GST and rounding are
 * shared in proportion to each person's items, so the shares always add up to
 * the receipt total to the cent.
 *
 * All maths is exact (BigInt rationals); rounding happens once, at the end,
 * with the largest-remainder method so no cent is lost or invented.
 */

/** A fixed part of one line: 2 of 3 beers, half a dish. Always a whole-number fraction. */
export interface Portion {
  num: number;
  den: number;
}

export interface SplitItem {
  /** Line total in cents. */
  totalCents: Cents;
  /** Participant ids who shared this line. Empty = not assigned yet. */
  assignees: readonly string[];
  /**
   * Fixed parts, by participant id. Anyone in `assignees` without one shares
   * what's left of the line equally. With none at all it's an equal split.
   */
  portions?: Readonly<Record<string, Portion | undefined>>;
  name?: string;
}

export interface SplitInput {
  items: readonly SplitItem[];
  /** Final total paid, including discounts, service charge, tax and rounding. */
  totalCents: Cents;
  /** Participant ids in display order. */
  participants: readonly string[];
  /** Who paid the bill; wins ties when a remainder cent must be placed. */
  payerId?: string;
}

export interface ShareLine {
  itemIndex: number;
  name?: string;
  /** This person's portion of the line, rounded for display. */
  cents: Cents;
  /** Number of people sharing the line (1 = had it alone). */
  sharedBy: number;
  /** Set when this person took a fixed part of the line. */
  portion?: Portion;
}

export interface ParticipantShare {
  participantId: string;
  /** What this person owes in total (items + their part of fees). */
  shareCents: Cents;
  /** Sum of the displayed item portions. */
  itemsCents: Cents;
  /** shareCents − itemsCents: their part of discount, service charge and GST. */
  adjustmentsCents: Cents;
  lines: ShareLine[];
}

export interface SplitResult {
  shares: ParticipantShare[];
  /** Lines nobody has, or that still have a part left over. */
  unassignedItemIndexes: number[];
  /** True when every item is assigned and shares sum to the total. */
  complete: boolean;
}

function gcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b];
  return a < 0n ? -a : a;
}
function lcm(a: bigint, b: bigint): bigint {
  return (a / gcd(a, b)) * b;
}

/**
 * Distribute `total` cents across weights (BigInt numerators sharing one
 * denominator) using the largest-remainder method. Ties go to `tieOrder`.
 */
export function largestRemainder(
  total: number,
  weights: readonly bigint[],
  tieOrder: readonly number[],
): number[] {
  const n = weights.length;
  if (n === 0) return [];
  const T = BigInt(total);
  let W = 0n;
  for (const w of weights) W += w;
  if (W === 0n) {
    // nothing to weigh by: split evenly
    return largestRemainder(
      total,
      weights.map(() => 1n),
      tieOrder,
    );
  }
  const sign = T < 0n ? -1n : 1n;
  const absT = T * sign;
  const floors: bigint[] = [];
  const rems: bigint[] = [];
  let allocated = 0n;
  for (const w of weights) {
    const num = absT * w;
    const f = num / W;
    floors.push(f);
    rems.push(num - f * W);
    allocated += f;
  }
  let left = absT - allocated;
  const rank = weights
    .map((_, i) => i)
    .sort((a, b) => {
      const ra = rems[a]!;
      const rb = rems[b]!;
      if (ra !== rb) return ra > rb ? -1 : 1;
      return tieOrder.indexOf(a) - tieOrder.indexOf(b);
    });
  for (const i of rank) {
    if (left <= 0n) break;
    floors[i] = floors[i]! + 1n;
    left -= 1n;
  }
  return floors.map((f) => Number(f * sign));
}

export const MAX_PORTION_DEN = 999;

/** A usable part: whole numbers, more than nothing and no more than all of it. */
export function validPortion(p: Portion | null | undefined): p is Portion {
  return (
    !!p &&
    Number.isInteger(p.num) &&
    Number.isInteger(p.den) &&
    p.num >= 1 &&
    p.den >= 1 &&
    p.den <= MAX_PORTION_DEN &&
    p.num <= p.den
  );
}

/**
 * How one line divides among the people on it, as whole-number weights over
 * `den`. Fixed parts come first and equal sharers divide the rest. Parts that
 * add up to more than the whole are scaled down to fit it.
 */
function lineWeights(
  who: readonly string[],
  portions: SplitItem['portions'],
): { weights: bigint[]; den: bigint; taken: bigint } {
  const fixed = who.map((id) => {
    const p = portions?.[id];
    return validPortion(p) ? p : null;
  });
  let L = 1n;
  for (const p of fixed) if (p) L = lcm(L, BigInt(p.den));
  const equal = BigInt(fixed.filter((p) => !p).length);
  const parts = fixed.map((p) => (p ? BigInt(p.num) * (L / BigInt(p.den)) : 0n));
  const sum = parts.reduce((a, b) => a + b, 0n);
  if (sum > L) return { weights: parts, den: sum, taken: sum };
  if (equal === 0n) return { weights: parts, den: L, taken: sum };
  const rest = L - sum;
  return { weights: parts.map((w, i) => (fixed[i] ? w * equal : rest)), den: L * equal, taken: L * equal };
}

/**
 * What's left of a line: the part nobody has taken yet (null when it's all
 * taken), and whether someone is sharing whatever remains equally.
 */
export function openPortion(parts: readonly (Portion | null | undefined)[]): Portion | null {
  if (parts.length === 0) return { num: 1, den: 1 };
  if (parts.some((p) => !validPortion(p))) return null;
  let L = 1n;
  for (const p of parts) L = lcm(L, BigInt(p!.den));
  const sum = parts.reduce((a, p) => a + BigInt(p!.num) * (L / BigInt(p!.den)), 0n);
  if (sum >= L) return null;
  const k = gcd(L - sum, L);
  return { num: Number((L - sum) / k), den: Number(L / k) };
}

/** True when `a` fits inside what's left of a line (`null` = nothing left). */
export function fitsIn(a: Portion, left: Portion | null): boolean {
  return !!left && a.num * left.den <= left.num * a.den;
}

const FRACTIONS: Record<string, string> = {
  '1/2': 'half',
  '1/3': 'a third',
  '2/3': 'two thirds',
  '1/4': 'a quarter',
  '3/4': 'three quarters',
};

/** "2 of 3" for things counted on the receipt, otherwise "half", "a third", "2/5". */
export function portionLabel(p: Portion, qty = 1): string {
  if (qty > 1 && qty % p.den === 0) return `${(p.num * qty) / p.den} of ${qty}`;
  if (p.num === p.den) return 'all of it';
  const k = Number(gcd(BigInt(p.num), BigInt(p.den)));
  const f = `${p.num / k}/${p.den / k}`;
  return FRACTIONS[f] ?? f;
}

export function splitByItems(input: SplitInput): SplitResult {
  const { items, totalCents, participants } = input;
  const ids = [...participants];
  const index = new Map(ids.map((id, i) => [id, i]));
  const unassigned: number[] = [];

  // Common denominator for every "price × part" fraction.
  const split = items.map((it) => {
    const who = it.assignees.filter((a) => index.has(a));
    return { who, ...lineWeights(who, it.portions) };
  });
  let D = 1n;
  for (const l of split) if (l.who.length > 0) D = lcm(D, l.den);

  const base = ids.map(() => 0n); // scaled by D
  let assignedTotal = 0n; // scaled by D
  const lines: ShareLine[][] = ids.map(() => []);

  items.forEach((it, itemIndex) => {
    const { who, weights, den, taken } = split[itemIndex]!;
    if (who.length === 0) {
      unassigned.push(itemIndex);
      return;
    }
    if (taken < den) unassigned.push(itemIndex);
    const unit = (BigInt(it.totalCents) * D) / den;
    who.forEach((id, j) => {
      base[index.get(id)!]! += unit * weights[j]!;
    });
    assignedTotal += unit * taken;

    // Display portions: the line divided by weight, remainder cents to the
    // later sharers (so the first-listed person never pays an extra cent).
    const shown =
      taken === den ? it.totalCents : Number((BigInt(it.totalCents) * taken * 2n + den) / (den * 2n));
    const portions = largestRemainder(
      shown,
      weights,
      who.map((_, i) => who.length - 1 - i),
    );
    who.forEach((id, j) => {
      const p = it.portions?.[id];
      lines[index.get(id)!]!.push({
        itemIndex,
        name: it.name,
        cents: portions[j]!,
        sharedBy: who.length,
        ...(validPortion(p) ? { portion: { num: p.num, den: p.den } } : {}),
      });
    });
  });

  // Share of the assigned portion of the bill. When items are unassigned we
  // scale the total down so assigned people never pay for unassigned lines.
  let distributable = totalCents;
  if (unassigned.length > 0) {
    let itemsTotal = 0n;
    for (const it of items) itemsTotal += BigInt(it.totalCents) * D;
    distributable = itemsTotal === 0n ? 0 : Number((BigInt(totalCents) * assignedTotal) / itemsTotal);
  }

  const payerIdx = input.payerId != null ? index.get(input.payerId) : undefined;
  const tieOrder = ids.map((_, i) => i).sort((a, b) => (a === payerIdx ? -1 : b === payerIdx ? 1 : a - b));
  const anyAssigned = assignedTotal > 0n;
  const shares = anyAssigned ? largestRemainder(distributable, base, tieOrder) : ids.map(() => 0);

  return {
    shares: ids.map((participantId, i) => {
      const itemsCents = lines[i]!.reduce((s, l) => s + l.cents, 0);
      const shareCents = shares[i]!;
      return {
        participantId,
        shareCents,
        itemsCents,
        adjustmentsCents: shareCents - itemsCents,
        lines: lines[i]!,
      };
    }),
    unassignedItemIndexes: unassigned,
    complete: unassigned.length === 0 && ids.length > 0,
  };
}

/**
 * One person's part of each charge, for "service 3.35, GST 3.32" under their
 * total. Adds up exactly to their `adjustmentsCents`.
 */
export function shareOfFees(
  share: { itemsCents: Cents; adjustmentsCents: Cents },
  allItemsCents: Cents,
  fees: readonly { label: string; amountCents: Cents }[],
): { label: string; amountCents: Cents }[] {
  if (fees.length === 0) return [];
  const out = fees.map((f) => ({
    label: f.label,
    amountCents: allItemsCents ? Math.round((f.amountCents * share.itemsCents) / allItemsCents) : 0,
  }));
  // The odd cent goes on the largest charge, where it shows least.
  const left = share.adjustmentsCents - out.reduce((s, f) => s + f.amountCents, 0);
  const big = fees.reduce((a, f, i) => (Math.abs(f.amountCents) > Math.abs(fees[a]!.amountCents) ? i : a), 0);
  out[big]!.amountCents += left;
  return out;
}

/** Even split, remainder cents to the payer first, then in listed order. */
export function splitEvenly(
  totalCents: Cents,
  participants: readonly string[],
  payerId?: string,
): Map<string, Cents> {
  const payerIdx = payerId != null ? participants.indexOf(payerId) : -1;
  const tieOrder = participants
    .map((_, i) => i)
    .sort((a, b) => (a === payerIdx ? -1 : b === payerIdx ? 1 : a - b));
  const parts = largestRemainder(
    totalCents,
    participants.map(() => 1n),
    tieOrder,
  );
  return new Map(participants.map((p, i) => [p, parts[i]!]));
}
