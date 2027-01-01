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
  /**
   * The count or total quantity printed under the items ("项:(9.650)", "Items: 10", "Qty 9.65"), as
   * printed: a check on the items read (a row left out or moved shows up here even when the sums fit).
   */
  printedCount?: string | number | null;
}

export type ParseOutcome =
  | {
      ok: true;
      receipt: ParsedReceipt;
      /**
       * The printed item count against the items read, when the receipt prints one: `read` adds the
       * quantities as read (a weight like 0.65 as it is), `lines` counts the items. For checkCount.
       */
      count?: ItemCount | null;
    }
  | { ok: false; error: string };

export interface ItemCount {
  printed: number;
  read: number;
  lines: number;
}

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
  /** The quantity as read, before rounding to a whole count (a weight: 0.65). */
  readQty?: number;
  totalCents: number | null;
  unitPriceCents: number | null;
  /** Promo already taken out of totalCents. */
  discountCents?: number;
};
type Charge = {
  kind: string;
  label: string;
  ratePercent: number | null;
  amountCents: number | null;
  /** Internal: most off this discount can be, from a printed "8折" (20%). Never output. */
  zheOff?: number;
};
export type Inclusive = 'service' | 'tax';

/** Service charge lines, however printed: "SVC CHG", "S/C 10%", "Service charge", "10% Svc". */
export const SERVICE_LABEL = /(^|[^a-z])(svc|s\/c|serv\.?\s*chg|service\s*(charge|chg|fee))([^a-z]|$)/i;
const TIP_LABEL = /(^|[^a-z])(tip|tips|gratuity)([^a-z]|$)/i;
const ROUNDING_LABEL = /(^|[^a-z])(rounding|round\s*(off|adj)|rnd\s*adj)([^a-z]|$)/i;

/*
 * Money-off words, in the languages receipts come in. They only ever mark a
 * line that is nothing BUT a discount ("Discount", "Member 10%", "Less",
 * "LESS: Voucher", "会员折扣", "Diskon 10%", "할인"). The same word inside an
 * item's name never makes it one: "Less Sugar", "减糖", "No Ice", "Kurang
 * Manis" say how the item is made, and it keeps its full price.
 */
// Words in scripts that put spaces between words (matched as whole words).
const OFF_WORDS = [
  'discounts?',
  'disc',
  'dsc',
  'promo(?:tion)?s?',
  'vouchers?',
  'coupons?',
  'rebates?',
  'savings?',
  'offers?',
  'mark\\s*downs?',
  'price\\s*off',
  'off',
  'less',
  'deduction',
  'diskon',
  'potongan',
  'rabatt?',
  'remise',
  'r[ée]duction',
  'descuentos?',
  'desconto',
  'sconto',
  'korting',
  'erm[äa]ßigung',
  'nachlass',
  'indirim(?:i)?',
  'oferta',
  'ahorro',
  'giảm\\s*giá',
  'giảm',
  'khuyến\\s*mãi',
  'chiết\\s*khấu',
  'خصم',
  'छूट',
];
// Words that only say whose or what kind of discount it is.
const OFF_QUALIFIERS = [
  'members?',
  'membership',
  'staff',
  'employee',
  'unit',
  'item',
  'line',
  'instant',
  'special',
  'loyalty',
  'rewards?',
  'points?',
  'redemption',
  'redeem(?:ed)?',
  'applied',
  'bill',
  'total',
  'amt',
  'amount',
  'on',
  'of',
  'for',
  'ahli',
  'anggota',
];
// Scripts written without spaces (Chinese, Japanese, Korean, Thai): matched anywhere.
const OFF_CJK = [
  '折扣',
  '优惠',
  '優惠',
  '让利',
  '讓利',
  '代金券',
  '券',
  '折',
  '减',
  '減',
  '割引',
  '値引き',
  '値引',
  'クーポン',
  '할인',
  '쿠폰',
  'ส่วนลด',
];
const OFF_CJK_QUALIFIERS = ['会员', '會員', '会員', '회원', 'สมาชิก', '立', '满', '滿'];
const CJK_NUMERALS = /[一二三四五六七八九十〇零半]/gu;
const wordsRe = (ws: string[]) => new RegExp(`(?<!\\p{L})(?:${ws.join('|')})(?!\\p{L})`, 'giu');
const OFF_WORD = wordsRe(OFF_WORDS);
const OFF_QUALIFIER = wordsRe(OFF_QUALIFIERS);
const OFF_CJK_WORD = new RegExp(OFF_CJK.join('|'), 'gu');
const OFF_CJK_QUALIFIER = new RegExp(OFF_CJK_QUALIFIERS.join('|'), 'gu');

