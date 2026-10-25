/**
 * Profile picture: centre square crop, 320 px, WebP (JPEG where the browser
 * can't encode WebP), quality lowered until it fits the 60 KB upload limit.
 * Re-encoding drops all metadata.
 */
export async function prepareAvatar(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('not_an_image');
  if (file.size > 25 * 1024 * 1024) throw new Error('image_too_large');
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const side = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - side) / 2;
  const sy = (bitmap.height - side) / 2;
  const SIZE = Math.min(320, side);
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('canvas_unavailable');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, SIZE, SIZE);
  bitmap.close();
  const encode = (type: string, q: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, q));
  const LIMIT = 58 * 1024;
  let out: Blob | null = null;
  for (const q of [0.86, 0.78, 0.68, 0.56, 0.45]) {
    let b = await encode('image/webp', q);
    if (!b || b.type !== 'image/webp') b = await encode('image/jpeg', q);
    if (!b) break;
    out = b;
    if (b.size <= LIMIT) break;
  }
  canvas.width = 0;
  canvas.height = 0;
  if (!out || out.size > LIMIT) throw new Error('encode_failed');
  return out;
}
