-- History screen (PWA mockup 7 / 7b): each row shows the bill's category icon,
-- how many people still have to settle, and who added you. New columns are
-- appended to my_bills; security_invoker keeps RLS in force, so a participant
-- only ever sees bills they are on.

create or replace view public.my_bills
with (security_invoker = true)
as
select
  b.id as bill_id,
  b.merchant,
  b.receipt_date,
  b.created_at,
  b.currency,
  b.total_cents,
  b.status,
  b.owner_id,
  (b.owner_id = (select auth.uid())) as is_owner,
  me.id as my_participant_id,
  me.invite_status as my_invite_status,
  me.share_cents as my_share_cents,
  me.paid_at as my_paid_at,
  (select count(*) from public.bill_participants c where c.bill_id = b.id) as people,
  b.category,
  (
    select count(*)
    from public.bill_participants c
    where c.bill_id = b.id
      and c.paid_at is null
      and c.id is distinct from b.payer_participant_id
  ) as to_settle,
  (
    select o.display_name
    from public.bill_participants o
    where o.bill_id = b.id and o.user_id = b.owner_id
    limit 1
  ) as owner_name
from public.bills b
left join public.bill_participants me
  on me.bill_id = b.id and me.user_id = (select auth.uid());

grant select on public.my_bills to authenticated;
