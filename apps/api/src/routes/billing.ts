import { Hono } from 'hono';
import Stripe from 'stripe';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { assertMfa, requireUser } from '../lib/auth';
import { ApiError, badRequest, parseJson } from '../lib/http';
import { burst } from '../lib/limits';
import {
  configuredModes,
  lifetimeSale,
  loadPrices,
  saleOpen,
  modeForUser,
  priceIdFor,
  stripeClient,
  stripeKey,
  syncPrice,
  webhookSecret,
  type StripeMode,
} from '../lib/pricing';
import { serviceClient } from '../lib/supabase';

const STATUS_MAP: Record<string, 'active' | 'trialing' | 'past_due' | 'canceled' | 'expired'> = {
  active: 'active',
  trialing: 'trialing',
  past_due: 'past_due',
  unpaid: 'past_due',
  canceled: 'canceled',
  incomplete: 'expired',
  incomplete_expired: 'expired',
  paused: 'canceled',
};

const LIVE = new Set(['active', 'trialing', 'past_due']);

/**
 * Checkout sessions last up to 24 hours; when the sale ends sooner, the
 * session expires with it (Stripe needs at least 30 minutes).
 */
function saleEndsSoon(sale: { endsAt: string | null } | null): { expires_at?: number } {
  if (!sale?.endsAt) return {};
  const end = Math.floor(Date.parse(sale.endsAt) / 1000);
  const now = Math.floor(Date.now() / 1000);
  if (end - now >= 24 * 3600) return {};
  return { expires_at: Math.max(end, now + 31 * 60) };
}
const customerColumn = (mode: StripeMode) =>
  mode === 'test' ? 'stripe_customer_id_test' : 'stripe_customer_id';

/**
 * Mirror a Stripe subscription into entitlements. Always called with a fresh
 * copy from Stripe (webhooks can arrive out of order). Never lets an old or
 * dead subscription overwrite a different live one, or a live staff/promo grant.
 * The subscription keeps being managed in the mode it was bought in.
 */
export async function syncSubscription(env: Env, sub: Stripe.Subscription, mode: StripeMode): Promise<void> {
  const userId = sub.metadata?.zeno_user_id;
  if (!userId) return;
  const status = STATUS_MAP[sub.status] ?? 'expired';
  const live = LIVE.has(status);
  const svc = serviceClient(env);
  const { data: current, error: readErr } = await svc
    .from('entitlements')
    .select('source, status, stripe_subscription_id, lifetime')
    .eq('user_id', userId)
    .maybeSingle();
  if (readErr) throw new ApiError(500, 'database_error');
  if (!current) {
    // The account was deleted (its subscription was cancelled as part of that): nothing to mirror.
    const { data: profile } = await svc.from('profiles').select('id').eq('id', userId).maybeSingle();
    if (!profile) return;
  }
  // Lifetime members keep Plus whatever happens to an old subscription.
  if (current?.lifetime) return;
  const currentLive = !!current && LIVE.has(current.status);
  if (!live && currentLive) {
    if (current.source !== 'stripe') return; // keep a staff or promo grant
    if (current.stripe_subscription_id && current.stripe_subscription_id !== sub.id) return; // stale event for an older subscription
  }
  const item = sub.items.data[0];
  const periodEnd = item?.current_period_end ?? null;
  const { error } = await svc.from('entitlements').upsert(
    {
      user_id: userId,
      tier: live ? 'paid' : 'free',
      source: 'stripe',
      status,
      current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
      [customerColumn(mode)]: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
      stripe_subscription_id: sub.id,
      stripe_mode: mode,
    },
    { onConflict: 'user_id' },
  );
  // Throwing makes the webhook answer 500, so Stripe retries instead of the event being lost.
  if (error) throw new ApiError(500, 'database_error');
}

/**
 * After someone gets lifetime, stop any subscription renewing so they're not
 * charged twice. It runs to the end of the period already paid for.
 */
