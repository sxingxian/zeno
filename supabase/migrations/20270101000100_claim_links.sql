-- Claim links: friends open a link, pick their name and tap what they had. No
-- account needed. Plus uneven portions ("2 of 3 beers", "half the cake").
--
-- A bill being claimed lives in its own tables until the payer locks it; only
-- then is it saved as a bill, through save_bill like any other. So unfinished
-- bills never show up in history totals, reports or anyone's spending.
--
-- Nothing here is readable by clients. Every read and write goes through the
-- API with the service role, which checks the link's token first. The token is
-- never stored, only its SHA-256.

-- ---------------------------------------------------------------------------
-- Uneven portions on saved bills. Both null = shares the rest of the line equally.
-- ---------------------------------------------------------------------------
alter table public.bill_allocations
  add column portion_num smallint,
  add column portion_den smallint,
  add constraint bill_allocations_portion_valid check (
    (portion_num is null and portion_den is null)
    or (portion_num is not null and portion_den is not null
        and portion_num >= 1 and portion_den between 1 and 999 and portion_num <= portion_den)
  );

-- save_bill as before, now storing portions.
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

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.bill_links (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  -- Set once locked. Deleting the bill closes the link.
  bill_id uuid unique references public.bills (id) on delete cascade,
  token_hash text not null unique check (char_length(token_hash) = 64),
  state text not null default 'open' check (state in ('open', 'locked')),
  -- The checked receipt while it's being claimed; emptied when locked (the bill has it then).
  receipt jsonb not null check (jsonb_typeof(receipt) = 'object'),
  -- Goes up with every change, so the payer can't lock a version they haven't seen.
  rev integer not null default 1,
  expires_at timestamptz not null default now() + interval '30 days',
  locked_at timestamptz,
  created_at timestamptz not null default now()
);
create index bill_links_owner_idx on public.bill_links (owner_id, created_at desc);
create index bill_links_expires_idx on public.bill_links (expires_at);

create table public.bill_link_people (
  id uuid primary key default gen_random_uuid(),
  link_id uuid not null references public.bill_links (id) on delete cascade,
  position smallint not null,
  name text not null check (char_length(name) between 1 and 40),
  colour_index smallint not null default 0 check (colour_index between 0 and 11),
  is_owner boolean not null default false,
  is_payer boolean not null default false,
  -- The session (guest or account) using this name. Never shown to anyone.
  joined_by uuid references public.profiles (id) on delete set null,
  self_added boolean not null default false,
  done_at timestamptz,
  said_paid_at timestamptz,
  -- Who to send a Zeno request to once the bill is saved; cleared when locked.
  request jsonb,
  -- Their line on the saved bill. Not a foreign key: editing a bill re-creates its lines with the same ids.
  participant_id uuid,
  unique (link_id, position)
);
create unique index bill_link_people_seat_idx on public.bill_link_people (link_id, joined_by) where joined_by is not null;

create table public.bill_link_picks (
  link_id uuid not null references public.bill_links (id) on delete cascade,
  item_index smallint not null check (item_index between 0 and 199),
  person_id uuid not null references public.bill_link_people (id) on delete cascade,
  portion_num smallint,
  portion_den smallint,
  primary key (person_id, item_index),
  check (
    (portion_num is null and portion_den is null)
    or (portion_num is not null and portion_den is not null
        and portion_num >= 1 and portion_den between 1 and 999 and portion_num <= portion_den)
  )
);
create index bill_link_picks_link_idx on public.bill_link_picks (link_id, item_index);

alter table public.bill_links enable row level security;
alter table public.bill_link_people enable row level security;
alter table public.bill_link_picks enable row level security;
revoke all on public.bill_links, public.bill_link_people, public.bill_link_picks from public, anon, authenticated;
grant all on public.bill_links, public.bill_link_people, public.bill_link_picks to service_role;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- Locks the link's row (so two people can't take the last beer at once) and
-- checks it's still usable. Owners can keep working on an expired link.
create or replace function public.bill_link_for_update(p_link uuid, p_actor uuid)
returns public.bill_links
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.bill_links;
begin
  select * into v from public.bill_links where id = p_link for update;
  if not found or (v.owner_id <> p_actor and v.expires_at <= now()) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  return v;
end;
$$;

