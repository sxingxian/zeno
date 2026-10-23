import { effectiveTheme, readTheme, type ThemePreference } from '@zeno/ui';

/** App icons offered in Settings › Appearance (files in /public/icons). */
export const APP_ICONS = {
  peek: 'Peek',
  onsen: 'Onsen',
  nightPeek: 'Night peek',
  nightReceipt: 'Night receipt',
  moon: 'Moon',
  dusk: 'Dusk',
  receipt: 'Receipt',
  nap: 'Nap',
  coin: 'Coin',
  halves: 'Halves',
  zmark: 'Z mark',
  ztail: 'Z tail',
} as const;
export type AppIconId = keyof typeof APP_ICONS;

/** The night version used when "night icon in dark mode" is on. */
const NIGHT_OF: Partial<Record<AppIconId, AppIconId>> = {
  peek: 'nightPeek',
  receipt: 'nightReceipt',
  onsen: 'dusk',
  nap: 'moon',
};

export const isAppIcon = (id: string | null | undefined): id is AppIconId => !!id && id in APP_ICONS;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

export function readLocalIcon(): AppIconId {
  const v = read('zeno-icon');
  return isAppIcon(v) ? v : 'peek';
}
export function saveLocalIcon(id: AppIconId) {
  write('zeno-icon', id);
}
export function readNightIcon(): boolean {
  return read('zeno-icon-night') !== '0';
}
export function saveNightIcon(on: boolean) {
  write('zeno-icon-night', on ? '1' : '0');
}

/**
 * Point the Home Screen icon (apple-touch-icon) and the tab icon at the chosen
 * icon. Phones read it when Zeno is added to the Home Screen.
 */
export function applyAppIcon(id: string | null | undefined, pref: ThemePreference = readTheme()) {
  let icon: AppIconId = isAppIcon(id) ? id : readLocalIcon();
  if (readNightIcon() && effectiveTheme(pref) === 'dark') icon = NIGHT_OF[icon] ?? icon;
  const href = `/icons/app-${icon}.png`;
  for (const rel of ['apple-touch-icon', 'icon']) {
    const link = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
    if (link && link.getAttribute('href') !== href) link.setAttribute('href', href);
  }
}

export const nightVersion = (id: AppIconId): AppIconId | null => NIGHT_OF[id] ?? null;
