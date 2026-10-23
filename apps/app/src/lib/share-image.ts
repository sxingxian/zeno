import { formatAmount } from '@zeno/core';
import { personColour, SHARE_IMAGE } from '@zeno/tokens';
import type { ComputedShare } from './draft';

/**
 * S1 "Receipt" share image, drawn on the phone (nothing is uploaded).
 * One fixed look in light and dark mode. First names only, itemised per person.
 */

export type ShareSize = 'chat' | 'story';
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
}

const MONO = '"IBM Plex Mono", ui-monospace, Menlo, monospace';
const SERIF = '"Instrument Serif", "Times New Roman", serif';

const FRACTIONS: Record<number, string> = { 2: '½', 3: '⅓', 4: '¼', 5: '⅕', 6: '⅙', 8: '⅛' };

export function firstName(name: string): string {
  return (name.trim().split(/\s+/)[0] ?? name).slice(0, 16);
}

function itemLabel(name: string, sharedBy: number): string {
  const short = name.length > 22 ? `${name.slice(0, 21)}…` : name;
  if (sharedBy <= 1) return short;
  return `${short} ${FRACTIONS[sharedBy] ?? `1/${sharedBy}`}`;
}

function shortDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-SG', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function wrap(ctx: CanvasRenderingContext2D, words: string[], maxWidth: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} · ${w}` : w;
    if (ctx.measureText(next).width <= maxWidth || !line) line = next;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function dashed(ctx: CanvasRenderingContext2D, x1: number, x2: number, y: number, s: number) {
  ctx.save();
  ctx.strokeStyle = SHARE_IMAGE.dash;
  ctx.lineWidth = 3 * s;
  ctx.setLineDash([10 * s, 8 * s]);
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.restore();
}

