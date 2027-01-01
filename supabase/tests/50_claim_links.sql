-- Zeno database tests: claim links (create, join, tap, lock, reopen, purge) and uneven portions.
begin;

create or replace function pg_temp.ok(cond boolean, label text) returns void language plpgsql as $$
begin
  if cond is not true then raise exception 'FAILED: %', label; end if;
  raise notice 'ok - %', label;
end $$;
create or replace function pg_temp.fails(p_sql text, p_code text, label text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAILED (no error): %', label;
exception when others then
  if sqlerrm = p_code then raise notice 'ok - %', label;
  else raise exception 'FAILED: % (got %)', label, sqlerrm; end if;
end $$;

insert into auth.users (id, email, is_anonymous) values
  ('00000000-0000-0000-0000-00000000000a', 'jun@example.com', false),
  ('00000000-0000-0000-0000-00000000000b', 'other@example.com', false),
  ('00000000-0000-0000-0000-0000000000e1', null, true),
  ('00000000-0000-0000-0000-0000000000e2', null, true),
  ('00000000-0000-0000-0000-0000000000e3', null, true);

set local role service_role;

create temp table v (link uuid, jun uuid, mei uuid, arif uuid, bill uuid);
insert into v (link) select public.create_bill_link('00000000-0000-0000-0000-00000000000a', repeat('a', 64),
  '{"merchant": "Midnight Poetry Cafe", "totalCents": 5600, "items": [
     {"name": "Fries", "totalCents": 1200}, {"name": "Beer", "qty": 3, "totalCents": 2700}, {"name": "Cake", "totalCents": 1700}]}',
  '[{"name": "Jun Wei", "isOwner": true, "isPayer": true}, {"name": "Mei", "colourIndex": 1, "request": {"email": "mei@example.com"}}, {"name": "Arif", "colourIndex": 2}]',
  '[{"item": 0, "person": 0}]');
update v set jun = (select id from public.bill_link_people where name = 'Jun Wei'),
  mei = (select id from public.bill_link_people where name = 'Mei'),
  arif = (select id from public.bill_link_people where name = 'Arif');
select pg_temp.ok((select count(*) from public.bill_link_people) = 3, 'link has its people');
select pg_temp.ok((select person_id = (select jun from v) from public.bill_link_picks), 'picks made before sending are kept');
select pg_temp.ok((select joined_by from public.bill_link_people where is_owner) = '00000000-0000-0000-0000-00000000000a', 'the payer has their own name');
select pg_temp.ok((select count(*) from public.bills) = 0, 'nothing in history until it is locked');

-- Joining
select pg_temp.fails(format('select public.join_bill_link(%L, %L, %L)', link, '00000000-0000-0000-0000-00000000000a', mei), 'own_bill', 'the owner cannot take a friend''s name') from v;
select pg_temp.ok(public.join_bill_link((select link from v), '00000000-0000-0000-0000-0000000000e1', (select mei from v)) = (select mei from v), 'a guest takes a name');
select pg_temp.fails(format('select public.join_bill_link(%L, %L, %L)', link, '00000000-0000-0000-0000-0000000000e2', mei), 'name_taken', 'a taken name cannot be taken again') from v;
select pg_temp.fails(format('select public.join_bill_link(%L, %L, %L)', link, '00000000-0000-0000-0000-0000000000e2', jun), 'name_taken', 'nobody can be the payer') from v;
select pg_temp.fails(format('select public.join_bill_link(%L, %L, null, %L)', link, '00000000-0000-0000-0000-0000000000e2', 'mei'), 'name_taken', 'a typed name cannot copy one on the bill') from v;
select public.join_bill_link((select link from v), '00000000-0000-0000-0000-0000000000e2', null, 'Priya');
select pg_temp.ok((select position = 3 and self_added and colour_index = 3 from public.bill_link_people where name = 'Priya'), 'someone not listed adds themselves');
select public.join_bill_link((select link from v), '00000000-0000-0000-0000-0000000000e2', (select arif from v));
select pg_temp.ok((select count(*) from public.bill_link_people where name = 'Priya') = 0, 'changing name removes the one they typed');
select pg_temp.ok((select count(*) from public.bill_link_people where joined_by = '00000000-0000-0000-0000-0000000000e2') = 1, 'one name per phone');

