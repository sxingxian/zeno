/**
 * Finds the receipt in a photo or a camera frame, on the phone, so only the
 * receipt is sent. Receipts are light paper on something darker: the frame is
 * shrunk to ~200 px, light low-colour pixels are kept (threshold picked from
 * the picture itself), small gaps (the printed text) are closed, and the
 * biggest light patch is the receipt. When there's no clear patch (a receipt
 * on a white table, a dark photo), it returns null and the whole picture is
 * used: the reader copes, it just sees more background.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const SIZE = 280;
let work: HTMLCanvasElement | null = null;

function workCanvas(w: number, h: number): CanvasRenderingContext2D | null {
  if (!work) work = document.createElement('canvas');
  work.width = w;
  work.height = h;
  return work.getContext('2d', { willReadFrequently: true });
}

/** Otsu's threshold: the grey level that best splits the picture into two groups. */
function otsu(hist: Uint32Array, total: number): number {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i]!;
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let threshold = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]!;
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t]!;
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

/** Where the receipt is, in the source's own pixels, or null if it can't tell. */
export function detectReceipt(src: CanvasImageSource, sw: number, sh: number): Rect | null {
  if (!sw || !sh) return null;
  const scale = SIZE / Math.max(sw, sh);
  const w = Math.max(8, Math.round(sw * scale));
  const h = Math.max(8, Math.round(sh * scale));
  const ctx = workCanvas(w, h);
  if (!ctx) return null;
  try {
    ctx.drawImage(src, 0, 0, w, h);
  } catch {
    return null;
  }
  const px = ctx.getImageData(0, 0, w, h).data;
  const n = w * h;
  const lum = new Uint8Array(n);
  const sat = new Uint8Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const r = px[i * 4]!;
    const g = px[i * 4 + 1]!;
    const b = px[i * 4 + 2]!;
    const l = (r * 299 + g * 587 + b * 114) / 1000;
    lum[i] = l;
    sat[i] = Math.max(r, g, b) - Math.min(r, g, b);
    hist[lum[i]!] = hist[lum[i]!]! + 1;
  }
  const base = { lum, sat, w, h, n, scale };
  const t = Math.max(otsu(hist, n), 105);
  const first = findAt(t, base);
  // Paper is usually the brightest thing in view. When it lies on something
  // light too (a pale desk, a tablecloth), the two can read as one patch, so
  // split the light part again at a higher level and see if the paper stands
  // alone. Its own box wins only when what it leaves out has no print on it
  // (the desk), so a receipt in shade never loses its darker part.
  // A patch clear of the picture's edges is the receipt on its own already.
  if (first && first.box.x0 > 0 && first.box.y0 > 0 && first.box.x1 < w - 1 && first.box.y1 < h - 1) {
    return first.rect;
  }
  const lightHist = new Uint32Array(256);
  let lightCount = 0;
  for (let i = 0; i < n; i++) {
    if (lum[i]! >= t && sat[i]! < 70) {
      lightHist[lum[i]!]!++;
      lightCount++;
    }
  }
  const t2 = lightCount ? otsu(lightHist, lightCount) : 0;
  const second = t2 > t + 8 ? findAt(t2, base) : null;
  if (second && (!first || (inside(second.box, first.box) && plainOutside(first, second.box, base)))) {
    return second.rect;
  }
  return first?.rect ?? null;
}