function setSpacing(ctx: CanvasRenderingContext2D, px: number) {
  if ('letterSpacing' in ctx)
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${px}px`;
}

const MONKEY_PATHS = {
  ear: 'M27 104 a17 17 0 1 0 34 0 a17 17 0 1 0 -34 0 M139 104 a17 17 0 1 0 34 0 a17 17 0 1 0 -34 0',
  head: 'M100 40 C140 40 160 70 160 104 C160 142 134 166 100 166 C66 166 40 142 40 104 C40 70 60 40 100 40 Z',
  face: 'M100 82 C88 68 62 72 64 98 C66 126 82 150 100 152 C118 150 134 126 136 98 C138 72 112 68 100 82 Z',
  eyes: 'M78 104 Q87 111 96 104 M104 104 Q113 111 122 104',
  towel: 'M70 30 h60 v18 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 z',
};

function drawMonkey(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 148, size / 148);
  ctx.translate(-26, -22);
  ctx.fillStyle = '#C7BCAD';
  ctx.fill(new Path2D(MONKEY_PATHS.ear));
  ctx.fillStyle = '#DCD3C6';
  ctx.fill(new Path2D(MONKEY_PATHS.head));
  ctx.fillStyle = '#F0C1B9';
  ctx.fill(new Path2D(MONKEY_PATHS.face));
  ctx.strokeStyle = '#2A2A30';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.stroke(new Path2D(MONKEY_PATHS.eyes));
  ctx.translate(100, 44);
  ctx.rotate((-8 * Math.PI) / 180);
  ctx.translate(-100, -44);
  ctx.fillStyle = '#FFFDF8';
  ctx.strokeStyle = '#E2DCD0';
  ctx.lineWidth = 2;
  const towel = new Path2D(MONKEY_PATHS.towel);
  ctx.fill(towel);
  ctx.stroke(towel);
  ctx.restore();
}

export async function ensureShareFonts(): Promise<void> {
  if (!('fonts' in document)) return;
  try {
    await Promise.all([
      document.fonts.load(`600 40px ${MONO}`),
      document.fonts.load(`400 40px ${MONO}`),
      document.fonts.load(`400 40px ${SERIF}`),
    ]);
  } catch {
    /* fall back to system fonts */
  }
}

/** Draws the receipt. Returns the paper height used, so callers can fit content. */
function paint(
  ctx: CanvasRenderingContext2D,
  input: ShareImageInput,
  size: { w: number; h: number },
  s: number,
  draw: boolean,
): number {
  const { w, h } = size;
  const paperW = 860;
  const px = (w - paperW) / 2;
  const pad = 56 * s;
  const left = px + pad;
  const right = px + paperW - pad;
  const cur = input.currency;
  let y = 0;

  // Measure pass uses the same code with draw=false.
  const text = (t: string, x: number, yy: number, align: CanvasTextAlign = 'left') => {
    if (!draw) return;
    ctx.textAlign = align;
    ctx.fillText(t, x, yy);
  };

  y += 72 * s;
  ctx.font = `600 ${44 * s}px ${MONO}`;
  setSpacing(ctx, 6 * s);
  ctx.fillStyle = SHARE_IMAGE.ink;
  text((input.merchant ?? 'Receipt').toUpperCase().slice(0, 26), w / 2, y, 'center');
  setSpacing(ctx, 0);
  const date = shortDate(input.date);
  if (date) {
    y += 46 * s;
    ctx.font = `400 ${28 * s}px ${MONO}`;
    ctx.fillStyle = SHARE_IMAGE.muted;
    text(date, w / 2, y, 'center');
  }
  y += 36 * s;
  if (draw) dashed(ctx, left, right, y, s);
  y += 34 * s;

  for (const share of input.shares) {
    const colour = personColour(share.person.colourIndex);
    const bandH = 72 * s;
    if (draw) {
      ctx.fillStyle = colour.tint;
      roundRect(ctx, left - 14 * s, y, right - left + 28 * s, bandH, 14 * s);
      ctx.fill();
      ctx.fillStyle = colour.light;
      ctx.beginPath();
      ctx.arc(left + 16 * s, y + bandH / 2, 14 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = SHARE_IMAGE.ink;
    ctx.font = `600 ${38 * s}px ${MONO}`;
    ctx.textBaseline = 'middle';
    text(firstName(share.person.name), left + 46 * s, y + bandH / 2);
    text(formatAmount(share.shareCents, cur), right, y + bandH / 2, 'right');
    ctx.textBaseline = 'alphabetic';
    y += bandH;

    if (!input.even && share.lines.length > 0) {
      ctx.font = `400 ${27 * s}px ${MONO}`;
      ctx.fillStyle = SHARE_IMAGE.ink2;
      const words = share.lines.map((l) => itemLabel(l.name || 'Item', l.sharedBy));
      if (share.adjustmentsCents !== 0) words.push(`fees ${formatAmount(share.adjustmentsCents, cur)}`);
      const lines = wrap(ctx, words, right - left - 46 * s);
      for (const line of lines.slice(0, 4)) {
        y += 40 * s;
        text(line, left + 46 * s, y);
      }
      if (lines.length > 4) {
        y += 40 * s;
        text(`+ ${lines.length - 4} more lines`, left + 46 * s, y);
      }
      y += 26 * s;
    } else {
      y += 18 * s;
    }
  }

  y += 10 * s;
  if (draw) dashed(ctx, left, right, y, s);
  y += 62 * s;
  ctx.font = `600 ${40 * s}px ${MONO}`;
  ctx.fillStyle = SHARE_IMAGE.ink;
  text('TOTAL', left, y);
  text(formatAmount(input.totalCents, cur), right, y, 'right');
  ctx.font = `400 ${26 * s}px ${MONO}`;
  ctx.fillStyle = SHARE_IMAGE.muted;
  const foot = [
    input.even ? 'Split evenly' : 'Split by item, fees shared fairly',
    input.payerName ? `paid by ${firstName(input.payerName)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  y += 46 * s;
  text(foot, left, y);
  y += 56 * s;
  void h;
  return y;
}

export async function renderShareImage(input: ShareImageInput, sizeName: ShareSize): Promise<Blob> {
  await ensureShareFonts();
  const size = SHARE_SIZES[sizeName];
  const canvas = document.createElement('canvas');
  canvas.width = size.w;
  canvas.height = size.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas_unavailable');

  // Ruled paper background with the pink margin line
  ctx.fillStyle = SHARE_IMAGE.background;
  ctx.fillRect(0, 0, size.w, size.h);
  ctx.fillStyle = SHARE_IMAGE.rule;
  for (let ly = 64; ly < size.h; ly += 64) ctx.fillRect(0, ly, size.w, 2);
  ctx.fillStyle = SHARE_IMAGE.margin;
  ctx.fillRect(84, 0, 3, size.h);

  const footerH = 150;
  const top = sizeName === 'story' ? 220 : 90;
  const available = size.h - top - footerH - 40;

  // Find the largest scale that fits (min 0.62); content past that is summarised.
  let s = 1;
  for (; s > 0.62; s -= 0.04) {
    if (paint(ctx, input, size, s, false) <= available) break;
  }
  const paperH = Math.min(available, paint(ctx, input, size, s, false));

  const paperW = 860;
  const px = (size.w - paperW) / 2;
  ctx.save();
  ctx.shadowColor = 'rgba(60,45,20,0.16)';
  ctx.shadowBlur = 50;
  ctx.shadowOffsetY = 18;
  ctx.fillStyle = SHARE_IMAGE.paper;
  ctx.fillRect(px, top, paperW, paperH);
  ctx.restore();
  // zig-zag tear at the bottom
  ctx.fillStyle = SHARE_IMAGE.paper;
  ctx.beginPath();
  ctx.moveTo(px, top + paperH);
  for (let x = px; x < px + paperW; x += 20) {
    ctx.lineTo(x + 10, top + paperH + 12);
    ctx.lineTo(x + 20, top + paperH);
  }
  ctx.closePath();
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.rect(px, top, paperW, paperH);
  ctx.clip();
  ctx.translate(0, top);
  paint(ctx, input, size, s, true);
  ctx.restore();

  // Footer: monkey + wordmark
  const fy = size.h - footerH + 20;
  drawMonkey(ctx, size.w / 2 - 150, fy, 76);
  ctx.fillStyle = SHARE_IMAGE.ink;
  ctx.font = `400 56px ${SERIF}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('zeno', size.w / 2 - 60, fy + 34);
  ctx.font = `400 22px ${MONO}`;
  ctx.fillStyle = SHARE_IMAGE.muted;
  ctx.fillText('split with zeno', size.w / 2 + 50, fy + 38);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('encode_failed');
  return blob;
}

/** Plain-text version for chats that don't take images. */
export function shareText(input: ShareImageInput): string {
  const cur = input.currency;
  const lines = [`${input.merchant ?? 'Receipt'}${input.date ? ` · ${shortDate(input.date)}` : ''}`];
  for (const s of input.shares) lines.push(`${firstName(s.person.name)}: ${formatAmount(s.shareCents, cur)}`);
  lines.push(`Total ${formatAmount(input.totalCents, cur)} ${cur}`);
  if (input.payerName) lines.push(`Paid by ${firstName(input.payerName)}`);
  return lines.join('\n');
}
