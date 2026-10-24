import type { Adjustment, ParsedReceipt } from './receipt';

/**
 * Discount, service charge, tax and tip: how they're worked out and which
 * ones count.
 *
 * Order (the usual one in Singapore and most places with service charge):
 *   items → − discount → + service charge (on items after discount)
 *         → + tax (on items after discount + service charge)
 *         → + tip (on items after discount)
 * A charge that is switched off (or already in the prices) is not added and is
 * not part of the base of anything after it. A charge entered as a percentage
 * follows its base; one entered as an amount stays as typed. Rounding and other
 * charges are always added as they are.
 */
export type FeeKind = 'discount' | 'service' | 'tax' | 'tip';
export const FEE_KINDS: readonly FeeKind[] = ['discount', 'service', 'tax', 'tip'];

type Receipt = Pick<ParsedReceipt, 'items' | 'adjustments'> &
  Partial<Pick<ParsedReceipt, 'notCounted' | 'inclusive'>>;

export const isTip = (a: Pick<Adjustment, 'kind' | 'label'>) =>
  a.kind === 'other' && /\b(tip|tips|gratuity)\b/i.test(a.label);

export function feeKind(a: Pick<Adjustment, 'kind' | 'label'>): FeeKind | null {
  if (a.kind === 'discount' || a.kind === 'service' || a.kind === 'tax') return a.kind;
  return isTip(a) ? 'tip' : null;
}

/** Whether this charge is added to the bill. */
export function isCounted(r: Receipt, a: Adjustment): boolean {
  const k = feeKind(a);
  if (k) return !(r.notCounted ?? []).includes(k);
  return a.counted !== false;
}

const sum = (xs: number[]) => xs.reduce((n, x) => n + x, 0);

/** What a percentage of this kind applies to (counted charges only). `exclude` skips one line. */
export function feeBase(kind: FeeKind, r: Receipt, exclude = -1): number {
  const items = sum(r.items.map((i) => i.totalCents));
  const of = (k: FeeKind) =>
    sum(
      r.adjustments
        .filter((a, i) => i !== exclude && feeKind(a) === k && isCounted(r, a))
        .map((a) => a.amountCents),
    );
  if (kind === 'discount') return items;
  if (kind === 'service') return items + of('discount');
  if (kind === 'tax') return items + of('discount') + of('service');
  return items + of('discount');
}

/** Percentage charges follow their base, in order. Charges that aren't counted keep their printed amount. */
export function applyRates<T extends Receipt>(r: T): T {
  let out = r;
  for (const kind of FEE_KINDS) {
    out = {
      ...out,
      adjustments: out.adjustments.map((a, i) => {
        if (feeKind(a) !== kind || a.ratePercent == null || !isCounted(out, a)) return a;
        const amount = Math.round((feeBase(kind, out, i) * a.ratePercent) / 100);
        return { ...a, amountCents: kind === 'discount' ? -amount : amount };
      }),
    };
  }
  return out;
}

/** Items plus every counted charge: the amount being split. */
export function countedTotal(r: Receipt): number {
  return (
    sum(r.items.map((i) => i.totalCents)) +
    sum(r.adjustments.filter((a) => isCounted(r, a)).map((a) => a.amountCents))
  );
}

/** Apply the rates and set the total to split. */
export function recalcReceipt<T extends Receipt & { totalCents: number }>(r: T): T {
  const out = applyRates(r);
  return { ...out, totalCents: countedTotal(out) };
}

/** Kinds switched off that change the total (they have an amount). */
export function offKinds(r: Receipt): FeeKind[] {
  return FEE_KINDS.filter(
    (k) =>
      (r.notCounted ?? []).includes(k) && r.adjustments.some((a) => feeKind(a) === k && a.amountCents !== 0),
  );
}

/** Adjustments as saved: each carries whether it counted, and if not, whether it was in the prices. */
export function withCountedFlags(r: Receipt): Adjustment[] {
  return r.adjustments.map((a) => {
    const counted = isCounted(r, a);
    const { counted: _drop, inPrices: _drop2, ...rest } = a;
    if (counted) return rest;
    const k = feeKind(a);
    const inPrices = (k === 'service' || k === 'tax') && (r.inclusive ?? []).includes(k);
    return { ...rest, counted: false, inPrices };
  });
}

/**
 * A saved charge that isn't counted because it's already in the prices.
 * Bills saved before `inPrices` existed: service charge and tax were only
 * ever off by default when the receipt said they were included.
 */
export function savedInPrices(a: Pick<Adjustment, 'kind' | 'label' | 'counted' | 'inPrices'>): boolean {
  if (a.counted !== false) return false;
  if (a.inPrices !== undefined) return a.inPrices;
  const k = feeKind(a);
  return k === 'service' || k === 'tax';
}

/**
 * Tax or service charge that isn't added because it's already in the prices.
 * Shown the way receipts print it: under the total, as "GST 9% included".
 * (Switching one off almost always means it's in the prices.) A discount or
 * tip that isn't added stays in the list as "not counted".
 */
export function isIncludedCharge(a: { kind: string; label: string }, counted: boolean): boolean {
  if (counted) return false;
  const k = feeKind(a as Pick<Adjustment, 'kind' | 'label'>);
  return k === 'service' || k === 'tax';
}

/** "GST 9%" → "GST 9% included"; a label that already says incl. stays as it is. */
export function includedLabel(label: string): string {
  const l = label.trim();
  return /\bincl/i.test(l) ? l : `${l} included`;
}

/** Switches back from saved adjustments: which charges were in the prices. */
export function inclusiveFrom(adjustments: Adjustment[]): ('service' | 'tax')[] {
  const out = new Set<'service' | 'tax'>();
  for (const a of adjustments) {
    const k = feeKind(a);
    if ((k === 'service' || k === 'tax') && savedInPrices(a)) out.add(k);
  }
  return [...out];
}

/** Switches back from saved adjustments (a saved bill being edited). */
export function notCountedFrom(adjustments: Adjustment[]): FeeKind[] {
  const out = new Set<FeeKind>();
  for (const a of adjustments) {
    const k = feeKind(a);
    if (k && a.counted === false) out.add(k);
  }
  return [...out];
}
