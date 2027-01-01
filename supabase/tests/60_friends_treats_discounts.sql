-- Zeno database tests: treats and whose discount on a bill, a link's receipt, and one balance per friend.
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
create temp table v (cafe uuid, mart uuid, asked uuid, link uuid);

-- Jun's bill: Mei is treated, the voucher is Arif's and worth more than Arif's share.
insert into v (cafe) select public.save_bill('00000000-0000-0000-0000-00000000000a', '{
  "merchant": "Cafe", "receiptDate": "2026-12-31", "currency": "SGD", "totalCents": 1000,
  "adjustments": [{"kind": "discount", "label": "Voucher", "amountCents": -500, "credit": {"to": 2, "rest": "back"}}],
  "treat": {"who": [1]},
  "items": [{"position": 0, "name": "Food", "totalCents": 1500}],
  "participants": [
    {"position": 0, "name": "Jun", "isOwner": true, "isPayer": true, "paid": true, "shareCents": 1200, "itemsCents": 0, "adjustmentsCents": 0},
    {"position": 1, "name": "Mei", "shareCents": 0, "itemsCents": 0, "adjustmentsCents": 0},
    {"position": 2, "name": "Arif", "shareCents": -200, "itemsCents": 0, "adjustmentsCents": 0}],
  "allocations": []}');
select pg_temp.ok((select treat -> 'who' ->> 0 = '1' from public.bills where id = (select cafe from v)), 'the treat is saved');
select pg_temp.ok((select adjustments #>> '{0,credit,to}' = '2' from public.bills where id = (select cafe from v)), 'whose discount travels with the charge');

-- Mei's bill, shared with Jun (accepted), with Arif on it too; and one Jun hasn't accepted.
update v set mart = public.save_bill('00000000-0000-0000-0000-00000000000b', '{
  "merchant": "Mart", "receiptDate": "2026-12-29", "currency": "SGD", "totalCents": 4620, "treat": null,
  "items": [{"position": 0, "name": "Food", "totalCents": 4620}],
  "participants": [
    {"position": 0, "name": "Mei Ling", "isOwner": true, "isPayer": true, "paid": true, "shareCents": 1580, "itemsCents": 0, "adjustmentsCents": 0},
    {"position": 1, "name": "Jun", "shareCents": 1240, "itemsCents": 0, "adjustmentsCents": 0},
    {"position": 2, "name": "Arif", "shareCents": 1800, "itemsCents": 0, "adjustmentsCents": 0}],
  "allocations": []}');
update v set asked = public.save_bill('00000000-0000-0000-0000-00000000000b', '{
  "merchant": "Asked", "currency": "SGD", "totalCents": 100,
  "items": [{"position": 0, "name": "Food", "totalCents": 100}],
  "participants": [
    {"position": 0, "name": "Mei Ling", "isOwner": true, "isPayer": true, "paid": true, "shareCents": 50, "itemsCents": 0, "adjustmentsCents": 0},
    {"position": 1, "name": "Jun", "shareCents": 50, "itemsCents": 0, "adjustmentsCents": 0}],
  "allocations": []}');
select pg_temp.ok((select treat is null from public.bills where id = (select mart from v)), 'no treat is saved as none');
update public.bill_participants set user_id = '00000000-0000-0000-0000-00000000000a', invite_status = 'accepted' where bill_id = (select mart from v) and display_name = 'Jun';
update public.bill_participants set user_id = '00000000-0000-0000-0000-00000000000a', invite_status = 'pending' where bill_id = (select asked from v) and display_name = 'Jun';

-- Jun's lines
create temp view jun as select * from public.friend_lines('00000000-0000-0000-0000-00000000000a', false);
select pg_temp.ok((select count(*) from jun) = 2, 'one line per open bill: Arif''s voucher and my share of Mei''s bill');
select pg_temp.ok((select cents = -200 and you_paid and can_mark from jun where merchant = 'Cafe'), 'I owe Arif what was left of the voucher');
select pg_temp.ok((select cents = -1240 and not you_paid and can_mark and friend_user = '00000000-0000-0000-0000-00000000000b' from jun where merchant = 'Mart'), 'I owe Mei my share, and can tick it');
select pg_temp.ok((select count(*) from jun where friend_name = 'Mei') = 0, 'someone treated owes nothing');
select pg_temp.ok((select count(*) from jun where merchant = 'Asked') = 0, 'a request I haven''t accepted isn''t counted');
-- Mei's lines on the same bill: everyone owes her, and only hers
select pg_temp.ok((select sum(cents) = 3090 and bool_and(can_mark) from public.friend_lines('00000000-0000-0000-0000-00000000000b', false)), 'whoever paid sees everyone else''s share');
select pg_temp.ok((select count(*) from public.friend_lines('00000000-0000-0000-0000-00000000000c', false)) = 0, 'a stranger has no lines');
-- Settled
update public.bill_participants set paid_at = now() where bill_id = (select mart from v) and display_name = 'Jun';
select pg_temp.ok((select count(*) from public.friend_lines('00000000-0000-0000-0000-00000000000a', false)) = 1, 'a settled line leaves the balance');
select pg_temp.ok((select settled_at is not null from public.friend_lines('00000000-0000-0000-0000-00000000000a', true) where merchant = 'Mart'), 'and is in what was settled');

-- A link's receipt
update v set link = public.create_bill_link('00000000-0000-0000-0000-00000000000a', repeat('b', 64),
  '{"merchant": "Cafe", "totalCents": 100, "items": [{"name": "Tea", "totalCents": 100}]}',
  '[{"name": "Jun", "isOwner": true, "isPayer": true}, {"name": "Mei"}]', '[]');
select public.set_bill_link_receipt('00000000-0000-0000-0000-00000000000a', (select link from v), '{"merchant": "Cafe", "totalCents": 100, "items": [{"name": "Tea", "totalCents": 100}], "treat": {"who": [1]}}');
select pg_temp.ok((select receipt #>> '{treat,who,0}' = '1' and rev > 1 from public.bill_links where id = (select link from v)), 'the payer changes the treat, and open phones see it');
select pg_temp.fails(format('select public.set_bill_link_receipt(%L, %L, %L)', '00000000-0000-0000-0000-00000000000b', link, '{"items": [1]}'), 'link_closed', 'nobody else can') from v;
select pg_temp.fails(format('select public.set_bill_link_receipt(%L, %L, %L)', '00000000-0000-0000-0000-00000000000a', link, '{"items": []}'), 'link_changed', 'items people tapped can''t be swapped') from v;
reset role;

-- History counts only people with something to pay
select set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}', true);
set local role authenticated;
select pg_temp.ok((select to_settle = 1 from public.my_bills where bill_id = (select b.id from public.bills b where b.merchant = 'Cafe')), 'someone treated isn''t "to settle"');
do $$
begin
  begin
    perform public.friend_lines('00000000-0000-0000-0000-00000000000b', false);
    raise exception 'FAILED: friend_lines callable by clients';
  exception when insufficient_privilege then raise notice 'ok - balances go through the API only';
  end;
end $$;
rollback;
