import {
  convertShares,
  formatAmount,
  formatMoney,
  sum,
  type Combined,
  type CombineBill,
  type CombinePerson,
  type PersonGroup,
} from '@zeno/core';
import { personColour, SHARE_IMAGE } from '@zeno/tokens';
import { api } from './clients';
import { computeShares } from './draft';
import { getLocalBill, saveLocalBill } from './guest-store';
import {
  circle,
  dashed,
  drawBackdrop,
  drawFooter,
  drawPaperSheet,
  ensureShareFonts,
  fit,
  MONO,
  SANS,
  SERIF,
  signOff,
} from './share-image';

/** A chosen bill, with what's needed to tick its shares off again. */
export interface ChosenBill extends CombineBill {
  local: boolean;
  people: (CombinePerson & { canMark: boolean; lineId: string })[];
}

interface ServerBill {
  id: string;
  merchant: string | null;
  date: string;
  currency: string;
  totalCents: number;
  people: {
    id: string;
    account: string | null;
    name: string;
    colourIndex: number;
    isMe: boolean;
    isPayer: boolean;
    cents: number;
    paid: boolean;
    canMark: boolean;
  }[];
}

/** Load the chosen bills: saved ones from the account, guest ones from this phone. */
export async function loadChosen(ids: string[], localIds: string[], myName: string): Promise<ChosenBill[]> {
  const server = ids.length
    ? (await api.post<{ bills: ServerBill[] }>('/v1/bills/combine', { ids })).bills.map((b): ChosenBill => ({
        id: b.id,
        local: false,
        label: b.merchant ?? 'Receipt',
        date: b.date,
        currency: b.currency,
        totalCents: b.totalCents,
        people: b.people.map((p) => ({
          ...p,
          ref: p.id,
          lineId: p.id,
          name: p.isMe && myName ? myName : p.name,
        })),
      }))
    : [];
  const local: ChosenBill[] = [];
  for (const id of localIds) {
    const saved = await getLocalBill(id);
    if (!saved) continue;
    const d = saved.draft;
    const { shares, fx } = computeShares(d);
    local.push({
      id,
      local: true,
      label: d.receipt.merchant ?? 'Receipt',
      date: d.receipt.date ?? saved.createdAt.slice(0, 10),
      currency: fx?.to ?? d.receipt.currency,
      totalCents: fx?.totalCents ?? d.receipt.totalCents,
      people: shares.map((s) => ({
        ref: `${id}:${s.index}`,
        lineId: String(s.index),
        account: null,
        name: s.person.isOwner && myName ? myName : s.person.name,
        colourIndex: s.person.colourIndex,
        isMe: s.person.isOwner,
        isPayer: s.index === d.payerIndex,
        cents: fx ? (s.convertedCents ?? s.shareCents) : s.shareCents,
        paid: s.person.paid || s.index === d.payerIndex,
        canMark: true,
      })),
    });
  }
  return [...server, ...local].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
}

/** Every bill in one currency (Plus), each at the rate for its own day (`rates` is per bill). Each bill's shares still add up to its converted total. */
export function inOneCurrency(bills: ChosenBill[], to: string, rates: Record<string, number>): ChosenBill[] {
  return bills.map((b) => {
    if (b.currency === to) return b;
    const c = convertShares(
      b.people.map((p) => p.cents),
      sum(b.people.map((p) => p.cents)),
      b.currency,
      to,
      rates[b.id]!,
    );
    return {
      ...b,
      currency: to,
      totalCents: c.totalCents,
      people: b.people.map((p, i) => ({ ...p, cents: c.shares[i]! })),
    };
  });
}

/** Unpaid shares in these bills, split by whether this person may tick them off. */
export function unpaidLines(bills: ChosenBill[]) {
  const all = bills.flatMap((b) =>
    b.people.filter((p) => !p.paid && p.cents !== 0).map((person) => ({ bill: b, person })),
  );
  return { mine: all.filter((x) => x.person.canMark), others: all.filter((x) => !x.person.canMark) };
}

