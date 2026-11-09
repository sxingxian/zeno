import { toCents } from './money';
import { ParsedReceiptSchema, type ParsedReceipt } from './receipt';
import { currencyCountry } from './tax';

/** Shape the OCR model is asked to return (see RECEIPT_JSON_SCHEMA). */
export interface ModelReceipt {
  merchant?: string | null;
  /** The date as printed ("08/11/2026", "8 Nov 26"); read in the shop's country's order. */
  date?: string | null;
  /** The shop's country, ISO 3166-1 alpha-2, when the receipt shows it. */
  country?: string | null;
  time?: string | null;
  currency?: string | null;
  items?: Array<{
    name?: string;
    qty?: number | string;
    total?: string | number;
    unitPrice?: string | number | null;
    /** Promo or discount printed under the item, as an amount off. */
    promo?: string | number | null;
  }>;
  subtotal?: string | number | null;
  adjustments?: Array<{
    kind?: string;
    label?: string;
    ratePercent?: number | null;
    amount?: string | number;
  }>;
  total?: string | number | null;
  /** Charges the receipt says are already in the prices, e.g. ["tax", "service"]. */
  included?: string[] | null;
}

export type ParseOutcome = { ok: true; receipt: ParsedReceipt } | { ok: false; error: string };

const KINDS = new Set(['discount', 'service', 'tax', 'rounding', 'other']);

/**
 * Lines that are a tax, whatever the receipt calls it: GST, SST, VAT, tax,
 * sales tax / sale_tax, service tax, consumption tax, PPN, PB1, IVA, TVA,
 * MwSt… ("service charge" is not a tax; "taxi" is not either.)
 */
export const TAX_LABEL =
  /(^|[^a-z])(g\.?s\.?t|s\.?s\.?t|h\.?s\.?t|v\.?a\.?t|taxe?s?|sales?[\s_-]*tax|service[\s_-]*tax|consumption[\s_-]*tax|state[\s_-]*tax|city[\s_-]*tax|ppn|pb1|iva|tva|mwst|ust|igv|kdv|消費税|税)([^a-z]|$)/i;
/** "GST 9% incl.", "Tax included", "inclusive of GST": shown for information, already in the prices. */
const INCLUDED = /\b(incl\.?|inclusive|included|includes)\b|内税|税込/i;
const PERCENT = /(\d{1,2}(?:\.\d{1,3})?)\s*%/;

export function isTaxLabel(label: string): boolean {
  return TAX_LABEL.test(label) && !/tax\s*invoice|tax\s*id|tax\s*no|tax\s*reg/i.test(label);
}

type Line = {
  name: string;
  qty: number;
  totalCents: number | null;
  unitPriceCents: number | null;
  /** Promo already taken out of totalCents. */
  discountCents?: number;
};
type Charge = { kind: string; label: string; ratePercent: number | null; amountCents: number | null };
export type Inclusive = 'service' | 'tax';

/** Service charge lines, however printed: "SVC CHG", "S/C 10%", "Service charge", "10% Svc". */
export const SERVICE_LABEL = /(^|[^a-z])(svc|s\/c|serv\.?\s*chg|service\s*(charge|chg|fee))([^a-z]|$)/i;
const DISCOUNT_LABEL = /(^|[^a-z])(discount|disc|promo|voucher|member\s*off|less)([^a-z]|$)/i;
const TIP_LABEL = /(^|[^a-z])(tip|tips|gratuity)([^a-z]|$)/i;
const ROUNDING_LABEL = /(^|[^a-z])(rounding|round\s*(off|adj)|rnd\s*adj)([^a-z]|$)/i;

/** What a line on the receipt really is, from its label (and sign). */
function chargeKindOf(label: string, amount: number | null): string | null {
  if (isTaxLabel(label)) return 'tax';
  if (SERVICE_LABEL.test(label)) return 'service';
  if (TIP_LABEL.test(label)) return 'tip';
  if (ROUNDING_LABEL.test(label)) return 'rounding';
  if (DISCOUNT_LABEL.test(label) || (amount != null && amount < 0)) return 'discount';
  return null;
}

function asCharge(kind: string, label: string, amountCents: number, ratePercent: number | null): Charge {
  if (kind === 'tip') {
    return {
      kind: 'other',
      label: /tip/i.test(label) ? label : `Tip (${label})`.slice(0, 60),
      ratePercent,
      amountCents,
    };
  }
  return {
    kind,
    label: label.slice(0, 60),
    ratePercent,
    amountCents: kind === 'discount' ? -Math.abs(amountCents) : amountCents,
  };
}

