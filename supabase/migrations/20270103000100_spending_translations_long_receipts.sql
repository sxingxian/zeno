-- Release 3: what you really spend by item, translated items, long receipts.
--
-- Safe with the API already running: new nullable columns, save_bill replaced by
-- a version that accepts everything it accepted before, and new tables and
-- functions only the API can use.

-- ------------------------------------------------------------------ translations
-- The item's name as printed, when `name` is a translation of it.
alter table public.bill_items add column printed_name text
  check (printed_name is null or char_length(printed_name) between 1 and 120);
-- {"to": "en", "merchant": "the shop's printed name"} while the names are translated.
alter table public.bills add column translation jsonb
  check (translation is null or (jsonb_typeof(translation) = 'object' and translation ->> 'to' in ('en', 'zh', 'ms')));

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
      translation = nullif(p_bill -> 'translation', 'null'::jsonb),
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
      total_cents, adjustments, treat, translation, category, split_mode, status, source_platform,
      fx_currency, fx_rate, fx_date, fx_source, fx_total_cents)
    values (v_id, p_owner, p_bill ->> 'merchant', (p_bill ->> 'receiptDate')::date, (p_bill ->> 'receiptTime')::time,
      coalesce(p_bill ->> 'currency', 'SGD'), (p_bill ->> 'subtotalCents')::bigint, (p_bill ->> 'totalCents')::bigint,
      coalesce(p_bill -> 'adjustments', '[]'::jsonb), nullif(p_bill -> 'treat', 'null'::jsonb),
      nullif(p_bill -> 'translation', 'null'::jsonb), p_bill ->> 'category',
      coalesce(p_bill ->> 'splitMode', 'items')::public.split_mode,
      coalesce(p_bill ->> 'status', 'open')::public.bill_status,
      coalesce(p_bill ->> 'platform', 'pwa')::public.platform,
      p_bill #>> '{fx,currency}', (p_bill #>> '{fx,rate}')::numeric, (p_bill #>> '{fx,date}')::date,
      p_bill #>> '{fx,source}', (p_bill #>> '{fx,totalCents}')::bigint);
  end if;

  for v_item in select * from jsonb_array_elements(p_bill -> 'items') loop
    insert into public.bill_items (bill_id, position, name, qty, total_cents, unit_price_cents, discount_cents, printed_name)
    values (v_id, (v_item ->> 'position')::smallint, v_item ->> 'name', coalesce((v_item ->> 'qty')::smallint, 1),
      (v_item ->> 'totalCents')::bigint, (v_item ->> 'unitPriceCents')::bigint,
      coalesce((v_item ->> 'discountCents')::bigint, 0), nullif(v_item ->> 'printed', ''))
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

-- How many receipts someone had translated today. Translating uses the same daily AI allowance as scanning.
create table public.translation_usage (
  user_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  used integer not null default 0,
  primary key (user_id, day)
);
alter table public.translation_usage enable row level security;

/* Counts one translation, unless today's are used up. */
create function public.take_translation(p_user uuid, p_max integer) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_day date := (now() at time zone 'Asia/Singapore')::date;
begin
  delete from public.translation_usage where user_id = p_user and day < v_day;
  insert into public.translation_usage as t (user_id, day, used) values (p_user, v_day, 1)
  on conflict (user_id, day) do update set used = t.used + 1 where t.used < p_max;
  return found;
end;
$$;

-- ------------------------------------------------------------------ long receipts
-- One scan that takes several photos. Only how many photos it has used: nothing that was read, and no photo.
create table public.long_scans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  photos smallint not null default 1,
  max_photos smallint not null check (max_photos between 2 and 4),
  created_at timestamptz not null default now()
);
create index long_scans_user_idx on public.long_scans (user_id);
create index long_scans_created_idx on public.long_scans (created_at);
alter table public.long_scans enable row level security;

create function public.start_long_scan(p_user uuid, p_max integer) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  -- Nobody is still photographing a receipt from yesterday.
  delete from public.long_scans where created_at < now() - interval '1 day';
  insert into public.long_scans (user_id, max_photos) values (p_user, p_max) returning id into v_id;
  return v_id;
end;
$$;

/* Uses one more photo of a scan that was already counted. Null when it isn't theirs, is over an hour old, or is used up. */
create function public.take_scan_photo(p_id uuid, p_user uuid) returns integer
language sql security definer set search_path = '' as $$
  update public.long_scans set photos = photos + 1
  where id = p_id and user_id = p_user and photos < max_photos and created_at > now() - interval '1 hour'
  returning (max_photos - photos)::integer;
$$;

/* The reader failed, so the photo isn't used up. */
create function public.return_scan_photo(p_id uuid, p_user uuid) returns void
language sql security definer set search_path = '' as $$
  update public.long_scans set photos = greatest(1, photos - 1) where id = p_id and user_id = p_user;
$$;

insert into public.app_settings (key, value) values ('scan_max_photos', '4'::jsonb) on conflict (key) do nothing;

