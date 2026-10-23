-- Zeno · functions used by the API Worker (service role only).

-- Stripe webhook idempotency
create table public.stripe_events (
  id text primary key,
  type text not null,
  received_at timestamptz not null default now()
);
alter table public.stripe_events enable row level security;
grant all on public.stripe_events to service_role;

-- Save a bill and everything under it in one transaction.
-- Shares are computed by the API with @zeno/core and passed in; the owner is
-- the authenticated user the API verified. Replaces children when p_bill_id is given.
create or replace function public.save_bill(p_owner uuid, p_bill jsonb, p_bill_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := coalesce(p_bill_id, gen_random_uuid());
  v_item jsonb;
  v_part jsonb;
  v_alloc jsonb;
  v_item_ids uuid[] := '{}';
  v_part_ids uuid[] := '{}';
  v_payer uuid;
  v_existing_owner uuid;
  v_keep jsonb;
  v_invites jsonb := '[]'::jsonb;
begin
  if p_bill_id is not null then
    select owner_id into v_existing_owner from public.bills where id = p_bill_id for update;
    if not found or v_existing_owner <> p_owner then
      raise exception 'not_found' using errcode = 'P0002';
    end if;
    -- keep linked users, their invite state and ids when the owner edits a bill.
    -- Matched by participant id (sent back by the app), never by position, so
    -- removing or reordering people can't hand one person's link to another.
    select coalesce(jsonb_object_agg(id::text, jsonb_build_object(
      'user_id', user_id, 'invite_status', invite_status, 'paid_at', paid_at, 'id', id)), '{}'::jsonb)
    into v_keep from public.bill_participants where bill_id = p_bill_id;
    -- pending email invites survive an edit
    select coalesce(jsonb_agg(to_jsonb(bi)), '[]'::jsonb) into v_invites
    from public.bill_invites bi join public.bill_participants bp on bp.id = bi.participant_id
    where bp.bill_id = p_bill_id;
    delete from public.bill_allocations a using public.bill_items i where a.bill_item_id = i.id and i.bill_id = p_bill_id;
    delete from public.bill_items where bill_id = p_bill_id;
    update public.bills set payer_participant_id = null where id = p_bill_id;
    delete from public.bill_participants where bill_id = p_bill_id;
    update public.bills set
      merchant = p_bill ->> 'merchant',
      receipt_date = (p_bill ->> 'receiptDate')::date,
      receipt_time = (p_bill ->> 'receiptTime')::time,
      currency = coalesce(p_bill ->> 'currency', 'SGD'),
      subtotal_cents = (p_bill ->> 'subtotalCents')::bigint,
      total_cents = (p_bill ->> 'totalCents')::bigint,
      adjustments = coalesce(p_bill -> 'adjustments', '[]'::jsonb),
      category = p_bill ->> 'category',
      split_mode = coalesce(p_bill ->> 'splitMode', 'items')::public.split_mode,
      status = coalesce(p_bill ->> 'status', 'open')::public.bill_status
    where id = p_bill_id;
  else
    v_keep := '{}'::jsonb;
    insert into public.bills (id, owner_id, merchant, receipt_date, receipt_time, currency, subtotal_cents,
      total_cents, adjustments, category, split_mode, status, source_platform)
    values (v_id, p_owner, p_bill ->> 'merchant', (p_bill ->> 'receiptDate')::date, (p_bill ->> 'receiptTime')::time,
      coalesce(p_bill ->> 'currency', 'SGD'), (p_bill ->> 'subtotalCents')::bigint, (p_bill ->> 'totalCents')::bigint,
      coalesce(p_bill -> 'adjustments', '[]'::jsonb), p_bill ->> 'category',
      coalesce(p_bill ->> 'splitMode', 'items')::public.split_mode,
      coalesce(p_bill ->> 'status', 'open')::public.bill_status,
      coalesce(p_bill ->> 'platform', 'pwa')::public.platform);
  end if;

  for v_item in select * from jsonb_array_elements(p_bill -> 'items') loop
    insert into public.bill_items (bill_id, position, name, qty, total_cents, unit_price_cents)
    values (v_id, (v_item ->> 'position')::smallint, v_item ->> 'name', coalesce((v_item ->> 'qty')::smallint, 1),
      (v_item ->> 'totalCents')::bigint, (v_item ->> 'unitPriceCents')::bigint)
    returning id into v_payer; -- reuse variable temporarily
    v_item_ids := v_item_ids || v_payer;
  end loop;
  v_payer := null;

  for v_part in select * from jsonb_array_elements(p_bill -> 'participants') loop
    declare
      v_kept jsonb := case when v_part ->> 'id' is null then null else v_keep -> (v_part ->> 'id') end;
      v_user uuid := case
        when (v_part ->> 'isOwner')::boolean then p_owner
        when v_kept is not null and v_kept ->> 'user_id' is not null then (v_kept ->> 'user_id')::uuid
        else null end;
      v_status public.invite_status := case
        when (v_part ->> 'isOwner')::boolean then 'accepted'
        when v_kept is not null and v_kept ->> 'user_id' is not null then (v_kept ->> 'invite_status')::public.invite_status
        else 'none' end;
      v_pid uuid;
    begin
      insert into public.bill_participants (id, bill_id, display_name, colour_index, position, user_id, invite_status,
        share_cents, items_cents, adjustments_cents, paid_at)
      values (coalesce((v_kept ->> 'id')::uuid, gen_random_uuid()), v_id, v_part ->> 'name',
        coalesce((v_part ->> 'colourIndex')::smallint, 0), (v_part ->> 'position')::smallint, v_user, v_status,
        (v_part ->> 'shareCents')::bigint, (v_part ->> 'itemsCents')::bigint, (v_part ->> 'adjustmentsCents')::bigint,
        case when (v_part ->> 'paid')::boolean then coalesce((v_kept ->> 'paid_at')::timestamptz, now())
             else null end)
      returning id into v_pid;
      v_part_ids := v_part_ids || v_pid;
      if (v_part ->> 'isPayer')::boolean then v_payer := v_pid; end if;
    end;
  end loop;

  update public.bills set payer_participant_id = v_payer where id = v_id;

  insert into public.bill_invites (id, participant_id, email, token_hash, created_by, expires_at, resolved_at, created_at)
  select (i ->> 'id')::uuid, (i ->> 'participant_id')::uuid, i ->> 'email', i ->> 'token_hash', (i ->> 'created_by')::uuid,
         (i ->> 'expires_at')::timestamptz, (i ->> 'resolved_at')::timestamptz, (i ->> 'created_at')::timestamptz
  from jsonb_array_elements(v_invites) i
  where exists (select 1 from public.bill_participants p where p.id = (i ->> 'participant_id')::uuid);

  for v_alloc in select * from jsonb_array_elements(p_bill -> 'allocations') loop
    insert into public.bill_allocations (bill_item_id, participant_id)
    values (v_item_ids[(v_alloc ->> 'item')::int + 1], v_part_ids[(v_alloc ->> 'participant')::int + 1]);
  end loop;

  return v_id;
end;
$$;

-- Look up an account by email without exposing auth.users to clients.
create or replace function public.find_user_id_by_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select u.id from auth.users u
  where lower(u.email) = lower(trim(p_email)) and coalesce(u.is_anonymous, false) = false
  limit 1;
$$;

-- Admin overview counts (no personal data).
create or replace function public.admin_overview()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'users', (select count(*) from public.entitlements),
    'paid', (select count(*) from public.entitlements where tier = 'paid' and status in ('active', 'trialing', 'past_due')),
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

-- Redeem a promo code atomically.
create or replace function public.redeem_promo(p_user uuid, p_code_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_promo public.promo_codes;
begin
  select * into v_promo from public.promo_codes where code_hash = p_code_hash for update;
  if not found or not v_promo.active or (v_promo.expires_at is not null and v_promo.expires_at < now())
     or (v_promo.max_redemptions is not null and v_promo.redeemed_count >= v_promo.max_redemptions) then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;
  begin
    insert into public.promo_redemptions (promo_id, user_id) values (v_promo.id, p_user);
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'already_used');
  end;
  update public.promo_codes set redeemed_count = redeemed_count + 1 where id = v_promo.id;
  if v_promo.kind in ('months_free', 'tier_upgrade') then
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

revoke execute on function public.save_bill(uuid, jsonb, uuid) from public, anon, authenticated;
revoke execute on function public.find_user_id_by_email(text) from public, anon, authenticated;
revoke execute on function public.admin_overview() from public, anon, authenticated;
revoke execute on function public.redeem_promo(uuid, text) from public, anon, authenticated;
grant execute on function public.save_bill(uuid, jsonb, uuid) to service_role;
grant execute on function public.find_user_id_by_email(text) to service_role;
grant execute on function public.admin_overview() to service_role;
grant execute on function public.redeem_promo(uuid, text) to service_role;