/**
 * Put every charge where it belongs: tax, service charge, discounts, tips and
 * rounding that the reader listed as items move to the charges; an "other"
 * charge that is really one of these takes its kind; rates are read from the
 * labels. Tax or service charge already inside the prices ("GST 9% incl.", or
 * a total that only adds up without it) stays on the bill but is marked as
 * included, so it's shown and not added twice.
 */
export function normaliseCharges(
  items: Line[],
  adjustments: Charge[],
  totalCents: number | null,
  includedHint: readonly string[] = [],
): { items: Line[]; adjustments: Charge[]; inclusive: Inclusive[] } {
  const keptItems: Line[] = [];
  const charges: Charge[] = [];
  for (const it of items) {
    const kind = it.totalCents != null && it.totalCents !== 0 ? chargeKindOf(it.name, it.totalCents) : null;
    if (kind && it.totalCents != null) charges.push(asCharge(kind, it.name, it.totalCents, null));
    else keptItems.push(it);
  }
  for (const a of adjustments) {
    if (a.kind === 'discount' || a.kind === 'rounding') {
      charges.push(a);
      continue;
    }
    const kind = a.kind === 'tax' ? 'tax' : (chargeKindOf(a.label, a.amountCents) ?? a.kind);
    charges.push(kind === a.kind ? a : asCharge(kind, a.label, a.amountCents ?? 0, a.ratePercent));
  }
  for (const c of charges) {
    if (c.ratePercent != null || c.kind === 'rounding') continue;
    const m = PERCENT.exec(c.label);
    if (m) c.ratePercent = Number(m[1]);
  }

  // Already inside the prices: the label says so, the reader said so, or the
  // printed total only adds up without it.
  const inclusive = new Set<Inclusive>(
    includedHint.filter((k): k is Inclusive => k === 'tax' || k === 'service'),
  );
  const amount = (xs: { totalCents?: number | null; amountCents?: number | null }[]) =>
    xs.reduce((n, x) => n + (x.totalCents ?? x.amountCents ?? 0), 0);
  const added = (c: Charge) => !((c.kind === 'tax' || c.kind === 'service') && inclusive.has(c.kind));
  for (const c of charges.filter((x) => x.kind === 'tax' || x.kind === 'service')) {
    const kind = c.kind as Inclusive;
    if (inclusive.has(kind)) continue;
    const others = charges.filter((x) => x !== c && added(x));
    const fitsWithout = totalCents != null && amount(keptItems) + amount(others) === totalCents;
    const fitsWith =
      totalCents != null && amount(keptItems) + amount(others) + (c.amountCents ?? 0) === totalCents;
    if ((INCLUDED.test(c.label) && !fitsWith) || (fitsWithout && !fitsWith)) inclusive.add(kind);
  }
  return { items: keptItems, adjustments: charges, inclusive: [...inclusive] };
}

/** Countries that write the month before the day (8/11/2026 is 11 August). */
const MONTH_FIRST = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM', 'FM', 'MH', 'PW', 'PH']);
/** Countries that write the year first, two-digit years included (26/11/08 is 8 November 2026). */
const YEAR_FIRST = new Set(['JP', 'CN', 'TW', 'KR', 'HU', 'MN', 'LT']);

export type DateOrder = 'dmy' | 'mdy' | 'ymd';

/**
 * How a receipt writes dates: from the shop's country, else its currency's
 * country, else day first (Singapore, and most of the world).
 */