-- Tapping
select public.pick_bill_link_item((select link from v), '00000000-0000-0000-0000-0000000000e1', (select mei from v), 0, 'equal');
select pg_temp.ok((select count(*) from public.bill_link_picks where item_index = 0) = 2, 'two people share the fries');
select pg_temp.fails(format('select public.pick_bill_link_item(%L, %L, %L, 0, %L)', link, '00000000-0000-0000-0000-0000000000e1', arif, 'none'), 'not_found', 'friends cannot change each other''s picks') from v;
select pg_temp.fails(format('select public.pick_bill_link_item(%L, %L, %L, 9, %L)', link, '00000000-0000-0000-0000-0000000000e1', mei, 'equal'), 'unknown_item', 'only items on the receipt') from v;
select public.pick_bill_link_item((select link from v), '00000000-0000-0000-0000-0000000000e2', (select arif from v), 1, 'part', 2, 3);
select pg_temp.fails(format('select public.pick_bill_link_item(%L, %L, %L, 1, %L, 2, 3)', link, '00000000-0000-0000-0000-0000000000e1', mei, 'part'), 'nothing_left', 'the last beer cannot be taken twice') from v;
select public.pick_bill_link_item((select link from v), '00000000-0000-0000-0000-00000000000a', (select jun from v), 1, 'part', 1, 3);
select pg_temp.ok((select sum(portion_num) from public.bill_link_picks where item_index = 1) = 3, 'three thirds make a whole');
select pg_temp.fails(format('select public.pick_bill_link_item(%L, %L, %L, 1, %L)', link, '00000000-0000-0000-0000-0000000000e1', mei, 'equal'), 'nothing_left', 'nothing left to share') from v;
select pg_temp.fails(format('select public.pick_bill_link_item(%L, %L, %L, 2, %L, 3, 2)', link, '00000000-0000-0000-0000-0000000000e1', mei, 'part'), 'invalid_portion', 'no more than all of it') from v;
select public.pick_bill_link_item((select link from v), '00000000-0000-0000-0000-0000000000e1', (select mei from v), 2, 'part', 1, 2);
select pg_temp.fails(format('select public.pick_bill_link_item(%L, %L, %L, 1, %L)', link, '00000000-0000-0000-0000-0000000000e3', mei, 'none'), 'not_found', 'a stranger with the link cannot act as Mei') from v;
select public.mark_bill_link_person((select link from v), '00000000-0000-0000-0000-0000000000e1', 'done', true);
select pg_temp.ok((select done_at is not null from public.bill_link_people where name = 'Mei'), 'Mei is done');
select pg_temp.fails(format('select public.mark_bill_link_person(%L, %L, %L, true)', link, '00000000-0000-0000-0000-0000000000e1', 'paid'), 'bill_not_locked', 'no paying before it is final') from v;
select public.pick_bill_link_item((select link from v), '00000000-0000-0000-0000-00000000000a', (select arif from v), 2, 'part', 1, 2);
select pg_temp.ok((select count(*) from public.bill_link_picks where item_index = 2) = 2, 'the payer gives what is left to someone');

-- Payer clears someone
select public.clear_bill_link_person('00000000-0000-0000-0000-00000000000a', (select link from v), (select mei from v));
select pg_temp.ok((select joined_by is null and done_at is null from public.bill_link_people where name = 'Mei')
  and (select count(*) from public.bill_link_picks where person_id = (select mei from v)) = 0, 'clearing frees the name and the picks');
select pg_temp.fails(format('select public.clear_bill_link_person(%L, %L, %L)', '00000000-0000-0000-0000-00000000000b', link, mei), 'not_found', 'only the owner can clear') from v;
select public.join_bill_link((select link from v), '00000000-0000-0000-0000-0000000000e1', (select mei from v));

