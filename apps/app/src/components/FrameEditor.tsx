import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type WheelEvent } from 'react';

/**
 * A photo picked from the library is placed behind the scan frame so the
 * person can move and pinch it until the receipt fills the frame. Only what's
 * inside the frame is sent (scaled, re-encoded as JPEG, no metadata).
 */

export interface Placement {
  /** Image centre, relative to the frame centre (px). */
  x: number;
  y: number;
  /** Screen pixels per image pixel. */
  s: number;
}

interface Props {
  /** The picked photo, already decoded (orientation applied). */
  bitmap: ImageBitmap;
  url: string;
  /** The scan frame on screen (its box is the crop). */
  frame: () => DOMRect | null;
  /** The layer the image is positioned in. */
  container: () => DOMRect | null;
  placement: Placement;
  onPlacement: (p: Placement) => void;
}

export function fitPlacement(bitmap: ImageBitmap, frame: DOMRect): Placement {
  // Whole photo visible inside the frame to start with; zoom in from there.
  const s = Math.min(frame.width / bitmap.width, frame.height / bitmap.height);
  return { x: 0, y: 0, s };
}

export function FrameEditor({ bitmap, url, frame, container, placement, onPlacement }: Props) {
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef<{ p: Placement; dist: number; mid: { x: number; y: number } } | null>(null);
  const [, force] = useState(0);
  const p = placement;

  // Keep the image from being shrunk or zoomed beyond sensible limits.
  const limits = () => {
    const f = frame();
    const fit = f ? Math.min(f.width / bitmap.width, f.height / bitmap.height) : p.s;
    return { min: fit * 0.5, max: fit * 8 };
  };
  const clampS = (s: number) => {
    const { min, max } = limits();
    return Math.min(max, Math.max(min, s));
  };

  function snapshot() {
    const pts = [...pointers.current.values()];
    const mid = pts.length > 1 ? { x: (pts[0]!.x + pts[1]!.x) / 2, y: (pts[0]!.y + pts[1]!.y) / 2 } : pts[0]!;
    const dist = pts.length > 1 ? Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y) : 0;
    start.current = { p, dist, mid };
  }

  function down(e: RPointerEvent<HTMLDivElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    snapshot();
  }
  function move(e: RPointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(e.pointerId) || !start.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.current.values()];
    const st = start.current;
    if (pts.length === 1) {
      onPlacement({ ...st.p, x: st.p.x + pts[0]!.x - st.mid.x, y: st.p.y + pts[0]!.y - st.mid.y });
      return;
    }
    // Pinch: scale around the point between the fingers, and follow it.
    const dist = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
    const mid = { x: (pts[0]!.x + pts[1]!.x) / 2, y: (pts[0]!.y + pts[1]!.y) / 2 };
    const s = clampS(st.p.s * (dist / (st.dist || 1)));
    const f = frame();
    const cx = f ? f.left + f.width / 2 : 0;
    const cy = f ? f.top + f.height / 2 : 0;
    const k = s / st.p.s;
    onPlacement({
      s,
      x: (st.p.x - (st.mid.x - cx)) * k + (mid.x - cx),
      y: (st.p.y - (st.mid.y - cy)) * k + (mid.y - cy),
    });
  }
  function up(e: RPointerEvent<HTMLDivElement>) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size) snapshot();
    else start.current = null;
  }
  function wheel(e: WheelEvent<HTMLDivElement>) {
    const s = clampS(p.s * (e.deltaY < 0 ? 1.08 : 1 / 1.08));
    onPlacement({ ...p, x: p.x * (s / p.s), y: p.y * (s / p.s), s });
  }

  // Re-measure when the frame changes size (rotation, "Long bill").
  useEffect(() => {
    const on = () => force((n) => n + 1);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);

  const f = frame();
  const c = container();
  if (!f || !c) return null;
  const w = bitmap.width * p.s;
  const h = bitmap.height * p.s;
  const left = f.left - c.left + f.width / 2 + p.x - w / 2;
  const top = f.top - c.top + f.height / 2 + p.y - h / 2;

  return (
    <div
      className="frame-edit"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onWheel={wheel}
      role="application"
      aria-label="Move and pinch the photo so the receipt fills the frame"
    >
      <img
        src={url}
        alt=""
        draggable={false}
        className="frame-img"
        style={{ width: w, height: h, transform: `translate(${left}px, ${top}px)` }}
      />
    </div>
  );
}

/** Crop the picked photo to what's inside the frame. */
export async function cropToFrame(
  bitmap: ImageBitmap,
  frame: DOMRect,
  p: Placement,
  maxEdge: number,
): Promise<Blob> {
  // Frame corners in image pixels.
  const imgLeft = frame.width / 2 + p.x - (bitmap.width * p.s) / 2;
  const imgTop = frame.height / 2 + p.y - (bitmap.height * p.s) / 2;
  const sx = -imgLeft / p.s;
  const sy = -imgTop / p.s;
  const sw = frame.width / p.s;
  const sh = frame.height / p.s;
  const out = Math.min(1, maxEdge / Math.max(sw, sh));
  const W = Math.max(1, Math.round(sw * out));
  const H = Math.max(1, Math.round(sh * out));
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('canvas_unavailable');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  // Only the part of the photo that's inside the frame (the rest stays white).
  const x0 = Math.max(0, sx);
  const y0 = Math.max(0, sy);
  const x1 = Math.min(bitmap.width, sx + sw);
  const y1 = Math.min(bitmap.height, sy + sh);
  if (x1 > x0 && y1 > y0) {
    ctx.drawImage(
      bitmap,
      x0,
      y0,
      x1 - x0,
      y1 - y0,
      (x0 - sx) * out,
      (y0 - sy) * out,
      (x1 - x0) * out,
      (y1 - y0) * out,
    );
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error('encode_failed');
  return blob;
}
