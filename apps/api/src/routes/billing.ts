import { Hono } from 'hono';
import Stripe from 'stripe';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { assertMfa, requireUser } from '../lib/auth';
import { ApiError, badRequest, parseJson } from '../lib/http';
import { burst } from '../lib/limits';
import { serviceClient } from '../lib/supabase';

export function stripeClient(env: Env): Stripe {
  return new Stripe(env.STRIPE_SECRET_KEY, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 2,
    timeout: 15_000,
  });
}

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

/** Mirror a Stripe subscription into the entitlements table (idempotent). */
export async function syncSubscription(env: Env, sub: Stripe.Subscription): Promise<void> {
  const userId = sub.metadata?.zeno_user_id;
  if (!userId) return;
  const status = STATUS_MAP[sub.status] ?? 'expired';
  const item = sub.items.data[0];
  const periodEnd = item?.current_period_end ?? null;
  const live = status === 'active' || status === 'trialing' || status === 'past_due';
  await serviceClient(env)
    .from('entitlements')
    .upsert(
      {
        user_id: userId,
        tier: live ? 'paid' : 'free',
        source: 'stripe',
        status,
        current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
        stripe_customer_id: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
        stripe_subscription_id: sub.id,
      },
      { onConflict: 'user_id' },
    );
}

export function billingRoutes() {
  const app = new Hono<AppEnv>();

  /** Start Stripe Checkout for Plus. */
  app.post('/checkout', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const { interval } = await parseJson(c, z.object({ interval: z.enum(['monthly', 'yearly']) }));
    const price = interval === 'monthly' ? c.env.STRIPE_PRICE_MONTHLY : c.env.STRIPE_PRICE_YEARLY;
    if (!price?.startsWith('price_')) throw new ApiError(503, 'billing_not_configured');
    const svc = serviceClient(c.env);
    const { data: ent } = await svc.from('entitlements').select('stripe_customer_id, tier, status').eq('user_id', user.id).maybeSingle();
    if (ent?.tier === 'paid' && ent.status === 'active') throw badRequest('already_subscribed');

    const stripe = stripeClient(c.env);
    let customer = ent?.stripe_customer_id ?? null;
    if (!customer) {
      const created = await stripe.customers.create(
        { email: user.email ?? undefined, metadata: { zeno_user_id: user.id } },
        { idempotencyKey: `customer-${user.id}` },
      );
      customer = created.id;
      await svc.from('entitlements').upsert({ user_id: user.id, stripe_customer_id: customer }, { onConflict: 'user_id' });
    }
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer,
      line_items: [{ price, quantity: 1 }],
      allow_promotion_codes: true,
      client_reference_id: user.id,
      subscription_data: { metadata: { zeno_user_id: user.id } },
      success_url: `${c.env.APP_ORIGIN}/settings/plan?checkout=success`,
      cancel_url: `${c.env.APP_ORIGIN}/settings/plan?checkout=cancelled`,
    });
    return c.json({ url: session.url });
  });

  /** Stripe customer portal: change plan, update card, cancel, invoices. */
  app.post('/portal', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const { data: ent } = await serviceClient(c.env).from('entitlements').select('stripe_customer_id').eq('user_id', user.id).maybeSingle();
    if (!ent?.stripe_customer_id) throw badRequest('no_billing_account');
    const session = await stripeClient(c.env).billingPortal.sessions.create({
      customer: ent.stripe_customer_id,
      return_url: `${c.env.APP_ORIGIN}/settings/plan`,
    });
    return c.json({ url: session.url });
  });

  return app;
}

/** Stripe webhooks: signature-verified, deduplicated by event id. */
export function stripeWebhook() {
  const app = new Hono<AppEnv>();
  app.post('/', async (c) => {
    const sig = c.req.header('stripe-signature');
    if (!sig) throw badRequest('missing_signature');
    const raw = await c.req.text();
    if (raw.length > 512 * 1024) throw new ApiError(413, 'too_large');
    const stripe = stripeClient(c.env);
    let event: Stripe.Event;
    try {
      event = await stripe.webhooks.constructEventAsync(raw, sig, c.env.STRIPE_WEBHOOK_SECRET, undefined, Stripe.createSubtleCryptoProvider());
    } catch {
      throw badRequest('invalid_signature');
    }
    const svc = serviceClient(c.env);
    const { data: seen } = await svc.from('stripe_events').select('id').eq('id', event.id).maybeSingle();
    if (seen) return c.json({ received: true, duplicate: true });

    switch (event.type) {
      case 'checkout.session.completed': {
        const s = event.data.object;
        if (s.mode === 'subscription' && typeof s.subscription === 'string') {
          await syncSubscription(c.env, await stripe.subscriptions.retrieve(s.subscription));
        }
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'customer.subscription.paused':
      case 'customer.subscription.resumed':
        await syncSubscription(c.env, event.data.object);
        break;
      default:
        break;
    }
    // Recorded only after successful handling, so Stripe's retries still get processed after a failure.
    await svc.from('stripe_events').insert({ id: event.id, type: event.type });
    return c.json({ received: true });
  });
  return app;
}
