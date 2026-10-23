-- Zeno · Plus pricing managed in the admin portal and mirrored to Stripe.
--
-- The API (service role) is the only writer: an owner sets the amount in the
-- admin portal, the API creates a new Stripe Price (prices are immutable),
-- archives the previous one and stores the new id here. Existing subscribers
-- stay on the price they signed up with until they change plan.

create table public.plan_prices (
  period text primary key check (period in ('monthly', 'yearly')),
  amount_cents integer not null check (amount_cents between 100 and 10000000),
  currency text not null default 'SGD' check (currency ~ '^[A-Z]{3}$'),
  -- Stripe ids are per mode (test keys and live keys see different objects)
  stripe_price_id text,
  stripe_price_id_test text,
  synced_at timestamptz,
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create table public.stripe_products (
  mode text primary key check (mode in ('test', 'live')),
  product_id text not null,
  created_at timestamptz not null default now()
);

alter table public.plan_prices enable row level security;
alter table public.stripe_products enable row level security;
grant all on public.plan_prices, public.stripe_products to service_role;
-- No client grants: the public price list is served by the API.

-- No starting prices: Plus can't be bought until an owner sets them in the
-- admin portal (Plus pricing).

-- Stripe live and test modes (same model as Zyra). Both keys can be set at once;
-- an owner chooses which mode new checkouts use, for everyone or for staff only.
-- Customers and subscriptions stay in the mode they were made in.
alter table public.entitlements
  add column stripe_mode text check (stripe_mode in ('test', 'live')),
  add column stripe_customer_id_test text unique;

insert into public.app_settings (key, value)
values ('stripe_mode', '{"mode": "live", "audience": "everyone"}'::jsonb)
on conflict (key) do nothing;

-- Paid counts leave out test purchases.
create or replace function public.admin_overview()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'users', (select count(*) from public.entitlements),
    'paid', (select count(*) from public.entitlements
             where tier = 'paid' and status in ('active', 'trialing', 'past_due') and stripe_mode is distinct from 'test'),
    'paid_test', (select count(*) from public.entitlements
             where tier = 'paid' and status in ('active', 'trialing', 'past_due') and stripe_mode = 'test'),
    'bills_7d', (select count(*) from public.bills where created_at > now() - interval '7 days'),
    'scans_today', (select coalesce(jsonb_object_agg(platform, n), '{}'::jsonb) from (
        select platform, count(*) as n from public.scan_events
        where created_at >= (date_trunc('day', now() at time zone 'Asia/Singapore') at time zone 'Asia/Singapore')
        group by platform) s),
    'outcomes_7d', (select coalesce(jsonb_object_agg(outcome, n), '{}'::jsonb) from (
        select outcome, count(*) as n from public.scan_events
        where created_at > now() - interval '7 days' group by outcome) o),
    'median_latency_ms_7d', (select percentile_cont(0.5) within group (order by latency_ms)
        from public.scan_events where created_at > now() - interval '7 days' and latency_ms is not null),
    'open_pdpa', (select count(*) from public.pdpa_requests where status in ('received', 'in_progress'))
  );
$$;
revoke execute on function public.admin_overview() from public, anon, authenticated;
