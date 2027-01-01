import { deleteReceiptPhoto, keepReceiptPhotoFor } from './receipt-photo';
import type {
  ArithmeticResult,
  Conversion,
  Credit,
  ParsedReceipt,
  Portion,
  ShareExtra,
  Treat,
} from '@zeno/core';
import {
  checkArithmetic,
  convertShares,
  formatAmount,
  minorUnits,
  inclusiveFrom,
  notCountedFrom,
  recalcReceipt,
  splitBill,
  withCountedFlags,
  withDiscountTiming,
  validPortion,
  validRate,
  validTreat,
} from '@zeno/core';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { BillDetail, Person } from './types';

export interface Draft {
  receipt: ParsedReceipt;
  /** Lines the OCR check flagged (shown amber until the user edits or confirms them). */
  flagged: number[];
  /** Why a line was flagged, by item index (e.g. "Price unclear: 12.00 or 17.00?"). */
  flagNotes?: Record<number, string>;
  /** When the receipt was scanned (ISO), shown on the Check screen. */
  scannedAt?: string;
  people: Person[];
  /** allocations[itemIndex] = participant indexes */
  allocations: number[][];
  /**
   * Fixed parts of an item ("2 of 3 beers"): portions[itemIndex][participantIndex].
   * People on an item without one share the rest equally.
   */
  portions?: (Record<number, Portion> | null)[];
  mode: 'items' | 'even';
  /**
   * Split equally, but not between everyone: these people are left out. The
   * bill itself is then "by item", with every dish shared by the others, which
   * comes to the same for each of them to the cent.
   */
  evenOut?: number[];
  /** Who had what before it was split equally, to go back to. */
  before?: Pick<Draft, 'allocations' | 'portions'> | null;
  /** Someone's treat. Whose discount it was is kept with the discount itself. */
  treat?: Treat | null;
  /**
   * "Whose voucher was it?", by the discount's label: 'everyone' once answered
   * that way, 'one' when it was one person's but not chosen yet.
   */
  whose?: Record<string, 'everyone' | 'one'>;
  payerIndex: number;
  category: string | null;
  /**
   * Settle in another currency than the receipt's. `null` = no conversion.
   * Shares are worked out in the receipt's currency, then converted.
   */
  fx?: Conversion | null;
  /**
   * Editing a saved bill: where Back goes from the screen the edit started on
   * (the bill's page), and which screen that was.
   */
  editing?: { returnTo: string; entry: 'check' | 'share' } | null;
  /** Opened for typing in because the scan allowance is used up (shown as a note on Check). */
  outOfScans?: { resetsOn: string | null; guest: boolean } | null;
  /** Put together from several photos of a long receipt (shown as a note on Check). */
  joined?: { photos: number; repeated: number } | null;
  /**
   * Scanned: the count printed under the items ("项:(9.650)") didn't match the items read, even after
   * reading again. Shown on Check while the items are as read (`items` is itemsKey of them).
   */
  countOff?: { printed: number; read: number; items: string } | null;
  /** Set once the person picked "Split in" themselves (so it isn't auto-filled again). */
  fxChosen?: boolean;
  /** Server id once saved (signed-in) or local id (guest). */
  savedId?: string;
  savedLocally?: boolean;
  dirty: boolean;
}

const KEY = 'zeno-draft';

/** Saved charges as the fee helpers read them (switches and "in the prices" kept). */
function savedAdjustments(list: BillDetail['bill']['adjustments']): ParsedReceipt['adjustments'] {
  return list.map((a) => ({
    kind: a.kind as ParsedReceipt['adjustments'][number]['kind'],
    label: a.label,
    amountCents: Number(a.amountCents),
    ...(a.counted === false ? { counted: false } : {}),
    ...(a.inPrices !== undefined ? { inPrices: a.inPrices } : {}),
    ...(a.afterCharges ? { afterCharges: true } : {}),
    ...(a.credit ? { credit: a.credit } : {}),
  }));
}

/** A person's name on a bill: at most 10 characters, spaces included. */
export const NAME_MAX = 10;
export function billName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, NAME_MAX).trim();
}

