-- Currency conversion. A bill keeps the receipt in the currency it was paid
-- in; when the group settles in another currency the bill also stores the rate
-- used (its date and source) and each person's converted share. Converted
-- shares are computed by the API (@zeno/core convertShares) and always add up
-- to the converted total. Nothing is ever re-converted later.

alter table public.bills
  add column fx_currency char(3) check (fx_currency ~ '^[A-Z]{3}$'),
  add column fx_rate numeric(24, 12) check (fx_rate > 0),
  add column fx_date date,
  add column fx_source text check (fx_source in ('reference', 'market', 'manual')),
  add column fx_total_cents bigint;

alter table public.bills
  add constraint bills_fx_complete check (
    (fx_currency is null) = (fx_rate is null)
    and (fx_currency is null) = (fx_total_cents is null)
    and (fx_currency is null) = (fx_source is null)
    and (fx_currency is null or fx_currency <> currency)
  );

alter table public.bill_participants add column fx_share_cents bigint;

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
      status = coalesce(p_bill ->> 'status', 'open')::public.bill_status,
      fx_currency = p_bill #>> '{fx,currency}',
      fx_rate = (p_bill #>> '{fx,rate}')::numeric,
      fx_date = (p_bill #>> '{fx,date}')::date,
      fx_source = p_bill #>> '{fx,source}',
      fx_total_cents = (p_bill #>> '{fx,totalCents}')::bigint
    where id = p_bill_id;
  else
    v_keep := '{}'::jsonb;
    insert into public.bills (id, owner_id, merchant, receipt_date, receipt_time, currency, subtotal_cents,
      total_cents, adjustments, category, split_mode, status, source_platform,
      fx_currency, fx_rate, fx_date, fx_source, fx_total_cents)
    values (v_id, p_owner, p_bill ->> 'merchant', (p_bill ->> 'receiptDate')::date, (p_bill ->> 'receiptTime')::time,
      coalesce(p_bill ->> 'currency', 'SGD'), (p_bill ->> 'subtotalCents')::bigint, (p_bill ->> 'totalCents')::bigint,
      coalesce(p_bill -> 'adjustments', '[]'::jsonb), p_bill ->> 'category',
      coalesce(p_bill ->> 'splitMode', 'items')::public.split_mode,
      coalesce(p_bill ->> 'status', 'open')::public.bill_status,
      coalesce(p_bill ->> 'platform', 'pwa')::public.platform,
      p_bill #>> '{fx,currency}', (p_bill #>> '{fx,rate}')::numeric, (p_bill #>> '{fx,date}')::date,
      p_bill #>> '{fx,source}', (p_bill #>> '{fx,totalCents}')::bigint);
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
        share_cents, items_cents, adjustments_cents, paid_at, fx_share_cents)
      values (coalesce((v_kept ->> 'id')::uuid, gen_random_uuid()), v_id, v_part ->> 'name',
        coalesce((v_part ->> 'colourIndex')::smallint, 0), (v_part ->> 'position')::smallint, v_user, v_status,
        (v_part ->> 'shareCents')::bigint, (v_part ->> 'itemsCents')::bigint, (v_part ->> 'adjustmentsCents')::bigint,
        case when (v_part ->> 'paid')::boolean then coalesce((v_kept ->> 'paid_at')::timestamptz, now())
             else null end,
        (v_part ->> 'fxShareCents')::bigint)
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

revoke execute on function public.save_bill(uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.save_bill(uuid, jsonb, uuid) to service_role;

-- History rows carry the converted amounts too (columns appended).
create or replace view public.my_bills
with (security_invoker = true)
as
select
  b.id as bill_id,
  b.merchant,
  b.receipt_date,
  b.created_at,
  b.currency,
  b.total_cents,
  b.status,
  b.owner_id,
  (b.owner_id = (select auth.uid())) as is_owner,
  me.id as my_participant_id,
  me.invite_status as my_invite_status,
  me.share_cents as my_share_cents,
  me.paid_at as my_paid_at,
  (select count(*) from public.bill_participants c where c.bill_id = b.id) as people,
  b.category,
  (
    select count(*)
    from public.bill_participants c
    where c.bill_id = b.id
      and c.paid_at is null
      and c.id is distinct from b.payer_participant_id
  ) as to_settle,
  (
    select o.display_name
    from public.bill_participants o
    where o.bill_id = b.id and o.user_id = b.owner_id
    limit 1
  ) as owner_name,
  b.fx_currency,
  b.fx_total_cents,
  me.fx_share_cents as my_fx_share_cents
from public.bills b
left join public.bill_participants me
  on me.bill_id = b.id and me.user_id = (select auth.uid());

grant select on public.my_bills to authenticated;
