-- Superior Niko (app.midnightpoetry.studio) may look at someone's bills for them, once they link it: they make a short
-- code here (works once, ten minutes) and type it there; it is swapped for a token that can only ask the few questions
-- in apps/api/src/routes/niko.ts. Look only. Codes (keyed) and tokens are kept as SHA-256 hex. Accounts only, no guests.
-- The API (service role) is the only one that can reach any of this.
create table public.niko_links (
  user_id uuid primary key references auth.users (id) on delete cascade,
  code_hash text unique,
  code_expires_at timestamptz,
  token_hash text unique,
  linked_at timestamptz,
  hour timestamptz, -- how often it asked in this hour
  asked integer not null default 0
);
alter table public.niko_links enable row level security;
revoke all on public.niko_links from public, anon, authenticated;
grant all on public.niko_links to service_role;

create function public.niko_code(p_user uuid, p_code_hash text) returns void
language sql security definer set search_path = '' as $$
  insert into public.niko_links (user_id, code_hash, code_expires_at) values (p_user, p_code_hash, now() + interval '10 minutes')
  on conflict (user_id) do update set code_hash = excluded.code_hash, code_expires_at = excluded.code_expires_at;
$$;

-- Whether it worked. A new link replaces the old one. Tries aren't counted: a limit for all would let anyone block
-- everyone, and guessing one of 31^8 codes within its ten minutes is hopeless.
create function public.niko_exchange(p_code_hash text, p_token_hash text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.niko_links set code_hash = null, code_expires_at = null, token_hash = p_token_hash, linked_at = now(), hour = null, asked = 0
   where code_hash = p_code_hash and code_expires_at > now();
  return found;
end;
$$;

-- Whose token this is, and how many questions it asked this hour. No row: nobody's, or a suspended account's.
create function public.niko_user(p_token_hash text) returns table (user_id uuid, asked integer)
language sql security definer set search_path = '' as $$
  update public.niko_links l
     set asked = case when l.hour = date_trunc('hour', now()) then l.asked + 1 else 1 end, hour = date_trunc('hour', now())
    from auth.users u
   where l.token_hash = p_token_hash and u.id = l.user_id and (u.banned_until is null or u.banned_until < now())
  returning l.user_id, l.asked;
$$;

-- Shares still to pay on a person's open bills, newest bill first: everyone's on a bill they own, and on someone else's
-- bill (once accepted) only what they owe or are owed. Amounts as the bill shows them (converted, if it was).
create function public.niko_unpaid(p_user uuid)
returns table (bill_id uuid, merchant text, bill_date date, currency text, cents bigint, person text, person_me boolean, payer text, payer_me boolean)
language sql stable security definer set search_path = '' as $$
  select b.id, b.merchant, coalesce(b.receipt_date, (b.created_at at time zone 'Asia/Singapore')::date),
         case when p.fx_share_cents is not null and b.fx_currency is not null then b.fx_currency else b.currency end::text,
         case when b.fx_currency is not null then coalesce(p.fx_share_cents, p.share_cents) else p.share_cents end,
         p.display_name, p.user_id is not distinct from p_user, q.display_name, q.user_id is not distinct from p_user
    from public.bills b
    join public.bill_participants q on q.bill_id = b.id and (q.id = b.payer_participant_id or (b.payer_participant_id is null and q.user_id = b.owner_id))
    join public.bill_participants p on p.bill_id = b.id and p.id <> q.id and p.paid_at is null and p.share_cents > 0
   where b.status = 'open'
     and (b.owner_id = p_user or (p.user_id = p_user and p.invite_status = 'accepted') or (q.user_id = p_user and q.invite_status = 'accepted'))
   order by b.created_at desc, b.id, p.position
   limit 500;
$$;

revoke execute on function public.niko_code(uuid, text), public.niko_exchange(text, text), public.niko_user(text), public.niko_unpaid(uuid) from public, anon, authenticated;
grant execute on function public.niko_code(uuid, text), public.niko_exchange(text, text), public.niko_user(text), public.niko_unpaid(uuid) to service_role;