/**
 * True when a label says nothing but "money off": a discount word plus, at
 * most, whose discount it is, a rate or an amount. "Member discount 10%",
 * "Less", "LESS: VOUCHER", "九折", "会员优惠" are; "Almond Beancurd Less
 * Sugar", "减糖", "Grab promo bundle" are not.
 */
export function isDiscountOnlyLabel(label: string): boolean {
  const s = label.normalize('NFKC').toLowerCase();
  const reset = () =>
    [OFF_WORD, OFF_QUALIFIER, OFF_CJK_WORD, OFF_CJK_QUALIFIER].forEach((r) => (r.lastIndex = 0));
  reset();
  const names = OFF_WORD.test(s) || OFF_CJK_WORD.test(s);
  reset();
  if (!names) return false;
  const rest = s
    .replace(OFF_WORD, ' ')
    .replace(OFF_QUALIFIER, ' ')
    .replace(OFF_CJK_WORD, '')
    .replace(OFF_CJK_QUALIFIER, '')
    .replace(CJK_NUMERALS, '');
  return !/\p{L}/u.test(rest);
}

/**
 * What a line on the receipt really is, from its label (and sign). A line is
 * a discount when its amount is negative, or its label is only a discount;
 * never because a money-off word turns up in an item's name.
 */
function chargeKindOf(label: string, amount: number | null): string | null {
  if (isTaxLabel(label)) return 'tax';
  if (SERVICE_LABEL.test(label)) return 'service';
  if (TIP_LABEL.test(label)) return 'tip';
  if (ROUNDING_LABEL.test(label)) return 'rounding';
  if (isDiscountOnlyLabel(label) || (amount != null && amount < 0)) return 'discount';
  return null;
}

const MAX_SUSPECTS = 10;

const sumItems = (items: Line[]) => items.reduce((n, it) => n + (it.totalCents ?? 0), 0);
const sumCharges = (cs: Charge[], withTaxAndService: boolean) =>
  cs
    .filter((c) => withTaxAndService || (c.kind !== 'tax' && c.kind !== 'service'))
    .reduce((n, c) => n + (c.amountCents ?? 0), 0);
/** Items plus charges come to the printed total: with tax and service charge, or without (already in the prices). */
function fitsTotal(itemCents: number, cs: Charge[], totalCents: number | null): boolean {
  return (
    totalCents != null &&
    (itemCents + sumCharges(cs, true) === totalCents || itemCents + sumCharges(cs, false) === totalCents)
  );
}
/** Every way to pick one or more of `xs` (a few at most), smallest first. */
function* subsets<T>(xs: T[]): Generator<T[]> {
  for (let mask = 1; mask < 1 << xs.length; mask++) yield xs.filter((_, i) => mask & (1 << i));
}

/**
 * Items the reader filed as discounts. A "discount" whose label isn't only a
 * discount ("Almond Soymilk w Pearl Cold Less Sugar -3.20") is a suspect.
 * When the receipt doesn't add up as read, and it adds up exactly with some
 * of the suspects counted as items instead, those become items again at their
 * printed price. This works whatever language the receipt is in, because it
 * relies on the printed numbers, not on the words.
 */
