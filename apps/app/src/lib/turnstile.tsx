import { useCallback, useEffect, useRef, useState } from 'react';
import { config } from './config';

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

export function useTurnstile(enabled: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  const widget = useRef<string | null>(null);
  const token = useRef<string | null>(null);
  const waiters = useRef<((t: string) => void)[]>([]);
  const [failed, setFailed] = useState(false);
  const active = enabled && !!config.turnstileSiteKey;

  useEffect(() => {
    if (!active || !ref.current) return;
    let alive = true;
    loadTurnstile()
      .then((ts) => {
        if (!alive || !ref.current) return;
        widget.current = ts.render(ref.current, {
          sitekey: config.turnstileSiteKey,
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
  }, [active]);

  /** Resolves with a fresh token (or '' when Turnstile is not configured). */
  const getToken = useCallback((): Promise<string> => {
    if (!active) return Promise.resolve('');
    const t = token.current;
    if (t) {
      token.current = null;
      if (widget.current && window.turnstile) window.turnstile.reset(widget.current);
      return Promise.resolve(t);
    }
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('challenge_failed')), 30_000);
      waiters.current.push((tok) => {
        window.clearTimeout(timer);
        token.current = null;
        if (widget.current && window.turnstile) window.turnstile.reset(widget.current);
        resolve(tok);
      });
    });
  }, [active]);

  const element = active ? <div ref={ref} className="turnstile" /> : null;
  return { element, getToken, failed };
}