/** A bill typed in by hand: dated now (the phone's own date and time), no printed total. */
export function emptyReceipt(now = new Date()): ParsedReceipt {
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    merchant: null,
    date: `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`,
    time: `${two(now.getHours())}:${two(now.getMinutes())}`,
    currency: 'SGD',
    items: [{ name: '', qty: 1, totalCents: 0 }],
    subtotalCents: null,
    adjustments: [],
    totalCents: 0,
    printedTotalCents: null,
  };
}

/** The items as read, as a key, to tell whether they've changed since. Translating the names isn't a change. */
export const itemsKey = (items: ParsedReceipt['items']) =>
  items.map((i) => `${i.printed ?? i.name}|${i.qty}|${i.totalCents}`).join('\n');

export function newDraft(receipt: ParsedReceipt, check?: ArithmeticResult, ownerName = 'You'): Draft {
  const count = check?.issues.find((i) => i.code === 'count_vs_items');
  const issues = (check?.issues ?? []).filter((i) => i.itemIndex != null);
  const flagged = issues.map((i) => i.itemIndex!);
  const flagNotes: Record<number, string> = {};
  for (const i of issues) {
    if (i.code === 'line_vs_unit')
      flagNotes[i.itemIndex!] =
        `Price unclear: ${formatAmount(i.actualCents, receipt.currency)} or ${formatAmount(i.expectedCents, receipt.currency)}?`;
  }
  return {
    // The amount to split follows the charges that count (prices that include
    // GST or service charge start with those switched off).
    receipt: recalcReceipt(
      withDiscountTiming(
        {
          ...receipt,
          // Typed in by hand (null): there's no printed total to check against.
          printedTotalCents:
            receipt.printedTotalCents === undefined ? receipt.totalCents : receipt.printedTotalCents,
        },
        receipt.printedTotalCents ?? receipt.totalCents,
      ),
    ),
    flagged,
    flagNotes,
    scannedAt: new Date().toISOString(),
    people: [{ name: ownerName, colourIndex: 0, isOwner: true, paid: true }],
    allocations: receipt.items.map(() => []),
    mode: 'items',
    payerIndex: 0,
    category: null,
    dirty: true,
    ...(count
      ? {
          countOff: {
            printed: count.expectedCents / 100,
            read: count.actualCents / 100,
            items: itemsKey(receipt.items),
          },
        }
      : {}),
  };
}

/** One item's fixed parts, for the people who are (still) on it. */
export function portionsOf(d: Draft, item: number): Record<number, Portion> {
  const on = new Set(d.allocations[item] ?? []);
  return Object.fromEntries(
    Object.entries(d.portions?.[item] ?? {}).filter(([p, v]) => on.has(Number(p)) && validPortion(v)),
  );
}

/** Set who had an item. Parts are kept for people still on it, unless new ones are given. */
export function setItemPeople(
  d: Draft,
  item: number,
  who: number[],
  parts: Record<number, Portion> = portionsOf(d, item),
): Draft {
  const allocations = d.receipt.items.map((_, i) => (i === item ? [] : [...(d.allocations[i] ?? [])]));
  allocations[item] = [...new Set(who)].sort((a, b) => a - b);
  const portions = d.receipt.items.map((_, i) => (i === item ? null : (d.portions?.[i] ?? null)));
  const kept = Object.entries(parts).filter(([p]) => who.includes(Number(p)));
  portions[item] = kept.length ? Object.fromEntries(kept) : null;
  return { ...d, allocations, portions };
}

export const isEqual = (d: Pick<Draft, 'mode' | 'evenOut'>) => d.mode === 'even' || !!d.evenOut?.length;

/** Who had what from before, unless items were added or taken away since. */
const restored = (d: Draft) =>
  d.evenOut?.length && d.before?.allocations.length === d.receipt.items.length ? d.before : {};

