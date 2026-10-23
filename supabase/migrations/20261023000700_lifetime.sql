-- Lifetime Plus: bought once (Stripe one-time payment) during a sale window an
-- owner sets in the admin portal, or granted by a "lifetime" promo code.
-- A lifetime entitlement never expires and is never overwritten by
-- subscription webhooks. A full refund of the purchase takes it away again.

alter type public.promo_kind add value if not exists 'lifetime';

alter table public.entitlements
  add column lifetime boolean not null default false,
  -- Stripe PaymentIntent of the lifetime purchase (so a refund can be matched)
  add column lifetime_payment_ref text;

alter table public.entitlements
  add constraint entitlements_lifetime_paid check (not lifetime or tier = 'paid');

-- A one-time "lifetime" price sits next to monthly and yearly.
alter table public.plan_prices drop constraint if exists plan_prices_period_check;
alter table public.plan_prices
  add constraint plan_prices_period_check check (period in ('monthly', 'yearly', 'lifetime'));

-- When lifetime can be bought: {"starts_at": ISO, "ends_at": ISO | null}. No row = not on sale.
-- (Written by the API only, like every app_settings row.)

-- Promo redemption, now aware of lifetime.
create or replace function public.redeem_promo(p_user uuid, p_code_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_promo public.promo_codes;
  v_lifetime boolean;
begin
  select * into v_promo from public.promo_codes where code_hash = p_code_hash for update;
  if not found or not v_promo.active or (v_promo.expires_at is not null and v_promo.expires_at < now())
     or (v_promo.max_redemptions is not null and v_promo.redeemed_count >= v_promo.max_redemptions) then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;

  select e.lifetime into v_lifetime from public.entitlements e where e.user_id = p_user;
  if coalesce(v_lifetime, false) then
    -- Nothing to add: don't use up the code.
    return jsonb_build_object('ok', false, 'reason', 'already_lifetime');
  end if;

  begin
    insert into public.promo_redemptions (promo_id, user_id) values (v_promo.id, p_user);
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'already_used');
  end;
  update public.promo_codes set redeemed_count = redeemed_count + 1 where id = v_promo.id;

  if v_promo.kind::text = 'lifetime' then
    insert into public.entitlements (user_id, tier, source, status, current_period_end, lifetime)
    values (p_user, 'paid', 'promo', 'active', null, true)
    on conflict (user_id) do update set
      tier = 'paid',
      source = 'promo',
      status = 'active',
      current_period_end = null,
      lifetime = true,
      lifetime_payment_ref = null;
  elsif v_promo.kind in ('months_free', 'tier_upgrade') then
    insert into public.entitlements (user_id, tier, source, status, current_period_end)
    values (p_user, 'paid', 'promo', 'active', now() + make_interval(months => v_promo.value))
    on conflict (user_id) do update set
      tier = 'paid',
      source = case when public.entitlements.source = 'stripe' and public.entitlements.status = 'active'
                    then public.entitlements.source else 'promo' end,
      status = 'active',
      current_period_end = greatest(coalesce(public.entitlements.current_period_end, now()), now())
                           + make_interval(months => v_promo.value);
  end if;
  return jsonb_build_object('ok', true, 'kind', v_promo.kind, 'value', v_promo.value);
end;
$$;

revoke execute on function public.redeem_promo(uuid, text) from public, anon, authenticated;
grant execute on function public.redeem_promo(uuid, text) to service_role;

-- Overview: lifetime members counted on their own as well.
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
    'lifetime', (select count(*) from public.entitlements
             where lifetime and status = 'active' and stripe_mode is distinct from 'test'),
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
grant execute on function public.admin_overview() to service_role;