export async function markAllPaid(bills: ChosenBill[]): Promise<void> {
  const { mine } = unpaidLines(bills);
  const server = mine.filter((x) => !x.bill.local).map((x) => x.person.lineId);
  if (server.length) await api.post('/v1/bills/mark-paid', { participants: server });
  for (const b of bills.filter((x) => x.local)) {
    const saved = await getLocalBill(b.id);
    if (!saved) continue;
    await saveLocalBill({
      ...saved.draft,
      people: saved.draft.people.map((p) => ({ ...p, paid: true })),
    });
  }
}

/** "3 bills, 29 to 31 Dec" */
export function billsTitle(bills: readonly CombineBill[]): string {
  const n = `${bills.length} ${bills.length === 1 ? 'bill' : 'bills'}`;
  const days = bills
    .map((b) => b.date)
    .filter((d): d is string => !!d)
    .sort();
  if (days.length === 0) return n;
  const day = (iso: string, opts: Intl.DateTimeFormatOptions) =>
    new Date(`${iso}T00:00:00`).toLocaleDateString('en-SG', opts);
  const [a, z] = [days[0]!, days[days.length - 1]!];
  const full = { day: 'numeric', month: 'short' } as const;
  if (a === z) return `${n}, ${day(a, full)}`;
  return `${n}, ${day(a, a.slice(0, 7) === z.slice(0, 7) ? { day: 'numeric' } : full)} to ${day(z, full)}`;
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
/** "Two", "Three", then figures. */
export const countWord = (n: number) => WORDS[n] ?? String(n);
/** Why some amounts are smaller than people's shares. Null when nothing cancelled out. */
export function nettingNote(
  r: Combined,
  groups: PersonGroup[],
  bills: readonly CombineBill[],
): string | null {
  const offset = r.people.filter(
    (p) => p.lines.some((l) => l.kind === 'owed') && p.lines.some((l) => l.kind === 'owes'),
  );
  if (offset.length === 0 && r.payments.length >= r.separatePayments) return null;
  const fewer =
    r.payments.length > 0 && r.payments.length < r.separatePayments
      ? ` ${countWord(r.payments.length)} ${r.payments.length === 1 ? 'payment' : 'payments'} instead of ${countWord(r.separatePayments).toLowerCase()}.`
      : '';
  const debtors = offset.filter((p) => p.netCents > 0);
  const paidFor = [
    ...new Set((debtors[0]?.lines ?? []).filter((l) => l.kind === 'owed').map((l) => l.billId)),
  ];
  const who = groups.find((g) => g.id === debtors[0]?.group);
  const why =
    debtors.length === 1 &&
    paidFor.length === 1 &&
    who &&
    // Owed for paying the bill, not for what was left of a voucher.
    bills.find((b) => b.id === paidFor[0])?.people.some((p) => p.isPayer && who.refs.includes(p.ref))
      ? `${who.isMe ? 'You' : who.name} paid for ${bills.find((b) => b.id === paidFor[0])?.label ?? 'one bill'}, so that is taken off.`
      : 'What people owe each other is taken off.';
  return why + fewer;
}

/** Guests have no name, just "You": "You pay Priya", never "You pays" or "You (you)". */
const mid = (name: string) => (name === 'You' || name === 'Me' ? name.toLowerCase() : name);
export const personLabel = (g: PersonGroup) => (g.isMe && g.name !== 'You' ? `${g.name} (you)` : g.name);
/** In something friends will read, a guest is "me", not "you". */
export const forFriends = (groups: PersonGroup[]) =>
  groups.map((g) => (g.isMe && g.name === 'You' ? { ...g, name: 'Me' } : g));
const pays = (from: string, to: string) =>
  `${from === 'Me' ? 'I' : from} ${from === 'You' || from === 'Me' ? 'pay' : 'pays'} ${mid(to)}`;

/** The one person everyone pays, when there is one. */
export function onlyCreditor(r: Combined): string | null {
  const to = new Set(r.payments.map((p) => p.to));
  return to.size === 1 ? [...to][0]! : null;
}

export function resultTitle(r: Combined, groups: PersonGroup[]): string {
  const name = (id: string) => groups.find((g) => g.id === id)?.name ?? '';
  if (r.payments.length === 0) return 'All settled up';
  if (r.payments.length === 1) return pays(name(r.payments[0]!.from), name(r.payments[0]!.to));
  const one = onlyCreditor(r);
  return one ? `Everyone pays ${mid(name(one))}` : `${r.payments.length} payments settle it`;
}

export interface BreakdownRow {
  label: string;
  text: string;
  tone: 'plain' | 'good' | 'paid';
}
/** What a person's total is made of, one row per bill. */
export function breakdown(
  r: Combined,
  groupId: string,
  groups: PersonGroup[],
  bills: readonly CombineBill[],
): BreakdownRow[] {
  const person = r.people.find((p) => p.group === groupId);
  const main = onlyCreditor(r);
  const name = (id: string) => groups.find((g) => g.id === id)?.name ?? '';
  const label = (id: string) => bills.find((b) => b.id === id)?.label ?? 'Receipt';
  // What they owe, then what is taken off, then what's done.
  const order = { owes: 0, owed: 1, paid: 2 };
  return [...(person?.lines ?? [])]
    .sort((a, b) => order[a.kind] - order[b.kind])
    .map((l) =>
      l.kind === 'owed'
        ? {
            label: `Owed by ${mid(name(l.other))}, ${label(l.billId)}`,
            text: `−${formatAmount(l.cents, r.currency)}`,
            tone: 'good' as const,
          }
        : l.kind === 'paid'
          ? {
              label: `${label(l.billId)}, already paid`,
              text: formatAmount(l.cents, r.currency),
              tone: 'paid' as const,
            }
          : {
              label: l.other === main ? label(l.billId) : `${label(l.billId)}, owed to ${mid(name(l.other))}`,
              text: formatAmount(l.cents, r.currency),
              tone: 'plain' as const,
            },
    );
}

// ---------------------------------------------------------------- the picture

const W = 1080;
const PAD = 50;
const X = 96;
const PAPER_W = W - X * 2 + 20;
const TOP = 176;
const MAX_H = 14_000;

/**
 * One picture for all the bills, in the same receipt look as a single bill.
 * As tall as it needs to be, so nobody and nothing is left out.
 */
export async function renderCombinedImage(
  results: Combined[],
  everyone: PersonGroup[],
  bills: readonly CombineBill[],
): Promise<Blob> {
  const groups = forFriends(everyone);
  await ensureShareFonts();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas_unavailable');
  const left = X + PAD;
  const right = X + PAPER_W - PAD;
  const inner = right - left;

  // Phones can't draw a picture much taller than this. Totals always fit.
  let detail = true;
  const body = (draw: boolean): number => {
    let y = TOP + 66;
    const put = (t: string, x: number, at: number, align: CanvasTextAlign = 'left') => {
      if (!draw) return;
      ctx.textAlign = align;
      ctx.fillText(t, x, at);
    };
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = SHARE_IMAGE.ink;
    ctx.font = `400 58px ${SERIF}`;
    put(billsTitle(bills), X + PAPER_W / 2, y, 'center');
    y += 18;
    ctx.font = `400 22px ${SANS}`;
    ctx.fillStyle = SHARE_IMAGE.muted;
    for (const b of bills) {
      y += 32;
      put(
        fit(ctx, `${b.label} · ${formatMoney(b.totalCents, b.currency)}`, inner),
        X + PAPER_W / 2,
        y,
        'center',
      );
    }
    for (const r of results) {
      y += 24;
      if (draw) dashed(ctx, left, right, y);
      y += 14;
      if (results.length > 1) {
        y += 44;
        ctx.font = `400 36px ${SERIF}`;
        ctx.fillStyle = SHARE_IMAGE.ink;
        put(currencyName(r.currency), left, y);
        y += 8;
      }
      const main = onlyCreditor(r);
      const name = (id: string) => groups.find((g) => g.id === id)?.name ?? '';
      const payers = [...new Set(r.payments.map((p) => p.from))];
      if (payers.length === 0) {
        y += 46;
        ctx.font = `600 30px ${SANS}`;
        ctx.fillStyle = SHARE_IMAGE.ink;
        put('All settled up', X + PAPER_W / 2, y, 'center');
      }
      for (const id of payers) {
        const g = groups.find((x) => x.id === id)!;
        const c = personColour(g.colourIndex);
        y += 18;
        if (draw) {
          ctx.fillStyle = c.tint;
          ctx.beginPath();
          ctx.roundRect(left, y, inner, 64, 14);
          ctx.fill();
          circle(ctx, left + 38, y + 32, 21, c.light);
        }
        ctx.textBaseline = 'middle';
        ctx.fillStyle = SHARE_IMAGE.ink;
        ctx.font = `400 25px ${SERIF}`;
        put(g.name.slice(0, 1).toUpperCase(), left + 38, y + 33, 'center');
        const total = formatMoney(
          sum(r.payments.filter((p) => p.from === id).map((p) => p.cents)),
          r.currency,
        );
        ctx.font = `600 36px ${MONO}`;
        const tw = ctx.measureText(total).width;
        put(total, right - 18, y + 33, 'right');
        ctx.font = `600 32px ${SANS}`;
        put(fit(ctx, g.name, inner - tw - 120), left + 74, y + 33);
        ctx.textBaseline = 'alphabetic';
        y += 64;
        ctx.font = `400 21px ${MONO}`;
        const rows: [string, string][] = detail
          ? breakdown(r, id, groups, bills)
              .filter((b) => b.tone !== 'paid')
              .map((b) => [b.label, b.text])
          : [];
        // More than one person to pay: say how much goes to each.
        if (!main)
          for (const p of r.payments.filter((x) => x.from === id))
            rows.push([`Pay ${mid(name(p.to))}`, formatAmount(p.cents, r.currency)]);
        for (const [label, amount] of rows) {
          y += 34;
          ctx.fillStyle = label.startsWith('Pay ') ? SHARE_IMAGE.ink : SHARE_IMAGE.ink2;
          ctx.font = `${label.startsWith('Pay ') ? 600 : 400} 21px ${MONO}`;
          const aw = ctx.measureText(amount).width;
          put(fit(ctx, label, inner - 92 - aw - 34), left + 74, y);
          put(amount, right - 18, y, 'right');
        }
        y += 6;
      }
      if (main && payers.length > 0) {
        y += 24;
        if (draw) dashed(ctx, left, right, y);
        y += 46;
        ctx.fillStyle = SHARE_IMAGE.ink;
        ctx.font = `600 30px ${MONO}`;
        const total = formatMoney(sum(r.payments.map((p) => p.cents)), r.currency);
        const tw = ctx.measureText(total).width;
        put(fit(ctx, `Pay ${mid(name(main))}`, inner - tw - 40), left + 18, y);
        put(total, right - 18, y, 'right');
      }
    }
    return y + 44;
  };

  let bottom = body(false);
  if (bottom > MAX_H) {
    detail = false;
    bottom = body(false);
  }
  canvas.width = W;
  canvas.height = Math.max(760, Math.ceil(bottom + 116));
  drawBackdrop(ctx, W, canvas.height);
  drawPaperSheet(ctx, { x: X, y: TOP, w: PAPER_W, h: bottom - TOP });
  body(true);
  drawFooter(ctx, W, canvas.height - 44);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('encode_failed');
  return blob;
}

export function currencyName(code: string): string {
  try {
    return new Intl.DisplayNames(['en-SG'], { type: 'currency' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The message that goes with the picture, and stands on its own without it. */
export function combinedText(
  results: Combined[],
  groups: PersonGroup[],
  bills: readonly CombineBill[],
  opts: { payLine?: string; link?: boolean } = {},
): string {
  const friends = forFriends(groups);
  const name = (id: string) => friends.find((g) => g.id === id)?.name ?? '';
  const lines = results.flatMap((r) =>
    r.payments.map((p) => `${pays(name(p.from), name(p.to))} ${formatMoney(p.cents, r.currency)}`),
  );
  const pay = opts.payLine?.trim();
  return [
    `${billsTitle(bills)}: ${[...new Set(bills.map((b) => b.label))].join(', ')}`,
    ...(lines.length ? lines : ['All settled up.']),
    ...(pay ? ['', pay] : []),
    ...signOff(opts.link ?? true),
  ].join('\n');
}
