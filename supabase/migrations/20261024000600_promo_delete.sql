-- Promo codes can be deleted from the admin portal. A code nobody used is
-- removed outright; a used code is archived instead (it stops working and
-- leaves the list), so the record of who redeemed it stays.
alter table public.promo_codes
  add column deleted_at timestamptz,
  add constraint promo_codes_deleted_inactive check (deleted_at is null or not active);

create index promo_codes_listed on public.promo_codes (created_at desc) where deleted_at is null;
