-- Zeno database tests: spending by item, translated names, and long receipts.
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
  ('00000000-0000-0000-0000-00000000000b', 'mei@example.com', false),
  ('00000000-0000-0000-0000-00000000000c', 'other@example.com', false);

set local role service_role;
create temp table v (cafe uuid, even_bill uuid, asked uuid, yen uuid, scan uuid);

-- Jun: fries shared by 4, a steak alone, 1 of 3 beers. 14.30 of service and 14.16 of tax on 143.00 of food.
insert into v (cafe) select public.save_bill('00000000-0000-0000-0000-00000000000a', '{
  "merchant": "Sakura", "receiptDate": "2026-12-31", "currency": "SGD", "totalCents": 8507, "category": "Dining",
  "translation": {"to": "en", "merchant": "さくら"},
  "items": [
    {"position": 0, "name": "Fries", "printed": "ポテト", "totalCents": 1200},
    {"position": 1, "name": "Steak", "totalCents": 3200, "discountCents": 300},
    {"position": 2, "name": "Beer", "qty": 3, "totalCents": 2700}],
  "participants": [
    {"position": 0, "name": "Jun", "isOwner": true, "isPayer": true, "paid": true, "shareCents": 6230, "itemsCents": 4700, "adjustmentsCents": 930},
    {"position": 1, "name": "Mei", "shareCents": 0, "itemsCents": 600, "adjustmentsCents": 0},
    {"position": 2, "name": "Arif", "shareCents": 2277, "itemsCents": 1800, "adjustmentsCents": 0}],
  "treat": {"who": [1], "by": [0]},
  "allocations": [
    {"item": 0, "participant": 0}, {"item": 0, "participant": 1},
    {"item": 1, "participant": 0},
    {"item": 2, "participant": 0, "num": 1, "den": 3}, {"item": 2, "participant": 2}]}');
select pg_temp.ok((select printed_name = 'ポテト' and name = 'Fries' from public.bill_items where bill_id = (select cafe from v) and position = 0), 'the printed name is kept with the translation');
select pg_temp.ok((select printed_name is null from public.bill_items where bill_id = (select cafe from v) and position = 1), 'and left out when there is none');
select pg_temp.ok((select translation ->> 'merchant' = 'さくら' from public.bills where id = (select cafe from v)), 'the shop''s printed name too');

create temp view s as select * from public.spending_bills('00000000-0000-0000-0000-00000000000a', '2026-12-01', '2027-01-01', true);
select pg_temp.ok((select mine_cents = 6230 and total_cents = 8507 from s), 'the saved share, and the whole bill');
-- 4700 of 7100 of food, on 8507 paid, is 5631; the rest of 6230 paid for Mei.
select pg_temp.ok((select treating_cents = 599 from s), 'paying for a friend is kept apart');
select pg_temp.ok((select jsonb_array_length(lines) = 3 from s), 'three things Jun had');
select pg_temp.ok((select lines -> 0 @> '{"name": "Fries", "cents": 600, "eachCents": 1200, "alone": false, "count": null}' from s), 'half of the fries');
select pg_temp.ok((select lines -> 1 @> '{"cents": 3200, "eachCents": 3500, "alone": true}' from s), 'the steak, at its price before the promo');
select pg_temp.ok((select lines -> 2 @> '{"cents": 900, "eachCents": 900, "count": 1}' from s), 'one of three beers');
select pg_temp.ok((select lines is null from public.spending_bills('00000000-0000-0000-0000-00000000000a', '2026-12-01', '2027-01-01', false)), 'totals come without the lines');
select pg_temp.ok((select count(*) = 0 from public.spending_bills('00000000-0000-0000-0000-00000000000a', '2026-11-01', '2026-12-01', true)), 'only the days asked for');
select pg_temp.ok((select count(*) = 0 from public.spending_bills('00000000-0000-0000-0000-00000000000c', '2026-12-01', '2027-01-01', true)), 'nobody sees someone else''s spending');

