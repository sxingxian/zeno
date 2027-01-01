-- Release 2: treats, whose discount, and one balance per friend.
--
-- Safe with the API already running: one new nullable column, save_bill and
-- my_bills replaced by versions that accept everything they accepted before,
-- and two functions only the API can call.

-- Someone's treat: {"who": [1], "by": [0, 2]}, people by their place on the bill.
-- (Whose discount it was travels with the charge itself, in bills.adjustments.)
alter table public.bills add column treat jsonb
  check (treat is null or (jsonb_typeof(treat) = 'object' and jsonb_typeof(treat -> 'who') = 'array'));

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
      treat = nullif(p_bill -> 'treat', 'null'::jsonb),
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
      total_cents, adjustments, treat, category, split_mode, status, source_platform,
      fx_currency, fx_rate, fx_date, fx_source, fx_total_cents)
    values (v_id, p_owner, p_bill ->> 'merchant', (p_bill ->> 'receiptDate')::date, (p_bill ->> 'receiptTime')::time,
      coalesce(p_bill ->> 'currency', 'SGD'), (p_bill ->> 'subtotalCents')::bigint, (p_bill ->> 'totalCents')::bigint,
      coalesce(p_bill -> 'adjustments', '[]'::jsonb), nullif(p_bill -> 'treat', 'null'::jsonb), p_bill ->> 'category',
      coalesce(p_bill ->> 'splitMode', 'items')::public.split_mode,
      coalesce(p_bill ->> 'status', 'open')::public.bill_status,
      coalesce(p_bill ->> 'platform', 'pwa')::public.platform,
      p_bill #>> '{fx,currency}', (p_bill #>> '{fx,rate}')::numeric, (p_bill #>> '{fx,date}')::date,
      p_bill #>> '{fx,source}', (p_bill #>> '{fx,totalCents}')::bigint);
  end if;

  for v_item in select * from jsonb_array_elements(p_bill -> 'items') loop
    insert into public.bill_items (bill_id, position, name, qty, total_cents, unit_price_cents, discount_cents)
    values (v_id, (v_item ->> 'position')::smallint, v_item ->> 'name', coalesce((v_item ->> 'qty')::smallint, 1),
      (v_item ->> 'totalCents')::bigint, (v_item ->> 'unitPriceCents')::bigint,
      coalesce((v_item ->> 'discountCents')::bigint, 0))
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
    insert into public.bill_allocations (bill_item_id, participant_id, portion_num, portion_den)
    values (v_item_ids[(v_alloc ->> 'item')::int + 1], v_part_ids[(v_alloc ->> 'participant')::int + 1],
      (v_alloc ->> 'num')::smallint, (v_alloc ->> 'den')::smallint);
  end loop;

  return v_id;
end;
$$;

revoke execute on function public.save_bill(uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.save_bill(uuid, jsonb, uuid) to service_role;

-- Someone who was treated, or whose voucher covered everything, has nothing to settle.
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
      and c.share_cents <> 0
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

-- ---------------------------------------------------------------------------
-- A claim link's receipt, changed by the payer while friends are tapping
-- (who is being treated, whose voucher it was). The API checks the contents.
-- ---------------------------------------------------------------------------
create or replace function public.set_bill_link_receipt(p_owner uuid, p_link uuid, p_receipt jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.bill_links := public.bill_link_for_update(p_link, p_owner);
begin
  if v_link.owner_id <> p_owner then
    raise exception 'link_closed' using errcode = 'P0002';
  end if;
  if v_link.state <> 'open' then
    raise exception 'bill_locked' using errcode = '22023';
  end if;
  if jsonb_array_length(p_receipt -> 'items') <> jsonb_array_length(v_link.receipt -> 'items') then
    raise exception 'link_changed' using errcode = '22023';
  end if;
  update public.bill_links set receipt = p_receipt, rev = rev + 1 where id = p_link;
end;
$$;

-- ---------------------------------------------------------------------------
-- What's between one person and each of their friends, a line per bill.
-- cents > 0: the friend pays them. cents < 0: they pay the friend.
-- Only bills they own or accepted, and only the two people on each line.
-- ---------------------------------------------------------------------------
create or replace function public.friend_lines(p_user uuid, p_settled boolean, p_limit integer default 1000)
returns table (
  participant_id uuid,
  bill_id uuid,
  merchant text,
  category text,
  day date,
  currency text,
  total_cents bigint,
  cents bigint,
  settled_at timestamptz,
  you_paid boolean,
  can_mark boolean,
  friend_ref uuid,
  friend_user uuid,
  friend_name text,
  friend_colour smallint
)
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select b.id, b.owner_id, b.merchant, b.category, b.created_at,
      coalesce(b.receipt_date, (b.created_at at time zone 'Asia/Singapore')::date) as day,
      b.currency, b.total_cents, b.fx_currency, b.fx_total_cents,
      me.id as me_id,
      coalesce(b.payer_participant_id, (
        select o.id from public.bill_participants o where o.bill_id = b.id and o.user_id = b.owner_id limit 1
      )) as payer_id
    from public.bill_participants me
    join public.bills b on b.id = me.bill_id
    where me.user_id = p_user and (b.owner_id = p_user or me.invite_status = 'accepted')
  ),
  lines as (
    -- They paid: everyone else on the bill.
    select m.*, p.id as line_id, p.id as friend_id, 1 as sign
    from mine m join public.bill_participants p on p.bill_id = m.id and p.id <> m.me_id
    where m.payer_id = m.me_id
    union all
    -- A friend paid: just their own line.
    select m.*, m.me_id, m.payer_id, -1 from mine m where m.payer_id <> m.me_id
  )
  select l.line_id, l.id, l.merchant, l.category, l.day,
    (case when l.fx_currency is not null and p.fx_share_cents is not null then l.fx_currency else l.currency end)::text,
    case when l.fx_currency is not null and p.fx_share_cents is not null then l.fx_total_cents else l.total_cents end,
    l.sign * (case when l.fx_currency is not null and p.fx_share_cents is not null then p.fx_share_cents else p.share_cents end),
    p.paid_at,
    l.sign = 1,
    l.owner_id = p_user or l.line_id = l.me_id,
    f.id, case when f.invite_status in ('accepted', 'pending') then f.user_id end, f.display_name, f.colour_index
  from lines l
  join public.bill_participants p on p.id = l.line_id
  join public.bill_participants f on f.id = l.friend_id
  where p.share_cents <> 0 and (p.paid_at is not null) = p_settled
  order by l.day desc, l.created_at desc
  limit least(greatest(p_limit, 1), 2000);
$$;

do $$
declare
  f text;
begin
  foreach f in array array['set_bill_link_receipt(uuid, uuid, jsonb)', 'friend_lines(uuid, boolean, integer)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;
