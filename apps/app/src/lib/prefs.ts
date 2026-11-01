import { useCallback, useSyncExternalStore } from 'react';

/**
 * Small display choices kept on this device (not shared, not sent anywhere).
 * Reads and writes never throw: with storage off, the default applies.
 */
const SHOW_CURRENCY = 'zeno-show-currency';
const EVENT = 'zeno-prefs';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  window.addEventListener(EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(EVENT, onChange);
  };
}

/** Plus: show the currency and conversion card on Check for every bill (hidden by default). */
export function useShowCurrency(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(
    subscribe,
    () => read(SHOW_CURRENCY) === '1',
    () => false,
  );
  const set = useCallback((next: boolean) => {
    try {
      if (next) localStorage.setItem(SHOW_CURRENCY, '1');
      else localStorage.removeItem(SHOW_CURRENCY);
    } catch {
      /* storage off: nothing to keep */
    }
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [on, set];
}
