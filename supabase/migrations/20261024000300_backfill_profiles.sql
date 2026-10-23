-- Accounts made before the sign-up trigger existed (for example the first
-- owner, created in the Supabase dashboard) have no profile or entitlement
-- row, so granting them Plus failed on the foreign key. Fill in the gaps.
insert into public.profiles (id)
select u.id from auth.users u
on conflict (id) do nothing;

insert into public.entitlements (user_id)
select u.id from auth.users u
where coalesce(u.is_anonymous, false) = false
on conflict (user_id) do nothing;
