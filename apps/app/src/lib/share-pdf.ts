import { formatAmount, formatMoney, formatRate } from '@zeno/core';
import { personColour, SHARE_IMAGE } from '@zeno/tokens';
import {
  circle,
  dashed,
  drawZeno,
  ensureShareFonts,
  firstName,
  nameIn,
  fit,
  GOOD,
  lineLabel,
  longDate,
  MONO,
  owed,
  roundRect,
  SANS,
  SERIF,
  setSpacing,
  type ShareImageInput,
} from './share-image';

/**
 * The bill as a PDF, for groups too big for one picture: the same receipt look,
 * on A4 pages, every item listed for every person. Drawn on the phone (pages are
 * painted on a canvas and packed into a small PDF), so nothing is uploaded.
 */

// A4 at 150 dpi.
const W = 1240;
const H = 1754;
const MX = 96;
const GAP = 48;
const COL_W = (W - MX * 2 - GAP) / 2;
const FOOT = 120;
const BAND_H = 54;
const LINE_H = 31;
const BLOCK_GAP = 28;

type Row = [label: string, amount: string];

interface Cursor {
  page: number;
  col: number;
  y: number;
}

/** Lays out every page; paints when `paint(page)` returns a context. Returns the page count. */
function layout(
  input: ShareImageInput,
  measure: CanvasRenderingContext2D,
  paint: (page: number) => CanvasRenderingContext2D | null,
  pages: number,
): number {
  const cur = input.currency;
  const firstTop = 300;
  const nextTop = 200;
  const bottom = H - FOOT - 20;
  const c: Cursor = { page: 0, col: 0, y: firstTop };
  const colX = () => MX + c.col * (COL_W + GAP);
  const nextCol = () => {
    if (c.col === 0) c.col = 1;
    else {
      c.page++;
      c.col = 0;
    }
    c.y = c.page === 0 ? firstTop : nextTop;
  };
  const room = (h: number) => {
    if (c.y + h > bottom) nextCol();
  };
  const ctx = () => paint(c.page);

  // Page furniture: header, footer.
  const furniture = (page: number) => {
    const g = paint(page);
    if (!g) return;
    g.fillStyle = SHARE_IMAGE.paper;
    g.fillRect(0, 0, W, H);
    g.textBaseline = 'alphabetic';
    if (page === 0) {
      drawZeno(g, { x: MX, y: 70, w: 92, h: 75 }, { x: 26, y: 26, w: 148, h: 120 }, true);
      g.fillStyle = SHARE_IMAGE.ink;
      g.font = `600 34px ${MONO}`;
      setSpacing(g, 4);
      g.textAlign = 'left';
      g.fillText(fit(g, (input.merchant ?? 'Receipt').toUpperCase(), 720), MX + 112, 120);
      setSpacing(g, 0);
      const sub = [
        longDate(input.date),
        `${input.shares.length} people`,
        input.even ? 'split evenly' : 'split by item',
        input.payerName ? `${nameIn(input, input.payerName)} paid the bill` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      g.font = `400 22px ${SANS}`;
      g.fillStyle = SHARE_IMAGE.muted;
      g.fillText(fit(g, sub, 720), MX + 112, 160);
      if (input.fx) {
        g.fillText(
          fit(
            g,
            `Prices in ${cur} · split in ${input.fx.to} at ${formatRate(cur, input.fx.to, input.fx.rate)}`,
            720,
          ),
          MX + 112,
          194,
        );
      }
      g.textAlign = 'right';
      g.font = `500 18px ${MONO}`;
      setSpacing(g, 2.4);
      g.fillText('TOTAL', W - MX, 112);
      setSpacing(g, 0);
      g.fillStyle = SHARE_IMAGE.ink;
      g.font = `600 40px ${MONO}`;
      g.fillText(
        input.fx ? formatMoney(input.fx.totalCents, input.fx.to) : formatMoney(input.totalCents, cur),
        W - MX,
        160,
      );
      dashed(g, MX, W - MX, 240);
    } else {
      g.fillStyle = SHARE_IMAGE.ink;
      g.font = `600 22px ${MONO}`;
      setSpacing(g, 3);
      g.textAlign = 'left';
      g.fillText(fit(g, (input.merchant ?? 'Receipt').toUpperCase(), 760), MX, 120);
      setSpacing(g, 0);
      g.textAlign = 'right';
      g.fillStyle = SHARE_IMAGE.muted;
      g.font = `400 20px ${SANS}`;
      g.fillText('continued', W - MX, 120);
      dashed(g, MX, W - MX, 150);
    }
    // Footer
    dashed(g, MX, W - MX, H - FOOT);
    const fy = H - FOOT + 52;
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    drawZeno(g, { x: MX, y: fy - 15, w: 30, h: 30 * (148 / 140) }, { x: 30, y: 22, w: 140, h: 148 }, false);
    g.fillStyle = SHARE_IMAGE.muted;
    g.font = `400 20px ${SANS}`;
    const a = 'Split fairly with ';
    g.fillText(a, MX + 42, fy);
    let x = MX + 42 + g.measureText(a).width;
    g.fillStyle = SHARE_IMAGE.ink;
    g.font = `400 26px ${SERIF}`;
    g.fillText('zeno', x, fy);
    x += g.measureText('zeno').width;
    g.fillStyle = SHARE_IMAGE.muted;
    g.font = `400 20px ${SANS}`;
    g.fillText(' · zeno.midnightpoetry.studio', x, fy);
    g.textAlign = 'right';
    g.fillText(`Page ${page + 1} of ${pages}`, W - MX, fy);
  };
  for (let p = 0; p < pages; p++) furniture(p);

  const band = (share: ShareImageInput['shares'][number], continued: boolean) => {
    const g = ctx();
    const x = colX();
    const y = c.y;
    const col = personColour(share.person.colourIndex);
    const isPayer = !!input.payerName && share.person.name === input.payerName;
    const h = continued ? 40 : BAND_H;
    if (g) {
      g.fillStyle = col.tint;
      roundRect(g, x, y, COL_W, h, 12);
      g.fill();
      const mid = y + h / 2;
      const r = continued ? 13 : 17;
      circle(g, x + 14 + r, mid, r, col.light);
      g.fillStyle = SHARE_IMAGE.ink;
      g.textBaseline = 'middle';
      g.textAlign = 'center';
      g.font = `400 ${continued ? 17 : 22}px ${SERIF}`;
      g.fillText(firstName(share.person.name).slice(0, 1).toUpperCase(), x + 14 + r, mid + 1);
      const amount = continued ? '' : owed(input, share);
      g.textAlign = 'right';
      g.font = `600 28px ${MONO}`;
      g.fillText(amount, x + COL_W - 16, mid);
      const amountW = amount ? g.measureText(amount).width + 20 : 0;
      const nameX = x + 14 + r * 2 + 12;
      g.textAlign = 'left';
      g.font = `600 ${continued ? 20 : 25}px ${SANS}`;
      const pill = !continued && (isPayer ? 'PAID THE BILL' : share.person.paid ? 'SETTLED' : null);
      g.font = `600 14px ${SANS}`;
      const pillW = pill ? g.measureText(pill).width + 20 : 0;
      g.font = `600 ${continued ? 20 : 25}px ${SANS}`;
      const label = `${nameIn(input, share.person.name)}${continued ? ' · continued' : ''}`;
      const name = fit(g, label, Math.max(60, x + COL_W - 16 - amountW - nameX - (pill ? pillW + 12 : 0)));
      g.fillText(name, nameX, mid);
      if (pill) {
        const px = nameX + g.measureText(name).width + 12;
        const ph = 24;
        g.fillStyle = pill === 'SETTLED' ? GOOD.bg : SHARE_IMAGE.ink;
        roundRect(g, px, mid - ph / 2, pillW, ph, ph / 2);
        g.fill();
        g.fillStyle = pill === 'SETTLED' ? GOOD.ink : SHARE_IMAGE.paper;
        g.font = `600 14px ${SANS}`;
        g.textAlign = 'center';
        g.fillText(pill, px + pillW / 2, mid + 1);
      }
      g.textBaseline = 'alphabetic';
    }
    c.y += h + 6;
  };

  /** A row's label in lines that fit beside its amount (up to three; the last trimmed). */
  const lines = ([label, amount]: Row, indent: number, strong: boolean): string[] => {
    measure.font = `${strong ? 600 : 400} ${strong ? 22 : 19}px ${MONO}`;
    const max = COL_W - 16 - measure.measureText(amount).width - 16 - indent;
    const out: string[] = [];
    let line = '';
    for (const word of label.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (measure.measureText(next).width <= max || !line) line = next;
      else {
        out.push(line);
        line = word;
      }
    }
    if (line) out.push(line);
    if (out.length > 3) out.splice(2, out.length - 2, out.slice(2).join(' '));
    return out.map((l) => fit(measure, l, max));
  };
  const rowHeight = (r: Row, indent = 56, strong = false) => lines(r, indent, strong).length * LINE_H;
  const row = (r: Row, indent = 56, strong = false) => {
    const text = lines(r, indent, strong);
    const g = ctx();
    if (g) {
      const x = colX();
      g.fillStyle = strong ? SHARE_IMAGE.ink : SHARE_IMAGE.ink2;
      g.font = `${strong ? 600 : 400} ${strong ? 22 : 19}px ${MONO}`;
      g.textAlign = 'right';
      g.fillText(r[1], x + COL_W - 16, c.y + 22);
      g.textAlign = 'left';
      text.forEach((t, i) => g.fillText(t, x + indent + (i ? 14 : 0), c.y + 22 + i * LINE_H));
    }
    c.y += text.length * LINE_H;
  };

  const evenItems = input.even && (input.bill?.items?.length ?? 0) > 0;
  // Every person, every item.
  for (const share of input.shares) {
    // An even split lists the items once, below; each person is just their share.
    const rows: Row[] = input.even
      ? evenItems
        ? []
        : [[`Equal share of ${formatAmount(input.totalCents, cur)}`, formatAmount(share.shareCents, cur)]]
      : [
          ...share.lines.map((l) => [lineLabel(l), formatAmount(l.cents, cur)] as Row),
          ...(share.adjustmentsCents !== 0
            ? [
                [
                  input.feesLabel ?? 'Discount, service & GST',
                  formatAmount(share.adjustmentsCents, cur),
                ] as Row,
              ]
            : []),
        ];
    room(BAND_H + 6 + LINE_H * Math.min(rows.length, 2));
    band(share, false);
    for (const r of rows) {
      if (c.y + rowHeight(r) > bottom) {
        nextCol();
        band(share, true);
      }
      row(r);
    }
    c.y += BLOCK_GAP;
  }

  // The bill itself.
  const bill = input.bill;
  const heading = (t: string) => {
    const g = ctx();
    if (g) {
      g.fillStyle = SHARE_IMAGE.ink;
      g.font = `400 34px ${SERIF}`;
      g.textAlign = 'left';
      g.fillText(t, colX(), c.y + 34);
    }
    c.y += 56;
  };
  // An even split: what everyone had, listed once (it may run on to the next column).
  if (evenItems && bill?.items) {
    const itemRows = bill.items.map(
      (it) => [`${it.qty}  ${it.name || 'Item'}`, formatAmount(it.cents, cur)] as Row,
    );
    room(56 + rowHeight(itemRows[0]!, 0) * Math.min(itemRows.length, 3));
    heading('What we had');
    for (const r of itemRows) {
      if (c.y + rowHeight(r, 0) > bottom) nextCol();
      row(r, 0);
    }
    c.y += BLOCK_GAP;
  }
  // The totals, kept together.
  const billRows: [Row, boolean][] = [];
  if (bill) {
    bill.added.forEach((a, i) =>
      billRows.push([[evenItems && i === 0 ? 'Subtotal' : a.label, formatAmount(a.cents, cur)], false]),
    );
    billRows.push([['TOTAL', formatMoney(input.totalCents, cur)], true]);
    if (input.fx) billRows.push([[`In ${input.fx.to}`, formatMoney(input.fx.totalCents, input.fx.to)], true]);
    for (const a of bill.included) billRows.push([[a.label, formatAmount(a.cents, cur)], false]);
  }
  if (billRows.length) {
    room(60 + billRows.reduce((h, [r, strong]) => h + rowHeight(r, 0, strong), 0) + 20);
    heading('The bill');
    billRows.forEach(([r, strong], i) => {
      if (strong && i > 0 && !billRows[i - 1]![1]) {
        const g2 = ctx();
        if (g2) dashed(g2, colX(), colX() + COL_W, c.y + 4);
        c.y += 12;
      }
      row(r, 0, strong);
    });
  }
  return c.page + 1;
}

/** Pack JPEG pages into a PDF, one full-page image per A4 page. */
function packPdf(pages: Uint8Array[], title: string): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (b: Uint8Array | string) => {
    const bytes = typeof b === 'string' ? enc.encode(b) : b;
    parts.push(bytes);
    length += bytes.length;
  };
  const obj = (n: number, body: () => void) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
    body();
    push('\nendobj\n');
  };
  // Title text in a PDF string: keep it plain and escaped.
  const safe = title
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/[\\()]/g, (m) => `\\${m}`)
    .slice(0, 120);
  const n = pages.length;
  // 1 catalog, 2 pages, 3 info, then per page: page, contents, image.
  const pageObj = (i: number) => 4 + i * 3;
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () =>
    push(`<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ')}] >>`),
  );
  obj(3, () => push(`<< /Title (${safe}) /Producer (Zeno) >>`));
  const pw = 595.28;
  const ph = 841.89;
  pages.forEach((jpeg, i) => {
    const p = pageObj(i);
    obj(p, () =>
      push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${p + 2} 0 R >> >> /Contents ${p + 1} 0 R >>`,
      ),
    );
    const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    obj(p + 1, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
    obj(p + 2, () => {
      push(
        `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
      );
      push(jpeg);
      push('\nendstream');
    });
  });
  const total = 4 + n * 3;
  const xref = length;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let i = 1; i < total; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: 'application/pdf' });
}