/** Split equally, leaving these people out (nobody, usually). */
export function splitEqually(d: Draft, out: readonly number[] = []): Draft {
  const left = out.filter((i) => i < d.people.length);
  const sharing = d.people.map((_, i) => i).filter((i) => !left.includes(i));
  // Between everyone, who had what stays underneath, untouched.
  if (left.length === 0 || sharing.length === 0)
    return { ...d, ...restored(d), before: null, mode: 'even', evenOut: undefined };
  return {
    ...d,
    before: d.evenOut?.length ? d.before : { allocations: d.allocations, portions: d.portions },
    mode: 'items',
    evenOut: [...left],
    allocations: d.receipt.items.map(() => [...sharing]),
    portions: d.receipt.items.map(() => null),
  };
}

/** Back to who had what, as it was. */
export function splitByItem(d: Draft): Draft {
  return { ...d, ...restored(d), before: null, mode: 'items', evenOut: undefined };
}

/** Request body for POST/PUT /v1/bills. */
export function toBillInput(d: Draft) {
  const r = d.receipt;
  return {
    merchant: r.merchant,
    date: r.date,
    time: r.time ?? null,
    currency: r.currency,
    category: d.category,
    items: r.items,
    subtotalCents: r.subtotalCents,
    // Each charge says whether it counted, so the bill shows "included" or "not counted" later.
    adjustments: withCountedFlags(r),
    totalCents: r.totalCents,
    participants: d.people.map((p, i) => ({
      ...(p.participantId ? { id: p.participantId } : {}),
      name: p.name,
      colourIndex: p.colourIndex,
      isOwner: p.isOwner,
      isPayer: i === d.payerIndex,
      paid: p.paid || i === d.payerIndex,
    })),
    allocations:
      d.mode === 'items'
        ? d.allocations.map((who) => [...new Set(who)].filter((p) => p < d.people.length))
        : d.receipt.items.map(() => []),
    portions:
      d.mode === 'items'
        ? d.receipt.items.flatMap((_, item) =>
            Object.entries(portionsOf(d, item)).map(([p, v]) => ({ item, participant: Number(p), ...v })),
          )
        : [],
    splitMode: d.mode,
    treat: validTreat(d.treat, d.people.length),
    translation: r.translation ?? null,
    platform: 'pwa' as const,
    fx: activeFx(d) ? { currency: d.fx!.to, rate: d.fx!.rate, date: d.fx!.date, source: d.fx!.source } : null,
  };
}

/** The conversion in use, if any (a valid rate into a different currency). */
export function activeFx(d: Draft): Conversion | null {
  const fx = d.fx;
  return fx && fx.to !== d.receipt.currency && validRate(fx.rate) ? fx : null;
}

/**
 * Change the receipt's currency without changing the printed numbers
 * (¥1,200 read as SGD becomes S$1,200.00, not S$12.00).
 */
export function withCurrency(r: ParsedReceipt, currency: string): ParsedReceipt {
  const k = 10 ** (minorUnits(currency) - minorUnits(r.currency));
  const scale = (c: number) => Math.round(c * k);
  if (k === 1) return { ...r, currency };
  return {
    ...r,
    currency,
    items: r.items.map((it) => ({
      ...it,
      totalCents: scale(it.totalCents),
      unitPriceCents: it.unitPriceCents == null ? it.unitPriceCents : scale(it.unitPriceCents),
      ...(it.discountCents ? { discountCents: scale(it.discountCents) } : {}),
    })),
    adjustments: r.adjustments.map((a) => ({ ...a, amountCents: scale(a.amountCents) })),
    subtotalCents: r.subtotalCents == null ? null : scale(r.subtotalCents),
    totalCents: scale(r.totalCents),
    printedTotalCents: r.printedTotalCents == null ? r.printedTotalCents : scale(r.printedTotalCents),
  };
}

