import { toCents } from './money';
import { ParsedReceiptSchema, type ParsedReceipt } from './receipt';

/** Shape the OCR model is asked to return (see RECEIPT_JSON_SCHEMA). */
export interface ModelReceipt {
  merchant?: string | null;
  date?: string | null;
  time?: string | null;
  currency?: string | null;
  items?: Array<{
    name?: string;
    qty?: number | string;
    total?: string | number;
    unitPrice?: string | number | null;
  }>;
  subtotal?: string | number | null;
  adjustments?: Array<{
    kind?: string;
    label?: string;
    ratePercent?: number | null;
    amount?: string | number;
  }>;
  total?: string | number | null;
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

type Line = { name: string; qty: number; totalCents: number | null; unitPriceCents: number | null };
type Charge = { kind: string; label: string; ratePercent: number | null; amountCents: number | null };

/**
 * Put every tax-like line in the tax field: items and "other" charges that are
 * really tax become tax adjustments, the rate is read from the label, and
 * lines that only say how much tax is already included are dropped (when the
 * printed total confirms it), so nobody is charged twice.
 */
export function normaliseCharges(
  items: Line[],
  adjustments: Charge[],
  totalCents: number | null,
): { items: Line[]; adjustments: Charge[] } {
  const keptItems: Line[] = [];
  const charges: Charge[] = [];
  for (const it of items) {
    if (isTaxLabel(it.name) && it.totalCents != null && it.totalCents > 0) {
      charges.push({
        kind: 'tax',
        label: it.name.slice(0, 60),
        ratePercent: null,
        amountCents: it.totalCents,
      });
    } else keptItems.push(it);
  }
  for (const a of adjustments) {
    const tax = a.kind === 'tax' || (a.kind !== 'discount' && a.kind !== 'rounding' && isTaxLabel(a.label));
    charges.push(tax ? { ...a, kind: 'tax' } : a);
  }
  for (const c of charges) {
    if (c.kind !== 'tax' || c.ratePercent != null) continue;
    const m = PERCENT.exec(c.label);
    if (m) c.ratePercent = Number(m[1]);
  }
  // Tax already inside the prices: drop it when the label says so, or when the
  // printed total only adds up without it.
  const sum = (xs: { totalCents?: number | null; amountCents?: number | null }[]) =>
    xs.reduce((n, x) => n + (x.totalCents ?? x.amountCents ?? 0), 0);
  let out = charges;
  for (const c of charges.filter((x) => x.kind === 'tax')) {
    const without = out.filter((x) => x !== c);
    const fitsWithout = totalCents != null && sum(keptItems) + sum(without) === totalCents;
    const fitsWith = totalCents != null && sum(keptItems) + sum(out) === totalCents;
    if ((INCLUDED.test(c.label) && !fitsWith) || (fitsWithout && !fitsWith)) out = without;
  }
  return { items: keptItems, adjustments: out };
}

function normaliseDate(d: string | null | undefined): string | null {
  if (!d) return null;
  const s = d.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // DD/MM/YYYY or DD-MM-YYYY (Singapore receipts are day-first)
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    const [, dd, mm, yy] = m;
    const year = yy!.length === 2 ? `20${yy}` : yy!;
    const month = Number(mm);
    const day = Number(dd);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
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
    .map((it) => {
      const totalCents = it?.total != null ? toCents(it.total, cur) : null;
      const qtyNum = Math.round(Number(it?.qty ?? 1));
      return {
        name: String(it?.name ?? '').trim(),
        qty: Number.isFinite(qtyNum) && qtyNum >= 1 ? Math.min(qtyNum, 999) : 1,
        totalCents,
        unitPriceCents: it?.unitPrice != null ? toCents(it.unitPrice, cur) : null,
      };
    })
    .filter((it) => it.name.length > 0 && it.totalCents != null);

  const adjustments = (Array.isArray(m.adjustments) ? m.adjustments : [])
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

  const totalCents = m.total != null ? toCents(m.total, cur) : null;
  if (totalCents == null) return { ok: false, error: 'missing_total' };
  const fixed = normaliseCharges(items, adjustments, totalCents);

  const candidate = {
    merchant: m.merchant ? String(m.merchant).trim().slice(0, 120) : null,
    date: normaliseDate(m.date ?? null),
    time: normaliseTime(m.time ?? null),
    currency: cur,
    items: fixed.items,
    subtotalCents: m.subtotal != null ? toCents(m.subtotal, cur) : null,
    adjustments: fixed.adjustments,
    totalCents,
  };
  const parsed = ParsedReceiptSchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, error: 'schema_mismatch' };
  return { ok: true, receipt: parsed.data };
}