export function dateOrder(country: string | null | undefined, currency?: string | null): DateOrder {
  const cc =
    (country && /^[A-Za-z]{2}$/.test(country.trim()) ? country.trim().toUpperCase() : null) ??
    currencyCountry(currency);
  if (cc && MONTH_FIRST.has(cc)) return 'mdy';
  if (cc && YEAR_FIRST.has(cc)) return 'ymd';
  return 'dmy';
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function ymd(y: number, m: number, d: number): string | null {
  const year = y < 100 ? 2000 + y : y;
  if (year < 2000 || year > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(year, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null; // e.g. 31 Feb
  return `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function monthOf(word: string): number | null {
  const i = MONTHS.indexOf(word.slice(0, 3).toLowerCase());
  return i >= 0 ? i + 1 : null;
}

/**
 * Read a printed date into YYYY-MM-DD. A day or month over 12, a month name or
 * a four-digit year first settles the order; otherwise the receipt's order does
 * (8/11/2026 is 8 November in Singapore and 11 August in the US).
 */
export function normaliseDate(d: string | null | undefined, order: DateOrder = 'dmy'): string | null {
  if (!d) return null;
  const s = d.trim();
  // 2026-11-08, 2026/11/08, 2026.11.08
  let m = s.match(/(?<!\d)(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(?!\d)/);
  if (m) return ymd(Number(m[1]), Number(m[2]), Number(m[3]));
  // 8 Nov 2026, 08-Nov-26, 8NOV26
  m = s.match(/(?<!\d)(\d{1,2})(?:st|nd|rd|th)?[\s./,-]*([A-Za-z]{3,9})\.?[\s./,-]*(\d{4}|\d{2})(?!\d)/);
  if (m && monthOf(m[2]!)) return ymd(Number(m[3]), monthOf(m[2]!)!, Number(m[1]));
  // Nov 8, 2026
  m = s.match(/([A-Za-z]{3,9})\.?[\s./-]*(\d{1,2})(?:st|nd|rd|th)?,?[\s./-]*(\d{4}|\d{2})(?!\d)/);
  if (m && monthOf(m[1]!)) return ymd(Number(m[3]), monthOf(m[1]!)!, Number(m[2]));
  // 08/11/2026, 8-11-26, 26/11/08
  m = s.match(/(?<!\d)(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/);
  if (m) {
    const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (order === 'ymd' && m[3]!.length === 2) return ymd(a, b, c) ?? ymd(c, b, a);
    if (a > 12) return ymd(c, b, a);
    if (b > 12) return ymd(c, a, b);
    return order === 'mdy' ? ymd(c, a, b) : ymd(c, b, a);
  }
  return null;
}

function normaliseTime(t: string | null | undefined): string | null {
  if (!t) return null;
  const m = t.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  if (h > 23) return null;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

// "2 @ $8.00", "@ 8.00", "2 x @ 8.00 ea": a quantity and price-each line printed
// under an item. It's never an item of its own.
const PRICE_LINE =
  /^\s*(?:(\d{1,3})\s*(?:x|×)?\s*)?@\s*[A-Z]{0,3}\$?\s*(\d+(?:[.,]\d{1,2})?)\s*(?:ea(?:ch)?|\/?\s*(?:pc|pcs|unit))?\.?\s*$/i;
// The same thing tacked onto a real item's name: "Kopi @ $1.80".
const PRICE_TAIL =
  /\s+(?:\d{1,3}\s*(?:x|×)?\s*)?@\s*[A-Z]{0,3}\$?\s*\d+(?:[.,]\d{1,2})?\s*(?:ea(?:ch)?)?\.?\s*$/i;

// "Unit Promo", "Item disc", "Promo", "Discount", "Less": a promo printed under
// one item. A bill-wide discount ("Member 10%", "Discount 10%") prints a rate.
const ITEM_PROMO =
  /^\s*(?:(unit|item|line|instant)\s*)?(?:promo(?:tion)?|disc(?:ount)?|offer|mark\s*down|price\s*off|less|savings?)\b/i;

/**
 * A promo line read as an item of its own ("Unit Promo 1.60-") right under
 * the item it's for becomes that item's promo: the item gets cheaper and the
 * saving only goes to whoever had it. Anything that doesn't fit (no item above
 * it, or more off than the item costs) is left for the bill-wide discount.
 */
export function foldPromoLines(items: Line[]): void {
  for (let i = 1; i < items.length; i++) {
    const it = items[i]!;
    const m = ITEM_PROMO.exec(it.name);
    if (!m || it.totalCents == null || it.totalCents === 0) continue;
    if (!m[1] && /%/.test(it.name)) continue;
    const prev = items[i - 1]!;
    if (prev.totalCents == null || ITEM_PROMO.test(prev.name)) continue;
    const off = Math.abs(it.totalCents);
    if (off > prev.totalCents) continue;
    prev.totalCents -= off;
    prev.discountCents = (prev.discountCents ?? 0) + off;
    items.splice(i, 1);
    i--;
  }
}

/**
 * "Unit Promo" lines the reader put with the bill's discounts instead of under
 * their items: when no item already has a promo, each one goes back to the
 * next item down the receipt it fits (promos print in the same order as their
 * items). Only lines that say unit, item or line promo are moved; a plain
 * "Discount" or "Member 10%" is a bill-wide discount and stays one.
 */
export function returnItemPromos(items: Line[], adjustments: Charge[]): Charge[] {
  if (items.some((it) => it.discountCents)) return adjustments;
  const kept: Charge[] = [];
  let next = 0;
  for (const a of adjustments) {
    const m = ITEM_PROMO.exec(a.label);
    const off = a.amountCents == null ? 0 : Math.abs(a.amountCents);
    const isPromo = m?.[1] && (a.kind === 'discount' || (a.amountCents ?? 0) < 0) && off > 0;
    const at = isPromo
      ? items.findIndex((it, i) => i >= next && it.totalCents != null && it.totalCents >= off)
      : -1;
    if (at < 0) {
      kept.push(a);
      continue;
    }
    const it = items[at]!;
    it.totalCents = it.totalCents! - off;
    it.discountCents = (it.discountCents ?? 0) + off;
    next = at + 1;
  }
  return kept;
}

/**
 * Drops "@ price" lines read as items. When one follows an item whose total is
 * that quantity × price, the item takes the quantity and price each. A price
 * tacked onto a name is trimmed off the name.
 */
export function foldPriceLines(items: Line[], cur: string): void {
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    const m = PRICE_LINE.exec(it.name);
    if (m) {
      const prev = items[i - 1];
      const qty = m[1] ? Number(m[1]) : null;
      const each = toCents(m[2]!.replace(',', '.'), cur);
      if (prev && each != null && qty && qty >= 1 && prev.totalCents === qty * each) {
        prev.qty = qty;
        prev.unitPriceCents = each;
      }
      items.splice(i, 1);
      i--;
      continue;
    }
    if (PRICE_TAIL.test(it.name)) {
      const trimmed = it.name.replace(PRICE_TAIL, '').trim();
      if (trimmed) it.name = trimmed;
    }
  }
}

/**
 * Turn the model's loosely typed JSON into a validated ParsedReceipt.
 * Anything malformed is dropped or rejected; nothing from the model is trusted.
 */
export function parseModelReceipt(raw: unknown): ParseOutcome {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'not_an_object' };
  const m = raw as ModelReceipt;
  const currency = (m.currency ?? 'SGD').toString().trim().toUpperCase().slice(0, 3) || 'SGD';
  const cur = /^[A-Z]{3}$/.test(currency) ? currency : 'SGD';

  const items = (Array.isArray(m.items) ? m.items : [])
    .map((it): Line & { promo: number } => {
      const totalCents = it?.total != null ? toCents(it.total, cur) : null;
      const qtyNum = Math.round(Number(it?.qty ?? 1));
      const promo = it?.promo != null && it.promo !== '' ? toCents(it.promo, cur) : null;
      return {
        name: String(it?.name ?? '').trim(),
        qty: Number.isFinite(qtyNum) && qtyNum >= 1 ? Math.min(qtyNum, 999) : 1,
        totalCents,
        unitPriceCents: it?.unitPrice != null ? toCents(it.unitPrice, cur) : null,
        promo: promo == null ? 0 : Math.abs(promo),
      };
    })
    .filter((it) => it.name.length > 0 && it.totalCents != null);
  foldPriceLines(items, cur);
  // The item's printed price, then its promo underneath: the item costs the difference.
  for (const it of items) {
    if (it.promo > 0 && it.totalCents != null && it.promo <= it.totalCents) {
      it.totalCents -= it.promo;
      it.discountCents = it.promo;
    }
  }
  foldPromoLines(items);

  const read = (Array.isArray(m.adjustments) ? m.adjustments : [])
    .map((a) => {
      const kind = KINDS.has(String(a?.kind)) ? String(a?.kind) : 'other';
      let amountCents = a?.amount != null ? toCents(a.amount, cur) : null;
      if (amountCents != null && kind === 'discount' && amountCents > 0) amountCents = -amountCents;
      return {
        kind,
        label:
          String(a?.label ?? kind)
            .trim()
            .slice(0, 60) || kind,
        ratePercent:
          typeof a?.ratePercent === 'number' && Number.isFinite(a.ratePercent) ? a.ratePercent : null,
        amountCents,
      };
    })
    .filter((a) => a.amountCents != null && a.amountCents !== 0);
  const adjustments = returnItemPromos(items, read);

  const totalCents = m.total != null ? toCents(m.total, cur) : null;
  if (totalCents == null) return { ok: false, error: 'missing_total' };
  const included = Array.isArray(m.included) ? m.included.map((x) => String(x).toLowerCase()) : [];
  const fixed = normaliseCharges(items, adjustments, totalCents, included);

  const candidate = {
    merchant: m.merchant ? String(m.merchant).trim().slice(0, 120) : null,
    date: normaliseDate(m.date ?? null, dateOrder(m.country ? String(m.country) : null, cur)),
    time: normaliseTime(m.time ?? null),
    currency: cur,
    items: fixed.items.map(({ discountCents, ...it }) => {
      delete (it as { promo?: number }).promo;
      return discountCents ? { ...it, discountCents } : it;
    }),
    subtotalCents: m.subtotal != null ? toCents(m.subtotal, cur) : null,
    adjustments: fixed.adjustments,
    totalCents,
    printedTotalCents: totalCents,
    ...(fixed.inclusive.length ? { inclusive: fixed.inclusive, notCounted: fixed.inclusive } : {}),
  };
  const parsed = ParsedReceiptSchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, error: 'schema_mismatch' };
  return { ok: true, receipt: parsed.data };
}