/** Load a saved bill back into the editor (owner only). */
export function fromBillDetail(b: BillDetail): Draft {
  const itemIdx = new Map(b.items.map((it, i) => [it.id, i]));
  const partIdx = new Map(b.participants.map((p, i) => [p.id, i]));
  const allocations: number[][] = b.items.map(() => []);
  const portions: (Record<number, Portion> | null)[] = b.items.map(() => null);
  for (const a of b.allocations) {
    const i = itemIdx.get(a.bill_item_id);
    const p = partIdx.get(a.participant_id);
    if (i == null || p == null) continue;
    allocations[i]!.push(p);
    if (a.portion_num != null && a.portion_den != null)
      portions[i] = { ...portions[i], [p]: { num: a.portion_num, den: a.portion_den } };
  }
  const payer = b.participants.findIndex((p) => p.id === b.bill.payer_participant_id);
  return {
    receipt: {
      merchant: b.bill.merchant,
      date: b.bill.receipt_date,
      time: b.bill.receipt_time ? b.bill.receipt_time.slice(0, 5) : null,
      currency: b.bill.currency,
      items: b.items.map((it) => ({
        name: it.name,
        qty: it.qty,
        totalCents: Number(it.total_cents),
        unitPriceCents: it.unit_price_cents == null ? null : Number(it.unit_price_cents),
        ...(Number(it.discount_cents) > 0 ? { discountCents: Number(it.discount_cents) } : {}),
        ...(it.printed_name ? { printed: it.printed_name } : {}),
      })),
      subtotalCents: b.bill.subtotal_cents == null ? null : Number(b.bill.subtotal_cents),
      adjustments: b.bill.adjustments.map((a) => ({
        kind: a.kind as ParsedReceipt['adjustments'][number]['kind'],
        label: a.label,
        ratePercent: a.ratePercent ?? null,
        amountCents: Number(a.amountCents),
        ...(a.counted === false ? { counted: false } : {}),
        ...(a.inPrices !== undefined ? { inPrices: a.inPrices } : {}),
        ...(a.afterCharges ? { afterCharges: true } : {}),
        ...(a.credit ? { credit: a.credit } : {}),
      })),
      totalCents: Number(b.bill.total_cents),
      translation: b.bill.translation ?? null,
      notCounted: notCountedFrom(savedAdjustments(b.bill.adjustments)),
      inclusive: inclusiveFrom(savedAdjustments(b.bill.adjustments)),
    },
    flagged: [],
    people: b.participants.map((p) => ({
      participantId: p.id,
      name: p.display_name,
      colourIndex: p.colour_index,
      isOwner: p.isMe && b.isOwner,
      paid: !!p.paid_at,
      linked: p.isLinked,
      avatarUrl: p.avatarUrl ?? null,
    })),
    allocations,
    portions,
    mode: b.bill.split_mode,
    treat: b.bill.treat ?? null,
    // Answered when it was saved: no credit means everyone's.
    whose: Object.fromEntries(
      b.bill.adjustments.filter((a) => a.kind === 'discount').map((a) => [a.label, 'everyone' as const]),
    ),
    payerIndex: Math.max(0, payer),
    category: b.bill.category,
    fx:
      b.bill.fx_currency && b.bill.fx_rate != null && b.bill.fx_source
        ? {
            to: b.bill.fx_currency,
            rate: Number(b.bill.fx_rate),
            date: b.bill.fx_date ?? null,
            source: b.bill.fx_source,
          }
        : null,
    fxChosen: true,
    savedId: b.bill.id,
    savedLocally: false,
    dirty: false,
  };
}

function load(): Draft | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

/** Scanned or typed in, and not saved yet: worth coming back to. A saved bill being edited is still saved. */
export function unfinished(d: Draft | null): d is Draft {
  return !!d && !d.editing && (!!d.scannedAt || hasText(d.receipt));
}

/** Anything typed (or read) into a bill yet. */
export function hasText(r: ParsedReceipt): boolean {
  return r.items.some((i) => i.name.trim() || i.totalCents !== 0) || !!r.merchant?.trim();
}

interface DraftState {
  draft: Draft | null;
  start(d: Draft): void;
  update(fn: (d: Draft) => Draft): void;
  clear(): void;
}

const Ctx = createContext<DraftState | null>(null);

