/**
 * Prepare a receipt photo on the phone before upload:
 * - fixes orientation, scales the long edge to at most 2000 px
 * - re-encodes as JPEG, which drops all EXIF metadata (location, device, time)
 * The original file never leaves the phone.
 */
export async function prepareReceiptImage(file: File, maxEdge = 2000): Promise<Blob> {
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
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new Error('encode_failed');
  return blob;
}
