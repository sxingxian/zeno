-- Zeno database tests: row level security, participant actions, quota.
-- Run against a local database after migrations:
--   bash supabase/tests/run.sh   (or psql -f this file against a local database)
-- Everything runs in one transaction and is rolled back.

begin;

create or replace function pg_temp.ok(cond boolean, label text) returns void language plpgsql as $$
begin
  if cond is not true then
    raise exception 'FAILED: %', label;
  end if;
  raise notice 'ok - %', label;
end $$;

create or replace function pg_temp.as_user(p_sub uuid, p_aal text default 'aal1', p_anon boolean default false) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', p_aal, 'is_anonymous', p_anon)::text, true);
end $$;

-- Fixtures (as the table owner)
insert into auth.users (id, email, is_anonymous) values
  ('00000000-0000-0000-0000-00000000000a', 'alicia@example.com', false),
  ('00000000-0000-0000-0000-00000000000b', 'ben@example.com', false),
  ('00000000-0000-0000-0000-00000000000c', 'chen@example.com', false),
  ('00000000-0000-0000-0000-0000000000ee', null, true);

select pg_temp.ok((select count(*) from public.profiles) = 4, 'profiles created for every auth user');
select pg_temp.ok((select count(*) from public.entitlements) = 3, 'entitlements only for permanent users');


-- Alicia's bill with Ben (linked, pending) and Chen (name only). Bills are
-- written by the API with the service role, so the fixture is inserted directly.
insert into public.bills (id, owner_id, merchant, total_cents, subtotal_cents)
values ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Midnight Poetry Cafe', 12949, 12000);
insert into public.bill_items (id, bill_id, position, name, total_cents) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 0, 'Laksa', 1800),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 1, 'Chicken rice', 1400);
insert into public.bill_participants (id, bill_id, display_name, user_id, invite_status, share_cents) values
  ('30000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-000000000001', 'Alicia', '00000000-0000-0000-0000-00000000000a', 'accepted', 5593),
  ('30000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-000000000001', 'Ben', '00000000-0000-0000-0000-00000000000b', 'pending', 3651),
  ('30000000-0000-0000-0000-00000000000c', '10000000-0000-0000-0000-000000000001', 'Chen', null, 'none', 3705);
insert into public.bill_allocations values
  ('20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-00000000000a'),
  ('20000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-00000000000b');

select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
set local role authenticated;
select pg_temp.ok((select count(*) from public.bills) = 1, 'owner reads own bill');

