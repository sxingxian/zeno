import { useEffect, useState } from 'react';

export function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

/** Wide screen with a mouse: the Plus desktop app. */
export const DESKTOP_QUERY = '(min-width: 1024px) and (pointer: fine)';

function parseDay(iso: string): Date {
  return iso.length === 10 ? new Date(`${iso}T00:00:00`) : new Date(iso);
}

export function formatDate(
  iso: string | null | undefined,
  opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' },
): string {
  if (!iso) return '';
  const d = parseDay(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-SG', opts);
}

/** "12 Nov, 11:59 pm" in Singapore time. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d
    .toLocaleString('en-SG', {
      timeZone: 'Asia/Singapore',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
    .replace(/\s?(am|pm)$/i, (m) => m.toLowerCase());
}

export function shortDay(iso: string | null | undefined): string {
  return formatDate(iso, { day: 'numeric', month: 'short' });
}

export function monthKey(iso: string): string {
  return iso.slice(0, 7);
}

export function monthLabel(key: string): string {
  const d = new Date(`${key}-01T00:00:00`);
  return d.toLocaleDateString('en-SG', { month: 'long', year: 'numeric' }).toUpperCase();
}

/** Today's date in Singapore as YYYY-MM-DD. */
export function todaySg(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore' }).format(new Date());
}

export function addMonths(iso: string, months: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

export function maskEmail(email: string | null | undefined): string {
  if (!email) return '';
  const [user = '', domain = ''] = email.split('@');
  return `${user.slice(0, 1)}•••••@${domain}`;
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const CATEGORIES = [
  'Dining',
  'Groceries',
  'Retail',
  'Transport',
  'Travel',
  'Entertainment',
  'Other',
] as const;

/**
 * Capital letter at the start of each word, as people type ("alicia tan" →
 * "Alicia Tan"). Other letters are left as typed, so "McDonald" survives.
 */
export function titleCase(s: string): string {
  return s.replace(/(^|[\s\-'’])(\p{Ll})/gu, (_, sep: string, ch: string) => sep + ch.toLocaleUpperCase());
}

/** onChange for name fields: title-cases while keeping the caret where it was. */
export function titleCaseInput(e: { target: HTMLInputElement }, set: (v: string) => void): void {
  const el = e.target;
  const next = titleCase(el.value);
  if (next !== el.value) {
    const { selectionStart, selectionEnd } = el;
    el.value = next;
    try {
      el.setSelectionRange(selectionStart, selectionEnd);
    } catch {
      /* some input types don't support selection */
    }
  }
  set(next);
}

/** "19:42" → "7:42 pm" */
export function clock(time: string): string {
  const [h = 0, m = 0] = time.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}
