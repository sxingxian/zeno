import { useCallback, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';

/**
 * The phone's Back button walks the browser's history, so the steps of making a
 * bill must not pile up there: Back from a saved bill would walk through each of
 * them again. The browser doesn't say which screens are behind this one, so
 * they're noted here, by their place in the history.
 */
const KEY = 'zeno-trail';
/** The steps of making a bill. Once it's done they make way for the saved bill. */
const FLOW = ['/scan', '/upload', '/check', '/split', '/share'];
export const inFlow = (path: string) => FLOW.includes(path);

let trail: string[] = (() => {
  try {
    const t: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '[]');
    return Array.isArray(t) ? (t as string[]) : [];
  } catch {
    return [];
  }
})();

/** This screen's place in the app's history (0 = the first; Back from there closes the app). */
export const place = () => (window.history.state as { idx?: number } | null)?.idx ?? 0;

/** Note each screen as it opens. Used once, inside the router. */
export function useTrail() {
  const { pathname } = useLocation();
  useEffect(() => note(place(), pathname));
}

function note(at: number, path: string) {
  if (trail[at] === path) return;
  trail = [...trail.slice(0, at), path, ...trail.slice(at + 1)];
  try {
    sessionStorage.setItem(KEY, JSON.stringify(trail));
  } catch {
    /* private mode: known until the app is closed */
  }
}

/**
 * Where to land for `path`: the nearest screen behind this one that is it, else
 * the first of the flow's screens this one sits on (to be replaced by it).
 */
export function landing(screens: readonly string[], at: number, path: string): { at: number; been: boolean } {
  for (let i = at - 1; i >= 0; i--) if (screens[i] === path) return { at: i, been: true };
  let i = at;
  while (i > 0 && inFlow(screens[i - 1] ?? '')) i--;
  return { at: i, been: false };
}

/**
 * Go back to a screen, never on to another copy of it. If it isn't behind this
 * one, it takes the place of this screen and of the flow's steps behind it.
 * With `state`, the screen is opened afresh with it.
 */
export function useGoBack() {
  const navigate = useNavigate();
  return useCallback(
    (to: string, state?: unknown) => {
      const here = place();
      const land = landing(trail, here, to.split(/[?#]/)[0]!);
      if (land.been && state === undefined) return void navigate(land.at - here);
      const open = () => navigate(to, { replace: true, state });
      if (land.at === here) return void open();
      // Swap the screen landed on before the router sees it, so a step that's finished never shows.
      window.addEventListener(
        'popstate',
        (e) => {
          e.stopImmediatePropagation();
          open();
        },
        { capture: true, once: true },
      );
      window.history.go(land.at - here);
    },
    [navigate],
  );
}

/**
 * Check takes the scanner's place, so Back never reopens the camera. Opened
 * straight into the scanner (the app icon's shortcut), Home goes underneath.
 */
export function useOpenCheck() {
  const navigate = useNavigate();
  return useCallback(() => {
    const first = place() === 0;
    if (first) {
      navigate('/home', { replace: true });
      note(0, '/home');
    }
    navigate('/check', { replace: !first });
  }, [navigate]);
}