interface Base {
  lum: Uint8Array;
  sat: Uint8Array;
  w: number;
  h: number;
  n: number;
  scale: number;
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Found {
  rect: Rect;
  box: Box;
  id: number;
  seen: Int32Array;
  t: number;
}

const inside = (a: Box, b: Box) => a.x0 >= b.x0 && a.y0 >= b.y0 && a.x1 <= b.x1 && a.y1 <= b.y1;

/** Nothing printed on the part of `f`'s patch outside `box`: it's background, not more receipt. */
function plainOutside(f: Found, box: Box, { lum, w, h }: Base): boolean {
  let count = 0;
  let marks = 0;
  for (let y = f.box.y0; y <= f.box.y1; y++) {
    for (let x = f.box.x0; x <= f.box.x1; x++) {
      if (x >= box.x0 - 2 && x <= box.x1 + 2 && y >= box.y0 - 2 && y <= box.y1 + 2) continue;
      const i = y * w + x;
      // Well inside the patch only: its rim is the dark edge around it, not print.
      if (x < 3 || y < 3 || x >= w - 3 || y >= h - 3) continue;
      if ([i, i - 3, i + 3, i - 3 * w, i + 3 * w].some((j) => f.seen[j] !== f.id)) continue;
      count++;
      if (lum[i]! < f.t - 30) marks++;
    }
  }
  return count > 0 && marks / count < 0.01;
}

/** The receipt among the patches lighter than `t`, if there is one. */
function findAt(t: number, { lum, sat, w, h, n, scale }: Base): Found | null {
  // Light and not strongly coloured: paper, white or cream.
  const light = new Uint8Array(n);
  for (let i = 0; i < n; i++) light[i] = lum[i]! >= t && sat[i]! < 70 ? 1 : 0;
  // Close the gaps left by the printing: light within 2 px of any light pixel
  // (a 5×5 window, done as a row pass then a column pass).
  const across = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let last = -99;
    for (let x = 0; x < w; x++) {
      if (light[row + x]) last = x;
      if (x - last <= 2) across[row + x] = 1;
    }
    last = w + 99;
    for (let x = w - 1; x >= 0; x--) {
      if (light[row + x]) last = x;
      if (last - x <= 2) across[row + x] = 1;
    }
  }
  const mask = new Uint8Array(n);
  for (let x = 0; x < w; x++) {
    let last = -99;
    for (let y = 0; y < h; y++) {
      if (across[y * w + x]) last = y;
      if (y - last <= 2) mask[y * w + x] = 1;
    }
    last = h + 99;
    for (let y = h - 1; y >= 0; y--) {
      if (across[y * w + x]) last = y;
      if (last - y <= 2) mask[y * w + x] = 1;
    }
  }
  // A receipt often touches something else light (a desk edge, a sleeve, a
  // napkin) only by a thin bridge. Shrink the light area so such bridges break,
  // find the patches, grow each back, and check the biggest few in turn: a
  // wide bridge first, then a narrow one, then the patches as they are.
  const parts = { light, lum, sat, t, w, h, n, scale };
  for (const shrink of [6, 3, 0]) {
    const found = pickReceipt(splitPatches(mask, w, h, shrink), parts);
    if (found) return found;
  }
  return null;
}

interface Patch {
  id: number;
  count: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Parts {
  light: Uint8Array;
  lum: Uint8Array;
  sat: Uint8Array;
  t: number;
  w: number;
  h: number;
  n: number;
  scale: number;
}

/** Light patches: which patch each pixel is in, and each patch's size and box. */
function splitPatches(
  mask: Uint8Array,
  w: number,
  h: number,
  shrink: number,
): { seen: Int32Array; patches: Patch[] } {
  const n = w * h;
  // Shrink: a pixel stays only if everything within `shrink` of it is light
  // (a square window, done as a row pass then a column pass).
  let core = mask;
  if (shrink > 0) {
    const across = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      let run = 0;
      const row = y * w;
      // run = light pixels in a row up to x; a window is all light when its run covers it.
      const ends = new Int32Array(w);
      for (let x = 0; x < w; x++) {
        run = mask[row + x] ? run + 1 : 0;
        ends[x] = run;
      }
      for (let x = shrink; x < w - shrink; x++) across[row + x] = ends[x + shrink]! > 2 * shrink ? 1 : 0;
    }
    core = new Uint8Array(n);
    for (let x = 0; x < w; x++) {
      let run = 0;
      const ends = new Int32Array(h);
      for (let y = 0; y < h; y++) {
        run = across[y * w + x] ? run + 1 : 0;
        ends[y] = run;
      }
      for (let y = shrink; y < h - shrink; y++) core[y * w + x] = ends[y + shrink]! > 2 * shrink ? 1 : 0;
    }
  }
  const seen = new Int32Array(n);
  const queue = new Int32Array(n);
  let label = 0;
  for (let s = 0; s < n; s++) {
    if (!core[s] || seen[s]) continue;
    const id = ++label;
    let head = 0;
    let tail = 0;
    queue[tail++] = s;
    seen[s] = id;
    while (head < tail) {
      const p = queue[head++]!;
      const x = p % w;
      if (x > 0 && core[p - 1] && !seen[p - 1]) {
        seen[p - 1] = id;
        queue[tail++] = p - 1;
      }
      if (x < w - 1 && core[p + 1] && !seen[p + 1]) {
        seen[p + 1] = id;
        queue[tail++] = p + 1;
      }
      if (p >= w && core[p - w] && !seen[p - w]) {
        seen[p - w] = id;
        queue[tail++] = p - w;
      }
      if (p + w < n && core[p + w] && !seen[p + w]) {
        seen[p + w] = id;
        queue[tail++] = p + w;
      }
    }
  }
  // Grow each patch back over the light pixels the shrinking took off it: up
  // to `shrink` steps out from the patch, over light pixels only.
  if (shrink > 0) {
    let tail = 0;
    for (let i = 0; i < n; i++) if (seen[i]) queue[tail++] = i;
    let head = 0;
    for (let step = 0; step < shrink; step++) {
      const end = tail;
      while (head < end) {
        const p = queue[head++]!;
        const x = p % w;
        const id = seen[p]!;
        for (let dy = -w; dy <= w; dy += w) {
          for (let dx = -1; dx <= 1; dx++) {
            if ((dx < 0 && x === 0) || (dx > 0 && x === w - 1)) continue;
            const q = p + dy + dx;
            if (q < 0 || q >= n || !mask[q] || seen[q]) continue;
            seen[q] = id;
            queue[tail++] = q;
          }
        }
      }
    }
  }
  const byId = new Map<number, Patch>();
  for (let i = 0; i < n; i++) {
    const id = seen[i]!;
    if (!id) continue;
    const x = i % w;
    const y = (i - x) / w;
    const p = byId.get(id);
    if (!p) byId.set(id, { id, count: 1, x0: x, y0: y, x1: x, y1: y });
    else {
      p.count++;
      if (x < p.x0) p.x0 = x;
      if (x > p.x1) p.x1 = x;
      if (y < p.y0) p.y0 = y;
      if (y > p.y1) p.y1 = y;
    }
  }
  return { seen, patches: [...byId.values()].sort((a, b) => b.count - a.count) };
}