-- Lock
create or replace function pg_temp.bill() returns jsonb language sql as $$
  select '{"merchant": "Midnight Poetry Cafe", "totalCents": 5600, "splitMode": "items",
    "items": [{"position": 0, "name": "Fries", "totalCents": 1200}, {"position": 1, "name": "Beer", "qty": 3, "totalCents": 2700}, {"position": 2, "name": "Cake", "totalCents": 1700}],
    "participants": [
      {"position": 0, "name": "Jun Wei", "isOwner": true, "isPayer": true, "paid": true, "shareCents": 1500, "itemsCents": 1500, "adjustmentsCents": 0},
      {"position": 1, "name": "Mei", "shareCents": 1450, "itemsCents": 1450, "adjustmentsCents": 0},
      {"position": 2, "name": "Arif", "shareCents": 2650, "itemsCents": 2650, "adjustmentsCents": 0}],
    "allocations": [{"item": 0, "participant": 0}, {"item": 0, "participant": 1},
      {"item": 1, "participant": 0, "num": 1, "den": 3}, {"item": 1, "participant": 2, "num": 2, "den": 3},
      {"item": 2, "participant": 1, "num": 1, "den": 2}, {"item": 2, "participant": 2, "num": 1, "den": 2}]}'::jsonb $$;
select pg_temp.fails(format('select public.lock_bill_link(%L, %L, 1, pg_temp.bill())', '00000000-0000-0000-0000-00000000000a', link), 'link_changed', 'cannot lock a version the payer has not seen') from v;
select pg_temp.fails(format('select public.lock_bill_link(%L, %L, %s, pg_temp.bill())', '00000000-0000-0000-0000-00000000000b', link, (select rev from public.bill_links)), 'not_found', 'only the owner can lock') from v;
update v set bill = public.lock_bill_link('00000000-0000-0000-0000-00000000000a', link, (select rev from public.bill_links), pg_temp.bill());
select pg_temp.ok((select state = 'locked' and receipt = '{}'::jsonb and bill_id = (select bill from v) from public.bill_links), 'locked, receipt moved to the bill');
select pg_temp.ok((select count(*) from public.bill_allocations where portion_num is not null) = 4, 'portions saved on the bill');
select pg_temp.ok((select bool_and(lp.participant_id = bp.id and lp.name = bp.display_name) from public.bill_link_people lp
  join public.bill_participants bp on bp.bill_id = (select bill from v) and bp.position = lp.position), 'each name points at its line on the bill');
select pg_temp.ok((select count(*) from public.bill_link_people where request is not null) = 0, 'emails are dropped once the bill is saved');
select pg_temp.fails(format('select public.pick_bill_link_item(%L, %L, %L, 0, %L)', link, '00000000-0000-0000-0000-0000000000e1', mei, 'none'), 'bill_locked', 'no changes after the lock') from v;
select pg_temp.fails(format('select public.join_bill_link(%L, %L, null, %L)', link, '00000000-0000-0000-0000-0000000000e3', 'Late'), 'bill_locked', 'nobody new after the lock') from v;
select public.mark_bill_link_person((select link from v), '00000000-0000-0000-0000-0000000000e1', 'paid', true);
select pg_temp.ok((select said_paid_at is not null from public.bill_link_people where name = 'Mei'), 'Mei says it is paid');
select pg_temp.ok((select paid_at is null from public.bill_participants where display_name = 'Mei'), 'only the payer can tick it off');

-- Editing the bill keeps names pointing at their lines
select public.save_bill('00000000-0000-0000-0000-00000000000a',
  jsonb_set(pg_temp.bill(), '{participants,1,id}', to_jsonb((select participant_id from public.bill_link_people where name = 'Mei'))), (select bill from v));
select pg_temp.ok(exists (select 1 from public.bill_link_people lp join public.bill_participants bp on bp.id = lp.participant_id where lp.name = 'Mei'), 'an edited bill keeps the link to Mei');

-- Reopen and lock again onto the same bill
select public.reopen_bill_link('00000000-0000-0000-0000-00000000000a', (select link from v), '{"items": [{"name": "Fries", "totalCents": 1200}, {"name": "Beer"}, {"name": "Cake"}]}',
  jsonb_build_array(jsonb_build_object('name', 'Jun Wei', 'isOwner', true, 'isPayer', true),
    jsonb_build_object('name', 'Mei', 'joinedBy', '00000000-0000-0000-0000-0000000000e1'), jsonb_build_object('name', 'Arif')), '[{"item": 0, "person": 1}]');