export function reclaimMisreadItems(
  items: Line[],
  charges: Charge[],
  totalCents: number | null,
  subtotalCents: number | null = null,
): { items: Line[]; charges: Charge[] } {
  const suspects = charges.filter(
    (c) => c.kind === 'discount' && (c.amountCents ?? 0) !== 0 && !isDiscountOnlyLabel(c.label),
  );
  if (!suspects.length || suspects.length > MAX_SUSPECTS || (totalCents == null && subtotalCents == null)) {
    return { items, charges };
  }
  const itemsSum = sumItems(items);
  if (fitsTotal(itemsSum, charges, totalCents)) return { items, charges };

  const byTotal: Charge[][] = [];
  const bySubtotal: Charge[][] = [];
  for (const moved of subsets(suspects)) {
    const asItems = itemsSum + moved.reduce((n, c) => n + Math.abs(c.amountCents ?? 0), 0);
    const rest = charges.filter((c) => !moved.includes(c));
    if (fitsTotal(asItems, rest, totalCents)) byTotal.push(moved);
    else if (subtotalCents != null && asItems === subtotalCents) bySubtotal.push(moved);
  }
  // Only act when the numbers point to one answer.
  const moved =
    byTotal.length === 1 ? byTotal[0]! : !byTotal.length && bySubtotal.length === 1 ? bySubtotal[0]! : null;
  if (!moved) return { items, charges };
  return {
    items: [
      ...items,
      ...moved.map((c) => ({
        name: c.label,
        qty: 1,
        totalCents: Math.abs(c.amountCents ?? 0),
        unitPriceCents: null,
      })),
    ],
    charges: charges.filter((c) => !moved.includes(c)),
  };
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
  subtotalCents: number | null = null,
): { items: Line[]; adjustments: Charge[]; inclusive: Inclusive[] } {
  let keptItems: Line[] = [];
  let charges: Charge[] = [];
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
  charges = readZheDiscounts(charges);
  ({ items: keptItems, charges } = reclaimMisreadItems(keptItems, charges, totalCents, subtotalCents));
  charges = dropPhantomDiscounts(keptItems, charges, totalCents);
  for (const c of charges) {
    if (c.ratePercent != null || c.kind === 'rounding' || c.zheOff != null) continue;
    const m = PERCENT.exec(c.label);
    if (m) c.ratePercent = Number(m[1]);
  }

  // Already inside the prices: the label says so, the reader said so, or the
  // printed total only adds up without it.
  const inclusive = new Set<Inclusive>(
    includedHint.filter((k): k is Inclusive => k === 'tax' || k === 'service'),
  );
  solveDiscount(keptItems, charges, totalCents, subtotalCents, inclusive);
  // A "8折" line nothing could put a figure on stays, at 0, for the person to fill in.
  charges = charges.map(({ zheOff: _zhe, ...c }) => ({ ...c, amountCents: c.amountCents ?? 0 }));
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
    else if (!fitsWith && !fitsWithout && totalCents != null && (c.amountCents ?? 0) > 0) {
      // Neither adds up (an item misread): a printed subtotal equal to the total ("总额 30.35 ·
      // 应收 30.35") means nothing was added on top; else whichever way comes closer to the total.
      // Never added on top just because it's the default.
      const base = amount(keptItems) + amount(others);
      const gapWithout = Math.abs(base - totalCents);
      const gapWith = Math.abs(base + (c.amountCents ?? 0) - totalCents);
      if (subtotalCents === totalCents || gapWithout < gapWith) inclusive.add(kind);
    }
  }
  return { items: keptItems, adjustments: charges, inclusive: [...inclusive] };
}

/** Lines that only sum up what was saved: "Total Savings 2.78", "You saved", "共节省". */
const SAVINGS_SUMMARY = /total\s*savings?|you\s*saved|savings\s*today|节省|節省|共省|已省|お得額|절약/i;
/** How the bill was paid: never a discount. */
const PAYMENT_LABEL =
  /credit|debit|card|visa|master|amex|unionpay|nets|paynow|paylah|grabpay|apple\s*pay|google\s*pay|cash|change|tender|payment|paid|信用卡|银行卡|現金|现金|支付|付款|找零|クレジット|카드|현금/i;