export function DraftProvider({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState<Draft | null>(load);

  useEffect(() => {
    try {
      if (draft) sessionStorage.setItem(KEY, JSON.stringify(draft));
      else sessionStorage.removeItem(KEY);
    } catch {
      /* private mode: draft lives in memory only */
    }
  }, [draft]);

  // The receipt photo lives only as long as the bill it was scanned for.
  const start = useCallback((d: Draft) => {
    void keepReceiptPhotoFor(d.scannedAt);
    setDraft(d);
  }, []);
  const update = useCallback(
    (fn: (d: Draft) => Draft) => setDraft((d) => (d ? { ...fn(d), dirty: true } : d)),
    [],
  );
  const clear = useCallback(() => {
    void deleteReceiptPhoto();
    setDraft(null);
  }, []);
  useEffect(() => {
    window.addEventListener('zeno:signed-out', clear);
    return () => window.removeEventListener('zeno:signed-out', clear);
  }, [clear]);
  const value = useMemo(() => ({ draft, start, update, clear }), [draft, start, update, clear]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDraft(): DraftState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useDraft outside DraftProvider');
  return v;
}

export interface ComputedShare {
  index: number;
  person: Person;
  shareCents: number;
  /** Share in the settle currency when the bill is converted. */
  convertedCents: number | null;
  itemsCents: number;
  /** Their part of the charges everyone shares. */
  adjustmentsCents: number;
  /** A voucher of theirs, or a treat. Already in `shareCents`. */
  extras: ShareExtra[];
  lines: {
    itemIndex: number;
    name: string;
    cents: number;
    sharedBy: number;
    portion?: Portion;
    qty?: number;
  }[];
}

export interface Computed {
  shares: ComputedShare[];
  unassigned: number[];
  /** Converted total when the bill is settled in another currency. */
  fx: (Conversion & { totalCents: number }) | null;
}

/** Live shares for a draft, using the same maths as the server (conversion included). */
export function computeShares(d: Draft): Computed {
  const base = splitShares(d);
  const fx = activeFx(d);
  if (!fx) return { ...base, fx: null };
  const conv = convertShares(
    base.shares.map((s) => s.shareCents),
    d.receipt.totalCents,
    d.receipt.currency,
    fx.to,
    fx.rate,
  );
  return {
    ...base,
    shares: base.shares.map((s, i) => ({ ...s, convertedCents: conv.shares[i]! })),
    fx: { ...fx, totalCents: conv.totalCents },
  };
}

function splitShares(d: Draft): { shares: ComputedShare[]; unassigned: number[] } {
  const ids = d.people.map((_, i) => `p${i}`);
  const r = splitBill({
    items: d.receipt.items.map((it, i) => ({
      name: it.name,
      totalCents: it.totalCents,
      assignees: (d.allocations[i] ?? []).filter((p) => p < ids.length).map((p) => ids[p]!),
      portions: Object.fromEntries(Object.entries(portionsOf(d, i)).map(([p, v]) => [`p${p}`, v])),
    })),
    adjustments: withCountedFlags(d.receipt),
    totalCents: d.receipt.totalCents,
    even: d.mode === 'even',
    participants: ids,
    payerId: ids[d.payerIndex] ?? ids[0],
    treat: d.treat,
  });
  return {
    shares: r.shares.map((s, index) => ({
      index,
      person: d.people[index]!,
      shareCents: s.shareCents,
      convertedCents: null,
      itemsCents: s.itemsCents,
      adjustmentsCents: s.feesCents,
      extras: s.extras,
      lines: s.lines.map((l) => ({
        itemIndex: l.itemIndex,
        name: l.name ?? '',
        cents: l.cents,
        sharedBy: l.sharedBy,
        qty: d.receipt.items[l.itemIndex]?.qty ?? 1,
        ...(l.portion ? { portion: l.portion } : {}),
      })),
    })),
    unassigned: r.unassignedItemIndexes,
  };
}

export function recheck(d: Draft): ArithmeticResult {
  return checkArithmetic(d.receipt);
}

/** Set (or clear) whose discount it was. */
export function setCredit(d: Draft, index: number, credit: Credit | null): Draft {
  const a = d.receipt.adjustments[index];
  if (!a) return d;
  return {
    ...d,
    whose: { ...d.whose, [a.label]: 'everyone' },
    receipt: {
      ...d.receipt,
      adjustments: d.receipt.adjustments.map((x, i) => (i === index ? { ...x, credit } : x)),
    },
  };
}