create or replace function public.fill_bill_link(p_link uuid, p_owner uuid, p_people jsonb, p_picks jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.bill_link_people
    (id, link_id, position, name, colour_index, is_owner, is_payer, joined_by, self_added, request, participant_id)
  select coalesce((p ->> 'id')::uuid, gen_random_uuid()), p_link, (ord - 1)::smallint, p ->> 'name',
    coalesce((p ->> 'colourIndex')::smallint, 0),
    coalesce((p ->> 'isOwner')::boolean, false), coalesce((p ->> 'isPayer')::boolean, false),
    case when (p ->> 'isOwner')::boolean then p_owner else (p ->> 'joinedBy')::uuid end,
    coalesce((p ->> 'selfAdded')::boolean, false),
    nullif(p -> 'request', 'null'::jsonb), (p ->> 'participantId')::uuid
  from jsonb_array_elements(p_people) with ordinality as x(p, ord);

  insert into public.bill_link_picks (link_id, item_index, person_id, portion_num, portion_den)
  select p_link, (k ->> 'item')::smallint, lp.id, (k ->> 'num')::smallint, (k ->> 'den')::smallint
  from jsonb_array_elements(p_picks) k
  join public.bill_link_people lp on lp.link_id = p_link and lp.position = (k ->> 'person')::smallint;
end;
$$;

-- ---------------------------------------------------------------------------
-- Payer: start, clear someone, lock, reopen
-- ---------------------------------------------------------------------------
create or replace function public.create_bill_link(p_owner uuid, p_token_hash text, p_receipt jsonb, p_people jsonb, p_picks jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  -- One at a time per account, so the limit below can't be raced past.
  perform pg_advisory_xact_lock(hashtextextended('bill_link:' || p_owner::text, 0));
  if (select count(*) from public.bill_links where owner_id = p_owner and state = 'open') >= 20 then
    raise exception 'too_many_links' using errcode = '22023';
  end if;
  insert into public.bill_links (owner_id, token_hash, receipt) values (p_owner, p_token_hash, p_receipt) returning id into v_id;
  perform public.fill_bill_link(v_id, p_owner, p_people, p_picks);
  return v_id;
end;
$$;

-- Undo someone's picks and free their name for another phone. Names people typed in themselves go.
create or replace function public.clear_bill_link_person(p_owner uuid, p_link uuid, p_person uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.bill_links := public.bill_link_for_update(p_link, p_owner);
  v_person public.bill_link_people;
begin
  if v_link.owner_id <> p_owner then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_link.state <> 'open' then
    raise exception 'bill_locked' using errcode = '22023';
  end if;
  select * into v_person from public.bill_link_people where id = p_person and link_id = p_link;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_person.self_added then
    delete from public.bill_link_people where id = p_person;
  else
    delete from public.bill_link_picks where person_id = p_person;
    update public.bill_link_people
    set joined_by = case when is_owner then joined_by else null end, done_at = null
    where id = p_person;
  end if;
  update public.bill_links set rev = rev + 1 where id = p_link;
end;
$$;

-- p_bill is a save_bill payload built by the API from revision p_rev, with its
-- participants in the same order as the link's people.
create or replace function public.lock_bill_link(p_owner uuid, p_link uuid, p_rev integer, p_bill jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.bill_links := public.bill_link_for_update(p_link, p_owner);
  v_bill uuid;
begin
  if v_link.owner_id <> p_owner then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_link.state <> 'open' then
    raise exception 'bill_locked' using errcode = '22023';
  end if;
  if v_link.rev <> p_rev then
    raise exception 'link_changed' using errcode = '22023';
  end if;
  v_bill := public.save_bill(p_owner, p_bill, v_link.bill_id);
  with ordered as (
    select id, (row_number() over (order by position) - 1) as n from public.bill_link_people where link_id = p_link
  )
  update public.bill_link_people lp
  set participant_id = bp.id, request = null
  from ordered o
  join public.bill_participants bp on bp.bill_id = v_bill and bp.position = o.n
  where lp.id = o.id;
  delete from public.bill_link_picks where link_id = p_link;
  update public.bill_links
  set state = 'locked', bill_id = v_bill, receipt = '{}'::jsonb, locked_at = now(), rev = rev + 1
  where id = p_link;
  return v_bill;
end;
$$;

-- Unlock: the bill as it stands now (it may have been edited since) goes back into the link.
create or replace function public.reopen_bill_link(p_owner uuid, p_link uuid, p_receipt jsonb, p_people jsonb, p_picks jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.bill_links := public.bill_link_for_update(p_link, p_owner);
begin
  if v_link.owner_id <> p_owner then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_link.state <> 'locked' then
    raise exception 'bill_not_locked' using errcode = '22023';
  end if;
  delete from public.bill_link_people where link_id = p_link;
  perform public.fill_bill_link(p_link, p_owner, p_people, p_picks);
  update public.bill_links set state = 'open', receipt = p_receipt, locked_at = null, rev = rev + 1 where id = p_link;
end;
$$;

-- ---------------------------------------------------------------------------
-- Friend: pick a name, tap items, say "done" and "I've paid"
-- ---------------------------------------------------------------------------
create or replace function public.join_bill_link(p_link uuid, p_user uuid, p_person uuid default null, p_name text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.bill_links := public.bill_link_for_update(p_link, p_user);
  v_mine public.bill_link_people;
  v_seat public.bill_link_people;
  v_id uuid;
  v_colour smallint;
begin
  if v_link.owner_id = p_user then
    raise exception 'own_bill' using errcode = '22023';
  end if;
  select * into v_mine from public.bill_link_people where link_id = p_link and joined_by = p_user;

  if p_person is not null then
    select * into v_seat from public.bill_link_people where id = p_person and link_id = p_link;
    if not found then
      raise exception 'not_found' using errcode = 'P0002';
    end if;
    if v_seat.id = v_mine.id then
      return v_seat.id;
    end if;
    if v_seat.is_owner or v_seat.joined_by is not null then
      raise exception 'name_taken' using errcode = '22023';
    end if;
  else
    if v_link.state <> 'open' then
      raise exception 'bill_locked' using errcode = '22023';
    end if;
    if (select count(*) from public.bill_link_people where link_id = p_link) >= 30 then
      raise exception 'too_many_people' using errcode = '22023';
    end if;
    if exists (select 1 from public.bill_link_people where link_id = p_link and lower(name) = lower(p_name)) then
      raise exception 'name_taken' using errcode = '22023';
    end if;
  end if;

  -- Changing name: a name you typed in goes with its picks, one that was on the bill is freed.
  if v_mine.id is not null then
    if v_mine.self_added and v_link.state = 'open' then
      delete from public.bill_link_people where id = v_mine.id;
    else
      update public.bill_link_people set joined_by = null, done_at = null where id = v_mine.id;
    end if;
  end if;

  if p_person is not null then
    update public.bill_link_people set joined_by = p_user where id = p_person;
    v_id := p_person;
  else
    select coalesce(min(c), 0) into v_colour from generate_series(0, 9) c
    where not exists (select 1 from public.bill_link_people where link_id = p_link and colour_index = c);
    insert into public.bill_link_people (link_id, position, name, colour_index, joined_by, self_added)
    values (p_link, (select coalesce(max(position), -1) + 1 from public.bill_link_people where link_id = p_link),
      p_name, v_colour, p_user, true)
    returning id into v_id;
  end if;
  update public.bill_links set rev = rev + 1 where id = p_link;
  return v_id;
end;
$$;

-- p_mode: 'none' (didn't have it), 'equal' (share what's left equally) or 'part' (a fixed part).
-- The payer may pick for anyone; everyone else only for themselves.
create or replace function public.pick_bill_link_item(p_link uuid, p_actor uuid, p_person uuid, p_item integer,
  p_mode text, p_num integer default null, p_den integer default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.bill_links := public.bill_link_for_update(p_link, p_actor);
  v_person public.bill_link_people;
  v_taken numeric;
  v_sharers integer;
  v_after numeric;
begin
  if v_link.state <> 'open' then
    raise exception 'bill_locked' using errcode = '22023';
  end if;
  select * into v_person from public.bill_link_people where id = p_person and link_id = p_link;
  if not found or (v_link.owner_id <> p_actor and v_person.joined_by is distinct from p_actor) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if p_item is null or p_item < 0 or p_item >= jsonb_array_length(v_link.receipt -> 'items') then
    raise exception 'unknown_item' using errcode = '22023';
  end if;

  if p_mode = 'none' then
    delete from public.bill_link_picks where person_id = p_person and item_index = p_item;
  elsif p_mode in ('equal', 'part') then
    if p_mode = 'part' and (p_num is null or p_den is null or p_num < 1 or p_den < 1 or p_den > 999 or p_num > p_den) then
      raise exception 'invalid_portion' using errcode = '22023';
    end if;
    select coalesce(sum(portion_num::numeric / portion_den), 0), count(*) filter (where portion_num is null)
    into v_taken, v_sharers
    from public.bill_link_picks where link_id = p_link and item_index = p_item and person_id <> p_person;
    v_after := v_taken + case when p_mode = 'part' then p_num::numeric / p_den else 0 end;
    -- Anyone sharing "the rest" needs some rest to share.
    if v_after > 1 + 1e-9 or ((p_mode = 'equal' or v_sharers > 0) and v_after > 1 - 1e-9) then
      raise exception 'nothing_left' using errcode = '22023';
    end if;
    insert into public.bill_link_picks (link_id, item_index, person_id, portion_num, portion_den)
    values (p_link, p_item, p_person, case when p_mode = 'part' then p_num end, case when p_mode = 'part' then p_den end)
    on conflict (person_id, item_index) do update
      set portion_num = excluded.portion_num, portion_den = excluded.portion_den;
  else
    raise exception 'invalid_mode' using errcode = '22023';
  end if;

  -- Tapping again after "I'm done" means they're not done yet.
  if v_person.joined_by = p_actor then
    update public.bill_link_people set done_at = null where id = p_person and done_at is not null;
  end if;
  update public.bill_links set rev = rev + 1 where id = p_link;
end;
$$;

create or replace function public.mark_bill_link_person(p_link uuid, p_user uuid, p_what text, p_on boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.bill_links := public.bill_link_for_update(p_link, p_user);
  v_at timestamptz := case when p_on then now() end;
begin
  if p_what = 'done' and v_link.state = 'open' then
    update public.bill_link_people set done_at = v_at where link_id = p_link and joined_by = p_user;
  elsif p_what = 'paid' and v_link.state = 'locked' then
    update public.bill_link_people set said_paid_at = v_at where link_id = p_link and joined_by = p_user and not is_payer;
  else
    raise exception '%', case when v_link.state = 'open' then 'bill_not_locked' else 'bill_locked' end using errcode = '22023';
  end if;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  update public.bill_links set rev = rev + 1 where id = p_link;
end;
$$;

-- ---------------------------------------------------------------------------
-- Clean-up (daily): finished links go when they expire. One that was never
-- locked stays 30 more days for its owner, who would otherwise lose the receipt.
-- ---------------------------------------------------------------------------
create or replace function public.purge_bill_links() returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v integer;
begin
  delete from public.bill_links
  where expires_at < now() - case when state = 'locked' then interval '0' else interval '30 days' end;
  get diagnostics v = row_count;
  return v;
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'bill_link_for_update(uuid, uuid)',
    'fill_bill_link(uuid, uuid, jsonb, jsonb)',
    'create_bill_link(uuid, text, jsonb, jsonb, jsonb)',
    'clear_bill_link_person(uuid, uuid, uuid)',
    'lock_bill_link(uuid, uuid, integer, jsonb)',
    'reopen_bill_link(uuid, uuid, jsonb, jsonb, jsonb)',
    'join_bill_link(uuid, uuid, uuid, text)',
    'pick_bill_link_item(uuid, uuid, uuid, integer, text, integer, integer)',
    'mark_bill_link_person(uuid, uuid, text, boolean)',
    'purge_bill_links()'
  ] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Combined bills: tick off several shares at once. The same rule as
-- set_participant_paid (the bill's owner, or the person themselves once they
-- accepted it); lines the caller can't change are left alone and not counted.
-- ---------------------------------------------------------------------------
create or replace function public.set_participants_paid(p_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v integer;
begin
  if not public.mfa_satisfied() then
    raise exception 'mfa_required' using errcode = '42501';
  end if;
  if coalesce(array_length(p_ids, 1), 0) > 600 then
    raise exception 'too_many' using errcode = '22023';
  end if;
  update public.bill_participants p
  set paid_at = now()
  from public.bills b
  where p.id = any (p_ids) and b.id = p.bill_id and p.paid_at is null
    and (b.owner_id = (select auth.uid())
      or (p.user_id = (select auth.uid()) and p.invite_status = 'accepted'));
  get diagnostics v = row_count;
  return v;
end;
$$;
revoke execute on function public.set_participants_paid(uuid[]) from public, anon;
grant execute on function public.set_participants_paid(uuid[]) to authenticated;
