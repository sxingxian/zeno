-- Sign-in codes sent by Zeno itself (same design as Zyra's device codes), so
-- the 6-digit sign-in email no longer comes from Supabase's templates.
--
-- Only HMACs are stored: the email address and the code never touch the table.
-- Rows exist for addresses with no account too (user_id null, never valid), so
-- limits and answers are the same either way and nobody can tell who has an
-- account.

create table public.sign_in_codes (
  id uuid primary key default gen_random_uuid(),
  email_hash text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid references auth.users (id) on delete cascade,
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  ip_hash text check (ip_hash is null or length(ip_hash) <= 64),
  attempts smallint not null default 0 check (attempts between 0 and 5),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index sign_in_codes_email on public.sign_in_codes (email_hash, created_at desc);
create index sign_in_codes_ip on public.sign_in_codes (ip_hash, created_at desc) where ip_hash is not null;

alter table public.sign_in_codes enable row level security;
-- No client policies: only the API (service role) reads and writes codes.
revoke all on public.sign_in_codes from anon, authenticated;
grant all on public.sign_in_codes to service_role;

/**
 * Store a new code, if the limits allow it. Serialised per address, so two
 * quick requests can't both slip under a limit.
 *   - one code every 30 seconds per address
 *   - 5 codes an hour per address
 *   - 20 codes an hour per network (hashed IP)
 * A new code replaces any older one for the same address.
 */
create or replace function public.issue_sign_in_code(
  p_email_hash text, p_user_id uuid, p_code_hash text, p_ip_hash text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_last timestamptz;
  v_hour integer;
  v_ip integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('sign_in:' || p_email_hash, 0));

  select max(created_at), count(*) filter (where created_at > now() - interval '1 hour')
    into v_last, v_hour
  from public.sign_in_codes where email_hash = p_email_hash and created_at > now() - interval '1 hour';

  if v_last is not null and v_last > now() - interval '30 seconds' then
    return jsonb_build_object('status', 'wait',
      'retry_after', greatest(1, ceil(extract(epoch from (v_last + interval '30 seconds' - now())))::integer));
  end if;
  if v_hour >= 5 then
    return jsonb_build_object('status', 'hourly');
  end if;
  if p_ip_hash is not null then
    select count(*) into v_ip from public.sign_in_codes
    where ip_hash = p_ip_hash and created_at > now() - interval '1 hour';
    if v_ip >= 20 then
      return jsonb_build_object('status', 'network');
    end if;
  end if;

  update public.sign_in_codes set expires_at = least(expires_at, now())
  where email_hash = p_email_hash and consumed_at is null and expires_at > now();

  insert into public.sign_in_codes (email_hash, user_id, code_hash, ip_hash, expires_at)
  values (p_email_hash, p_user_id, p_code_hash, p_ip_hash, now() + interval '10 minutes');
  return jsonb_build_object('status', 'ok');
end;
$$;
revoke execute on function public.issue_sign_in_code(text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.issue_sign_in_code(text, uuid, text, text) to service_role;

/**
 * Count one try against the newest live code for an address, before the code
 * is compared. Returns the row to compare against, or nothing when there is
 * no live code or its 5 tries are used up (then `locked` says which).
 */
create or replace function public.claim_sign_in_attempt(p_email_hash text)
returns table (id uuid, code_hash text, user_id uuid, attempts smallint, locked boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v public.sign_in_codes%rowtype;
begin
  select * into v from public.sign_in_codes c
  where c.email_hash = p_email_hash and c.consumed_at is null and c.expires_at > now()
  order by c.created_at desc limit 1
  for update;
  if not found then
    return;
  end if;
  if v.attempts >= 5 then
    return query select v.id, null::text, null::uuid, v.attempts, true;
    return;
  end if;
  update public.sign_in_codes c set attempts = c.attempts + 1 where c.id = v.id;
  return query select v.id, v.code_hash, v.user_id, (v.attempts + 1)::smallint, false;
end;
$$;
revoke execute on function public.claim_sign_in_attempt(text) from public, anon, authenticated;
grant execute on function public.claim_sign_in_attempt(text) to service_role;

/** Use a code up. Works once: a second call returns null. */
create or replace function public.consume_sign_in_code(p_id uuid) returns uuid
language sql security definer set search_path = '' as $$
  update public.sign_in_codes set consumed_at = now()
  where id = p_id and consumed_at is null and expires_at > now()
  returning user_id;
$$;
revoke execute on function public.consume_sign_in_code(uuid) from public, anon, authenticated;
grant execute on function public.consume_sign_in_code(uuid) to service_role;

-- Daily clean-up: also drop sign-in codes after a day.
create or replace function public.purge_expired()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_free_days integer := coalesce((select (value)::text::integer from public.app_settings where key = 'history_days_free'), 90);
  v_paid_days integer := coalesce((select (value)::text::integer from public.app_settings where key = 'history_days_paid'), 1825);
  v_bills integer;
  v_events integer;
  v_usage integer;
  v_invites integer;
  v_codes integer;
begin
  with doomed as (
    select b.id from public.bills b
    left join public.entitlements e on e.user_id = b.owner_id
    where b.created_at < now() - make_interval(days =>
      case when e.tier = 'paid' and e.status in ('active', 'trialing', 'past_due') then v_paid_days else v_free_days end)
  )
  delete from public.bills where id in (select id from doomed);
  get diagnostics v_bills = row_count;

  delete from public.scan_events where created_at < now() - interval '90 days';
  get diagnostics v_events = row_count;

  delete from public.scan_usage where period_start < (now() - interval '400 days')::date;
  get diagnostics v_usage = row_count;

  update public.bill_invites set email = null
  where email is not null and (resolved_at is not null or expires_at < now());
  get diagnostics v_invites = row_count;

  delete from public.admin_invites where expires_at < now() - interval '7 days';

  delete from public.sign_in_codes where created_at < now() - interval '1 day';
  get diagnostics v_codes = row_count;

  return jsonb_build_object('bills', v_bills, 'scan_events', v_events, 'scan_usage', v_usage,
    'invites_cleared', v_invites, 'sign_in_codes', v_codes);
end;
$$;
revoke execute on function public.purge_expired() from public, anon, authenticated;
grant execute on function public.purge_expired() to service_role;