export async function stopRenewal(env: Env, userId: string): Promise<void> {
  const { data } = await serviceClient(env)
    .from('entitlements')
    .select('stripe_subscription_id, stripe_mode')
    .eq('user_id', userId)
    .maybeSingle();
  const subId = data?.stripe_subscription_id;
  if (!subId) return;
  const mode: StripeMode = data.stripe_mode === 'test' ? 'test' : 'live';
  if (!stripeKey(env, mode)) return;
  try {
    const stripe = stripeClient(env, mode);
    const sub = await stripe.subscriptions.retrieve(subId);
    if (LIVE.has(STATUS_MAP[sub.status] ?? 'expired') && !sub.cancel_at_period_end) {
      await stripe.subscriptions.update(subId, {
        cancel_at_period_end: true,
        metadata: { ...sub.metadata, zeno_note: 'replaced by lifetime' },
      });
    }
  } catch (e) {
    // Lifetime stands either way; the owner can cancel by hand from Stripe.
    console.error('stop renewal failed', subId, (e as Error).message);
  }
}

/**
 * Before an account is deleted: end any Stripe subscription straight away so
 * nobody is charged for an account that no longer exists. App Store and
 * Google Play subscriptions can only be cancelled by the person in their store.
 * Throws when Stripe can't be reached, so the account isn't deleted while a
 * subscription would keep billing.
 */
export async function cancelForDeletion(env: Env, userId: string): Promise<'none' | 'cancelled'> {
  const { data, error } = await serviceClient(env)
    .from('entitlements')
    .select('source, status, lifetime, stripe_subscription_id, stripe_mode')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new ApiError(500, 'database_error');
  if (!data) return 'none';
  if (!data.lifetime && (data.source === 'app_store' || data.source === 'play') && LIVE.has(data.status)) {
    throw new ApiError(409, 'cancel_store_subscription_first');
  }
  const subId = data.stripe_subscription_id;
  if (!subId) return 'none';
  const mode: StripeMode = data.stripe_mode === 'test' ? 'test' : 'live';
  if (!stripeKey(env, mode)) throw new ApiError(503, 'subscription_cancel_failed');
  try {
    const stripe = stripeClient(env, mode);
    const sub = await stripe.subscriptions.retrieve(subId);
    if (sub.status === 'canceled' || sub.status === 'incomplete_expired') return 'none';
    await stripe.subscriptions.update(subId, { metadata: { ...sub.metadata, zeno_note: 'account deleted' } });
    await stripe.subscriptions.cancel(subId, { invoice_now: false, prorate: false });
    return 'cancelled';
  } catch (e) {
    if ((e as { code?: string }).code === 'resource_missing') return 'none';
    console.error('cancel for deletion failed', subId, (e as Error).message);
    throw new ApiError(502, 'subscription_cancel_failed');
  }
}

/** Grant lifetime for a paid one-time Checkout session (idempotent). */
async function grantLifetime(env: Env, s: Stripe.Checkout.Session, mode: StripeMode): Promise<void> {
  const userId = s.metadata?.zeno_user_id ?? s.client_reference_id;
  if (!userId || s.metadata?.zeno_kind !== 'lifetime' || s.payment_status !== 'paid') return;
  const ref = typeof s.payment_intent === 'string' ? s.payment_intent : (s.payment_intent?.id ?? s.id);
  const customer = typeof s.customer === 'string' ? s.customer : (s.customer?.id ?? null);
  const { error } = await serviceClient(env)
    .from('entitlements')
    .upsert(
      {
        user_id: userId,
        tier: 'paid',
        source: 'stripe',
        status: 'active',
        current_period_end: null,
        lifetime: true,
        lifetime_payment_ref: ref,
        stripe_mode: mode,
        ...(customer ? { [customerColumn(mode)]: customer } : {}),
      },
      { onConflict: 'user_id' },
    );
  if (error) throw new ApiError(500, 'database_error');
  await stopRenewal(env, userId);
}

