import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';

const MAX = 5;

/**
 * The receipt photo, full screen, to compare with the items being checked.
 * Pinch or double-tap to zoom, drag to move; Esc or ✕ closes.
 */
export function PhotoViewer({ url, onClose }: { url: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState({ s: 1, x: 0, y: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    dist: number;
    s: number;
    mid: { x: number; y: number };
    x: number;
    y: number;
  } | null>(null);
  const lastTap = useRef(0);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const clamp = (v: { s: number; x: number; y: number }) => {
    const s = Math.min(MAX, Math.max(1, v.s));
    if (s === 1) return { s, x: 0, y: 0 };
    // Don't let the photo be dragged off screen.
    const lim = (s - 1) * 0.5;
    const w = window.innerWidth * lim;
    const h = window.innerHeight * lim;
    return { s, x: Math.min(w, Math.max(-w, v.x)), y: Math.min(h, Math.max(-h, v.y)) };
  };

  function down(e: React.PointerEvent) {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.current.values()];
    if (pts.length === 2) {
      const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
      gesture.current = {
        dist: Math.hypot(a.x - b.x, a.y - b.y),
        s: view.s,
        mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        x: view.x,
        y: view.y,
      };
    } else if (pts.length === 1) {
      // Double tap: zoom in where tapped, or back out.
      const now = performance.now();
      if (now - lastTap.current < 280) {
        setView((v) =>
          v.s > 1
            ? { s: 1, x: 0, y: 0 }
            : clamp({
                s: 2.5,
                x: (window.innerWidth / 2 - e.clientX) * 1.5,
                y: (window.innerHeight / 2 - e.clientY) * 1.5,
              }),
        );
        lastTap.current = 0;
      } else lastTap.current = now;
      gesture.current = { dist: 0, s: view.s, mid: { x: e.clientX, y: e.clientY }, x: view.x, y: view.y };
    }
  }

  function move(e: React.PointerEvent) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    const pts = [...pointers.current.values()];
    if (pts.length >= 2 && g.dist > 0) {
      const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
      const s = (g.s * Math.hypot(a.x - b.x, a.y - b.y)) / g.dist;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      setView(clamp({ s, x: g.x + (mid.x - g.mid.x), y: g.y + (mid.y - g.mid.y) }));
    } else if (pts.length === 1 && view.s > 1) {
      setView(clamp({ s: view.s, x: g.x + (e.clientX - g.mid.x), y: g.y + (e.clientY - g.mid.y) }));
    }
  }

  function up(e: React.PointerEvent) {
    pointers.current.delete(e.pointerId);
    const rest = [...pointers.current.values()][0];
    // One finger left after a pinch: carry on dragging from where it is.
    gesture.current = rest ? { dist: 0, s: view.s, mid: rest, x: view.x, y: view.y } : null;
  }

  return (
    <dialog ref={ref} className="photo-viewer" aria-label="Receipt photo" onClose={onClose}>
      <div
        className="photo-stage"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onWheel={(e) => setView((v) => clamp({ ...v, s: v.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15) }))}
      >
        <img
          src={url}
          alt="The receipt as photographed"
          draggable={false}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
        />
      </div>
      <header className="photo-top">
        <button
          type="button"
          className="photo-close"
          aria-label="Close the photo"
          onClick={() => ref.current?.close()}
        >
          <Icon name="close" />
        </button>
        <span>Receipt photo</span>
        <span className="photo-spacer" />
      </header>
      <footer className="photo-foot">
        <span>Pinch or double-tap to zoom · drag to move</span>
        <span className="photo-private">
          <Icon name="key" size={14} />
          Only on this phone · deleted when you finish
        </span>
      </footer>
    </dialog>
  );
}
