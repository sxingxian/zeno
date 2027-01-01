import { formatAmount, formatMoney, formatRate, portionLabel, type Portion } from '@zeno/core';
import { personColour, SHARE_IMAGE } from '@zeno/tokens';
import type { ComputedShare } from './draft';
import { extraLabel } from './extras';

/**
 * Share images drawn on the phone (nothing is uploaded), matching the chosen
 * mockups: S1 "Receipt" for chats (1080 × 1350) and S4 "Story" (1080 × 1920).
 * One fixed look whatever the app theme. Full names, itemised per person.
 */

export type ShareSize = 'chat' | 'story';

/** Groups bigger than this are shared as a PDF (lib/share-pdf), not a picture. */
export const PICTURE_MAX_PEOPLE = 8;
export const SHARE_SIZES: Record<ShareSize, { w: number; h: number }> = {
  chat: { w: 1080, h: 1350 },
  story: { w: 1080, h: 1920 },
};

export interface ShareImageInput {
  merchant: string | null;
  date: string | null;
  currency: string;
  totalCents: number;
  shares: ComputedShare[];
  payerName: string | null;
  even: boolean;
  /** Story heading, e.g. "Dinner at Midnight Poetry Cafe" (falls back to the merchant). */
  title?: string;
  /** What the fee line is called, e.g. "Discount, service & GST". */
  feesLabel?: string;
  /** Settled in another currency: totals are shown converted, item lines as printed. */
  fx?: { to: string; rate: number; totalCents: number } | null;
  /** What each charge is called, by its place on the receipt (to name a voucher). */
  discounts?: string[];
  /**
   * The bill's own lines, for the PDF's summary: the items, each charge that's
   * added, and any already in the prices (shown under the total).
   */
  bill?: {
    added: { label: string; cents: number }[];
    included: { label: string; cents: number }[];
    /** The receipt's items as printed (line totals after any promo), listed once for an even split. */
    items?: { name: string; qty: number; cents: number }[];
  };
}

/** A voucher of someone's or a treat: then each person's share needs explaining. */
const hasExtras = (input: ShareImageInput) => input.shares.some((s) => s.extras.length > 0);

/** An even split with the receipt's items to hand: the items are listed once, not per person. */
export function evenWithItems(input: ShareImageInput): boolean {
  return input.even && !hasExtras(input) && (input.bill?.items?.length ?? 0) > 0;
}

/** Item lines a person (or, for an even split, the bill) needs to show nothing hidden. */
function linesNeeded(input: ShareImageInput): number {
  if (evenWithItems(input)) return input.bill!.items!.length;
  return Math.max(1, ...input.shares.map((s) => shareRows(input, s).length));
}

/** Paid for by the others, so their prices are left out. */
export const isTreatedShare = (s: Pick<ComputedShare, 'extras' | 'shareCents'>) =>
  s.shareCents === 0 && s.extras.some((e) => e.kind === 'treated');

/** A person's share in the currency the group settles in. "Treated", or "+S$15.83" when they get money back. */
export function owed(input: Pick<ShareImageInput, 'fx' | 'currency'>, share: ComputedShare): string {
  if (isTreatedShare(share)) return 'Treated';
  const [cents, cur] =
    input.fx && share.convertedCents != null
      ? [share.convertedCents, input.fx.to]
      : [share.shareCents, input.currency];
  return `${cents < 0 ? '+' : ''}${formatMoney(Math.abs(cents), cur)}`;
}

/** What each person's share is made of, line by line (the receipt's currency). `cut` shortens item names. */
export function shareRows(input: ShareImageInput, share: ComputedShare, cut = Infinity): [string, string][] {
  if (isTreatedShare(share)) return [];
  const cur = input.currency;
  const extra = share.extras.reduce((n, e) => n + e.cents, 0);
  const own: [string, string][] = input.even
    ? [
        [
          extra ? 'Equal share' : `Equal share of ${formatAmount(input.totalCents, cur)}`,
          formatAmount(share.shareCents - extra, cur),
        ],
      ]
    : [
        ...share.lines.map((l) => [lineLabel(l, cut), formatAmount(l.cents, cur)] as [string, string]),
        ...(share.adjustmentsCents !== 0
          ? [
              [input.feesLabel ?? 'Discount, service & GST', formatAmount(share.adjustmentsCents, cur)] as [
                string,
                string,
              ],
            ]
          : []),
      ];
  return [
    ...own,
    ...share.extras.map(
      (e) =>
        [
          extraLabel(
            e,
            (i) => input.shares[i]?.person.name ?? '',
            (i) => input.discounts?.[i] ?? 'Voucher',
          ),
          formatAmount(e.cents, cur),
        ] as [string, string],
    ),
  ];
}

