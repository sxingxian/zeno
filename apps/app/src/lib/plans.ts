import { formatMoney } from '@zeno/core';
import { useEffect, useState } from 'react';
import { config } from './config';

export interface PublicPlans {
  pwa: Record<string, { max: number | null; period: string }>;
  prices: Partial<Record<'monthly' | 'yearly', { amountCents: number; currency: string }>> & {
    /** Only present while the lifetime sale window is open. */
    lifetime?: { amountCents: number; currency: string; saleEndsAt: string | null };
  };
  /** How long Free keeps history (admin setting); null when not set. */
  historyDaysFree?: number | null;
}

/** Plus prices and scan allowances as set in the admin portal. */
export function usePublicPlans(): PublicPlans | null {
  const [plans, setPlans] = useState<PublicPlans | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`${config.apiUrl}/v1/public/plans`, { credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then((r) => (r.ok ? (r.json() as Promise<PublicPlans>) : null))
      .then((p) => alive && setPlans(p))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return plans;
}

export function priceLabel(p: PublicPlans | null, period: 'monthly' | 'yearly' | 'lifetime'): string | null {
  const price = p?.prices?.[period];
  return price ? formatMoney(price.amountCents, price.currency) : null;
}
