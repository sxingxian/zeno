-- Zeno · initial schema
-- Money is stored in integer cents (bigint). Receipt images are never stored.
-- Every table has RLS enabled. Clients (anon/authenticated) get the narrowest
-- grants; privileged work happens in the API Worker with the service role.

create extension if not exists citext with schema extensions;
create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.platform as enum ('pwa', 'ios', 'android');
create type public.tier as enum ('guest', 'free', 'paid');
create type public.limit_period as enum ('day', 'week', 'month');
create type public.entitlement_source as enum ('stripe', 'app_store', 'play', 'promo', 'admin');
create type public.entitlement_status as enum ('active', 'trialing', 'past_due', 'canceled', 'expired');
create type public.bill_status as enum ('open', 'settled');
create type public.split_mode as enum ('items', 'even');
create type public.invite_status as enum ('none', 'pending', 'accepted', 'declined', 'left');
create type public.admin_role as enum ('owner', 'support', 'compliance', 'viewer');
create type public.pdpa_kind as enum ('access', 'correction', 'deletion', 'withdrawal');
create type public.pdpa_status as enum ('received', 'in_progress', 'done', 'rejected');
create type public.promo_kind as enum ('months_free', 'tier_upgrade', 'bonus_scans');

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Settings and limits (admin-configurable)
-- ---------------------------------------------------------------------------
create table public.app_settings (
  key text primary key check (key ~ '^[a-z0-9_]{1,64}$'),
  value jsonb not null,
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create table public.scan_limits (
  platform public.platform not null,
  tier public.tier not null,
  max_scans integer check (max_scans is null or max_scans between 0 and 100000),
  period public.limit_period not null default 'month',
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (platform, tier)
);
comment on table public.scan_limits is
  'Scan allowance per platform and tier. max_scans null = unlimited. PWA scans use Workers AI; iOS/Android scans run OCR on device.';

-- Usage counters. subject = user id, or "ip:<sha256>" for guest abuse limits.
create table public.scan_usage (
  subject text not null check (char_length(subject) between 1 and 100),
  platform public.platform not null,
  period_start date not null,
  count integer not null default 0 check (count >= 0),
  updated_at timestamptz not null default now(),
  primary key (subject, platform, period_start)
);

-- Operational log for monitoring. Never holds receipt content.
create table public.scan_events (
  id bigint generated always as identity primary key,
  user_id uuid,
  platform public.platform not null,
  tier public.tier not null,
  outcome text not null check (outcome in ('ok', 'needs_review', 'unreadable', 'limited', 'error')),
  model text,
  latency_ms integer,
  created_at timestamptz not null default now()
);
create index scan_events_created_idx on public.scan_events (created_at desc);

-- ---------------------------------------------------------------------------
-- People
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (display_name is null or char_length(display_name) between 1 and 60),
  friend_code text unique not null default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  currency char(3) not null default 'SGD' check (currency ~ '^[A-Z]{3}$'),
  theme text not null default 'system' check (theme in ('system', 'light', 'dark')),
  app_icon text not null default 'peek' check (app_icon ~ '^[a-zA-Z]{2,20}$'),
  report_opt_in boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

create table public.entitlements (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  tier public.tier not null default 'free' check (tier in ('free', 'paid')),
  source public.entitlement_source,
  status public.entitlement_status not null default 'active',
  current_period_end timestamptz,
  stripe_customer_id text unique,
  stripe_subscription_id text unique,
  external_ref text,
  updated_at timestamptz not null default now()
);
create trigger entitlements_updated_at before update on public.entitlements
  for each row execute function public.set_updated_at();

-- Friends are created when someone accepts a bill invite from another user.
create table public.friendships (
  user_a uuid not null references public.profiles (id) on delete cascade,
  user_b uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b)
);
create index friendships_b_idx on public.friendships (user_b);

-- New auth users get a profile; permanent (non-anonymous) users also get a free entitlement.
create or replace function public.handle_new_user() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id) on conflict (id) do nothing;
  if coalesce(new.is_anonymous, false) = false then
    insert into public.entitlements (user_id) values (new.id) on conflict (user_id) do nothing;
  end if;
  return new;
end;
$$;

create or replace function public.handle_user_upgraded() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(old.is_anonymous, false) = true and coalesce(new.is_anonymous, false) = false then
    insert into public.entitlements (user_id) values (new.id) on conflict (user_id) do nothing;
  end if;
  return new;
end;
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();
create trigger on_auth_user_upgraded after update of is_anonymous on auth.users
  for each row execute function public.handle_user_upgraded();