-- Split evenly, settled in another currency, and someone else's bill Jun hasn't accepted.
update v set yen = public.save_bill('00000000-0000-0000-0000-00000000000a', '{
  "merchant": "Ramen", "receiptDate": "2026-11-02", "currency": "JPY", "totalCents": 3000, "splitMode": "even",
  "fx": {"currency": "SGD", "rate": 0.0088, "source": "manual", "totalCents": 2640},
  "items": [{"position": 0, "name": "Ramen", "qty": 2, "totalCents": 2000}, {"position": 1, "name": "Beer", "totalCents": 1000}],
  "participants": [
    {"position": 0, "name": "Jun", "isOwner": true, "isPayer": true, "paid": true, "shareCents": 1500, "itemsCents": 1500, "adjustmentsCents": 0, "fxShareCents": 1320},
    {"position": 1, "name": "Mei", "shareCents": 1500, "itemsCents": 1500, "adjustmentsCents": 0, "fxShareCents": 1320}],
  "allocations": []}');
create temp view y as select * from public.spending_bills('00000000-0000-0000-0000-00000000000a', '2026-11-01', '2026-12-01', true);
select pg_temp.ok((select currency = 'SGD' and mine_cents = 1320 and total_cents = 2640 and receipt_currency = 'JPY' from y), 'a converted bill counts in what it was settled in');
select pg_temp.ok((select lines -> 0 @> '{"cents": 1000, "eachCents": 1000, "alone": false}' and lines -> 1 @> '{"cents": 500}' from y), 'an even split is a part of everything');
update v set asked = public.save_bill('00000000-0000-0000-0000-00000000000b', '{
  "merchant": "Asked", "receiptDate": "2026-10-10", "currency": "SGD", "totalCents": 100,
  "items": [{"position": 0, "name": "Food", "totalCents": 100}],
  "participants": [
    {"position": 0, "name": "Mei", "isOwner": true, "isPayer": true, "paid": true, "shareCents": 50, "itemsCents": 50, "adjustmentsCents": 0},
    {"position": 1, "name": "Jun", "shareCents": 50, "itemsCents": 50, "adjustmentsCents": 0}],
  "allocations": [{"item": 0, "participant": 0}, {"item": 0, "participant": 1}]}');
update public.bill_participants set user_id = '00000000-0000-0000-0000-00000000000a', invite_status = 'pending' where bill_id = (select asked from v) and display_name = 'Jun';
select pg_temp.ok((select count(*) = 0 from public.spending_bills('00000000-0000-0000-0000-00000000000a', '2026-10-01', '2026-11-01', true)), 'not a bill you haven''t accepted');
update public.bill_participants set invite_status = 'accepted' where bill_id = (select asked from v) and display_name = 'Jun';
select pg_temp.ok((select mine_cents = 50 from public.spending_bills('00000000-0000-0000-0000-00000000000a', '2026-10-01', '2026-11-01', true)), 'but it counts once you have');

-- Moving an item
select public.set_item_kind('00000000-0000-0000-0000-00000000000a', 'beer', 'soft', (select cafe from v));
select public.set_item_kind('00000000-0000-0000-0000-00000000000a', 'beer', 'fun', (select cafe from v));
select pg_temp.ok((select count(*) = 1 and max(kind) = 'fun' from public.item_kinds where user_id = '00000000-0000-0000-0000-00000000000a'), 'moved twice, kept once');
select public.set_item_kind('00000000-0000-0000-0000-00000000000a', 'beer', 'alcohol');
select pg_temp.ok((select count(*) = 1 and max(kind) = 'alcohol' and bool_and(bill_id is null) from public.item_kinds where user_id = '00000000-0000-0000-0000-00000000000a'), 'every one of them means every one');
select public.set_item_kind('00000000-0000-0000-0000-00000000000a', 'beer', 'other');
select pg_temp.ok((select count(*) = 1 from public.item_kinds where user_id = '00000000-0000-0000-0000-00000000000a'), 'changing that again doesn''t add another');
select pg_temp.fails(format('select public.set_item_kind(%L, ''beer'', ''fun'', %L)', '00000000-0000-0000-0000-00000000000c', (select cafe from v)), 'not_found', 'not on a bill you''re not on');

