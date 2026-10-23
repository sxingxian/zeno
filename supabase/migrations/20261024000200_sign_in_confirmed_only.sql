-- Sign-in codes are only for accounts whose email is confirmed (and not banned).
-- New accounts confirm with the link from the Confirm signup email first.
create or replace function public.find_confirmed_user_id_by_email(p_email text)
returns uuid language sql stable security definer set search_path = '' as $$
  select u.id from auth.users u
  where lower(u.email) = lower(trim(p_email))
    and coalesce(u.is_anonymous, false) = false
    and u.email_confirmed_at is not null
    and (u.banned_until is null or u.banned_until < now())
  limit 1;
$$;
revoke execute on function public.find_confirmed_user_id_by_email(text) from public, anon, authenticated;
grant execute on function public.find_confirmed_user_id_by_email(text) to service_role;
