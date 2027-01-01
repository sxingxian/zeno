import type { JoinAnswers, JoinQuestion, ReceiptPart } from '@zeno/core';
import { ApiRequestError, errorMessage } from '@zeno/ui';
import { scanReceipt } from './clients';

/**
 * A long receipt being put together on this phone. The first photo was the
 * scan; the others wait here, unread, until "Read the receipt", so taking one
 * again before then costs nothing. Kept in memory only.
 */
export interface PhotoPart {
  id: number;
  blob: Blob;
  url: string;
  /** What's printed in it; null until it's been read. */
  part: ReceiptPart | null;
  error?: string;
}
export interface LongReceipt {
  scanId: string | null;
  /** How many more photos the server will read for this scan. */
  reads: number;
  parts: PhotoPart[];
  view: 'ask' | 'camera' | 'parts';
  /** The part being taken again, or null when the next photo is a new part. */
  retake: number | null;
  answers: JoinAnswers;
  question: JoinQuestion | null;
}

/** How many more photos can be taken, leaving enough readings for the ones still waiting. */
export function photosLeft(l: LongReceipt): number {
  return Math.max(0, l.reads - l.parts.filter((p) => !p.part).length);
}

/** A part can be taken again if it hasn't been read yet, or there's a reading to spare. */
export function canRetake(l: LongReceipt, p: PhotoPart): boolean {
  return !p.part || photosLeft(l) > 0;
}

/** Read every part that's still waiting, all at once. Never throws: a part that can't be read says so. */
export async function readWaiting(l: LongReceipt): Promise<Pick<LongReceipt, 'parts' | 'reads'>> {
  let reads = l.reads;
  const parts = await Promise.all(
    l.parts.map(async (p): Promise<PhotoPart> => {
      if (p.part) return p;
      const form = new FormData();
      form.append('image', p.blob, 'receipt.jpg');
      try {
        const got = await scanReceipt<{ part: ReceiptPart }>(
          form,
          () => undefined,
          `/v1/scans/${l.scanId}/photos`,
        );
        reads -= 1;
        return { ...p, part: got.part, error: undefined };
      } catch (e) {
        if (!(e instanceof ApiRequestError)) return { ...p, error: errorMessage('network') };
        // An unreadable photo was read, so it used one up. A reader that was down didn't.
        if (e.code === 'receipt_unreadable') {
          reads -= 1;
          return { ...p, error: 'Zeno couldn’t read this one. Take it again, closer.' };
        }
        if (e.code === 'photos_used_up') reads = 0;
        const detail = typeof e.body.detail === 'string' ? e.body.detail : null;
        return { ...p, error: errorMessage(detail === 'timeout' ? 'ocr_timeout' : (detail ?? e.code)) };
      }
    }),
  );
  return { parts, reads: Math.max(0, reads) };
}

/** All the photos in one picture, top to bottom, to look at while checking the items. */
export async function stackPhotos(blobs: Blob[]): Promise<Blob> {
  if (blobs.length === 1) return blobs[0]!;
  const W = 900;
  const GAP = 16;
  const pics = await Promise.all(blobs.map((b) => createImageBitmap(b)));
  const heights = pics.map((p) => Math.round((p.height * W) / p.width));
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = heights.reduce((n, h) => n + h, GAP * (pics.length - 1));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return blobs[0]!;
  ctx.fillStyle = '#18181c';
  ctx.fillRect(0, 0, W, canvas.height);
  let y = 0;
  pics.forEach((p, i) => {
    ctx.drawImage(p, 0, y, W, heights[i]!);
    y += heights[i]! + GAP;
    p.close();
  });
  const out = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.8));
  canvas.width = 0;
  canvas.height = 0;
  return out ?? blobs[0]!;
}

/** Parts chosen on the upload page, for the scanner to carry on with. In memory only. */
let handed: LongReceipt | null = null;
export function handOverLong(l: LongReceipt) {
  handed = l;
}
/** Is there one waiting to be taken? */
export const longWaiting = () => handed !== null;
export function takeHandedLong(): LongReceipt | null {
  const l = handed;
  handed = null;
  return l;
}
