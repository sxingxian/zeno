import { formatMoney } from '@zeno/core';
import { useEffect, useState } from 'react';
import { config } from './config';

export interface PublicPlans {
  /** Visitor's country (from Cloudflare), for the local name of tax. */
  country?: string | null;
  pwa: Record<string, { max: number | null; period: string }>;
  prices: Partial<Record<'monthly' | 'yearly', { amountCents: number; currency: string }>> & {
    /** Only present while the lifetime sale window is open. */
    lifetime?: { amountCents: number; currency: string; saleEndsAt: string | null };
  };
  /** How long Free keeps history (admin setting); null when not set. */
  historyDaysFree?: number | null;
}

// One request per page load, shared by every screen that needs it.
let cached: PublicPlans | null = null;
let pending: Promise<PublicPlans | null> | null = null;
function loadPlans(): Promise<PublicPlans | null> {
  pending ??= fetch(`${config.apiUrl}/v1/public/plans`, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  })
    .then((r) => (r.ok ? (r.json() as Promise<PublicPlans>) : null))
    .then((p) => (cached = p))
    .catch(() => {
      pending = null; // try again next time
      return null;
    });
  return pending;
}

/** Plus prices and scan allowances as set in the admin portal. */
export function usePublicPlans(): PublicPlans | null {
  const [plans, setPlans] = useState<PublicPlans | null>(cached);
  useEffect(() => {
    let alive = true;
    loadPlans().then((p) => alive && p && setPlans(p));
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