-- Profile pictures are set by the API only (no pointing at someone else's file)
do $$ begin
  update public.profiles set avatar_path = '00000000-0000-0000-0000-00000000000b/0123456789abcdef0123456789abcdef.jpg'
  where id = '00000000-0000-0000-0000-00000000000a';
  raise exception 'FAILED: user set avatar_path directly';
exception when insufficient_privilege then raise notice 'ok - avatar_path is not writable by users';
end $$;

-- Usernames are set by the API only, and ads data is API-only
do $$ begin
  update public.profiles set username = 'stolenname' where id = '00000000-0000-0000-0000-00000000000a';
  raise exception 'FAILED: user set username directly';
exception when insufficient_privilege then raise notice 'ok - username is not writable by users';
end $$;
do $$ begin
  perform 1 from public.ad_consents;
  raise exception 'FAILED: user read ad consents';
exception when insufficient_privilege then raise notice 'ok - ad consents are not readable by users';
end $$;
do $$ begin
  perform public.record_ad_impression('history', 'free');
  raise exception 'FAILED: user recorded an impression directly';
exception when insufficient_privilege then raise notice 'ok - impressions are recorded by the API only';
end $$;

-- Clients can't write bills directly, not even the owner (no forged participants or shares)
do $$ begin
  insert into public.bill_participants (bill_id, display_name, user_id, invite_status, share_cents)
  values ('10000000-0000-0000-0000-000000000001', 'Victim', '00000000-0000-0000-0000-00000000000c', 'accepted', 999999);
  raise exception 'FAILED: owner forged a participant';
exception when insufficient_privilege then raise notice 'ok - owner cannot insert participants directly';
end $$;
do $$ begin
  update public.bills set total_cents = 1 where id = '10000000-0000-0000-0000-000000000001';
  raise exception 'FAILED: owner changed the total directly';
exception when insufficient_privilege then raise notice 'ok - owner cannot update bills directly';
end $$;
select pg_temp.ok((select count(*) from public.my_bills where is_owner) = 1, 'my_bills shows owned bill');

-- Ben (pending) can see the bill but cannot change it
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
set local role authenticated;
select pg_temp.ok((select count(*) from public.bills) = 1, 'pending participant can read the bill');
select pg_temp.ok((select count(*) from public.bill_items) = 2, 'participant can read items');
do $$ begin
  update public.bills set merchant = 'Hacked' where id = '10000000-0000-0000-0000-000000000001';
  raise exception 'FAILED: participant edited the bill';
exception when insufficient_privilege then raise notice 'ok - participant cannot edit the bill';
end $$;
do $$ begin
  update public.bill_participants set share_cents = 0 where id = '30000000-0000-0000-0000-00000000000b';
  raise exception 'FAILED: participant changed a share';
exception when insufficient_privilege then raise notice 'ok - participant cannot change their own share';
end $$;
delete from public.bills where id = '10000000-0000-0000-0000-000000000001';
select pg_temp.ok((select count(*) from public.bills) = 1, 'participant cannot delete the bill');

select pg_temp.ok(public.respond_to_bill('30000000-0000-0000-0000-00000000000b', 'accept') = 'accepted', 'participant accepts');
select pg_temp.ok((select count(*) from public.friendships) = 1, 'accepting creates a friendship');
select pg_temp.ok(public.set_participant_paid('30000000-0000-0000-0000-00000000000b', true) is not null, 'participant marks own share paid');
select pg_temp.ok((select my_share_cents from public.my_bills) = 3651, 'my_bills shows only my share');
select pg_temp.ok((select owner_name from public.my_bills) = 'Alicia', 'my_bills names who added you');
select pg_temp.ok((select to_settle from public.my_bills) = 2, 'my_bills counts who still has to settle');

do $$ begin
  perform public.set_participant_paid('30000000-0000-0000-0000-00000000000c', true);
  raise exception 'FAILED: marked someone else paid';
exception when sqlstate 'P0002' then raise notice 'ok - cannot mark another person paid';
end $$;

-- Chen has an account but is not linked: sees nothing
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
set local role authenticated;
select pg_temp.ok((select count(*) from public.bills) = 0, 'unlinked user cannot read the bill');
select pg_temp.ok((select count(*) from public.bill_participants) = 0, 'unlinked user cannot read participants');

-- Guests (anonymous) cannot store bills on the server
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000ee', 'aal1', true);
set local role authenticated;
do $$ begin
  insert into public.bills (owner_id, total_cents) values ('00000000-0000-0000-0000-0000000000ee', 100);
  raise exception 'FAILED: guest stored a bill';
exception when insufficient_privilege then raise notice 'ok - guest cannot store bills';
end $$;

-- Service-only tables are closed to clients
do $$ begin
  perform 1 from public.scan_usage;
  raise exception 'FAILED: client read scan_usage';
exception when insufficient_privilege then raise notice 'ok - scan_usage closed to clients';
end $$;
do $$ begin
  perform 1 from public.plan_prices;
  raise exception 'FAILED: client read plan_prices';
exception when insufficient_privilege then raise notice 'ok - plan_prices served only by the API';
end $$;
do $$ begin
  perform public.consume_scan('x', null, 'pwa', 'guest', null);
  raise exception 'FAILED: client called consume_scan';
exception when insufficient_privilege then raise notice 'ok - consume_scan closed to clients';
end $$;
do $$ begin
  perform public.scan_allowed('x', null, 'pwa', 'guest', null);
  raise exception 'FAILED: client called scan_allowed';
exception when insufficient_privilege then raise notice 'ok - scan_allowed closed to clients';
end $$;

-- MFA: once Alicia has a verified authenticator, aal1 sessions see nothing
reset role;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
values (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'test', 'totp', 'verified', now(), now());
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a', 'aal1');
set local role authenticated;
select pg_temp.ok((select count(*) from public.bills) = 0, 'aal1 session blocked after MFA enrolment');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a', 'aal2');
set local role authenticated;
select pg_temp.ok((select count(*) from public.bills) = 1, 'aal2 session allowed');
-- One proof per sign-in: an email code (amr "otp") is enough in the app; a password isn't.
reset role;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000a', 'role', 'authenticated',
  'aal', 'aal1', 'amr', json_build_array(json_build_object('method', 'otp', 'timestamp', 1)))::text, true);
