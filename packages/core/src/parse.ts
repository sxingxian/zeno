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

  const candidate = {
    merchant: m.merchant ? String(m.merchant).trim().slice(0, 120) : null,
    date: normaliseDate(m.date ?? null),
    time: normaliseTime(m.time ?? null),
    currency: cur,
    items,
    subtotalCents: m.subtotal != null ? toCents(m.subtotal, cur) : null,
    adjustments,
    totalCents,
  };
  const parsed = ParsedReceiptSchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, error: 'schema_mismatch' };
  return { ok: true, receipt: parsed.data };
}