/** The biggest of the first few patches that looks like a receipt, as a box in source pixels. */
function pickReceipt(found: { seen: Int32Array; patches: Patch[] }, parts: Parts): Found | null {
  for (const p of found.patches.slice(0, 5)) {
    if (p.count < parts.n * 0.06) break;
    const rect = receiptBox(p, found.seen, parts);
    if (rect) return { rect, box: p, id: p.id, seen: found.seen, t: parts.t };
  }
  return null;
}

function receiptBox(
  best: Patch,
  seen: Int32Array,
  { light, lum, sat, t, w, h, n, scale }: Parts,
): Rect | null {
  const bw = best.x1 - best.x0 + 1;
  const bh = best.y1 - best.y0 + 1;
  const boxArea = bw * bh;
  // Too small to be the receipt, the whole picture (nothing to trim), or not paper-shaped.
  if (best.count < n * 0.06 || boxArea > n * 0.92 || best.count / boxArea < 0.55) return null;
  if (Math.min(bw, bh) < 12) return null;
  // A receipt sits in the picture; a ceiling, wall or table runs off three or more edges.
  const edges = +(best.x0 === 0) + +(best.y0 === 0) + +(best.x1 === w - 1) + +(best.y1 === h - 1);
  if (edges >= 3) return null;
  // A receipt is plain, near-grey paper with rows of dark print. A blank
  // ceiling or wall has no print; a phone or TV screen, a poster or a photo is
  // colourful, uneven, and its text isn't in rows down the page.
  const rowMarks = new Uint16Array(best.y1 - best.y0 + 1);
  let marks = 0;
  let paper = 0;
  let colour = 0;
  let paperSum = 0;
  let paperSq = 0;
  let detail = 0;
  let pairs = 0;
  for (let y = best.y0; y <= best.y1; y++) {
    for (let x = best.x0; x <= best.x1; x++) {
      const i = y * w + x;
      if (seen[i] !== best.id) continue;
      if (light[i]) {
        paper++;
        paperSum += lum[i]!;
        paperSq += lum[i]! * lum[i]!;
      } else if (lum[i]! < t - 30) {
        marks++;
      }
      if (sat[i]! > 50) colour++;
      if (x < best.x1 && seen[i + 1] === best.id) {
        detail += Math.abs(lum[i]! - lum[i + 1]!);
        pairs++;
      }
    }
  }
  const markShare = marks / best.count;
  const meanDetail = pairs ? detail / pairs : 0;
  if (markShare < 0.01 || markShare > 0.45 || meanDetail < 3.5) return null;
  // Mostly paper, hardly any colour, and the paper an even tone.
  if (paper / best.count < 0.6 || colour / best.count > 0.08) return null;
  const paperMean = paperSum / Math.max(1, paper);
  const paperStd = Math.sqrt(Math.max(0, paperSq / Math.max(1, paper) - paperMean * paperMean));
  if (paperStd > 30) return null;
  // Lines of print with gaps between them. Looking only well inside the paper
  // (so the edge against a dark table doesn't count), a row "has print" when
  // enough of it is clearly darker than the paper; count the runs of such rows.
  const inside = (i: number, x: number, y: number) =>
    x >= 4 &&
    x < w - 4 &&
    y >= 4 &&
    y < h - 4 &&
    seen[i - 4] === best.id &&
    seen[i + 4] === best.id &&
    seen[i - 4 * w] === best.id &&
    seen[i + 4 * w] === best.id;
  const rowInside = new Uint16Array(best.y1 - best.y0 + 1);
  for (let y = best.y0; y <= best.y1; y++) {
    for (let x = best.x0; x <= best.x1; x++) {
      const i = y * w + x;
      if (seen[i] !== best.id || !inside(i, x, y)) continue;
      rowInside[y - best.y0]!++;
      if (lum[i]! < paperMean - 22) rowMarks[y - best.y0]!++;
    }
  }
  let runs = 0;
  let inRun = false;
  for (let r = 0; r < rowMarks.length; r++) {
    const printed = rowInside[r]! > 0 && rowMarks[r]! / rowInside[r]! > 0.05;
    if (printed && !inRun) runs++;
    inRun = printed;
  }
  if (runs < 4) return null;
  // A little room around it, so no edge of the print is cut off.
  const m = Math.round(Math.max(bw, bh) * 0.04);
  const x0 = Math.max(0, best.x0 - m);
  const y0 = Math.max(0, best.y0 - m);
  const x1 = Math.min(w, best.x1 + 1 + m);
  const y1 = Math.min(h, best.y1 + 1 + m);
  return { x: x0 / scale, y: y0 / scale, w: (x1 - x0) / scale, h: (y1 - y0) / scale };
}

