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

export interface SplitItem {
  /** Line total in cents. */
  totalCents: Cents;
  /** Participant ids who shared this line. Empty = not assigned yet. */
  assignees: readonly string[];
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

export function splitByItems(input: SplitInput): SplitResult {
  const { items, totalCents, participants } = input;
  const ids = [...participants];
  const index = new Map(ids.map((id, i) => [id, i]));
  const unassigned: number[] = [];

  // Common denominator for every "price / sharedBy" fraction.
  let D = 1n;
  items.forEach((it) => {
    const k = it.assignees.filter((a) => index.has(a)).length;
    if (k > 0) D = lcm(D, BigInt(k));
  });

  const base = ids.map(() => 0n); // scaled by D
  let assignedTotal = 0n; // scaled by D
  const lines: ShareLine[][] = ids.map(() => []);

  items.forEach((it, itemIndex) => {
    const who = it.assignees.filter((a) => index.has(a));
    if (who.length === 0) {
      unassigned.push(itemIndex);
      return;
    }
    const k = BigInt(who.length);
    const each = (BigInt(it.totalCents) * D) / k;
    for (const id of who) base[index.get(id)!]! += each;
    assignedTotal += BigInt(it.totalCents) * D;

    // Display portions: equal split of the line, remainder cents to the
    // later sharers (so the first-listed person never pays an extra cent).
    const portions = largestRemainder(
      it.totalCents,
      who.map(() => 1n),
      who.map((_, i) => who.length - 1 - i),
    );
    who.forEach((id, j) => {
      lines[index.get(id)!]!.push({ itemIndex, name: it.name, cents: portions[j]!, sharedBy: who.length });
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
