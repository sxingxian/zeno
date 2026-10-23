-- One proof per sign-in in the app:
--   - an email code on its own is enough (the authenticator isn't asked for after it);
--   - someone with an authenticator can sign in with its code instead (the API
--     checks it, then hands out an AAL2 session);
--   - a password still needs the authenticator when one is set up.
-- Staff are the exception: their sessions always need the authenticator (AAL2).
--
-- Supabase records how a session was made in the token's `amr` claim. Codes
-- checked by POST /verify (email codes, including the Zeno-sent ones and
-- password-reset codes) are recorded as "otp"; a password as "password".

create or replace function public.mfa_satisfied() returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), 'aal1') = 'aal2'
    or not exists (
      select 1 from auth.mfa_factors f
      where f.user_id = (select auth.uid()) and f.status = 'verified'
    )
    or (
      not exists (select 1 from public.admin_roles r where r.user_id = (select auth.uid()))
      and exists (
        select 1 from jsonb_array_elements(
          case when jsonb_typeof((select auth.jwt()) -> 'amr') = 'array' then (select auth.jwt()) -> 'amr' else '[]'::jsonb end
        ) a
        where a ->> 'method' = 'otp'
      )
    );
$$;
grant execute on function public.mfa_satisfied() to authenticated;

-- Tries at signing in with an authenticator code (no email code), for limits.
-- Only HMACs of the address and network are kept, for a day.
create table public.authenticator_attempts (
  id bigint generated always as identity primary key,
  email_hash text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  ip_hash text check (ip_hash is null or length(ip_hash) <= 64),
  created_at timestamptz not null default now()
);
create index authenticator_attempts_email on public.authenticator_attempts (email_hash, created_at desc);
create index authenticator_attempts_ip on public.authenticator_attempts (ip_hash, created_at desc) where ip_hash is not null;
alter table public.authenticator_attempts enable row level security;
revoke all on public.authenticator_attempts from anon, authenticated;
grant all on public.authenticator_attempts to service_role;

/**
 * Count one try, if the limits allow it: 5 per 15 minutes per address, 30 an
 * hour per network. Same answers whether or not the address has an account.
 */
create or replace function public.claim_authenticator_attempt(p_email_hash text, p_ip_hash text)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_recent integer;
  v_ip integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('totp:' || p_email_hash, 0));
  select count(*) into v_recent from public.authenticator_attempts
  where email_hash = p_email_hash and created_at > now() - interval '15 minutes';
  if v_recent >= 5 then
    return 'locked';
  end if;
  if p_ip_hash is not null then
    select count(*) into v_ip from public.authenticator_attempts
    where ip_hash = p_ip_hash and created_at > now() - interval '1 hour';
    if v_ip >= 30 then
      return 'network';
    end if;
  end if;
  insert into public.authenticator_attempts (email_hash, ip_hash) values (p_email_hash, p_ip_hash);
  return 'ok';
end;
$$;
revoke execute on function public.claim_authenticator_attempt(text, text) from public, anon, authenticated;
grant execute on function public.claim_authenticator_attempt(text, text) to service_role;

/** The person's working authenticator, if any (service role only, for the sign-in check). */
create or replace function public.verified_totp_factor(p_user uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select f.id from auth.mfa_factors f
  where f.user_id = p_user and f.status::text = 'verified' and f.factor_type::text = 'totp'
  order by f.created_at desc nulls last
  limit 1;
$$;
revoke execute on function public.verified_totp_factor(uuid) from public, anon, authenticated;
grant execute on function public.verified_totp_factor(uuid) to service_role;

-- Daily clean-up of the tries.
create or replace function public.purge_authenticator_attempts() returns integer
language sql security definer set search_path = '' as $$
  with d as (delete from public.authenticator_attempts where created_at < now() - interval '1 day' returning 1)
  select count(*)::integer from d;
$$;
revoke execute on function public.purge_authenticator_attempts() from public, anon, authenticated;
grant execute on function public.purge_authenticator_attempts() to service_role;
