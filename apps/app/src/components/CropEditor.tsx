import { useEffect, useRef, useState } from 'react';
import type { Rect } from '../lib/receipt-detect';

type Grip = 'nw' | 'ne' | 'sw' | 'se' | 'move';

/**
 * Crop a picked photo before it's read. The photo is shown whole; the box
 * starts on the receipt Zeno found (or the whole photo). Drag a corner to
 * resize, or drag inside the box to move it. Works in the photo's own pixels.
 */
export function CropEditor({
  url,
  width,
  height,
  rect,
  onChange,
}: {
  url: string;
  width: number;
  height: number;
  rect: Rect;
  onChange: (r: Rect) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const drag = useRef<{ grip: Grip; x: number; y: number; start: Rect } | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The photo fitted whole inside the area.
  const k = size.w && size.h ? Math.min(size.w / width, size.h / height) : 0;
  const ox = (size.w - width * k) / 2;
  const oy = (size.h - height * k) / 2;
  // Smallest box: 56 px on screen, so the corners stay apart and easy to grab.
  const min = k ? 56 / k : 1;

  function move(e: React.PointerEvent) {
    const d = drag.current;
    if (!d || !k) return;
    const dx = (e.clientX - d.x) / k;
    const dy = (e.clientY - d.y) / k;
    let { x, y, w, h } = d.start;
    if (d.grip === 'move') {
      x = Math.min(Math.max(0, x + dx), width - w);
      y = Math.min(Math.max(0, y + dy), height - h);
    } else {
      const right = x + w;
      const bottom = y + h;
      if (d.grip === 'nw' || d.grip === 'sw') x = Math.min(Math.max(0, x + dx), right - min);
      if (d.grip === 'nw' || d.grip === 'ne') y = Math.min(Math.max(0, y + dy), bottom - min);
      const r2 = d.grip === 'ne' || d.grip === 'se' ? Math.max(x + min, Math.min(width, right + dx)) : right;
      const b2 =
        d.grip === 'sw' || d.grip === 'se' ? Math.max(y + min, Math.min(height, bottom + dy)) : bottom;
      w = r2 - x;
      h = b2 - y;
    }
    onChange({ x, y, w, h });
  }

  const start = (grip: Grip) => (e: React.PointerEvent) => {
    e.stopPropagation();
    box.current?.setPointerCapture(e.pointerId);
    drag.current = { grip, x: e.clientX, y: e.clientY, start: rect };
  };

  return (
    <div
      ref={box}
      className="crop-edit"
      onPointerMove={move}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
    >
      {k > 0 && (
        <>
          <img
            className="crop-img"
            src={url}
            alt="The picture being cropped"
            draggable={false}
            style={{ left: ox, top: oy, width: width * k, height: height * k }}
          />
          <div
            className="crop-box"
            style={{ left: ox + rect.x * k, top: oy + rect.y * k, width: rect.w * k, height: rect.h * k }}
            onPointerDown={start('move')}
          >
            {(['nw', 'ne', 'sw', 'se'] as const).map((g) => (
              <span
                key={g}
                className={`crop-grip crop-grip--${g}`}
                onPointerDown={start(g)}
                aria-hidden="true"
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
