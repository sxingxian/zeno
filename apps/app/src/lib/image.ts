/**
 * Prepare a receipt photo on the phone before upload:
 * - fixes orientation, scales the long edge to at most 1280 px (2000 for long bills)
 * - re-encodes as JPEG, which drops all EXIF metadata (location, device, time)
 * The original file never leaves the phone.
 */
export async function prepareReceiptImage(file: File, maxEdge = 1280): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('not_an_image');
  if (file.size > 25 * 1024 * 1024) throw new Error('image_too_large');
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('canvas_unavailable');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  if (!blob) throw new Error('encode_failed');
  return blob;
}

/**
 * Encode one frame from the live camera the same way: scaled, JPEG, no
 * metadata. Nothing is kept; the frame only exists in memory for the upload.
 */
export async function frameToReceiptImage(video: HTMLVideoElement, maxEdge = 1280): Promise<Blob> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) throw new Error('camera_not_ready');
  const scale = Math.min(1, maxEdge / Math.max(vw, vh));
  const w = Math.max(1, Math.round(vw * scale));
  const h = Math.max(1, Math.round(vh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('canvas_unavailable');
  ctx.drawImage(video, 0, 0, w, h);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error('encode_failed');
  return blob;
}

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
