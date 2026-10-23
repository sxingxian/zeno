import { useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

/** Asks before switching to a new version, so nobody loses a bill mid-edit. */
export function UpdatePrompt() {
  const [need, setNeed] = useState(false);
  const update = useRef<((reload?: boolean) => Promise<void>) | null>(null);
  useEffect(() => {
    if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
    update.current = registerSW({
      immediate: true,
      onNeedRefresh: () => setNeed(true),
      onRegisteredSW(_url, reg) {
        if (reg) window.setInterval(() => reg.update().catch(() => undefined), 60 * 60 * 1000);
      },
    });
  }, []);
  if (!need) return null;
  return (
    <div className="toast" role="status">
      <span>A new version of Zeno is ready.</span>
      <button type="button" className="z-btn z-btn--sm" onClick={() => update.current?.(true)}>
        Reload
      </button>
      <button type="button" className="z-btn z-btn--sm z-btn--quiet" onClick={() => setNeed(false)}>
        Later
      </button>
    </div>
  );
}