export const MONO = '"IBM Plex Mono", ui-monospace, Menlo, monospace';
export const SANS = '"Inter Tight", ui-sans-serif, system-ui, sans-serif';
export const SERIF = '"Instrument Serif", "Times New Roman", serif';
const ACCENT = '#A04A2A';
export const GOOD = { bg: '#E4EBE0', ink: '#3F5A43' };

export function firstName(name: string): string {
  return (name.trim().split(/\s+/)[0] ?? name).slice(0, 16);
}

/** How a person is named on the picture, the PDF and the message: their full name as entered. */
export function fullName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, 40) || name;
}

/** A person's name as the share shows it. */
export function nameIn(_input: Pick<ShareImageInput, 'shares'>, name: string): string {
  return fullName(name);
}

/** An item line with the part they had: "Craft beer, 2 of 3". Long names are cut, the part never is. */
export function lineLabel(l: { name: string; portion?: Portion; qty?: number }, max = Infinity): string {
  const part = l.portion && l.portion.num < l.portion.den ? `, ${portionLabel(l.portion, l.qty)}` : '';
  const name = l.name || 'Item';
  const room = max - part.length;
  return (name.length > room ? `${name.slice(0, room - 1)}…` : name) + part;
}

export function longDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  const wd = d.toLocaleDateString('en-SG', { weekday: 'short' });
  const rest = d.toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${wd} ${rest}`;
}

/** "Ben and Chen", "Ben, Chen and Dan" */
function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function settleLine(input: ShareImageInput, short = false): string {
  const payer = input.payerName ? nameIn(input, input.payerName) : null;
  const owing = input.shares
    .filter((s) => !s.person.paid && (!input.payerName || s.person.name !== input.payerName))
    .map((s) => nameIn(input, s.person.name));
  if (!payer) return owing.length ? `${listNames(owing)} to settle up.` : 'Everyone is settled up.';
  const paid = short ? `${payer} paid.` : `${payer} paid the bill.`;
  if (owing.length === 0) return `${paid} Everyone is settled up.`;
  return `${paid} ${listNames(owing)}, settle up with ${payer}.`;
}

export function setSpacing(ctx: CanvasRenderingContext2D, px: number) {
  if ('letterSpacing' in ctx)
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${px}px`;
}

export function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function dashed(ctx: CanvasRenderingContext2D, x1: number, x2: number, y: number) {
  ctx.save();
  ctx.strokeStyle = SHARE_IMAGE.dash;
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.restore();
}