set local role authenticated;
select pg_temp.ok((select count(*) from public.bills) = 1, 'an email-code sign-in needs no authenticator');
reset role;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000a', 'role', 'authenticated',
  'aal', 'aal1', 'amr', json_build_array(json_build_object('method', 'password', 'timestamp', 1)))::text, true);
set local role authenticated;
select pg_temp.ok((select count(*) from public.bills) = 0, 'a password sign-in still needs the authenticator');
reset role;
insert into public.admin_roles (user_id, role) values ('00000000-0000-0000-0000-00000000000a', 'support');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000a', 'role', 'authenticated',
  'aal', 'aal1', 'amr', json_build_array(json_build_object('method', 'otp', 'timestamp', 1)))::text, true);
set local role authenticated;
select pg_temp.ok((select count(*) from public.bills) = 0, 'staff always need the authenticator');
reset role;
delete from public.admin_roles where user_id = '00000000-0000-0000-0000-00000000000a';

-- Quota: PWA guest default is 3 per month; IP subject capped per day
reset role;
set local role service_role;
select pg_temp.ok((select allowed and used = 0 from public.scan_allowed('g1', array['ip:abc'], 'pwa', 'guest', 20)), 'check before a scan is allowed and counts nothing');
select pg_temp.ok((select coalesce(max(count), 0) from public.scan_usage where subject = 'g1') = 0, 'checking does not count a scan');
select pg_temp.ok((select allowed from public.consume_scan('g1', array['ip:abc'], 'pwa', 'guest', 20)), 'scan 1 allowed');
select pg_temp.ok((select allowed from public.consume_scan('g1', array['ip:abc'], 'pwa', 'guest', 20)), 'scan 2 allowed');
select pg_temp.ok((select used from public.consume_scan('g1', array['ip:abc'], 'pwa', 'guest', 20)) = 3, 'scan 3 allowed, used = 3');
select pg_temp.ok((select not allowed from public.consume_scan('g1', array['ip:abc'], 'pwa', 'guest', 20)), 'scan 4 refused');
select pg_temp.ok((select count from public.scan_usage where subject = 'g1') = 3, 'refused scan not counted');
select pg_temp.ok((select not allowed from public.scan_allowed('g1', array['ip:abc'], 'pwa', 'guest', 20)), 'check refuses once the allowance is used');
select pg_temp.ok((select not allowed from public.scan_allowed('g9', array['ip:abc'], 'pwa', 'guest', 3)), 'check refuses when the network cap is used');
select pg_temp.ok((select not allowed from public.consume_scan('g2', array['ip:abc'], 'pwa', 'guest', 3)), 'shared IP cap refuses');
select pg_temp.ok((select coalesce(max(count), 0) from public.scan_usage where subject = 'g2') = 0, 'all-or-nothing: user not charged when IP cap hit');
select public.refund_scan(array['g1'], 'pwa');
select pg_temp.ok((select count from public.scan_usage where subject = 'g1') = 2, 'refund gives a scan back');
update public.scan_limits set max_scans = null where platform = 'pwa' and tier = 'paid';
select pg_temp.ok((select allowed and max_scans is null from public.consume_scan('p1', null, 'pwa', 'paid', null)), 'unlimited when max is null');
select pg_temp.ok((select max_scans from public.scan_quota('x', 'ios', 'free')) = 30, 'native limits are separate from PWA');

-- Audit log is append-only
reset role;
insert into public.audit_log (action) values ('test');
do $$ begin
  update public.audit_log set action = 'changed';
  raise exception 'FAILED: audit log updated';
exception when raise_exception then
  if sqlerrm like 'FAILED%' then raise; end if;
  raise notice 'ok - audit log is append-only';
end $$;

rollback;
