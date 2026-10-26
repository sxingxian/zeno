-- Zeno database tests: save_bill, promo redemption, lookups (service role paths).
begin;

create or replace function pg_temp.ok(cond boolean, label text) returns void language plpgsql as $$
begin
  if cond is not true then raise exception 'FAILED: %', label; end if;
  raise notice 'ok - %', label;
end $$;

insert into auth.users (id, email, is_anonymous) values
  ('00000000-0000-0000-0000-00000000000a', 'Alicia@Example.com', false),
  ('00000000-0000-0000-0000-00000000000b', 'ben@example.com', false);

set local role service_role;

create temp table t (id uuid);
insert into t select public.save_bill('00000000-0000-0000-0000-00000000000a', '{
  "merchant": "Midnight Poetry Cafe", "receiptDate": "2026-10-23", "receiptTime": "20:14", "currency": "SGD",
  "subtotalCents": 12000, "totalCents": 12949, "adjustments": [], "splitMode": "items",
  "items": [
    {"position": 0, "name": "Laksa", "qty": 1, "totalCents": 1800},
    {"position": 1, "name": "Chicken rice", "qty": 1, "totalCents": 1400, "discountCents": 200}
  ],
  "participants": [
    {"position": 0, "name": "Alicia", "isOwner": true, "isPayer": true, "shareCents": 7000, "itemsCents": 1800, "adjustmentsCents": 5200},
    {"position": 1, "name": "Ben", "shareCents": 5949, "itemsCents": 1400, "adjustmentsCents": 4549}
  ],
  "allocations": [{"item": 0, "participant": 0}, {"item": 1, "participant": 1}]
}'::jsonb);

select pg_temp.ok((select count(*) from public.bill_items where bill_id = (select id from t)) = 2, 'save_bill inserts items');
select pg_temp.ok((select count(*) from public.bill_allocations) = 2, 'save_bill inserts allocations');
select pg_temp.ok((select array_agg(discount_cents order by position) from public.bill_items where bill_id = (select id from t)) = '{0,200}', 'save_bill keeps item promos (0 when none)');
select pg_temp.ok((select p.display_name from public.bills b join public.bill_participants p on p.id = b.payer_participant_id where b.id = (select id from t)) = 'Alicia', 'payer recorded');
select pg_temp.ok((select user_id from public.bill_participants where position = 0) = '00000000-0000-0000-0000-00000000000a', 'owner linked as participant');

-- link Ben, add an email invite, then edit: link and invite survive
update public.bill_participants set user_id = '00000000-0000-0000-0000-00000000000b', invite_status = 'pending' where position = 1;
insert into public.bill_invites (participant_id, email, token_hash, created_by)
select id, 'ben@example.com', 'hash1', '00000000-0000-0000-0000-00000000000a' from public.bill_participants where position = 1;

create temp table pids as
select (select id from public.bill_participants where position = 0) as alicia,
       (select id from public.bill_participants where position = 1) as ben;

-- Edit: add Chen before Ben. Links follow participant ids, not positions.
select public.save_bill('00000000-0000-0000-0000-00000000000a', jsonb_build_object(
  'merchant', 'Midnight Poetry Cafe, Bugis', 'totalCents', 12949,
  'items', '[{"position": 0, "name": "Laksa", "totalCents": 1800}, {"position": 1, "name": "Chicken rice", "totalCents": 1400}]'::jsonb,
  'participants', jsonb_build_array(
    jsonb_build_object('position', 0, 'id', (select alicia from pids), 'name', 'Alicia', 'isOwner', true, 'isPayer', true, 'shareCents', 5000, 'itemsCents', 1800, 'adjustmentsCents', 3200),
    jsonb_build_object('position', 1, 'name', 'Chen', 'shareCents', 2000, 'itemsCents', 0, 'adjustmentsCents', 2000),
    jsonb_build_object('position', 2, 'id', (select ben from pids), 'name', 'Ben', 'shareCents', 5949, 'itemsCents', 1400, 'adjustmentsCents', 4549)
  ),
  'allocations', '[{"item": 0, "participant": 0}, {"item": 1, "participant": 2}]'::jsonb
), (select id from t));
select pg_temp.ok((select merchant from public.bills) = 'Midnight Poetry Cafe, Bugis', 'edit updates the bill');
select pg_temp.ok((select invite_status from public.bill_participants where display_name = 'Ben') = 'pending', 'edit keeps link status by id');
select pg_temp.ok((select user_id from public.bill_participants where display_name = 'Chen') is null, 'new person at the old position is not linked');
select pg_temp.ok((select id from public.bill_participants where display_name = 'Ben') = (select ben from pids), 'participant id kept');
select pg_temp.ok((select count(*) from public.bill_invites) = 1, 'edit keeps pending invite');

