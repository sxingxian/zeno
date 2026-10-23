/**
 * iPhone and iPad, in Safari, other iOS browsers (all use Apple's engine) and
 * the home-screen app. Strict on purpose (same as Zyra): Android, ChromeOS,
 * Windows and anything not on Apple's engine are never iOS. iPadOS reports a
 * Mac, so a Mac with a touch screen counts as an iPad.
 */
function detectIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  if (/Android|CrOS|Windows|Linux|X11/i.test(ua)) return false;
  if (navigator.vendor !== 'Apple Computer, Inc.') return false;
  const hinted = (navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform;
  if (hinted && hinted !== 'iOS') return false;
  return /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
export const isIos: boolean = detectIos();

/** Marks the page so iOS-only styles (the liquid-glass bottom bar) apply there and nowhere else. */
export function markPlatform(): void {
  if (isIos) document.documentElement.dataset.platform = 'ios';
}

/**
 * The app doesn't zoom (asked for): the viewport says so, CSS stops double-tap
 * zoom, and here Safari's pinch gesture is cancelled, since Safari ignores
 * user-scalable=no in a browser tab. Text still follows the phone's text size.
 */
export function stopPageZoom(): void {
  const stop = (e: Event) => e.preventDefault();
  for (const t of ['gesturestart', 'gesturechange', 'gestureend']) {
    document.addEventListener(t, stop, { passive: false });
  }
}
