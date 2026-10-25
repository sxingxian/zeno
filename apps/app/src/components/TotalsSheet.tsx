import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useInDesk } from './desk';

/**
 * The live totals on the Split screen. It rests showing at most three shares
 * and can be dragged up to the full height of the screen (or tapped), then
 * dragged back down. Only the handle drags, so the list itself still scrolls.
 */
export function TotalsSheet({ count, children }: { count: number; children: ReactNode }) {
  // On desktop the totals sit in a fixed side panel instead.
  if (useInDesk())
    return (
      <aside className="z-card totals-panel" aria-label="Live totals">
        <h2 className="card-title">Everyone’s share</h2>
        {children}
      </aside>
    );
  return <TotalsSheetMobile count={count}>{children}</TotalsSheetMobile>;
}

function TotalsSheetMobile({ count, children }: { count: number; children: ReactNode }) {
  const sheet = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [height, setHeight] = useState<number | null>(null); // inline height while dragging / animating
  const drag = useRef<{ y: number; h: number; min: number; max: number; t: number; moved: boolean } | null>(
    null,
  );
  const collapsedH = useRef(0);
  const resting = useRef(true); // collapsed and at its natural height
  resting.current = !open && height == null;

  // Collapsed: cap the list at three rows, and tell the page how much room the
  // sheet takes so the last items can scroll clear of it. Re-measured whenever
  // the sheet's size changes (fonts arriving, converted amounts, more people),
  // not just on render, or the page's bottom room goes stale and items hide.
  const measure = useCallback(() => {
    const el = sheet.current;
    if (!el) return;
    const list = el.querySelector<HTMLElement>('.totals-list');
    if (list) {
      const fourth = list.children[3] as HTMLElement | undefined;
      list.style.setProperty('--rows-h', fourth ? `${fourth.offsetTop - list.offsetTop - 4}px` : 'none');
    }
    if (resting.current) {
      collapsedH.current = el.offsetHeight;
      document.documentElement.style.setProperty('--totals-h', `${el.offsetHeight}px`);
    }
  }, []);

  useLayoutEffect(measure);
  useEffect(() => {
    const el = sheet.current;
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => measure()) : null;
    if (el && ro) {
      ro.observe(el);
      const list = el.querySelector('.totals-list');
      if (list) ro.observe(list);
    }
    window.addEventListener('resize', measure);
    void document.fonts?.ready.then(measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
      document.documentElement.style.removeProperty('--totals-h');
    };
  }, [measure]);

  const full = () => window.visualViewport?.height ?? window.innerHeight;

  const settleTimer = useRef<number | undefined>(undefined);
  function settle(toOpen: boolean) {
    const from = sheet.current?.offsetHeight ?? collapsedH.current;
    const to = toOpen ? full() : collapsedH.current;
    window.clearTimeout(settleTimer.current);
    setHeight(from);
    requestAnimationFrame(() => {
      setHeight(to);
      setOpen(toOpen);
    });
    // Back to resting even when nothing animates (no height change means no transitionend).
    if (!toOpen)
      settleTimer.current = window.setTimeout(() => setHeight(null), Math.abs(to - from) < 2 ? 30 : 420);
  }
  useEffect(() => () => window.clearTimeout(settleTimer.current), []);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const el = sheet.current;
    if (!el) return;
    if (!open) collapsedH.current = el.offsetHeight;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      y: e.clientY,
      h: el.offsetHeight,
      min: collapsedH.current,
      max: full(),
      t: performance.now(),
      moved: false,
    };
  }
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    const dy = d.y - e.clientY;
    if (Math.abs(dy) > 4) d.moved = true;
    if (!d.moved) return;
    setHeight(Math.min(d.max, Math.max(d.min, d.h + dy)));
  }
  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (!d.moved) {
      settle(!open); // a tap toggles
      return;
    }
    const dy = d.y - e.clientY;
    const v = dy / Math.max(1, performance.now() - d.t); // px per ms, up is positive
    const h = Math.min(d.max, Math.max(d.min, d.h + dy));
    const toOpen = Math.abs(v) > 0.5 ? v > 0 : h > (d.min + d.max) / 2;
    settle(toOpen);
  }

  // Back to the natural (auto) height once the collapse animation ends.
  function onTransitionEnd(e: React.TransitionEvent) {
    if (e.target !== sheet.current || e.propertyName !== 'height') return;
    if (!open) setHeight(null);
  }

  // Escape closes the expanded sheet.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && settle(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const dragging = drag.current?.moved ?? false;
  const hint = open
    ? 'Pull down to go back to the items'
    : count > 3
      ? `Pull up to see all ${count} people`
      : 'Pull up for the full breakdown';

  return (
    <section
      ref={sheet}
      className={`totals-sheet${open ? ' is-open' : ''}${height != null ? ' is-free' : ''}${dragging ? ' is-dragging' : ''}`}
      style={height != null ? { height } : undefined}
      aria-label="Live totals"
      onTransitionEnd={onTransitionEnd}
    >
      <div
        className="totals-handle"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-label={open ? 'Show fewer totals' : 'Show all totals'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (drag.current = null)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            settle(!open);
          }
        }}
      >
        <span className="grabber" aria-hidden="true" />
        <span className="totals-hint">{hint}</span>
        {open && <h2 className="totals-title">Everyone’s share</h2>}
      </div>
      {children}
    </section>
  );
}