-- ------------------------------------------------------------------ spending
-- Where someone moved an item: on one bill, or (no bill) everywhere.
create table public.item_kinds (
  user_id uuid not null references public.profiles (id) on delete cascade,
  bill_id uuid references public.bills (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  kind text not null check (kind in (
    'meals', 'coffee', 'soft', 'alcohol', 'dessert', 'groceries', 'household', 'clothes', 'transport', 'travel', 'fun', 'other'
  )),
  updated_at timestamptz not null default now(),
  unique nulls not distinct (user_id, bill_id, name)
);
create index item_kinds_bill_idx on public.item_kinds (bill_id);
alter table public.item_kinds enable row level security;

create function public.set_item_kind(p_user uuid, p_name text, p_kind text, p_bill uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_bill is not null and not exists (
    select 1 from public.bill_participants p join public.bills b on b.id = p.bill_id
    where p.bill_id = p_bill and p.user_id = p_user and (b.owner_id = p_user or p.invite_status = 'accepted')
  ) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  -- "Every one of them" means every one of them.
  if p_bill is null then
    delete from public.item_kinds where user_id = p_user and name = p_name and bill_id is not null;
  end if;
  insert into public.item_kinds (user_id, bill_id, name, kind) values (p_user, p_bill, p_name, p_kind)
  on conflict (user_id, bill_id, name) do update set kind = excluded.kind, updated_at = now();
  if (select count(*) from public.item_kinds where user_id = p_user) > 2000 then
    raise exception 'too_many_kinds' using errcode = '22023';
  end if;
end;
$$;

/*
 * The bills someone was on between two days: what each came to, what was
 * theirs, and (p_lines) what they had. Shares are the saved ones, so this
 * always agrees with the bills. `cents` on a line is their part of it before
 * charges; the app lays their share over the lines in proportion.
 */
create function public.spending_bills(p_user uuid, p_from date, p_to date, p_lines boolean, p_limit integer default 1000)
returns table (
  id uuid,
  merchant text,
  day date,
  category text,
  currency text,
  total_cents bigint,
  mine_cents bigint,
  treating_cents bigint,
  receipt_currency text,
  lines jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select b.id, b.merchant, b.category, b.currency, b.total_cents, b.fx_currency, b.fx_total_cents, b.treat, b.split_mode,
      coalesce(b.receipt_date, (b.created_at at time zone 'Asia/Singapore')::date) as day,
      me.id as me_id, me.position as seat, me.share_cents, me.items_cents, me.fx_share_cents,
      (b.fx_currency is not null and b.fx_total_cents is not null and me.fx_share_cents is not null) as converted
    from public.bill_participants me
    join public.bills b on b.id = me.bill_id
    where me.user_id = p_user and (b.owner_id = p_user or me.invite_status = 'accepted')
      and coalesce(b.receipt_date, (b.created_at at time zone 'Asia/Singapore')::date) >= p_from
      and coalesce(b.receipt_date, (b.created_at at time zone 'Asia/Singapore')::date) < p_to
    order by day desc, b.created_at desc
    limit least(greatest(p_limit, 1), 2000)
  ),
  sums as (
    select m.*,
      (select count(*) from public.bill_participants p where p.bill_id = m.id) as people,
      (select coalesce(sum(i.total_cents), 0) from public.bill_items i where i.bill_id = m.id) as items_total
    from mine m
  )
  select s.id, s.merchant, s.day, s.category,
    (case when s.converted then s.fx_currency else s.currency end)::text,
    case when s.converted then s.fx_total_cents else s.total_cents end,
    greatest(0, case when s.converted then s.fx_share_cents else s.share_cents end),
    -- Paying for friends: what their share holds beyond their own items and their part of the charges.
    case
      when s.treat is null or s.share_cents <= 0 or (s.treat -> 'who') @> to_jsonb(s.seat)
        or (s.treat -> 'by' is not null and not (s.treat -> 'by') @> to_jsonb(s.seat)) then 0
      else greatest(0, least(s.share_cents, s.share_cents - case
          when s.split_mode = 'even' then round(s.total_cents::numeric / greatest(s.people, 1))
          when s.items_total = 0 then 0
          else round(s.items_cents::numeric * s.total_cents / s.items_total) end))
        * (case when s.converted then s.fx_share_cents::numeric / s.share_cents else 1 end)
    end::bigint,
    s.currency::text,
    case when not p_lines or s.share_cents <= 0 then null else (
      select coalesce(jsonb_agg(jsonb_build_object(
        'name', i.name,
        'qty', i.qty,
        'cents', greatest(0, round(i.total_cents * f.part)),
        'eachCents', round((i.total_cents + i.discount_cents)::numeric / greatest(i.qty, 1)),
        'alone', f.alone,
        'count', f.cnt
      ) order by i.position), '[]'::jsonb)
      from public.bill_items i
      cross join lateral (
        select
          case when s.split_mode = 'even' then 1::numeric / greatest(s.people, 1)
            when a.participant_id is null then null
            when a.portion_num is not null then a.portion_num::numeric / a.portion_den
            else greatest(0, 1 - t.fixed) / greatest(t.equal, 1) end as part,
          case when s.split_mode = 'even' then s.people = 1 else t.everyone = 1 end as alone,
          case when a.portion_num is not null and a.portion_den = i.qty then a.portion_num end as cnt
        from (select
            count(*) as everyone,
            count(*) filter (where x.portion_num is null) as equal,
            coalesce(sum(x.portion_num::numeric / x.portion_den), 0) as fixed
          from public.bill_allocations x where x.bill_item_id = i.id) t
        left join public.bill_allocations a on a.bill_item_id = i.id and a.participant_id = s.me_id
      ) f
      where i.bill_id = s.id and f.part is not null
    ) end
  from sums s
  order by s.day desc;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'take_translation(uuid, integer)',
    'start_long_scan(uuid, integer)',
    'take_scan_photo(uuid, uuid)',
    'return_scan_photo(uuid, uuid)',
    'set_item_kind(uuid, text, text, uuid)',
    'spending_bills(uuid, date, date, boolean, integer)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;
revoke all on public.translation_usage, public.long_scans, public.item_kinds from anon, authenticated;
grant select, insert, update, delete on public.translation_usage, public.long_scans, public.item_kinds to service_role;
