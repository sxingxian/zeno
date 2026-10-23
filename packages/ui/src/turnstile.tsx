import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Cloudflare Turnstile for guests (anonymous sign-in and guest scans).
 * Tokens are single use, so the widget resets after each one is taken.
 */

interface TurnstileApi {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SRC;
    s.async = true;
    s.referrerPolicy = 'no-referrer';
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile_missing')));
    s.onerror = () => {
      loading = null;
      reject(new Error('turnstile_load_failed'));
    };
    document.head.appendChild(s);
  });
  return loading;
}

/** `siteKey` empty (local development without Turnstile) makes getToken resolve ''. */
export function useTurnstile(siteKey: string, enabled: boolean) {
  // Callback ref: if the container remounts, the widget is rendered again.
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const widget = useRef<string | null>(null);
  const token = useRef<string | null>(null);
  const waiters = useRef<((t: string) => void)[]>([]);
  const [failed, setFailedState] = useState(false);
  const failedRef = useRef(false);
  const setFailed = (v: boolean) => {
    failedRef.current = v;
    setFailedState(v);
    // Anyone waiting for a token hears about it now, not after the timeout.
    if (v) waiters.current.splice(0).forEach((w) => w(''));
  };
  const active = enabled && !!siteKey;

  useEffect(() => {
    if (!active || !node) return;
    let alive = true;
    loadTurnstile()
      .then((ts) => {
        if (!alive) return;
        token.current = null;
        widget.current = ts.render(node, {
          sitekey: siteKey,
          appearance: 'interaction-only',
          theme: 'auto',
          callback: (t: string) => {
            token.current = t;
            waiters.current.splice(0).forEach((w) => w(t));
          },
          'expired-callback': () => {
            token.current = null;
          },
          'error-callback': () => setFailed(true),
        });
      })
      .catch(() => setFailed(true));
    return () => {
      alive = false;
      if (widget.current && window.turnstile) window.turnstile.remove(widget.current);
      widget.current = null;
    };
  }, [active, siteKey, node]);

  /** Resolves with a fresh token (or '' when Turnstile is not configured). */
  const getToken = useCallback((): Promise<string> => {
    if (!active) return Promise.resolve('');
    const t = token.current;
    if (t) {
      token.current = null;
      if (widget.current && window.turnstile) window.turnstile.reset(widget.current);
      return Promise.resolve(t);
    }
    if (failedRef.current) return Promise.reject(new Error('challenge_failed'));
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('challenge_failed')), 30_000);
      waiters.current.push((tok) => {
        window.clearTimeout(timer);
        if (!tok) return reject(new Error('challenge_failed'));
        token.current = null;
        if (widget.current && window.turnstile) window.turnstile.reset(widget.current);
        resolve(tok);
      });
    });
  }, [active]);

  const element = active ? <div ref={setNode} className="turnstile" /> : null;
  return { element, getToken, failed };
}
