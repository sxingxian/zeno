import type { ArithmeticResult, ParsedReceipt } from '@zeno/core';
import { checkArithmetic, formatAmount, splitByItems, splitEvenly } from '@zeno/core';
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
  mode: 'items' | 'even';
  payerIndex: number;
  category: string | null;
  /** Server id once saved (signed-in) or local id (guest). */
  savedId?: string;
  savedLocally?: boolean;
  dirty: boolean;
}

const KEY = 'zeno-draft';

export function emptyReceipt(): ParsedReceipt {
  return {
    merchant: null,
    date: new Date().toISOString().slice(0, 10),
    time: null,
    currency: 'SGD',
    items: [{ name: '', qty: 1, totalCents: 0 }],
    subtotalCents: null,
    adjustments: [],
    totalCents: 0,
  };
}

export function newDraft(receipt: ParsedReceipt, check?: ArithmeticResult, ownerName = 'You'): Draft {
  const issues = (check?.issues ?? []).filter((i) => i.itemIndex != null);
  const flagged = issues.map((i) => i.itemIndex!);
  const flagNotes: Record<number, string> = {};
  for (const i of issues) {
    if (i.code === 'line_vs_unit')
      flagNotes[i.itemIndex!] =
        `Price unclear: ${formatAmount(i.actualCents, receipt.currency)} or ${formatAmount(i.expectedCents, receipt.currency)}?`;
  }
  return {
    receipt,
    flagged,
    flagNotes,
    scannedAt: new Date().toISOString(),
    people: [{ name: ownerName, colourIndex: 0, isOwner: true, paid: true }],
    allocations: receipt.items.map(() => []),
    mode: 'items',
    payerIndex: 0,
    category: null,
    dirty: true,
  };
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
    adjustments: r.adjustments,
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
    splitMode: d.mode,
    platform: 'pwa' as const,
  };
}

/** Load a saved bill back into the editor (owner only). */
export function fromBillDetail(b: BillDetail): Draft {
  const itemIdx = new Map(b.items.map((it, i) => [it.id, i]));
  const partIdx = new Map(b.participants.map((p, i) => [p.id, i]));
  const allocations: number[][] = b.items.map(() => []);
  for (const a of b.allocations) {
    const i = itemIdx.get(a.bill_item_id);
    const p = partIdx.get(a.participant_id);
    if (i != null && p != null) allocations[i]!.push(p);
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
      })),
      subtotalCents: b.bill.subtotal_cents == null ? null : Number(b.bill.subtotal_cents),
      adjustments: b.bill.adjustments.map((a) => ({
        kind: a.kind as ParsedReceipt['adjustments'][number]['kind'],
        label: a.label,
        ratePercent: a.ratePercent ?? null,
        amountCents: Number(a.amountCents),
      })),
      totalCents: Number(b.bill.total_cents),
    },
    flagged: [],
    people: b.participants.map((p) => ({
      participantId: p.id,
      name: p.display_name,
      colourIndex: p.colour_index,
      isOwner: p.isMe && b.isOwner,
      paid: !!p.paid_at,
      linked: p.isLinked,
    })),
    allocations,
    mode: b.bill.split_mode,
    payerIndex: Math.max(0, payer),
    category: b.bill.category,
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

  const start = useCallback((d: Draft) => setDraft(d), []);
  const update = useCallback(
    (fn: (d: Draft) => Draft) => setDraft((d) => (d ? { ...fn(d), dirty: true } : d)),
    [],
  );
  const clear = useCallback(() => setDraft(null), []);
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
  itemsCents: number;
  adjustmentsCents: number;
  lines: { name: string; cents: number; sharedBy: number }[];
}

/** Live shares for a draft, using the same maths as the server. */
export function computeShares(d: Draft): { shares: ComputedShare[]; unassigned: number[] } {
  const ids = d.people.map((_, i) => `p${i}`);
  const payerId = ids[d.payerIndex] ?? ids[0];
  if (d.mode === 'even') {
    const even = splitEvenly(d.receipt.totalCents, ids, payerId);
    return {
      shares: d.people.map((person, index) => ({
        index,
        person,
        shareCents: even.get(ids[index]!)!,
        itemsCents: 0,
        adjustmentsCents: 0,
        lines: [],
      })),
      unassigned: [],
    };
  }
  const r = splitByItems({
    items: d.receipt.items.map((it, i) => ({
      name: it.name,
      totalCents: it.totalCents,
      assignees: (d.allocations[i] ?? []).filter((p) => p < ids.length).map((p) => ids[p]!),
    })),
    totalCents: d.receipt.totalCents,
    participants: ids,
    payerId,
  });
  return {
    shares: r.shares.map((s, index) => ({
      index,
      person: d.people[index]!,
      shareCents: s.shareCents,
      itemsCents: s.itemsCents,
      adjustmentsCents: s.adjustmentsCents,
      lines: s.lines.map((l) => ({ name: l.name ?? '', cents: l.cents, sharedBy: l.sharedBy })),
    })),
    unassigned: r.unassignedItemIndexes,
  };
}

export function recheck(d: Draft): ArithmeticResult {
  return checkArithmetic(d.receipt);
}