/**
 * Discounts the receipt's total says aren't there: an item's promo read a
 * second time as a bill-wide discount, a "Total Savings" line, or the payment
 * ("Non-DBS/POSB Credit -13.12"). Only these, or any discount when items
 * already carry their promos, can go, and only when the bill adds up exactly
 * without them, in one way only.
 */
export function dropPhantomDiscounts(items: Line[], charges: Charge[], totalCents: number | null): Charge[] {
  if (totalCents == null) return charges;
  // A savings summary that is exactly the item promos ("Total Saving 16.86" under promos of 1.70, 1.21
  // and 13.95) only repeats them: dropped even when a misread item stops the bill adding up.
  const promoTotal = items.reduce((n, it) => n + Math.max(0, it.discountCents ?? 0), 0);
  if (promoTotal > 0)
    charges = charges.filter(
      (c) =>
        !(
          c.kind === 'discount' &&
          SAVINGS_SUMMARY.test(c.label) &&
          Math.abs(c.amountCents ?? 0) === promoTotal
        ),
    );
  const discounts = charges.filter((c) => c.kind === 'discount' && (c.amountCents ?? 0) !== 0);
  if (!discounts.length || discounts.length > MAX_SUSPECTS) return charges;
  const itemsSum = sumItems(items);
  if (fitsTotal(itemsSum, charges, totalCents)) return charges;
  const promos = items.map((it) => it.discountCents ?? 0).filter((x) => x > 0);
  const promoSum = promos.reduce((n, x) => n + x, 0);
  const candidates = discounts.filter((c) => {
    const off = Math.abs(c.amountCents ?? 0);
    return (
      promos.length > 0 ||
      promos.includes(off) ||
      (promoSum > 0 && off === promoSum) ||
      off === totalCents ||
      SAVINGS_SUMMARY.test(c.label) ||
      PAYMENT_LABEL.test(c.label)
    );
  });
  if (!candidates.length || candidates.length > MAX_SUSPECTS) return charges;
  const fits = [...subsets(candidates)].filter((drop) =>
    fitsTotal(
      itemsSum,
      charges.filter((c) => !drop.includes(c)),
      totalCents,
    ),
  );
  return fits.length === 1 ? charges.filter((c) => !fits[0]!.includes(c)) : charges;
}

const CN_DIGIT: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/**
 * Chinese discount notation gives the share PAID, in tenths: "8折" is 80% paid,
 * so 20% off; "85折" / "8.5折" / "八五折" is 15% off; "九折" 10% off. Returns
 * the percent off, or null when the label has none.
 */
export function zheOffPercent(label: string): number | null {
  const s = label.normalize('NFKC');
  let paid: number | null = null;
  const digits = /(\d{1,2}(?:\.\d)?)\s*折/.exec(s);
  if (digits) {
    const v = Number(digits[1]);
    paid = digits[1]!.includes('.') || v < 10 ? v : v / 10;
  } else {
    const cn = /([一二两三四五六七八九])([一二三四五六七八九])?\s*折/.exec(s);
    if (cn) paid = CN_DIGIT[cn[1]!]! + (cn[2] ? CN_DIGIT[cn[2]]! / 10 : 0);
  }
  if (paid == null || paid <= 0 || paid >= 10) return null;
  return Math.round((100 - paid * 10) * 100) / 100;
}

/**
 * "8折" read as an amount (S$8.00) is a rate, not money. Such a line keeps the
 * rate as an upper bound and loses the amount; when the receipt also prints
 * the saving ("优惠金额 24.86"), that line is the discount and the rate line goes.
 */