-- A participant id from nowhere is ignored (no link copied)
select public.save_bill('00000000-0000-0000-0000-00000000000a', jsonb_build_object(
  'totalCents', 100,
  'items', '[{"position": 0, "name": "Tea", "totalCents": 100}]'::jsonb,
  'participants', jsonb_build_array(
    jsonb_build_object('position', 0, 'id', (select alicia from pids), 'name', 'Alicia', 'isOwner', true, 'shareCents', 100, 'itemsCents', 100, 'adjustmentsCents', 0),
    jsonb_build_object('position', 1, 'id', gen_random_uuid(), 'name', 'Mallory', 'shareCents', 0, 'itemsCents', 0, 'adjustmentsCents', 0)
  ),
  'allocations', '[{"item": 0, "participant": 0}]'::jsonb
), (select id from t));
select pg_temp.ok((select user_id from public.bill_participants where display_name = 'Mallory') is null, 'unknown participant id gets no link');
select pg_temp.ok((select count(*) from public.bill_invites) = 0, 'removing a person drops their invite');

do $$ begin
  perform public.save_bill('00000000-0000-0000-0000-00000000000b', '{"totalCents": 1, "items": [], "participants": [], "allocations": []}'::jsonb, (select id from t));
  raise exception 'FAILED: another user edited the bill';
exception when sqlstate 'P0002' then raise notice 'ok - only the owner can save over a bill';
end $$;

select pg_temp.ok(public.find_user_id_by_email(' alicia@example.COM ') = '00000000-0000-0000-0000-00000000000a', 'email lookup is case-insensitive');

insert into public.promo_codes (code_hash, code_hint, label, kind, value, max_redemptions)
values ('h', 'ZEN…', 'Launch', 'months_free', 2, 1);
select pg_temp.ok((public.redeem_promo('00000000-0000-0000-0000-00000000000b', 'h') ->> 'ok')::boolean, 'promo redeems');
select pg_temp.ok((select tier from public.entitlements where user_id = '00000000-0000-0000-0000-00000000000b') = 'paid', 'promo grants paid');
select pg_temp.ok(not (public.redeem_promo('00000000-0000-0000-0000-00000000000a', 'h') ->> 'ok')::boolean, 'promo max redemptions enforced');

select pg_temp.ok((public.admin_overview() ->> 'users')::int = 2, 'admin overview counts users');
update public.entitlements set tier = 'paid', status = 'active', source = 'stripe', stripe_mode = 'test'
where user_id = '00000000-0000-0000-0000-00000000000a';
select pg_temp.ok((public.admin_overview() ->> 'paid')::int = 1, 'paid count leaves out test purchases');
select pg_temp.ok((public.admin_overview() ->> 'paid_test')::int = 1, 'test purchases counted separately');
select pg_temp.ok((select value ->> 'mode' from public.app_settings where key = 'stripe_mode') = 'live', 'checkout starts in live mode');
select pg_temp.ok((public.purge_expired() ->> 'bills')::int = 0, 'purge keeps recent bills');


-- Lifetime Plus
insert into public.promo_codes (code_hash, code_hint, label, kind, value)
values ('hl', 'ZEN…', 'Forever', 'lifetime', 1), ('h2', 'ZEN…', 'Two months', 'months_free', 2);
select pg_temp.ok((public.redeem_promo('00000000-0000-0000-0000-00000000000b', 'hl') ->> 'ok')::boolean, 'lifetime promo redeems');
select pg_temp.ok((select lifetime and tier = 'paid' and current_period_end is null and source = 'promo'
  from public.entitlements where user_id = '00000000-0000-0000-0000-00000000000b'), 'lifetime promo grants Plus with no end date');