/** Fit text into a width by trimming with an ellipsis. */
export function fit(ctx: CanvasRenderingContext2D, t: string, max: number): string {
  if (ctx.measureText(t).width <= max) return t;
  let s = t;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s}…`;
}

// ---------------------------------------------------------------- Zeno, drawn like the mockups
const P = {
  head: 'M100 40 C140 40 160 70 160 104 C160 142 134 166 100 166 C66 166 40 142 40 104 C40 70 60 40 100 40 Z',
  face: 'M100 82 C88 68 62 72 64 98 C66 126 82 150 100 152 C118 150 134 126 136 98 C138 72 112 68 100 82 Z',
  towel: 'M70 30 h60 v18 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 z',
  closed: 'M78 104 Q87 111 96 104 M104 104 Q113 111 122 104',
};

export function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Draw the monkey in its own 200-unit coordinate space.
 * `open`: peeking with open eyes (over the receipt); otherwise calm closed eyes (footer).
 */
export function drawZeno(
  ctx: CanvasRenderingContext2D,
  box: { x: number; y: number; w: number; h: number },
  view: { x: number; y: number; w: number; h: number },
  open: boolean,
) {
  ctx.save();
  ctx.translate(box.x, box.y);
  ctx.scale(box.w / view.w, box.h / view.h);
  ctx.translate(-view.x, -view.y);
  circle(ctx, 44, 104, 17, '#C7BCAD');
  circle(ctx, 156, 104, 17, '#C7BCAD');
  if (open) {
    circle(ctx, 44, 104, 9, '#EDB3AC');
    circle(ctx, 156, 104, 9, '#EDB3AC');
  }
  ctx.fillStyle = '#DCD3C6';
  ctx.fill(new Path2D(P.head));
  ctx.fillStyle = '#F0C1B9';
  ctx.fill(new Path2D(P.face));
  if (open) {
    circle(ctx, 86, 106, 6.5, '#2A2A30');
    circle(ctx, 114, 106, 6.5, '#2A2A30');
    circle(ctx, 88.5, 103.5, 2, '#FFFFFF');
    circle(ctx, 116.5, 103.5, 2, '#FFFFFF');
  } else {
    ctx.strokeStyle = '#2A2A30';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.stroke(new Path2D(P.closed));
  }
  ctx.translate(100, 44);
  ctx.rotate((-8 * Math.PI) / 180);
  ctx.translate(-100, -44);
  const towel = new Path2D(P.towel);
  ctx.fillStyle = open ? '#FBF9F5' : '#FFFDF8';
  ctx.fill(towel);
  ctx.strokeStyle = '#E2DCD0';
  ctx.lineWidth = open ? 1.5 : 2;
  ctx.stroke(towel);
  ctx.restore();
}

export async function ensureShareFonts(): Promise<void> {
  if (!('fonts' in document)) return;
  try {
    await Promise.all([
      document.fonts.load(`600 40px ${MONO}`),
      document.fonts.load(`400 40px ${MONO}`),
      document.fonts.load(`600 40px ${SANS}`),
      document.fonts.load(`400 40px ${SANS}`),
      document.fonts.load(`400 40px ${SERIF}`),
      document.fonts.load(`italic 400 40px ${SERIF}`),
    ]);
  } catch {
    /* fall back to system fonts */
  }
}

// ---------------------------------------------------------------- the receipt (paper)
interface Layout {
  /** Scale of everything inside the paper (1 = mockup size). */
  s: number;
  /** Max item lines shown per person before "+ n more". */
  maxLines: number;
}

/**
 * Lays out (and when `draw` is set, paints) the paper's contents starting at
 * the paper's top-left. Returns the paper height. Sizes follow S1 at s = 1.
 */
function paper(
  ctx: CanvasRenderingContext2D,
  input: ShareImageInput,
  x: number,
  top: number,
  width: number,
  L: Layout,
  draw: boolean,
  story: boolean,
): number {
  const s = L.s;
  const cur = input.currency;
  const padX = 50 * s;
  const left = x + padX;
  const right = x + width - padX;
  const inner = right - left;
  let y = top + 44 * s;

  const put = (t: string, tx: number, ty: number, align: CanvasTextAlign = 'left') => {
    if (!draw) return;
    ctx.textAlign = align;
    ctx.fillText(t, tx, ty);
  };
  ctx.textBaseline = 'alphabetic';

  // Header (chat only: the story has its own big heading above the paper)
  if (!story) {
    ctx.font = `600 ${30 * s}px ${MONO}`;
    setSpacing(ctx, 4.2 * s);
    ctx.fillStyle = SHARE_IMAGE.ink;
    y += 30 * s;
    put(fit(ctx, (input.merchant ?? 'Receipt').toUpperCase(), inner), x + width / 2, y, 'center');
    setSpacing(ctx, 0);
    const sub = [
      longDate(input.date),
      `${input.shares.length} ${input.shares.length === 1 ? 'person' : 'people'}`,
      input.even ? 'split evenly' : 'split by item',
    ]
      .filter(Boolean)
      .join(' · ');
    ctx.font = `400 ${22 * s}px ${SANS}`;
    ctx.fillStyle = SHARE_IMAGE.muted;
    y += 6 * s + 26 * s;
    put(fit(ctx, sub, inner), x + width / 2, y, 'center');
    if (input.fx) {
      y += 30 * s;
      put(
        fit(
          ctx,
          `Prices in ${cur} · split in ${input.fx.to} at ${formatRate(cur, input.fx.to, input.fx.rate)}`,
          inner,
        ),
        x + width / 2,
        y,
        'center',
      );
    }
    y += 18 * s;
    if (draw) dashed(ctx, left, right, y);
    y += 18 * s;
  }

  // People
  const lineH = (story ? 23 : 21) * s * 1.35 + 6 * s;
  if (evenWithItems(input)) {
    y = evenBody(ctx, input, { left, right, y, lineH, L, draw, story, put });
  } else
    input.shares.forEach((share, pi) => {
      if (pi > 0 || story) y += (story ? 22 : 18) * s;
      const c = personColour(share.person.colourIndex);
      const isPayer = !!input.payerName && share.person.name === input.payerName;
      const bandH = (story ? 68 : 62) * s;
      const bandX = left;
      if (draw) {
        ctx.fillStyle = c.tint;
        roundRect(ctx, bandX, y, inner, bandH, 14 * s);
        ctx.fill();
      }
      const mid = y + bandH / 2;
      const dotR = (story ? 22 : 20) * s;
      const dotX = bandX + 18 * s + dotR;
      if (draw) {
        circle(ctx, dotX, mid, dotR, c.light);
        ctx.fillStyle = SHARE_IMAGE.ink;
        ctx.font = `400 ${(story ? 26 : 24) * s}px ${SERIF}`;
        ctx.textBaseline = 'middle';
        put(firstName(share.person.name).slice(0, 1).toUpperCase(), dotX, mid + 1 * s, 'center');
      }
      // Total on the right
      ctx.textBaseline = 'middle';
      ctx.font = `600 ${(story ? 40 : 36) * s}px ${MONO}`;
      ctx.fillStyle = SHARE_IMAGE.ink;
      const total = owed(input, share);
      const totalW = ctx.measureText(total).width;
      put(total, bandX + inner - 18 * s, mid, 'right');
      // Name and pill
      const nameX = dotX + dotR + 14 * s;
      ctx.font = `600 ${(story ? 36 : 32) * s}px ${SANS}`;
      const pill = isPayer ? 'PAID THE BILL' : share.person.paid ? 'SETTLED' : null;
      ctx.font = `600 ${18 * s}px ${SANS}`;
      const pillW = pill ? ctx.measureText(pill).width + 24 * s : 0;
      ctx.font = `600 ${(story ? 36 : 32) * s}px ${SANS}`;
      const nameMax = bandX + inner - 18 * s - totalW - 24 * s - (pill ? pillW + 14 * s : 0) - nameX;
      const name = fit(ctx, nameIn(input, share.person.name), Math.max(60 * s, nameMax));
      put(name, nameX, mid);
      if (pill && draw) {
        const nameW = ctx.measureText(name).width;
        const px = nameX + nameW + 14 * s;
        const ph = 30 * s;
        ctx.fillStyle = pill === 'SETTLED' ? GOOD.bg : SHARE_IMAGE.ink;
        roundRect(ctx, px, mid - ph / 2, pillW, ph, ph / 2);
        ctx.fill();
        ctx.font = `600 ${18 * s}px ${SANS}`;
        ctx.fillStyle = pill === 'SETTLED' ? GOOD.ink : SHARE_IMAGE.paper;
        put(pill, px + pillW / 2, mid + 1 * s, 'center');
      }
      ctx.textBaseline = 'alphabetic';
      y += bandH + 2 * s;

      // Item lines
      const rows = shareRows(input, share, 26);
      const shown = rows.length > L.maxLines ? rows.slice(0, L.maxLines - 1) : rows;
      if (rows.length > L.maxLines) {
        const rest = rows.slice(L.maxLines - 1);
        // Whatever isn't listed, so the lines still add up to the share.
        const listed =
          share.lines.slice(0, L.maxLines - 1).reduce((a, l) => a + l.cents, 0) +
          [
            ...(share.adjustmentsCents !== 0 ? [share.adjustmentsCents] : []),
            ...share.extras.map((e) => e.cents),
          ]
            .slice(0, Math.max(0, L.maxLines - 1 - share.lines.length))
            .reduce((a, c) => a + c, 0);
        const restCents = share.shareCents - listed;
        shown.push([`+ ${rest.length} more`, formatAmount(restCents, cur)]);
      }
      ctx.font = `400 ${(story ? 23 : 21) * s}px ${MONO}`;
      ctx.fillStyle = SHARE_IMAGE.ink2;
      const rowL = bandX + (story ? 74 : 70) * s;
      const rowR = bandX + inner - 18 * s;
      for (const [label, amt] of shown) {
        y += lineH;
        const amtW = ctx.measureText(amt).width;
        put(fit(ctx, label, rowR - rowL - amtW - 16 * s), rowL, y - 9 * s);
        put(amt, rowR, y - 9 * s, 'right');
      }
    });

  // Total
  y += 18 * s;
  if (draw) dashed(ctx, left, right, y);
  y += 18 * s + 40 * s;
  ctx.fillStyle = SHARE_IMAGE.ink;
  ctx.font = `600 ${(story ? 28 : 26) * s}px ${MONO}`;
  setSpacing(ctx, 2.6 * s);
  put('TOTAL', left + 18 * s, y);
  setSpacing(ctx, 0);
  ctx.font = `600 ${(story ? 44 : 40) * s}px ${MONO}`;
  const grand = input.fx ? formatMoney(input.fx.totalCents, input.fx.to) : formatMoney(input.totalCents, cur);
  const grandW = ctx.measureText(grand).width;
  put(grand, right - 18 * s, y, 'right');
  if (input.even && !hasExtras(input) && input.shares.length > 1) {
    ctx.font = `400 ${(story ? 24 : 22) * s}px ${MONO}`;
    ctx.fillStyle = SHARE_IMAGE.muted;
    put(`÷ ${input.shares.length}`, right - 18 * s - grandW - 16 * s, y, 'right');
  }
  if (input.fx) {
    y += 30 * s;
    ctx.font = `400 ${(story ? 22 : 20) * s}px ${MONO}`;
    ctx.fillStyle = SHARE_IMAGE.muted;
    put(`${formatMoney(input.totalCents, cur)} on the receipt`, right - 18 * s, y, 'right');
  }
  // Charges already in the prices (an even split shows the bill, so it says so too).
  if (evenWithItems(input)) {
    ctx.font = `400 ${(story ? 22 : 20) * s}px ${MONO}`;
    ctx.fillStyle = SHARE_IMAGE.muted;
    for (const a of input.bill!.included) {
      y += 30 * s;
      put(
        fit(ctx, `${a.label} ${formatAmount(a.cents, cur)}`, right - left - 36 * s),
        right - 18 * s,
        y,
        'right',
      );
    }
  }

  y += (story ? 22 : 18) * s;
  return y - top;
}

/**
 * An even split: everyone's share in two columns of small bands, then the
 * receipt's items listed once and the charges. Returns the y it ends at.
 */
function evenBody(
  ctx: CanvasRenderingContext2D,
  input: ShareImageInput,
  o: {
    left: number;
    right: number;
    y: number;
    lineH: number;
    L: Layout;
    draw: boolean;
    story: boolean;
    put: (t: string, x: number, y: number, align?: CanvasTextAlign) => void;
  },
): number {
  const { left, right, lineH, L, draw, story, put } = o;
  const s = L.s;
  const cur = input.currency;
  const inner = right - left;
  const bill = input.bill!;
  const items = bill.items!;
  let y = o.y + (story ? 22 : 0) * s;

  // Everyone's share: two columns, or one when a full name wouldn't fit beside its amount.
  const gapX = 14 * s;
  const gapY = 12 * s;
  const fitsHalf = input.shares.every((share) => {
    const isPayer = !!input.payerName && share.person.name === input.payerName;
    const pill = isPayer ? 'PAID' : share.person.paid ? 'SETTLED' : null;
    ctx.font = `600 ${26 * s}px ${MONO}`;
    const amountW = ctx.measureText(owed(input, share)).width;
    ctx.font = `600 ${14 * s}px ${SANS}`;
    const pillW = pill ? ctx.measureText(pill).width + 28 * s : 0;
    ctx.font = `600 ${26 * s}px ${SANS}`;
    const nameW = ctx.measureText(nameIn(input, share.person.name)).width;
    return 12 * s + 32 * s + 10 * s + nameW + pillW + 14 * s + amountW + 14 * s <= (inner - gapX) / 2;
  });
  const cols = fitsHalf ? 2 : 1;
  const colW = cols === 2 ? (inner - gapX) / 2 : inner;
  const bandH = (story ? 58 : 54) * s;
  input.shares.forEach((share, i) => {
    const bx = left + (i % cols) * (colW + gapX);
    const by = y + Math.floor(i / cols) * (bandH + gapY);
    if (!draw) return;
    const c = personColour(share.person.colourIndex);
    const isPayer = !!input.payerName && share.person.name === input.payerName;
    ctx.fillStyle = c.tint;
    roundRect(ctx, bx, by, colW, bandH, 12 * s);
    ctx.fill();
    const mid = by + bandH / 2;
    const r = 16 * s;
    const dotX = bx + 12 * s + r;
    circle(ctx, dotX, mid, r, c.light);
    ctx.textBaseline = 'middle';
    ctx.fillStyle = SHARE_IMAGE.ink;
    ctx.font = `400 ${20 * s}px ${SERIF}`;
    put(firstName(share.person.name).slice(0, 1).toUpperCase(), dotX, mid + 1 * s, 'center');
    ctx.font = `600 ${26 * s}px ${MONO}`;
    const amount = owed(input, share);
    const amountW = ctx.measureText(amount).width;
    put(amount, bx + colW - 14 * s, mid, 'right');
    const pill = isPayer ? 'PAID' : share.person.paid ? 'SETTLED' : null;
    ctx.font = `600 ${14 * s}px ${SANS}`;
    const pillW = pill ? ctx.measureText(pill).width + 18 * s : 0;
    const nameX = dotX + r + 10 * s;
    ctx.font = `600 ${26 * s}px ${SANS}`;
    const nameMax = bx + colW - 14 * s - amountW - 14 * s - (pill ? pillW + 10 * s : 0) - nameX;
    const name = fit(ctx, nameIn(input, share.person.name), Math.max(40 * s, nameMax));
    put(name, nameX, mid);
    if (pill) {
      const px = nameX + ctx.measureText(name).width + 10 * s;
      const ph = 24 * s;
      ctx.fillStyle = pill === 'SETTLED' ? GOOD.bg : SHARE_IMAGE.ink;
      roundRect(ctx, px, mid - ph / 2, pillW, ph, ph / 2);
      ctx.fill();
      ctx.font = `600 ${14 * s}px ${SANS}`;
      ctx.fillStyle = pill === 'SETTLED' ? GOOD.ink : SHARE_IMAGE.paper;
      put(pill, px + pillW / 2, mid + 1 * s, 'center');
    }
    ctx.textBaseline = 'alphabetic';
  });
  const rows = Math.ceil(input.shares.length / cols);
  y += rows * bandH + (rows - 1) * gapY;
  y += 36 * s;
  ctx.font = `400 ${(story ? 22 : 20) * s}px ${SANS}`;
  ctx.fillStyle = SHARE_IMAGE.muted;
  put('Everyone pays an equal share of the bill.', left + inner / 2, y, 'center');

  // What we had
  y += 22 * s;
  if (draw) dashed(ctx, left, right, y);
  y += 40 * s;
  ctx.font = `500 ${17 * s}px ${MONO}`;
  setSpacing(ctx, 3 * s);
  ctx.fillStyle = SHARE_IMAGE.muted;
  put('WHAT WE HAD', left + 18 * s, y);
  setSpacing(ctx, 0);
  y += 4 * s;
  const shown: [string, string][] = items.map((it) => [
    `${it.qty}  ${it.name || 'Item'}`,
    formatAmount(it.cents, cur),
  ]);
  if (shown.length > L.maxLines) {
    const rest = items.slice(L.maxLines - 1);
    shown.splice(L.maxLines - 1, shown.length, [
      `+ ${rest.length} more items`,
      formatAmount(
        rest.reduce((a, it) => a + it.cents, 0),
        cur,
      ),
    ]);
  }
  ctx.font = `400 ${(story ? 23 : 21) * s}px ${MONO}`;
  ctx.fillStyle = SHARE_IMAGE.ink2;
  const rowL = left + 18 * s;
  const rowR = right - 18 * s;
  for (const [label, amt] of shown) {
    y += lineH;
    const amtW = ctx.measureText(amt).width;
    put(fit(ctx, label, rowR - rowL - amtW - 16 * s), rowL, y - 9 * s);
    put(amt, rowR, y - 9 * s, 'right');
  }

  // The charges on top of the items (not when the items are the whole bill)
  if (bill.added.length > 1) {
    y += 14 * s;
    ctx.font = `400 ${(story ? 21 : 19) * s}px ${MONO}`;
    ctx.fillStyle = SHARE_IMAGE.muted;
    bill.added.forEach((a, i) => {
      y += 30 * s;
      const amt = formatAmount(a.cents, cur);
      const label = i === 0 ? 'SUBTOTAL' : a.label;
      put(fit(ctx, label, rowR - rowL - ctx.measureText(amt).width - 16 * s), rowL, y);
      put(amt, rowR, y, 'right');
    });
  }
  return y;
}

function zigzag(ctx: CanvasRenderingContext2D, x: number, y: number, w: number) {
  ctx.fillStyle = SHARE_IMAGE.paper;
  ctx.beginPath();
  ctx.moveTo(x, y - 1);
  for (let px = x; px < x + w; px += 15) {
    ctx.lineTo(Math.min(px + 7.5, x + w), y + 14);
    ctx.lineTo(Math.min(px + 15, x + w), y);
  }
  ctx.lineTo(x + w, y - 1);
  ctx.closePath();
  ctx.fill();
}

/** Draws (or with `draw` unset, only measures) the story's big heading; returns where the paper's area starts. */
function storyHeading(ctx: CanvasRenderingContext2D, input: ShareImageInput, draw: boolean): number {
  const text = (t: string, x: number, y: number) => {
    if (draw) ctx.fillText(t, x, y);
  };
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = SHARE_IMAGE.muted;
  ctx.font = `400 26px ${MONO}`;
  setSpacing(ctx, 4.2);
  const meta = [
    longDate(input.date),
    `${input.shares.length} ${input.shares.length === 1 ? 'PERSON' : 'PEOPLE'}`,
  ]
    .filter(Boolean)
    .join(' · ')
    .toUpperCase();
  text(meta, 120, 226);
  setSpacing(ctx, 0);
  const title = input.title ?? input.merchant ?? 'The bill';
  const m = input.merchant && title.endsWith(input.merchant) ? input.merchant : null;
  const lead = m ? title.slice(0, title.length - m.length).trim() : '';
  let size = 120;
  ctx.font = `italic 400 ${size}px ${SERIF}`;
  while (size > 64 && ctx.measureText(m ?? title).width > 840) {
    size -= 4;
    ctx.font = `italic 400 ${size}px ${SERIF}`;
  }
  let ty = 240 + size * 0.95;
  if (lead) {
    ctx.font = `400 ${size}px ${SERIF}`;
    ctx.fillStyle = SHARE_IMAGE.ink;
    text(lead, 120, ty);
    ty += size * 0.95;
  }
  ctx.font = `${m ? 'italic ' : ''}400 ${size}px ${SERIF}`;
  ctx.fillStyle = m ? ACCENT : SHARE_IMAGE.ink;
  text(fit(ctx, m ?? title, 840), 120, ty);
  return Math.max(640, ty + 150);
}

/** Smallest size (of the mockup's) at which a picture with every line still counts as readable. */
const MIN_FULL_SCALE = 0.7;

function frameFor(story: boolean, containerTop: number, h: number) {
  const paperTop = containerTop + 34;
  return {
    containerX: story ? 130 : 150,
    paperW: story ? 820 : 780,
    paperTop,
    available: h - paperTop - (story ? 210 : 110),
  };
}

/**
 * The largest layout that fits. Every line shown if it fits at 70% size or more
 * (`complete`); otherwise lines are capped with "+ n more".
 */
function chooseLayout(
  ctx: CanvasRenderingContext2D,
  input: ShareImageInput,
  story: boolean,
  containerX: number,
  paperW: number,
  paperTop: number,
  available: number,
): { L: Layout; complete: boolean } {
  const height = (l: Layout) => paper(ctx, input, containerX, paperTop, paperW, l, false, story);
  const need = linesNeeded(input);
  // Every line shown, but never so small it can't be read on a phone.
  for (let s = 1; s >= MIN_FULL_SCALE; s -= 0.04) {
    if (height({ s, maxLines: need }) <= available) return { L: { s, maxLines: need }, complete: true };
  }
  let L: Layout = { s: 1, maxLines: need };
  const caps = evenWithItems(input) ? [16, 12, 10, 8, 6, 4] : [8, 6, 5, 4, 3, 2];
  for (const maxLines of caps.filter((n) => n < need)) {
    let s = 1;
    while (s > 0.6 && height({ s, maxLines }) > available) s -= 0.04;
    L = { s, maxLines };
    if (height(L) <= available) break;
  }
  return { L, complete: false };
}

/**
 * Whether the picture can show every item without "+ n more". When it can't,
 * the bill is shared as a PDF instead (lib/share-pdf).
 */
export async function pictureFits(input: ShareImageInput, sizeName: ShareSize): Promise<boolean> {
  await ensureShareFonts();
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return true;
  const story = sizeName === 'story';
  const containerTop = story ? storyHeading(ctx, input, false) : 132;
  const f = frameFor(story, containerTop, SHARE_SIZES[sizeName].h);
  return chooseLayout(ctx, input, story, f.containerX, f.paperW, f.paperTop, f.available).complete;
}

// ---------------------------------------------------------------- whole image
/** Ruled paper with the pink margin line, behind every shared picture. */
export function drawBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = SHARE_IMAGE.background;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = SHARE_IMAGE.rule;
  for (let ly = 39; ly < h; ly += 40) ctx.fillRect(0, ly, w, 1);
  ctx.fillStyle = SHARE_IMAGE.margin;
  ctx.fillRect(72, 0, 2, h);
}

/** Zeno peeking over the paper (behind it), then the paper, then the paws on top. */
export function drawPaperSheet(
  ctx: CanvasRenderingContext2D,
  box: { x: number; y: number; w: number; h: number },
  k = 1,
) {
  const cx = box.x + box.w / 2;
  drawZeno(
    ctx,
    { x: cx - 105 * k, y: box.y - 152 * k, w: 210 * k, h: 170 * k },
    { x: 26, y: 26, w: 148, h: 120 },
    true,
  );
  ctx.save();
  ctx.shadowColor = 'rgba(60,45,20,0.16)';
  ctx.shadowBlur = 70;
  ctx.shadowOffsetY = 30;
  ctx.fillStyle = SHARE_IMAGE.paper;
  ctx.fillRect(box.x, box.y, box.w, box.h);
  ctx.restore();
  zigzag(ctx, box.x, box.y + box.h, box.w);
  ctx.fillStyle = '#F0C1B9';
  for (const dx of [-90, 44]) {
    ctx.beginPath();
    ctx.ellipse(cx + (dx + 23) * k, box.y + 1 * k, 23 * k, 13 * k, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Calm Zeno and the web address, centred on `fy`. */
export function drawFooter(ctx: CanvasRenderingContext2D, w: number, fy: number, story = false) {
  const msg1 = 'Split fairly with ';
  const msg2 = ' · zeno.midnightpoetry.studio';
  const fs = story ? 24 : 20;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `400 ${fs}px ${SANS}`;
  const w1 = ctx.measureText(msg1).width;
  const w3 = ctx.measureText(msg2).width;
  ctx.font = `400 ${fs * 1.3}px ${SERIF}`;
  const w2 = ctx.measureText('zeno').width;
  const icon = story ? 36 : 30;
  const gap = story ? 14 : 12;
  let fx = (w - (icon + gap + w1 + w2 + w3)) / 2;
  drawZeno(
    ctx,
    { x: fx, y: fy - icon / 2, w: icon, h: icon * (148 / 140) },
    { x: 30, y: 22, w: 140, h: 148 },
    false,
  );
  fx += icon + gap;
  ctx.fillStyle = SHARE_IMAGE.muted;
  ctx.font = `400 ${fs}px ${SANS}`;
  ctx.fillText(msg1, fx, fy);
  fx += w1;
  ctx.fillStyle = SHARE_IMAGE.ink;
  ctx.font = `400 ${fs * 1.3}px ${SERIF}`;
  ctx.fillText('zeno', fx, fy);
  fx += w2;
  ctx.fillStyle = SHARE_IMAGE.muted;
  ctx.font = `400 ${fs}px ${SANS}`;
  ctx.fillText(msg2, fx, fy);
}

export async function renderShareImage(input: ShareImageInput, sizeName: ShareSize): Promise<Blob> {
  await ensureShareFonts();
  const story = sizeName === 'story';
  const { w, h } = SHARE_SIZES[sizeName];
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas_unavailable');

  drawBackdrop(ctx, w, h);

  const containerTop = story ? storyHeading(ctx, input, true) : 132;
  const { containerX, paperW, paperTop, available } = frameFor(story, containerTop, h);
  const { L } = chooseLayout(ctx, input, story, containerX, paperW, paperTop, available);
  const height = (l: Layout) => paper(ctx, input, containerX, paperTop, paperW, l, false, story);
  const paperH = Math.min(available, height(L));

  drawPaperSheet(ctx, { x: containerX, y: paperTop, w: paperW, h: paperH }, L.s);

  ctx.save();
  ctx.beginPath();
  ctx.rect(containerX, paperTop, paperW, paperH);
  ctx.clip();
  paper(ctx, input, containerX, paperTop, paperW, L, true, story);
  ctx.restore();

  drawFooter(ctx, w, h - (story ? 138 : 44), story);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('encode_failed');
  return blob;
}

const SITE = 'https://zeno.midnightpoetry.studio';

/** The Zeno sign-off at the end of every message: the name, then the link on its own line. */
export function signOff(link: boolean): string[] {
  return ['', 'Split fairly with zeno', ...(link ? [SITE] : [])];
}

function headline(input: ShareImageInput): string {
  return `${input.merchant ?? 'Our bill'}${input.date ? ` · ${longDate(input.date)}` : ''}`;
}

function grandTotal(input: ShareImageInput): string {
  return input.fx
    ? formatMoney(input.fx.totalCents, input.fx.to)
    : formatMoney(input.totalCents, input.currency);
}

/**
 * The short message that goes with the picture or PDF (the file has the
 * details): where and when, the total, who to settle with, then Zeno and the link.
 */
export function shareCaption(input: ShareImageInput, opts: { pdf?: boolean; link?: boolean } = {}): string {
  const n = input.shares.length;
  const how = input.even ? 'split evenly' : 'split by item';
  const payer = input.payerName ? nameIn(input, input.payerName) : null;
  const owing = input.shares.some(
    (s) => !s.person.paid && (!input.payerName || s.person.name !== input.payerName),
  );
  const settle = !payer
    ? settleLine(input)
    : owing
      ? `${payer} paid the bill. Settle up with ${payer}.`
      : `${payer} paid the bill. Everyone is settled up.`;
  return [
    headline(input),
    `Total ${grandTotal(input)}, ${how} between ${n}`,
    `Everyone’s items and share are in the ${opts.pdf ? 'PDF' : 'picture'}.`,
    settle,
    ...signOff(opts.link ?? true),
  ].join('\n');
}

/** The full message for a share with no file attached: everyone's amount, then Zeno and the link. */
export function shareText(input: ShareImageInput, opts: { link?: boolean } = {}): string {
  const cur = input.currency;
  const lines = [headline(input)];
  for (const s of input.shares) lines.push(`${nameIn(input, s.person.name)}: ${owed(input, s)}`);
  lines.push(
    input.fx
      ? `Total ${formatMoney(input.fx.totalCents, input.fx.to)} (${formatMoney(input.totalCents, cur)} at ${formatRate(cur, input.fx.to, input.fx.rate)})`
      : `Total ${formatMoney(input.totalCents, cur)}`,
  );
  lines.push(settleLine(input));
  lines.push(...signOff(opts.link ?? true));
  return lines.join('\n');
}