export function readZheDiscounts(charges: Charge[]): Charge[] {
  const zhe: Charge[] = [];
  for (const c of charges) {
    if (c.kind !== 'discount') continue;
    const off = zheOffPercent(c.label);
    if (off == null) continue;
    const paid = (100 - off) / 10;
    const amt = c.amountCents == null ? null : Math.abs(c.amountCents);
    // The amount is the 折 number itself ("8", "85", "8.5"), or missing.
    if (amt == null || amt === Math.round(paid * 100) || amt === Math.round(paid * 1000)) {
      c.amountCents = null;
      c.ratePercent = null;
    }
    c.zheOff = off;
    if (c.amountCents == null) zhe.push(c);
  }
  if (!zhe.length) return charges;
  const priced = charges.filter((c) => c.kind === 'discount' && c.amountCents != null && !zhe.includes(c));
  if (priced.length === 1) {
    priced[0]!.zheOff ??= zhe[0]!.zheOff;
    return charges.filter((c) => !zhe.includes(c));
  }
  return charges;
}

/**
 * One discount whose printed amount doesn't fit (or isn't money, like "8折"):
 * work out the amount that makes the printed total come out exactly, using
 * the printed subtotal and the service charge and tax rates in the order the
 * app applies them. Taken only when the receipt backs it up: the amount it
 * printed is that discount with service charge (and tax) on it — Haidilao's
 * "优惠金额 24.86" is S$22.60 off plus 10% service — or it's within the
 * printed rate ("8折" is at most 20% off). Service charge and tax then follow
 * their rates on the discounted bill.
 */
