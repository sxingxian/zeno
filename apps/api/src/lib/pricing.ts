import Stripe from 'stripe';
import type { Env } from '../env';
import { ApiError } from './http';
import { serviceClient } from './supabase';

export type Period = 'monthly' | 'yearly' | 'lifetime';
export type StripeMode = 'test' | 'live';

export interface PlanPrice {
  period: Period;
  amount_cents: number;
  currency: string;
  stripe_price_id: string | null;
  stripe_price_id_test: string | null;
  synced_at: string | null;
  updated_at: string;
}

// ---- Stripe live and test modes (same model as Zyra)
// Both keys can be set at once. A key is only ever used for the mode it belongs
// to (read from its prefix), so a test key can never take real money.

const MODE_OF_KEY = (key: string | undefined): StripeMode | null =>
  /^(sk|rk)_test_/.test(key ?? '') ? 'test' : /^(sk|rk)_live_/.test(key ?? '') ? 'live' : null;

export function stripeKey(env: Env, mode: StripeMode): string | null {
  const explicit = mode === 'live' ? env.STRIPE_SECRET_KEY_LIVE : env.STRIPE_SECRET_KEY_TEST;
  if (MODE_OF_KEY(explicit) === mode) return explicit!;
  // The older single STRIPE_SECRET_KEY still works, for whichever mode it belongs to.
  return MODE_OF_KEY(env.STRIPE_SECRET_KEY) === mode ? env.STRIPE_SECRET_KEY! : null;
}

export function webhookSecret(env: Env, mode: StripeMode): string | null {
  const explicit = mode === 'live' ? env.STRIPE_WEBHOOK_SECRET_LIVE : env.STRIPE_WEBHOOK_SECRET_TEST;
  if (explicit) return explicit;
  return env.STRIPE_WEBHOOK_SECRET && MODE_OF_KEY(env.STRIPE_SECRET_KEY) === mode
    ? env.STRIPE_WEBHOOK_SECRET
    : null;
}

export function configuredModes(env: Env): StripeMode[] {
  return (['live', 'test'] as const).filter((m) => stripeKey(env, m));
}

export function stripeClient(env: Env, mode: StripeMode): Stripe {
  const key = stripeKey(env, mode);
  if (!key) throw new ApiError(503, 'billing_not_configured');
  return new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 2,
    timeout: 15_000,
  });
}

export interface BillingSetting {
  mode: StripeMode;
  /** 'staff': only staff get the chosen mode (for rehearsing on test); everyone else stays on live. */
  audience: 'everyone' | 'staff';
}

export async function billingSetting(env: Env): Promise<BillingSetting> {
  const { data } = await serviceClient(env)
    .from('app_settings')
    .select('value')
    .eq('key', 'stripe_mode')
    .maybeSingle();
  const v = (data?.value ?? {}) as Partial<BillingSetting>;
  return {
    mode: v.mode === 'test' ? 'test' : 'live',
    audience: v.audience === 'staff' ? 'staff' : 'everyone',
  };
}

/** Which mode this person's checkout and billing screens use. */
export async function modeForUser(env: Env, userId: string): Promise<StripeMode> {
  const setting = await billingSetting(env);
  if (setting.mode === 'live' || setting.audience === 'everyone') return setting.mode;
  const { data } = await serviceClient(env)
    .from('admin_roles')
    .select('role')
    .eq('user_id', userId)
    .maybeSingle();
  return data ? 'test' : 'live';
}

export function priceIdFor(
  row: Pick<PlanPrice, 'stripe_price_id' | 'stripe_price_id_test'>,
  mode: StripeMode,
): string | null {
  return mode === 'test' ? row.stripe_price_id_test : row.stripe_price_id;
}

export async function loadPrices(env: Env): Promise<PlanPrice[]> {
  const { data, error } = await serviceClient(env)
    .from('plan_prices')
    .select('period, amount_cents, currency, stripe_price_id, stripe_price_id_test, synced_at, updated_at');
  if (error) throw new ApiError(500, 'database_error');
  return (data ?? []) as PlanPrice[];
}