/**
 * Crop (or not) and encode for upload: JPEG, no metadata. Long receipts keep
 * more pixels so small print stays sharp.
 */
export async function encodeReceipt(
  src: CanvasImageSource,
  sw: number,
  sh: number,
  rect: Rect | null,
  maxEdgeOverride?: number,
): Promise<Blob> {
  const r = rect ?? { x: 0, y: 0, w: sw, h: sh };
  const tall = Math.max(r.w, r.h) / Math.max(1, Math.min(r.w, r.h)) >= 2.2;
  const maxEdge = maxEdgeOverride ?? (tall ? 2000 : 1400);
  const scale = Math.min(1, maxEdge / Math.max(r.w, r.h));
  const w = Math.max(1, Math.round(r.w * scale));
  const h = Math.max(1, Math.round(r.h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('canvas_unavailable');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, w, h);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error('encode_failed');
  return blob;
}

/** A photo ready to read: what's sent, a preview of the whole photo, and where the receipt is in it. */
export interface PreparedPhoto {
  /** The receipt (or the whole photo), JPEG, no metadata: what's sent. */
  blob: Blob;
  /** The whole photo, as seen, for the screen while it's read. */
  preview: Blob;
  /** Where the receipt is in the photo, or null when the whole photo is read. */
  rect: Rect | null;
  width: number;
  height: number;
}

async function previewOf(src: CanvasImageSource, sw: number, sh: number): Promise<Blob> {
  return encodeReceipt(src, sw, sh, null, 1280);
}

/** A picked photo, found and trimmed to the receipt. */
export async function prepareReceiptPhoto(file: File): Promise<PreparedPhoto> {
  if (!file.type.startsWith('image/')) throw new Error('not_an_image');
  if (file.size > 25 * 1024 * 1024) throw new Error('image_too_large');
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const { width, height } = bitmap;
    const rect = detectReceipt(bitmap, width, height);
    const blob = await encodeReceipt(bitmap, width, height, rect);
    return { blob, preview: await previewOf(bitmap, width, height), rect, width, height };
  } finally {
    bitmap.close();
  }
}

/**
 * The camera's current frame, frozen: found, trimmed and kept as seen. One
 * snapshot is used for finding, sending and showing, so they always match.
 */
export async function prepareCameraFrame(
  video: HTMLVideoElement,
  lastSeen: Rect | null,
): Promise<PreparedPhoto> {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) throw new Error('camera_not_ready');
  const snap = document.createElement('canvas');
  snap.width = width;
  snap.height = height;
  const ctx = snap.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('canvas_unavailable');
  ctx.drawImage(video, 0, 0, width, height);
  try {
    const rect = detectReceipt(snap, width, height) ?? lastSeen;
    const blob = await encodeReceipt(snap, width, height, rect);
    return { blob, preview: await previewOf(snap, width, height), rect, width, height };
  } finally {
    snap.width = 0;
    snap.height = 0;
  }
}

// A photo picked on the home screen, handed to the scan screen to read straight away.
let pending: File | null = null;
export function handOverPhoto(file: File) {
  pending = file;
}
export function peekHandedPhoto(): File | null {
  return pending;
}
export function clearHandedPhoto() {
  pending = null;
}
