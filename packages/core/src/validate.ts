import { formatMoney, sum } from './money';
import { feeKind } from './fees';
import type { ParsedReceipt } from './receipt';

export type ArithmeticIssueCode =
  'items_vs_subtotal' | 'subtotal_vs_total' | 'items_vs_total' | 'line_vs_unit' | 'count_vs_items';

export interface ArithmeticIssue {
  code: ArithmeticIssueCode;
  message: string;
  expectedCents: number;
  actualCents: number;
  /** Index of the receipt item concerned, for line-level issues. */
  itemIndex?: number;
}

export interface ArithmeticResult {
  ok: boolean;
  issues: ArithmeticIssue[];
  itemsTotalCents: number;
  adjustmentsTotalCents: number;
}

/**
 * Re-check the receipt maths in code. The OCR model is never trusted to add up:
 * every mismatch becomes an amber line the user confirms on the Check screen.
 * Tolerance of 1 cent per adjustment covers printed rounding.
 */
export function checkArithmetic(r: ParsedReceipt): ArithmeticResult {
  const issues: ArithmeticIssue[] = [];
  const cur = r.currency;
  const itemsTotal = sum(r.items.map((i) => i.totalCents));
  // The receipt's own total adds every charge except those already in the prices,
  // whatever has been switched off since: this checks the reading, not the choices.
  const inclusive = new Set(r.inclusive ?? []);
  const added = r.adjustments.filter((a) => {
    const k = feeKind(a);
    return !(k && (k === 'service' || k === 'tax') && inclusive.has(k));
  });
  const adjTotal = sum(added.map((a) => a.amountCents));
  const tolerance = Math.max(1, r.adjustments.length);
  const printed = r.printedTotalCents ?? r.totalCents;

  r.items.forEach((item, idx) => {
    if (item.unitPriceCents != null && item.qty > 1) {
      // The price each is before any promo under the line; the line total is after it.
      const expected = item.unitPriceCents * item.qty - (item.discountCents ?? 0);
      if (Math.abs(expected - item.totalCents) > 1) {
        issues.push({
          code: 'line_vs_unit',
          itemIndex: idx,
          expectedCents: expected,
          actualCents: item.totalCents,
          message: `${item.name}: ${item.qty} × ${formatMoney(item.unitPriceCents, cur)} is ${formatMoney(expected, cur)}, but the line says ${formatMoney(item.totalCents, cur)}.`,
        });
      }
    }
  });

  if (r.subtotalCents != null) {
    if (itemsTotal !== r.subtotalCents) {
      issues.push({
        code: 'items_vs_subtotal',
        expectedCents: r.subtotalCents,
        actualCents: itemsTotal,
        message: `Items add up to ${formatMoney(itemsTotal, cur)}, but the subtotal says ${formatMoney(r.subtotalCents, cur)}.`,
      });
    }
    const expectedTotal = r.subtotalCents + adjTotal;
    if (Math.abs(expectedTotal - printed) > tolerance) {
      issues.push({
        code: 'subtotal_vs_total',
        expectedCents: expectedTotal,
        actualCents: printed,
        message: `Subtotal plus charges is ${formatMoney(expectedTotal, cur)}, but the total says ${formatMoney(printed, cur)}.`,
      });
    }
  } else {
    const expectedTotal = itemsTotal + adjTotal;
    if (Math.abs(expectedTotal - printed) > tolerance) {
      issues.push({
        code: 'items_vs_total',
        expectedCents: expectedTotal,
        actualCents: printed,
        message: `Items plus charges is ${formatMoney(expectedTotal, cur)}, but the total says ${formatMoney(printed, cur)}.`,
      });
    }
  }

  return { ok: issues.length === 0, issues, itemsTotalCents: itemsTotal, adjustmentsTotalCents: adjTotal };
}

/**
 * The item count printed under the items ("项:(9.650)", "Items: 10") against the items read. It catches
 * a row left out, or an amount moved to another name, even when the sums still fit (the amounts are
 * all there, in the wrong places). Shops print either the number of lines or the quantities added up
 * (a weight of 0.65 counts as 0.65); either matching is fine. Null when it matches or isn't printed.
 */
export function checkCount(
  count: { printed: number; read: number; lines: number } | null | undefined,
): ArithmeticIssue | null {
  if (!count) return null;
  if (Math.abs(count.printed - count.read) < 0.0015 || count.printed === count.lines) return null;
  const n = (v: number) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000));
  return {
    code: 'count_vs_items',
    expectedCents: Math.round(count.printed * 100),
    actualCents: Math.round(count.read * 100),
    message: `The receipt counts ${n(count.printed)} under the items, but the items read come to ${n(count.read)} (${count.lines} lines): a row may be missing, a weight read as 1, or an amount with the wrong name.`,
  };
}