select pg_temp.ok((public.redeem_promo('00000000-0000-0000-0000-00000000000b', 'h2') ->> 'reason') = 'already_lifetime', 'lifetime members are not given months');
select pg_temp.ok((select redeemed_count from public.promo_codes where code_hash = 'h2') = 0, 'a refused code is not used up');
select pg_temp.ok((select current_period_end is null from public.entitlements where user_id = '00000000-0000-0000-0000-00000000000b'), 'lifetime keeps no end date');
select pg_temp.ok((public.admin_overview() ->> 'lifetime')::int = 1, 'overview counts lifetime members');
do $$ begin
  update public.entitlements set tier = 'free' where user_id = '00000000-0000-0000-0000-00000000000b';
  raise exception 'lifetime without paid tier accepted';
exception when check_violation then raise notice 'ok - lifetime always means the paid tier';
end $$;


-- Currency conversion: a JPY receipt settled in SGD keeps both
create temp table fxb (id uuid);
insert into fxb select public.save_bill('00000000-0000-0000-0000-00000000000a', '{
  "merchant": "Ichiran", "currency": "JPY", "totalCents": 10000, "splitMode": "even",
  "fx": {"currency": "SGD", "rate": 0.0092, "date": "2026-10-23", "source": "reference", "totalCents": 9200},
  "items": [{"position": 0, "name": "Ramen", "qty": 2, "totalCents": 10000}],
  "participants": [
    {"position": 0, "name": "Alicia", "isOwner": true, "isPayer": true, "shareCents": 5000, "itemsCents": 0, "adjustmentsCents": 0, "fxShareCents": 4600},
    {"position": 1, "name": "Ben", "shareCents": 5000, "itemsCents": 0, "adjustmentsCents": 0, "fxShareCents": 4600}
  ],
  "allocations": []
}'::jsonb);
select pg_temp.ok((select fx_currency = 'SGD' and fx_rate = 0.0092 and fx_total_cents = 9200 and fx_source = 'reference'
  from public.bills where id = (select id from fxb)), 'conversion saved with the bill');
select pg_temp.ok((select sum(fx_share_cents) from public.bill_participants where bill_id = (select id from fxb)) = 9200,
  'converted shares saved');
do $$ begin
  update public.bills set fx_currency = 'JPY' where id = (select id from fxb);
  raise exception 'converting to the same currency accepted';
exception when check_violation then raise notice 'ok - no conversion into the receipt''s own currency';
end $$;
do $$ begin
  update public.bills set fx_rate = null where id = (select id from fxb);
  raise exception 'half a conversion accepted';
exception when check_violation then raise notice 'ok - a conversion is all or nothing';
end $$;

-- usernames: lower-case letters and digits, 5 to 20, unique
update public.profiles set username = 'alicia88' where id = '00000000-0000-0000-0000-00000000000a';
do $$ begin
  update public.profiles set username = 'alicia88' where id = '00000000-0000-0000-0000-00000000000b';
  raise exception 'FAILED: duplicate username';
exception when unique_violation then raise notice 'ok - usernames are unique';
end $$;
do $$ begin
  update public.profiles set username = 'Ben_T' where id = '00000000-0000-0000-0000-00000000000b';
  raise exception 'FAILED: symbol in username';
exception when check_violation then raise notice 'ok - usernames have no symbols or capitals';
end $$;
select public.record_ad_impression('history', 'guest');
select public.record_ad_impression('history', 'guest');
select pg_temp.ok((select count from public.ad_impressions_daily where placement = 'history' and tier = 'guest') = 2, 'ad impressions are counted per day');

-- The reports query joins bills through this exact foreign key (two links exist between the tables).
select pg_temp.ok(exists (
  select 1 from pg_constraint
  where conname = 'bill_participants_bill_id_fkey' and conrelid = 'public.bill_participants'::regclass
), 'reports join hint names a real foreign key');