export function solveDiscount(
  items: Line[],
  charges: Charge[],
  totalCents: number | null,
  subtotalCents: number | null,
  inclusive: ReadonlySet<Inclusive>,
): void {
  if (totalCents == null) return;
  const discounts = charges.filter((c) => c.kind === 'discount');
  if (discounts.length !== 1) return;
  const d = discounts[0]!;
  const base = subtotalCents ?? sumItems(items);
  const rated = (k: Inclusive) =>
    charges.find((c) => c.kind === k && c.ratePercent != null && c.ratePercent > 0 && !inclusive.has(k));
  const svc = rated('service');
  const tax = rated('tax');
  const s = svc?.ratePercent ?? 0;
  const t = tax?.ratePercent ?? 0;
  const fixed = charges
    .filter((c) => c !== d && c !== svc && c !== tax)
    .filter((c) => !((c.kind === 'tax' || c.kind === 'service') && inclusive.has(c.kind)))
    .reduce((n, c) => n + (c.amountCents ?? 0), 0);
  const outcome = (off: number) => {
    const after = base - off;
    const sv = svc ? Math.round((after * s) / 100) : 0;
    const tx = tax ? Math.round(((after + sv) * t) / 100) : 0;
    return { total: after + sv + tx + fixed, sv, tx };
  };
  const printed = d.amountCents == null ? null : Math.abs(d.amountCents);
  const asRead = d.ratePercent != null ? Math.round((base * d.ratePercent) / 100) : printed;
  if (asRead != null && outcome(asRead).total === totalCents) return;

  const k1 = 1 + s / 100;
  const k2 = k1 * (1 + t / 100);
  const guess = Math.round(base - (totalCents - fixed) / k2);
  let off: number | null = null;
  for (let delta = 0; delta <= 3 && off == null; delta++) {
    for (const x of [guess - delta, guess + delta]) {
      if (x > 0 && x < base && outcome(x).total === totalCents) {
        off = x;
        break;
      }
    }
  }
  if (off == null) return;
  const x = off;
  const within = (rate: number | null | undefined) =>
    rate != null && x <= Math.round((base * rate) / 100) + 1;
  const backedUp =
    within(d.zheOff) ||
    within(d.ratePercent) ||
    (printed != null && printed > 0 && [x, x * k1, x * k2].some((v) => Math.abs(v - printed) <= 1.5));
  if (!backedUp) return;
  const o = outcome(x);
  d.amountCents = -x;
  d.ratePercent = null;
  if (svc) svc.amountCents = o.sv;
  if (tax) tax.amountCents = o.tx;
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

/**
 * A receipt can't be dated after it was scanned: "30/11/26" read as "30/11/28"
 * is a misread year. Such a date takes the same day this year (or last year);
 * failing that it's left blank for the person to pick. A day and a half of
 * leeway covers time zones.
 */
export function notInFuture(date: string | null, now: number): string | null {
  if (!date) return null;
  const limit = new Date(now + 36 * 3600_000).toISOString().slice(0, 10);
  if (date <= limit) return date;
  const [, mm, dd] = date.split('-');
  const year = new Date(now).getUTCFullYear();
  for (const y of [year, year - 1]) {
    const alt = ymd(y, Number(mm), Number(dd));
    if (alt && alt <= limit) return alt;
  }
  return null;
}

// "(12) ..." line numbers, and short tags in front of a name: 【惠】【折】[B].
const LINE_NO = /^\s*[(（]\s*\d{1,3}\s*[)）]\s*/;
const NAME_TAG = /^\s*(?:【[^】]{1,3}】|\[[^\]]{1,3}\]|［[^］]{1,3}］)\s*/u;
const CJK_TAG = /^\s*(?:【|\[[\u3040-\u9FFF\uAC00-\uD7AF]|\uFF3B)/u;

/**
 * Line numbers ("(3)") come off names when most items have them, and a run of
 * short tags in front of a name ("【惠】[B]藕片(半)" → "藕片(半)") comes off when
 * one of them is a CJK tag. "[L] Latte" keeps its size.
 */
export function tidyNames(items: { name: string }[]): void {
  const numbered =
    items.length >= 3 && items.filter((it) => LINE_NO.test(it.name)).length >= Math.ceil(items.length / 2);
  for (const it of items) {
    let n = numbered ? it.name.replace(LINE_NO, '') : it.name;
    if (CJK_TAG.test(n)) {
      let prev: string;
      do {
        prev = n;
        n = n.replace(NAME_TAG, '');
      } while (n !== prev);
    }
    if (n.trim()) it.name = n.trim();
  }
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
// one item, when that's all the line says (see isDiscountOnlyLabel). A bill-wide
// discount ("Member 10%", "Discount 10%") prints a rate.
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
    // "Less Sugar", "Promo set B": not a promo line, just a word in an item's name.
    if (!isDiscountOnlyLabel(it.name)) continue;
    if (!m[1] && /%/.test(it.name)) continue;
    const prev = items[i - 1]!;
    if (prev.totalCents == null || (ITEM_PROMO.test(prev.name) && isDiscountOnlyLabel(prev.name))) continue;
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
export interface ParseOptions {
  /** When the receipt was scanned (ms); a printed date after it is a misread year. */
  now?: number;
  /**
   * The photo never showed a total (a long receipt the person didn't finish):
   * use what the lines come to, with no printed total to check against.
   */
  sumIfNoTotal?: boolean;
}

export function parseModelReceipt(raw: unknown, opts: ParseOptions = {}): ParseOutcome {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'not_an_object' };
  const m = raw as ModelReceipt;
  const currency = (m.currency ?? 'SGD').toString().trim().toUpperCase().slice(0, 3) || 'SGD';
  const cur = /^[A-Z]{3}$/.test(currency) ? currency : 'SGD';

  const items = (Array.isArray(m.items) ? m.items : [])
    .map((it): Line & { promo: number } => {
      const totalCents = it?.total != null ? toCents(it.total, cur) : null;
      const readQty = Number(String(it?.qty ?? 1).replace(',', '.'));
      const qtyNum = Math.round(readQty);
      const promo = it?.promo != null && it.promo !== '' ? toCents(it.promo, cur) : null;
      const qty = Number.isFinite(qtyNum) && qtyNum >= 1 ? Math.min(qtyNum, 999) : 1;
      return {
        name: String(it?.name ?? '').trim(),
        qty,
        ...(Number.isFinite(readQty) && readQty > 0 && readQty !== qty ? { readQty } : {}),
        totalCents,
        unitPriceCents: it?.unitPrice != null ? toCents(it.unitPrice, cur) : null,
        promo: promo == null ? 0 : Math.abs(promo),
      };
    })
    .filter((it) => it.name.length > 0 && it.totalCents != null);
  tidyNames(items);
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
      let label =
        String(a?.label ?? kind)
          .trim()
          .slice(0, 60) || kind;
      // "折扣: 8折": the rate came through as the amount. Keep it with the label.
      const zhe = amountCents == null && a?.amount != null && /折/.test(String(a.amount));
      if (zhe && !zheOffPercent(label)) label = `${label} ${String(a.amount).trim()}`.slice(0, 60);
      return {
        zhe: zhe || zheOffPercent(label) != null,
        kind: zhe || zheOffPercent(label) != null ? 'discount' : kind,
        label,
        ratePercent:
          typeof a?.ratePercent === 'number' && Number.isFinite(a.ratePercent) ? a.ratePercent : null,
        amountCents,
      };
    })
    .filter((a) => a.zhe || (a.amountCents != null && a.amountCents !== 0))
    .map(({ zhe: _zhe, ...a }) => a);
  const adjustments = returnItemPromos(items, read);

  const included = Array.isArray(m.included) ? m.included.map((x) => String(x).toLowerCase()) : [];
  const printedCents = m.total != null ? toCents(m.total, cur) : null;
  if (printedCents == null && !(opts.sumIfNoTotal && items.length))
    return { ok: false, error: 'missing_total' };
  const totalCents =
    printedCents ??
    items.reduce((n, it) => n + (it.totalCents ?? 0), 0) +
      adjustments.reduce((n, a) => n + (included.includes(a.kind) ? 0 : (a.amountCents ?? 0)), 0);
  const subtotalCents = m.subtotal != null ? toCents(m.subtotal, cur) : null;
  const fixed = normaliseCharges(items, adjustments, totalCents, included, subtotalCents);
  // A tax-included receipt that prints the amount before tax ("Exclude GST 78.44") as its subtotal:
  // that isn't the items' subtotal, so it's left out rather than flagged.
  let keptSubtotal = subtotalCents;
  if (keptSubtotal != null && fixed.inclusive.length) {
    const itemsTotal = fixed.items.reduce((n, it) => n + (it.totalCents ?? 0), 0);
    const inPrices = fixed.adjustments
      .filter((a) => (a.kind === 'tax' || a.kind === 'service') && fixed.inclusive.includes(a.kind))
      .reduce((n, a) => n + (a.amountCents ?? 0), 0);
    if (itemsTotal !== keptSubtotal && Math.abs(keptSubtotal + inPrices - itemsTotal) <= 1)
      keptSubtotal = null;
  }

  const candidate = {
    merchant: m.merchant ? String(m.merchant).trim().slice(0, 120) : null,
    date: notInFuture(
      normaliseDate(m.date ?? null, dateOrder(m.country ? String(m.country) : null, cur)),
      opts.now ?? Date.now(),
    ),
    time: normaliseTime(m.time ?? null),
    currency: cur,
    items: fixed.items.map(({ discountCents, readQty: _r, ...it }) => {
      delete (it as { promo?: number }).promo;
      return discountCents ? { ...it, discountCents } : it;
    }),
    subtotalCents: keptSubtotal,
    adjustments: fixed.adjustments,
    totalCents,
    printedTotalCents: printedCents,
    ...(fixed.inclusive.length ? { inclusive: fixed.inclusive, notCounted: fixed.inclusive } : {}),
  };
  const parsed = ParsedReceiptSchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, error: 'schema_mismatch' };
  // The count printed under the items, against what was read: weights as read, whole counts otherwise.
  const printed = printedCountOf(m.printedCount);
  const count =
    printed == null
      ? null
      : {
          printed,
          read: Math.round(fixed.items.reduce((n, it) => n + (it.readQty ?? it.qty), 0) * 1000) / 1000,
          lines: fixed.items.length,
        };
  return { ok: true, receipt: parsed.data, count };
}

/** "9.650", "(9.650)", "10", "Items: 10" → the number; null when there isn't a plain one. */
function printedCountOf(v: unknown): number | null {
  if (v == null || v === '') return null;
  const m = /\d+(?:[.,]\d{1,3})?/.exec(String(v));
  if (!m) return null;
  const n = Number(m[0].replace(',', '.'));
  return Number.isFinite(n) && n > 0 && n < 10_000 ? n : null;
}