/** The bill as a PDF, plus its first page as a picture for the preview. */
export async function renderSharePdf(
  input: ShareImageInput,
): Promise<{ pdf: Blob; firstPage: Blob; pages: number }> {
  await ensureShareFonts();
  // First pass counts the pages (sizes don't depend on the text); the second paints them.
  const canvases: HTMLCanvasElement[] = [];
  const measure = document.createElement('canvas').getContext('2d');
  if (!measure) throw new Error('canvas_unavailable');
  const pages = layout(input, measure, () => null, 1);
  const paint = (page: number) => {
    let cv = canvases[page];
    if (!cv) {
      cv = document.createElement('canvas');
      cv.width = W;
      cv.height = H;
      canvases[page] = cv;
    }
    return cv.getContext('2d');
  };
  layout(input, measure, paint, pages);
  const jpegs: Uint8Array[] = [];
  let firstPage: Blob | null = null;
  for (let i = 0; i < pages; i++) {
    if (!paint(i)) throw new Error('canvas_unavailable');
    const cv = canvases[i]!;
    const blob = await new Promise<Blob | null>((r) => cv.toBlob(r, 'image/jpeg', 0.9));
    if (!blob) throw new Error('encode_failed');
    if (i === 0) firstPage = blob;
    jpegs.push(new Uint8Array(await blob.arrayBuffer()));
  }
  return { pdf: packPdf(jpegs, input.merchant ?? 'Bill'), firstPage: firstPage!, pages };
}