-- authenticator sign-in tries: 5 per 15 minutes per address
select public.claim_authenticator_attempt(repeat('d', 64), 'ipx') from generate_series(1, 5);
select pg_temp.ok(public.claim_authenticator_attempt(repeat('d', 64), 'ipx') = 'locked', 'authenticator sign-in locks after 5 tries');
select pg_temp.ok(public.claim_authenticator_attempt(repeat('e', 64), 'ipx') = 'ok', 'other addresses are not locked');
reset role;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
values (gen_random_uuid(), '00000000-0000-0000-0000-00000000000b', 'phone', 'totp', 'verified', now(), now());
set local role service_role;
select pg_temp.ok(public.verified_totp_factor('00000000-0000-0000-0000-00000000000b') is not null, 'finds a working authenticator');
select pg_temp.ok(public.verified_totp_factor('00000000-0000-0000-0000-00000000000a') is null, 'no authenticator, no authenticator sign-in');

-- sign-in codes go only to confirmed, unbanned accounts
select pg_temp.ok(public.find_confirmed_user_id_by_email('alicia@example.com') is null, 'no sign-in code for an unconfirmed email');
reset role;
update auth.users set email_confirmed_at = now() where id = '00000000-0000-0000-0000-00000000000a';
set local role service_role;
select pg_temp.ok(public.find_confirmed_user_id_by_email(' ALICIA@example.com') = '00000000-0000-0000-0000-00000000000a', 'a confirmed email gets a sign-in code');
reset role;
update auth.users set banned_until = now() + interval '1 day' where id = '00000000-0000-0000-0000-00000000000a';
set local role service_role;
select pg_temp.ok(public.find_confirmed_user_id_by_email('alicia@example.com') is null, 'no sign-in code for a banned account');

-- sign-in codes: limits, tries and single use
select pg_temp.ok((public.issue_sign_in_code(repeat('a', 64), '00000000-0000-0000-0000-00000000000a', repeat('1', 64), 'ip1')->>'status') = 'ok', 'first sign-in code issued');
select pg_temp.ok((public.issue_sign_in_code(repeat('a', 64), '00000000-0000-0000-0000-00000000000a', repeat('2', 64), 'ip1')->>'status') = 'wait', 'a second code within 30 seconds waits');
select pg_temp.ok((select code_hash from public.claim_sign_in_attempt(repeat('a', 64))) = repeat('1', 64), 'a try is claimed against the newest code');
select pg_temp.ok((select count(*) from public.claim_sign_in_attempt(repeat('b', 64))) = 0, 'no code for another address');
select public.claim_sign_in_attempt(repeat('a', 64)) from generate_series(1, 4);
select pg_temp.ok((select locked from public.claim_sign_in_attempt(repeat('a', 64))), 'a code locks after 5 tries');
update public.sign_in_codes set attempts = 1, created_at = now() - interval '1 minute' where email_hash = repeat('a', 64);
select pg_temp.ok((public.issue_sign_in_code(repeat('a', 64), '00000000-0000-0000-0000-00000000000a', repeat('3', 64), 'ip1')->>'status') = 'ok', 'a new code after 30 seconds');
select pg_temp.ok((select count(*) from public.sign_in_codes where email_hash = repeat('a', 64) and expires_at > now()) = 1, 'a new code replaces the old one');
create temp table sic as select id from public.sign_in_codes where email_hash = repeat('a', 64) and expires_at > now();
select pg_temp.ok(public.consume_sign_in_code((select id from sic)) = '00000000-0000-0000-0000-00000000000a', 'a code signs its owner in');
select pg_temp.ok(public.consume_sign_in_code((select id from sic)) is null, 'a code works only once');
update public.sign_in_codes set created_at = now() - interval '2 minutes' where email_hash = repeat('a', 64);
select public.issue_sign_in_code(repeat('a', 64), null, repeat('4', 64), 'ip1');
select pg_temp.ok((public.issue_sign_in_code(repeat('a', 64), null, repeat('5', 64), 'ip1')->>'status') = 'wait', 'limits are the same with or without an account');
insert into public.sign_in_codes (email_hash, code_hash, expires_at, created_at)
  select repeat('a', 64), repeat('7', 64), now(), now() - interval '5 minutes' from generate_series(1, 2);
