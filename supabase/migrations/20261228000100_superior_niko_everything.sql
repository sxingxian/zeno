-- Superior Niko may see what the person sees here, what was ordered included, for links made with a code that said so.
-- Links from before this keep to what is open and who hasn't paid.
alter table public.niko_links add column everything boolean not null default false;

create or replace function public.niko_exchange(p_code_hash text, p_token_hash text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.niko_links set code_hash = null, code_expires_at = null, token_hash = p_token_hash, linked_at = now(), hour = null, asked = 0, everything = true
   where code_hash = p_code_hash and code_expires_at > now();
  return found;
end;
$$;

-- Says as well whether this link covers everything. A new result column needs the function made again.
drop function public.niko_user(text);
create function public.niko_user(p_token_hash text) returns table (user_id uuid, asked int, everything boolean)
language sql security definer set search_path = '' as $$
  update public.niko_links l
     set asked = case when l.hour = date_trunc('hour', now()) then l.asked + 1 else 1 end, hour = date_trunc('hour', now())
    from auth.users u
   where l.token_hash = p_token_hash and u.id = l.user_id and (u.banned_until is null or u.banned_until < now())
  returning l.user_id, l.asked, l.everything;
$$;

-- One bill as its page shows it: the newest the person owns or accepted, or the newest from the place they named. What was
-- ordered and who had it, and everyone's share. Null when there is none.
create function public.niko_bill(p_user uuid, p_name text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with b as (
    select b.* from public.bills b
     where (b.owner_id = p_user or exists (select 1 from public.bill_participants p where p.bill_id = b.id and p.user_id = p_user and p.invite_status = 'accepted'))
       and (p_name = '' or position(lower(p_name) in lower(coalesce(b.merchant, ''))) > 0)
     order by b.created_at desc, b.id limit 1)
  select jsonb_build_object(
    'merchant', b.merchant, 'date', coalesce(b.receipt_date, (b.created_at at time zone 'Asia/Singapore')::date), 'currency', b.currency, 'cents', b.total_cents,
    'people', (select coalesce(jsonb_agg(jsonb_build_object('name', p.display_name, 'me', p.user_id is not distinct from p_user, 'cents', p.share_cents, 'paid', p.paid_at is not null) order by p.position), '[]') from public.bill_participants p where p.bill_id = b.id),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i.name, 'qty', i.qty, 'cents', i.total_cents, 'who',
        (select coalesce(jsonb_agg(case when p.user_id is not distinct from p_user then 'you' else p.display_name end order by p.position), '[]') from public.bill_allocations a join public.bill_participants p on p.id = a.participant_id where a.bill_item_id = i.id)) order by i.position), '[]')
      from public.bill_items i where i.bill_id = b.id))
    from b;
$$;

revoke execute on function public.niko_user(text), public.niko_bill(uuid, text) from public, anon, authenticated;
grant execute on function public.niko_user(text), public.niko_bill(uuid, text) to service_role;
