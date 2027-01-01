import { createContext, useContext, useEffect, useState } from 'react';
import { Icon } from './Icon';

/**
 * Shared pieces of the desktop (Plus) shell. Screens that also run on the
 * phone (account, checking, splitting and sending) ask `useInDesk()` and
 * render inside the shell: no phone header, no bottom bar.
 */
const DeskContext = createContext(false);
export const DeskProvider = DeskContext.Provider;
export const useInDesk = () => useContext(DeskContext);

function Skel({ w = '100%', h = 12, r = 8 }: { w?: number | string; h?: number; r?: number }) {
  return <span className="skel" style={{ width: w, height: h, borderRadius: r }} aria-hidden="true" />;
}

export function SkeletonCard({ lines = 4 }: { lines?: number }) {
  return (
    <div className="skel-card" role="status" aria-label="Loading">
      <Skel w="40%" h={14} />
      {Array.from({ length: lines }, (_, i) => (
        <Skel key={i} w={`${90 - ((i * 15) % 40)}%`} />
      ))}
    </div>
  );
}

/** An error that stays inside its card, with Try again, so the rest of the page keeps working. */
export function SectionError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="section-error" role="alert">
      <p>{message}</p>
      {onRetry && (
        <button type="button" className="z-btn z-btn--sm z-btn--soft" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

// ---- Toast ("Saved")

const TOAST = 'zeno:toast';
export function toast(message: string) {
  window.dispatchEvent(new CustomEvent(TOAST, { detail: message }));
}
export function ToastHost() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const on = (e: Event) => {
      setMsg((e as CustomEvent<string>).detail);
      clearTimeout(t);
      t = setTimeout(() => setMsg(null), 3000);
    };
    window.addEventListener(TOAST, on);
    return () => {
      window.removeEventListener(TOAST, on);
      clearTimeout(t);
    };
  }, []);
  return (
    <div className="desk-toast-host" aria-live="polite">
      {msg && (
        <p className="desk-toast" key={msg}>
          <Icon name="check" size={16} /> {msg}
        </p>
      )}
    </div>
  );
}