-- Long receipts: 4 photos for one scan
update v set scan = public.start_long_scan('00000000-0000-0000-0000-00000000000a', 4);
select pg_temp.ok((select public.take_scan_photo((select scan from v), '00000000-0000-0000-0000-00000000000c') is null), 'nobody else can use a scan');
select pg_temp.ok((select public.take_scan_photo((select scan from v), '00000000-0000-0000-0000-00000000000a') = 2), 'the second photo leaves two');
select pg_temp.ok((select public.take_scan_photo((select scan from v), '00000000-0000-0000-0000-00000000000a') = 1), 'the third leaves one');
select public.return_scan_photo((select scan from v), '00000000-0000-0000-0000-00000000000a');
select pg_temp.ok((select public.take_scan_photo((select scan from v), '00000000-0000-0000-0000-00000000000a') = 1), 'a photo that failed can be taken again');
select pg_temp.ok((select public.take_scan_photo((select scan from v), '00000000-0000-0000-0000-00000000000a') = 0), 'the fourth is the last');
select pg_temp.ok((select public.take_scan_photo((select scan from v), '00000000-0000-0000-0000-00000000000a') is null), 'and no fifth');
update public.long_scans set photos = 1, created_at = now() - interval '2 hours';
select pg_temp.ok((select public.take_scan_photo((select scan from v), '00000000-0000-0000-0000-00000000000a') is null), 'nor after an hour');
update public.long_scans set created_at = now() - interval '2 days';
select public.start_long_scan('00000000-0000-0000-0000-00000000000a', 2);
select pg_temp.ok((select count(*) = 1 from public.long_scans), 'old ones are cleared away');

-- Translations a day
select pg_temp.ok((select public.take_translation('00000000-0000-0000-0000-00000000000a', 2)), 'one translation');
select pg_temp.ok((select public.take_translation('00000000-0000-0000-0000-00000000000a', 2)), 'two');
select pg_temp.ok((select not public.take_translation('00000000-0000-0000-0000-00000000000a', 2)), 'not a third');
select pg_temp.ok((select public.take_translation('00000000-0000-0000-0000-00000000000b', 2)), 'each person has their own');
update public.translation_usage set day = day - 1;
select pg_temp.ok((select public.take_translation('00000000-0000-0000-0000-00000000000a', 2)), 'a new day starts again');

-- Only the API
reset role;
select pg_temp.ok((select bool_and(not has_table_privilege(r, t, 'select') and not has_table_privilege(r, t, 'insert'))
  from unnest(array['anon', 'authenticated']) r, unnest(array['public.item_kinds', 'public.long_scans', 'public.translation_usage']) t), 'the new tables are closed to clients');
select pg_temp.ok((select bool_and(not has_function_privilege(r, f, 'execute')) from unnest(array['anon', 'authenticated']) r, unnest(array[
  'public.take_translation(uuid, integer)', 'public.start_long_scan(uuid, integer)', 'public.take_scan_photo(uuid, uuid)', 'public.return_scan_photo(uuid, uuid)',
  'public.set_item_kind(uuid, text, text, uuid)', 'public.spending_bills(uuid, date, date, boolean, integer)', 'public.save_bill(uuid, jsonb, uuid)']) f), 'and so are the new functions');
delete from auth.users where id = '00000000-0000-0000-0000-00000000000a';
select pg_temp.ok((select (select count(*) from public.item_kinds) + (select count(*) from public.long_scans) + (select count(*) from public.translation_usage where user_id = '00000000-0000-0000-0000-00000000000a') = 0), 'deleting an account takes these with it');
rollback;