/** The "Zeno Plus" product for this mode, created on first use (or again if deleted in Stripe). */
async function productFor(env: Env, stripe: Stripe, mode: StripeMode): Promise<string> {
  const svc = serviceClient(env);
  const { data } = await svc.from('stripe_products').select('product_id').eq('mode', mode).maybeSingle();
  if (data?.product_id) {
    try {
      const p = await stripe.products.retrieve(data.product_id);
      if (!('deleted' in p && p.deleted)) {
        if (!p.active) await stripe.products.update(p.id, { active: true });
        return p.id;
      }
    } catch (e) {
      if (!(e instanceof Stripe.errors.StripeInvalidRequestError)) throw e;
    }
  }
  const created = await stripe.products.create({
    name: 'Zeno Plus',
    description: 'More AI scans, the desktop dashboard, reports and longer history.',
    metadata: { zeno_plan: 'plus' },
  });
  const { error } = await svc.from('stripe_products').upsert({ mode, product_id: created.id });
  if (error) throw new ApiError(500, 'database_error');
  return created.id;
}

/**
 * Make sure Stripe has an active recurring Price matching this row. Stripe
 * prices can't be edited, so a changed amount creates a new Price and the old
 * one is archived (current subscribers keep it until they change plan).
 * Returns the Price id now stored for this mode. Called once per configured mode.
 */
export async function syncPrice(env: Env, row: PlanPrice, mode: StripeMode): Promise<string> {
  const stripe = stripeClient(env, mode);
  const currentId = priceIdFor(row, mode);
  // Lifetime is a one-time price; monthly and yearly recur.
  const interval = row.period === 'monthly' ? 'month' : row.period === 'yearly' ? 'year' : null;

  if (currentId) {
    try {
      const p = await stripe.prices.retrieve(currentId);
      const same =
        p.active &&
        p.unit_amount === row.amount_cents &&
        p.currency === row.currency.toLowerCase() &&
        (interval ? p.recurring?.interval === interval : p.type === 'one_time');
      if (same) return p.id;
    } catch (e) {
      if (!(e instanceof Stripe.errors.StripeInvalidRequestError)) throw e;
    }
  }

  const product = await productFor(env, stripe, mode);
  const created = await stripe.prices.create(
    {
      product,
      currency: row.currency.toLowerCase(),
      unit_amount: row.amount_cents,
      ...(interval ? { recurring: { interval } } : {}),
      tax_behavior: 'inclusive',
      nickname: `Zeno Plus ${row.period}`,
      metadata: { zeno_plan: 'plus', zeno_period: row.period },
    },
    {
      idempotencyKey: `zeno-price-${mode}-${row.period}-${row.amount_cents}-${row.currency}-${row.updated_at}`,
    },
  );
  if (currentId && currentId !== created.id) {
    await stripe.prices.update(currentId, { active: false }).catch(() => undefined);
  }
  const column = mode === 'test' ? 'stripe_price_id_test' : 'stripe_price_id';
  const { error } = await serviceClient(env)
    .from('plan_prices')
    .update({ [column]: created.id, synced_at: new Date().toISOString() })
    .eq('period', row.period);
  if (error) throw new ApiError(500, 'database_error');
  return created.id;
}

// ---- Lifetime sale window (set by an owner; enforced at checkout)

export interface LifetimeSale {
  startsAt: string;
  /** null = open-ended until an owner closes it */
  endsAt: string | null;
}

export async function lifetimeSale(env: Env): Promise<LifetimeSale | null> {
  const { data, error } = await serviceClient(env)
    .from('app_settings')
    .select('value')
    .eq('key', 'lifetime_sale')
    .maybeSingle();
  if (error) throw new ApiError(500, 'database_error');
  const v = (data?.value ?? null) as { starts_at?: unknown; ends_at?: unknown } | null;
  if (!v || typeof v.starts_at !== 'string' || Number.isNaN(Date.parse(v.starts_at))) return null;
  const endsAt = typeof v.ends_at === 'string' && !Number.isNaN(Date.parse(v.ends_at)) ? v.ends_at : null;
  return { startsAt: v.starts_at, endsAt };
}

export function saleOpen(sale: LifetimeSale | null, now = Date.now()): boolean {
  if (!sale) return false;
  if (Date.parse(sale.startsAt) > now) return false;
  return !sale.endsAt || Date.parse(sale.endsAt) > now;
}

/**
 * Public view of the prices: only those that can actually be bought right now.
 * Lifetime appears only while its sale window is open (with when it ends).
 */
export function publicPrices(rows: PlanPrice[], sale: LifetimeSale | null = null, now = Date.now()) {
  return Object.fromEntries(
    rows
      .filter((r) => r.period !== 'lifetime' || saleOpen(sale, now))
      .map((r) => [
        r.period,
        r.period === 'lifetime'
          ? { amountCents: r.amount_cents, currency: r.currency, saleEndsAt: sale?.endsAt ?? null }
          : { amountCents: r.amount_cents, currency: r.currency },
      ]),
  );
}
