-- Zeno database tests: Superior Niko's link, and what is still to pay. Rolled back.
begin;

create or replace function pg_temp.ok(cond boolean, label text) returns void language plpgsql as $$
begin
  if cond is not true then raise exception 'FAILED: %', label; end if;
  raise notice 'ok - %', label;
end $$;

insert into auth.users (id, email, is_anonymous) values
  ('00000000-0000-0000-0000-0000000000a1', 'nk-a@example.com', false),
  ('00000000-0000-0000-0000-0000000000b1', 'nk-b@example.com', false);

select public.niko_code('00000000-0000-0000-0000-0000000000a1', 'code-1');
select pg_temp.ok(not public.niko_exchange('code-2', 'tok-x'), 'a wrong code is refused');
select pg_temp.ok(public.niko_exchange('code-1', 'tok-1'), 'a code is swapped for a token');
select pg_temp.ok(not public.niko_exchange('code-1', 'tok-2'), 'a code works once');
select pg_temp.ok((select u.user_id = '00000000-0000-0000-0000-0000000000a1' and u.asked = 1 from public.niko_user('tok-1') u), 'the token is its owner''s, and counted');
select pg_temp.ok((select u.asked = 2 and u.everything from public.niko_user('tok-1') u), 'each question counts, and a new link covers everything');
select pg_temp.ok(not exists (select 1 from public.niko_user('tok-2')), 'an unknown token is nobody''s');
select public.niko_code('00000000-0000-0000-0000-0000000000a1', 'code-3');
select pg_temp.ok(exists (select 1 from public.niko_user('tok-1')), 'making a new code keeps the link');
update public.niko_links set code_expires_at = now() - interval '1 second';
select pg_temp.ok(not public.niko_exchange('code-3', 'tok-3'), 'a code runs out');
update auth.users set banned_until = now() + interval '1 day' where id = '00000000-0000-0000-0000-0000000000a1';
select pg_temp.ok(not exists (select 1 from public.niko_user('tok-1')), 'a suspended account''s link stops');
select pg_temp.ok(not has_table_privilege('authenticated', 'public.niko_links', 'select') and not has_table_privilege('anon', 'public.niko_links', 'select'), 'people can''t read the links');
select pg_temp.ok(not has_function_privilege('authenticated', 'public.niko_user(text)', 'execute') and not has_function_privilege('anon', 'public.niko_exchange(text, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.niko_unpaid(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.niko_code(uuid, text)', 'execute'), 'only the API can call them');

-- Alicia's bill, which she paid: Ben (invited, not accepted yet) and Chen owe her.
create temp table t (id uuid);
insert into t select public.save_bill('00000000-0000-0000-0000-0000000000a1', '{
  "merchant": "Cafe", "receiptDate": "2026-10-23", "currency": "SGD", "subtotalCents": 900, "totalCents": 900, "adjustments": [], "splitMode": "even", "items": [], "allocations": [],
  "participants": [
    {"position": 0, "name": "Alicia", "isOwner": true, "isPayer": true, "paid": true, "shareCents": 300, "itemsCents": 300, "adjustmentsCents": 0},
    {"position": 1, "name": "Ben", "shareCents": 250, "itemsCents": 250, "adjustmentsCents": 0},
    {"position": 2, "name": "Chen", "shareCents": 350, "itemsCents": 350, "adjustmentsCents": 0}]
}'::jsonb);
update public.bill_participants set user_id = '00000000-0000-0000-0000-0000000000b1', invite_status = 'pending' where bill_id = (select id from t) and position = 1;
select pg_temp.ok((select array_agg(person || ' ' || cents || ' ' || payer order by person) = '{"Ben 250 Alicia","Chen 350 Alicia"}' and bool_and(payer_me) and not bool_or(person_me) from public.niko_unpaid('00000000-0000-0000-0000-0000000000a1')), 'the owner sees everyone still to pay');
select pg_temp.ok(not exists (select 1 from public.niko_unpaid('00000000-0000-0000-0000-0000000000b1')), 'a bill someone hasn''t accepted says nothing');
select pg_temp.ok(public.niko_bill('00000000-0000-0000-0000-0000000000b1', '') is null, 'nor what was ordered on it');
update public.bill_participants set invite_status = 'accepted' where bill_id = (select id from t) and position = 1;
select pg_temp.ok((select count(*) = 1 and bool_and(person_me and cents = 250 and payer = 'Alicia' and not payer_me) from public.niko_unpaid('00000000-0000-0000-0000-0000000000b1')), 'once accepted, only their own share');
insert into public.bill_items (bill_id, position, name, qty, total_cents) select id, 0, 'Laksa', 2, 900 from t;
insert into public.bill_allocations (bill_item_id, participant_id) select i.id, p.id from public.bill_items i join public.bill_participants p on p.bill_id = i.bill_id and p.position < 2 where i.bill_id = (select id from t);
select pg_temp.ok((select j #>> '{items,0,name}' = 'Laksa' and j #> '{items,0,who}' = '["Alicia", "you"]' and jsonb_array_length(j -> 'people') = 3 from public.niko_bill('00000000-0000-0000-0000-0000000000b1', 'CAFE') j), 'then what was ordered, as the bill''s page shows');
select pg_temp.ok(public.niko_bill('00000000-0000-0000-0000-0000000000b1', 'cafe%') is null and public.niko_bill('00000000-0000-0000-0000-0000000000c1', '') is null, 'only the place named, and only their own bills');
select pg_temp.ok(not has_function_privilege('authenticated', 'public.niko_bill(uuid, text)', 'execute'), 'only the API can ask for it');
update public.bills set fx_currency = 'USD', fx_total_cents = 700, fx_rate = 0.78, fx_date = '2026-10-23', fx_source = 'manual' where id = (select id from t);
update public.bill_participants set fx_share_cents = 195 where bill_id = (select id from t) and position = 1;
select pg_temp.ok((select currency = 'USD' and cents = 195 from public.niko_unpaid('00000000-0000-0000-0000-0000000000b1')), 'a converted bill says the converted share');
update public.bill_participants set paid_at = now() where bill_id = (select id from t) and position = 1;
select pg_temp.ok((select array_agg(person) = '{Chen}' from public.niko_unpaid('00000000-0000-0000-0000-0000000000a1')), 'a paid share is gone');
update public.bills set status = 'settled' where id = (select id from t);
select pg_temp.ok(not exists (select 1 from public.niko_unpaid('00000000-0000-0000-0000-0000000000a1')), 'a settled bill is gone');

delete from auth.users where id = '00000000-0000-0000-0000-0000000000a1';
select pg_temp.ok(not exists (select 1 from public.niko_links), 'the link goes with the account');
rollback;