-- ---------------------------------------------------------------------------
-- Bills
-- ---------------------------------------------------------------------------
create table public.bills (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  merchant text check (merchant is null or char_length(merchant) <= 120),
  receipt_date date,
  receipt_time time,
  currency char(3) not null default 'SGD' check (currency ~ '^[A-Z]{3}$'),
  subtotal_cents bigint,
  total_cents bigint not null,
  adjustments jsonb not null default '[]'::jsonb check (jsonb_typeof(adjustments) = 'array'),
  category text check (category is null or char_length(category) <= 40),
  split_mode public.split_mode not null default 'items',
  status public.bill_status not null default 'open',
  source_platform public.platform not null default 'pwa',
  payer_participant_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index bills_owner_created_idx on public.bills (owner_id, created_at desc);
create trigger bills_updated_at before update on public.bills
  for each row execute function public.set_updated_at();

create table public.bill_items (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.bills (id) on delete cascade,
  position smallint not null check (position between 0 and 199),
  name text not null check (char_length(name) between 1 and 120),
  qty smallint not null default 1 check (qty between 1 and 999),
  total_cents bigint not null,
  unit_price_cents bigint,
  unique (bill_id, position)
);

create table public.bill_participants (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.bills (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40),
  colour_index smallint not null default 0 check (colour_index between 0 and 11),
  position smallint not null default 0,
  user_id uuid references public.profiles (id) on delete set null,
  invite_status public.invite_status not null default 'none',
  share_cents bigint not null default 0,
  items_cents bigint not null default 0,
  adjustments_cents bigint not null default 0,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  unique (bill_id, user_id)
);
create index bill_participants_user_idx on public.bill_participants (user_id) where user_id is not null;
create index bill_participants_bill_idx on public.bill_participants (bill_id);

alter table public.bills
  add constraint bills_payer_fk foreign key (payer_participant_id)
  references public.bill_participants (id) on delete set null deferrable initially deferred;

create table public.bill_allocations (
  bill_item_id uuid not null references public.bill_items (id) on delete cascade,
  participant_id uuid not null references public.bill_participants (id) on delete cascade,
  primary key (bill_item_id, participant_id)
);
create index bill_allocations_participant_idx on public.bill_allocations (participant_id);

-- Invites by email. The email is kept only until the invite is answered or expires.
create table public.bill_invites (
  id uuid primary key default gen_random_uuid(),
  participant_id uuid not null unique references public.bill_participants (id) on delete cascade,
  email extensions.citext,
  token_hash text not null unique,
  created_by uuid not null references public.profiles (id) on delete cascade,
  expires_at timestamptz not null default now() + interval '14 days',
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Reports, promos
-- ---------------------------------------------------------------------------
create table public.report_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  format text not null default 'csv' check (format in ('csv', 'pdf')),
  frequency text not null default 'monthly' check (frequency in ('monthly')),
  enabled boolean not null default true,
  last_sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, format)
);