update public.sign_in_codes set created_at = now() - interval '2 minutes' where email_hash = repeat('a', 64);
select pg_temp.ok((public.issue_sign_in_code(repeat('a', 64), null, repeat('6', 64), 'ip1')->>'status') = 'hourly', 'at most 5 codes an hour per address');
reset role;
set local role authenticated;
do $$ begin
  perform 1 from public.sign_in_codes;
  raise exception 'FAILED: signed-in users can read sign-in codes';
exception when insufficient_privilege then raise notice 'ok - sign-in codes are hidden from users';
end $$;
do $$ begin
  perform public.issue_sign_in_code(repeat('c', 64), null, repeat('1', 64), null);
  raise exception 'FAILED: users can issue sign-in codes';
exception when insufficient_privilege then raise notice 'ok - only the API issues sign-in codes';
end $$;
reset role;

-- rewarded ads: off until set up; one reward per ad; bonus scans raise this period's limit
select pg_temp.ok(public.ad_reward_offer('dev:r1', 'guest', 'ipr') ->> 'status' = 'off', 'rewarded scans are off until set up');
update public.ad_settings set rewarded_enabled = true, rewarded_ad_unit = '/1234567/zeno_rewarded';
select pg_temp.ok(public.ad_reward_offer('dev:r1', 'guest', 'ipr') ->> 'status' = 'ok', 'a guest can earn scans once it is on');
create temp table rw as select (public.start_ad_reward('dev:r1', 'guest', 'ipr') ->> 'id')::uuid as id;
select pg_temp.ok(public.grant_ad_reward((select id from rw), 'dev:r1', 8) ->> 'status' = 'too_soon', 'no scans for closing the ad straight away');
select pg_temp.ok(public.grant_ad_reward((select id from rw), 'dev:other', 0) ->> 'status' = 'not_found', 'only the person who started the ad gets its scans');
update public.ad_rewards set created_at = now() - interval '20 seconds' where id = (select id from rw);
select pg_temp.ok(public.grant_ad_reward((select id from rw), 'dev:r1', 8) ->> 'status' = 'ok', 'scans given for an ad watched to the end');
select pg_temp.ok(public.grant_ad_reward((select id from rw), 'dev:r1', 8) ->> 'status' = 'used', 'an ad gives its scans once');
select pg_temp.ok((select max_scans from public.scan_quota('dev:r1', 'pwa', 'guest')) = 4, 'bonus scans raise the limit for this period');
select pg_temp.ok((select max_scans from public.scan_allowed('dev:r1', null, 'pwa', 'guest', null)) = 4, 'the scan check counts bonus scans');
select pg_temp.ok(public.ad_reward_offer('dev:r1', 'guest', 'ipr') ->> 'status' = 'day', 'guests get one rewarded ad a day by default');
select pg_temp.ok(public.start_ad_reward('dev:r1', 'guest', 'ipr') ->> 'id' is null, 'no new ad once the daily limit is reached');
select pg_temp.ok(public.ad_reward_offer('u-free', 'free', 'ipr2') ->> 'scans' = '2', 'free accounts get 2 scans per ad by default');
update public.ad_settings set rewarded_ip_daily = 1;
select pg_temp.ok(public.ad_reward_offer('dev:r2', 'guest', 'ipr') ->> 'status' = 'network', 'one network cannot collect rewards across many guests');
select pg_temp.ok(public.ad_reward_offer('u-plus', 'paid', 'ipr') ->> 'status' = 'off', 'Plus has no rewarded ads');

-- a deleted (archived) promo code can never be active again
insert into public.promo_codes (code_hash, code_hint, label, kind, value) values (repeat('f', 64), 'ZENO-AB…', 'Archive me', 'months_free', 1);
update public.promo_codes set active = false, deleted_at = now() where code_hash = repeat('f', 64);
do $$ begin
  update public.promo_codes set active = true where code_hash = repeat('f', 64);
  raise exception 'FAILED: archived promo reactivated';
exception when check_violation then raise notice 'ok - an archived promo code stays off';
end $$;

rollback;