/** A fully refunded lifetime purchase takes lifetime away again. */
async function revokeLifetime(env: Env, charge: Stripe.Charge): Promise<void> {
  if (!charge.refunded) return; // partial refunds keep lifetime
  const ref = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
  if (!ref) return;
  const { error } = await serviceClient(env)
    .from('entitlements')
    .update({
      lifetime: false,
      lifetime_payment_ref: null,
      tier: 'free',
      status: 'canceled',
      current_period_end: null,
    })
    .eq('lifetime_payment_ref', ref)
    .eq('lifetime', true);
  if (error) throw new ApiError(500, 'database_error');
}

export function billingRoutes() {
  const app = new Hono<AppEnv>();

  /** Start Stripe Checkout for Plus, in the mode chosen in the admin portal. */
  app.post('/checkout', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const { interval } = await parseJson(
      c,
      z.object({ interval: z.enum(['monthly', 'yearly', 'lifetime']) }),
    );
    const lifetime = interval === 'lifetime';
    // The sale window is checked here, not just hidden in the app.
    if (lifetime && !saleOpen(await lifetimeSale(c.env))) throw badRequest('lifetime_not_on_sale');
    const mode = await modeForUser(c.env, user.id);
    if (!stripeKey(c.env, mode)) throw new ApiError(503, 'billing_not_configured');
    // The price is set by an owner in the admin portal and mirrored to Stripe.
    const row = (await loadPrices(c.env)).find((r) => r.period === interval);
    if (!row) throw new ApiError(503, 'price_not_set');
    const price = priceIdFor(row, mode) ?? (await syncPrice(c.env, row, mode));

    const svc = serviceClient(c.env);
    const { data: ent } = await svc
      .from('entitlements')
      .select('stripe_customer_id, stripe_customer_id_test, stripe_subscription_id, tier, status, lifetime')
      .eq('user_id', user.id)
      .maybeSingle();
    if (ent?.lifetime) throw badRequest('already_lifetime');
    // Subscribers may still move to lifetime (their subscription then stops renewing).
    if (!lifetime && ent?.stripe_subscription_id && LIVE.has(ent.status))
      throw badRequest('already_subscribed');

    const stripe = stripeClient(c.env, mode);
    let customer: string | null =
      (mode === 'test' ? ent?.stripe_customer_id_test : ent?.stripe_customer_id) ?? null;
    if (customer) {
      try {
        const found = await stripe.customers.retrieve(customer);
        if ('deleted' in found && found.deleted) customer = null;
      } catch (e) {
        if (e instanceof Stripe.errors.StripeInvalidRequestError) customer = null;
        else throw e;
      }
    }
    if (!customer) {
      const created = await stripe.customers.create(
        { email: user.email ?? undefined, metadata: { zeno_user_id: user.id } },
        { idempotencyKey: `customer-${mode}-${user.id}` },
      );
      customer = created.id;
      await svc
        .from('entitlements')
        .upsert({ user_id: user.id, [customerColumn(mode)]: customer }, { onConflict: 'user_id' });
    }
    const back = {
      success_url: `${c.env.APP_ORIGIN}/settings/plan?checkout=success`,
      cancel_url: `${c.env.APP_ORIGIN}/settings/plan?checkout=cancelled`,
    };
    if (lifetime) {
      const meta = { zeno_user_id: user.id, zeno_mode: mode, zeno_kind: 'lifetime' };
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        customer,
        line_items: [{ price, quantity: 1 }],
        allow_promotion_codes: true,
        client_reference_id: user.id,
        metadata: meta,
        payment_intent_data: { metadata: meta },
        invoice_creation: { enabled: true },
        // Checkout itself refuses payment once the window has closed.
        ...saleEndsSoon(await lifetimeSale(c.env)),
        ...back,
      });
      return c.json({ url: session.url });
    }
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer,
      line_items: [{ price, quantity: 1 }],
      allow_promotion_codes: true,
      client_reference_id: user.id,
      subscription_data: { metadata: { zeno_user_id: user.id, zeno_mode: mode } },
      ...back,
    });
    return c.json({ url: session.url });
  });

  /** Stripe customer portal (cancel, switch monthly/yearly, card, invoices), in the subscription's own mode. */
  app.post('/portal', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const { data: ent } = await serviceClient(c.env)
      .from('entitlements')
      .select('stripe_customer_id, stripe_customer_id_test, stripe_mode')
      .eq('user_id', user.id)
      .maybeSingle();
    const mode: StripeMode =
      ent?.stripe_mode === 'test'
        ? 'test'
        : ent?.stripe_mode === 'live'
          ? 'live'
          : await modeForUser(c.env, user.id);
    const customer = mode === 'test' ? ent?.stripe_customer_id_test : ent?.stripe_customer_id;
    if (!customer) throw badRequest('no_billing_account');
    const session = await stripeClient(c.env, mode).billingPortal.sessions.create({
      customer,
      return_url: `${c.env.APP_ORIGIN}/settings/plan`,
    });
    return c.json({ url: session.url });
  });

  return app;
}