select pg_temp.ok((select state = 'open' and bill_id = (select bill from v) from public.bill_links), 'reopened');
select pg_temp.ok((select joined_by = '00000000-0000-0000-0000-0000000000e1' from public.bill_link_people where name = 'Mei'), 'Mei keeps her name after reopening');
select pg_temp.ok(public.lock_bill_link('00000000-0000-0000-0000-00000000000a', (select link from v), (select rev from public.bill_links), pg_temp.bill()) = (select bill from v), 'locking again updates the same bill');
select pg_temp.ok((select count(*) from public.bills) = 1, 'no second bill');

-- Expiry and purge
update public.bill_links set expires_at = now() - interval '1 minute';
select pg_temp.fails(format('select public.mark_bill_link_person(%L, %L, %L, true)', link, '00000000-0000-0000-0000-0000000000e1', 'paid'), 'not_found', 'an expired link is closed to friends') from v;
insert into public.bill_links (owner_id, token_hash, receipt, expires_at) values
  ('00000000-0000-0000-0000-00000000000a', repeat('b', 64), '{"items": []}', now() - interval '5 days'),
  ('00000000-0000-0000-0000-00000000000a', repeat('c', 64), '{"items": []}', now() - interval '31 days');
select pg_temp.ok(public.purge_bill_links() = 2, 'purge drops finished links, and unfinished ones after 30 more days');
select pg_temp.ok((select token_hash from public.bill_links) = repeat('b', 64), 'the owner keeps an unfinished bill a while longer');
select pg_temp.ok((select count(*) from public.bills) = 1, 'the saved bill stays');

-- Limit
select public.create_bill_link('00000000-0000-0000-0000-00000000000b', md5(i::text) || md5(i::text), '{"items": []}', '[{"name": "Me", "isOwner": true}]', '[]') from generate_series(1, 20) i;
select pg_temp.fails('select public.create_bill_link(''00000000-0000-0000-0000-00000000000b'', repeat(''d'', 64), ''{"items": []}'', ''[{"name": "Me", "isOwner": true}]'', ''[]'')', 'too_many_links', 'at most 20 open links per account');
reset role;

-- Clients can't see or touch any of it, signed in or not
select set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated", "aal": "aal1"}', true);
set local role authenticated;
do $$
declare t text;
begin
  foreach t in array array['bill_links', 'bill_link_people', 'bill_link_picks'] loop
    begin
      execute 'select 1 from public.' || t;
      raise exception 'FAILED: % readable by clients', t;
    exception when insufficient_privilege then raise notice 'ok - % is closed to clients', t;
    end;
  end loop;
  begin
    perform public.join_bill_link(gen_random_uuid(), gen_random_uuid());
    raise exception 'FAILED: join_bill_link callable by clients';
  exception when insufficient_privilege then raise notice 'ok - link functions are closed to clients';
  end;
end $$;

-- Combined bills: several shares ticked at once, only where allowed
reset role;
insert into public.bills (id, owner_id, total_cents) values
  ('10000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000a', 100),
  ('10000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-00000000000b', 100);
insert into public.bill_participants (id, bill_id, display_name, user_id, invite_status) values
  ('30000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-0000000000c1', 'Mei', null, 'none'),
  ('30000000-0000-0000-0000-0000000000c2', '10000000-0000-0000-0000-0000000000c2', 'Jun', '00000000-0000-0000-0000-00000000000a', 'accepted'),
  ('30000000-0000-0000-0000-0000000000c3', '10000000-0000-0000-0000-0000000000c2', 'Arif', null, 'none');
set local role authenticated;
select pg_temp.ok(public.set_participants_paid(array['30000000-0000-0000-0000-0000000000c1', '30000000-0000-0000-0000-0000000000c2', '30000000-0000-0000-0000-0000000000c3']::uuid[]) = 2, 'ticks my bills and my own share, not other people''s');
reset role;
select pg_temp.ok((select paid_at is null from public.bill_participants where id = '30000000-0000-0000-0000-0000000000c3'), 'someone else''s line on their bill is untouched');
rollback;
