import { z } from 'zod';

/** Where a scan happens. PWA scans run OCR in our API (Workers AI); native scans run OCR on the device. */
export const Platform = z.enum(['pwa', 'ios', 'android']);
export type Platform = z.infer<typeof Platform>;

export const Tier = z.enum(['guest', 'free', 'paid']);
export type Tier = z.infer<typeof Tier>;

export const LimitPeriod = z.enum(['day', 'week', 'month']);
export type LimitPeriod = z.infer<typeof LimitPeriod>;

export const ScanLimitSchema = z.object({
  platform: Platform,
  tier: Tier,
  /** null = unlimited */
  maxScans: z.number().int().min(0).max(100_000).nullable(),
  period: LimitPeriod,
});
export type ScanLimit = z.infer<typeof ScanLimitSchema>;

export const BUSINESS_TIME_ZONE = 'Asia/Singapore';

/**
 * Start of the current limit window as YYYY-MM-DD in Singapore time.
 * Weeks start on Monday.
 */
export function periodStart(
  period: LimitPeriod,
  now: Date = new Date(),
  timeZone = BUSINESS_TIME_ZONE,
): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const y = Number(get('year'));
  const m = Number(get('month'));
  const d = Number(get('day'));
  if (period === 'month') return `${y}-${String(m).padStart(2, '0')}-01`;
  if (period === 'day') return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday'));
  const date = new Date(Date.UTC(y, m - 1, d - Math.max(0, weekday)));
  return date.toISOString().slice(0, 10);
}

export interface LimitStatus {
  maxScans: number | null;
  used: number;
  remaining: number | null;
  period: LimitPeriod;
  resetsOn: string;
}

/** Date the current window ends (exclusive), YYYY-MM-DD. */
export function periodEnd(
  period: LimitPeriod,
  now: Date = new Date(),
  timeZone = BUSINESS_TIME_ZONE,
): string {
  const start = periodStart(period, now, timeZone);
  const [y, m, d] = start.split('-').map(Number) as [number, number, number];
  const end =
    period === 'month'
      ? new Date(Date.UTC(y, m, 1))
      : new Date(Date.UTC(y, m - 1, d + (period === 'week' ? 7 : 1)));
  return end.toISOString().slice(0, 10);
}