/**
 * Stripe webhooks. Live and test mode each have their own endpoint secret; the
 * event is checked against both and handled in the mode whose secret matches.
 * Deduplicated by event id.
 */
export function stripeWebhook() {
  const app = new Hono<AppEnv>();
  app.post('/', async (c) => {
    const sig = c.req.header('stripe-signature');
    if (!sig) throw badRequest('missing_signature');
    const raw = await c.req.text();
    if (raw.length > 512 * 1024) throw new ApiError(413, 'too_large');

    let event: Stripe.Event | null = null;
    let mode: StripeMode | null = null;
    for (const m of configuredModes(c.env)) {
      const secret = webhookSecret(c.env, m);
      if (!secret) continue;
      try {
        event = await stripeClient(c.env, m).webhooks.constructEventAsync(
          raw,
          sig,
          secret,
          undefined,
          Stripe.createSubtleCryptoProvider(),
        );
        mode = m;
        break;
      } catch {
        /* try the other mode's secret */
      }
    }
    if (!event || !mode) throw badRequest('invalid_signature');
    if (event.livemode !== (mode === 'live')) throw badRequest('mode_mismatch');

    const stripe = stripeClient(c.env, mode);
    const svc = serviceClient(c.env);
    const { data: seen } = await svc.from('stripe_events').select('id').eq('id', event.id).maybeSingle();
    if (seen) return c.json({ received: true, duplicate: true });

    switch (event.type) {
      case 'checkout.session.completed': {
        const s = event.data.object;
        if (s.mode === 'subscription' && typeof s.subscription === 'string') {
          await syncSubscription(c.env, await stripe.subscriptions.retrieve(s.subscription), mode);
        } else if (s.mode === 'payment') {
          await grantLifetime(c.env, s, mode);
        }
        break;
      }
      // Bank transfers and PayNow can confirm later than the session completes.
      case 'checkout.session.async_payment_succeeded':
        await grantLifetime(c.env, event.data.object, mode);
        break;
      case 'charge.refunded':
        await revokeLifetime(c.env, event.data.object);
        break;
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'customer.subscription.paused':
      case 'customer.subscription.resumed':
        // Fetch the current state rather than trusting this (possibly out-of-order) snapshot.
        await syncSubscription(c.env, await stripe.subscriptions.retrieve(event.data.object.id), mode);
        break;
      default:
        break;
    }
    // Recorded only after successful handling, so Stripe's retries still get processed after a failure.
    const { error: logErr } = await svc.from('stripe_events').insert({ id: event.id, type: event.type });
    if (logErr && logErr.code !== '23505') throw new ApiError(500, 'database_error');
    return c.json({ received: true });
  });
  return app;
}