create table public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique,
  code_hint text not null check (char_length(code_hint) <= 12),
  label text not null check (char_length(label) <= 80),
  kind public.promo_kind not null,
  value integer not null check (value > 0),
  max_redemptions integer check (max_redemptions is null or max_redemptions > 0),
  redeemed_count integer not null default 0,
  expires_at timestamptz,
  active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table public.promo_redemptions (
  promo_id uuid not null references public.promo_codes (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  redeemed_at timestamptz not null default now(),
  primary key (promo_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Admin, compliance and audit
-- ---------------------------------------------------------------------------
create table public.admin_roles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role public.admin_role not null,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table public.admin_invites (
  id uuid primary key default gen_random_uuid(),
  email extensions.citext not null,
  role public.admin_role not null,
  token_hash text not null unique,
  expires_at timestamptz not null default now() + interval '24 hours',
  used_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table public.pdpa_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles (id) on delete set null,
  contact_email extensions.citext,
  kind public.pdpa_kind not null,
  status public.pdpa_status not null default 'received',
  due_at timestamptz not null default now() + interval '30 days',
  notes text check (notes is null or char_length(notes) <= 2000),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid,
  actor_role text,
  action text not null check (char_length(action) <= 80),
  target_type text check (target_type is null or char_length(target_type) <= 40),
  target_id text check (target_id is null or char_length(target_id) <= 80),
  reason text check (reason is null or char_length(reason) <= 500),
  ip_hash text,
  created_at timestamptz not null default now()
);
create index audit_log_created_idx on public.audit_log (created_at desc);

create or replace function public.audit_log_immutable() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'audit_log is append-only';
end;
$$;
create trigger audit_log_no_update before update or delete on public.audit_log
  for each row execute function public.audit_log_immutable();

-- ---------------------------------------------------------------------------
-- Access helpers
-- ---------------------------------------------------------------------------
-- True when the caller owns the bill or is an accepted participant.
create or replace function public.can_read_bill(p_bill_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.bills b
    where b.id = p_bill_id and b.owner_id = (select auth.uid())
  ) or exists (
    select 1 from public.bill_participants p
    where p.bill_id = p_bill_id
      and p.user_id = (select auth.uid())
      and p.invite_status in ('pending', 'accepted')
  );
$$;

create or replace function public.owns_bill(p_bill_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.bills b where b.id = p_bill_id and b.owner_id = (select auth.uid()));
$$;

-- MFA: once a user has a verified authenticator, every data request must be AAL2.
create or replace function public.mfa_satisfied() returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), 'aal1') = 'aal2'
    or not exists (
      select 1 from auth.mfa_factors f
      where f.user_id = (select auth.uid()) and f.status = 'verified'
    );
$$;

create or replace function public.is_permanent_user() returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false;
$$;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.app_settings enable row level security;
alter table public.scan_limits enable row level security;
alter table public.scan_usage enable row level security;
alter table public.scan_events enable row level security;
alter table public.profiles enable row level security;
alter table public.entitlements enable row level security;
alter table public.friendships enable row level security;
alter table public.bills enable row level security;
alter table public.bill_items enable row level security;
alter table public.bill_participants enable row level security;
alter table public.bill_allocations enable row level security;
alter table public.bill_invites enable row level security;
alter table public.report_jobs enable row level security;
alter table public.promo_codes enable row level security;
alter table public.promo_redemptions enable row level security;
alter table public.admin_roles enable row level security;
alter table public.admin_invites enable row level security;
alter table public.pdpa_requests enable row level security;
alter table public.audit_log enable row level security;

-- Start from nothing, then grant only what clients need.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated, public;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated, public;

grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- Public read: limits (shown in the app before sign-in)
grant select on public.scan_limits to anon, authenticated;
create policy "limits are public" on public.scan_limits for select to anon, authenticated using (true);

-- Profiles: read and edit your own
grant select, update (display_name, currency, theme, app_icon, report_opt_in) on public.profiles to authenticated;
create policy "own profile read" on public.profiles for select to authenticated
  using (id = (select auth.uid()));
create policy "own profile update" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- Entitlements: read your own; written only by the API
grant select on public.entitlements to authenticated;
create policy "own entitlement read" on public.entitlements for select to authenticated
  using (user_id = (select auth.uid()));

-- Friendships: read your own
grant select, delete on public.friendships to authenticated;
create policy "own friendships read" on public.friendships for select to authenticated
  using ((select auth.uid()) in (user_a, user_b));
create policy "own friendships delete" on public.friendships for delete to authenticated
  using ((select auth.uid()) in (user_a, user_b));

-- Bills: owners read/write; accepted participants read. Guests keep bills on device only.
grant select, insert, update, delete on public.bills to authenticated;
create policy "bills read" on public.bills for select to authenticated
  using (public.can_read_bill(id));
create policy "bills insert" on public.bills for insert to authenticated
  with check (owner_id = (select auth.uid()) and public.is_permanent_user());
create policy "bills update" on public.bills for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "bills delete" on public.bills for delete to authenticated
  using (owner_id = (select auth.uid()));

grant select, insert, update, delete on public.bill_items to authenticated;
create policy "items read" on public.bill_items for select to authenticated using (public.can_read_bill(bill_id));
create policy "items write" on public.bill_items for all to authenticated
  using (public.owns_bill(bill_id)) with check (public.owns_bill(bill_id));

grant select, insert, update, delete on public.bill_participants to authenticated;
create policy "participants read" on public.bill_participants for select to authenticated
  using (public.can_read_bill(bill_id));
create policy "participants write" on public.bill_participants for all to authenticated
  using (public.owns_bill(bill_id)) with check (public.owns_bill(bill_id));

grant select, insert, delete on public.bill_allocations to authenticated;
create policy "allocations read" on public.bill_allocations for select to authenticated
  using (exists (select 1 from public.bill_items i where i.id = bill_item_id and public.can_read_bill(i.bill_id)));
create policy "allocations write" on public.bill_allocations for all to authenticated
  using (exists (select 1 from public.bill_items i where i.id = bill_item_id and public.owns_bill(i.bill_id)))
  with check (exists (select 1 from public.bill_items i where i.id = bill_item_id and public.owns_bill(i.bill_id)));

-- Reports: manage your own
grant select, insert, update, delete on public.report_jobs to authenticated;
create policy "own reports" on public.report_jobs for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- MFA is enforced on every personal table with restrictive policies.
create policy "mfa profiles" on public.profiles as restrictive for all to authenticated using (public.mfa_satisfied());
create policy "mfa entitlements" on public.entitlements as restrictive for all to authenticated using (public.mfa_satisfied());
create policy "mfa friendships" on public.friendships as restrictive for all to authenticated using (public.mfa_satisfied());
create policy "mfa bills" on public.bills as restrictive for all to authenticated using (public.mfa_satisfied());
create policy "mfa items" on public.bill_items as restrictive for all to authenticated using (public.mfa_satisfied());
create policy "mfa participants" on public.bill_participants as restrictive for all to authenticated using (public.mfa_satisfied());
create policy "mfa allocations" on public.bill_allocations as restrictive for all to authenticated using (public.mfa_satisfied());
create policy "mfa reports" on public.report_jobs as restrictive for all to authenticated using (public.mfa_satisfied());

-- No client policies (service role only): app_settings, scan_usage, scan_events,
-- bill_invites, promo_codes, promo_redemptions, admin_roles, admin_invites,
-- pdpa_requests, audit_log.

grant execute on function public.can_read_bill(uuid) to authenticated;
grant execute on function public.owns_bill(uuid) to authenticated;
grant execute on function public.mfa_satisfied() to authenticated;
grant execute on function public.is_permanent_user() to authenticated;
