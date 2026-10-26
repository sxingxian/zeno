import { API_URL } from './site';

/** Prices and scan limits from the admin portal (GET /v1/public/plans). */
export type Plans = {
  pwa?: Record<string, { max: number | null; period: string }>;
  prices?: Record<string, { amountCents: number; currency: string }>;
};

let pending: Promise<Plans> | null = null;

/**
 * Fetched once per build and shared by the landing page, its structured data
 * and llms.txt. An offline build gets {} and the browser fills prices in.
 */
export function getPlans(): Promise<Plans> {
  pending ??= (async () => {
    try {
      const r = await fetch(`${API_URL}/v1/public/plans`, { signal: AbortSignal.timeout(4000) });
      return r.ok ? ((await r.json()) as Plans) : {};
    } catch {
      return {};
    }
  })();
  return pending;
}

/** "S$4.99" (or "S$5" for whole dollars). */
export const sgd = (p?: { amountCents: number }) =>
  p ? `S$${(p.amountCents / 100).toFixed(2).replace(/\.00$/, '')}` : '';

/** "20 AI scans a month" for a tier, from the admin portal's web app limits. */
export function scanLimit(plans: Plans, tier: string, fallback: string): string {
  const l = plans.pwa?.[tier];
  return !l ? fallback : l.max == null ? 'unlimited AI scans' : `${l.max} AI scans a ${l.period}`;
}
