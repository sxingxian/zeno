-- 1. Usernames: how people find each other to share bills.
--    Stored lower-case; 5–20 letters or digits; unique. Set by the API only.
alter table public.profiles
  add column username text
    check (username is null or username ~ '^[a-z0-9]{5,20}$');
create unique index profiles_username_key on public.profiles (username) where username is not null;
-- username stays out of the "authenticated" column grant: the API checks
-- availability and reserved words before writing it.

-- 2. Ads for free and guest users (same model as Zyra).
create table public.ad_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  impressions_per_session integer not null default 1 check (impressions_per_session between 0 and 6),
  placements text[] not null default array['history']::text[]
    check (placements <@ array['history', 'share']::text[]),
  network_enabled boolean not null default false,
  adsense_client text check (adsense_client is null or adsense_client ~ '^ca-pub-[0-9]{10,20}$'),
  adsense_slots jsonb not null default '{}'::jsonb check (jsonb_typeof(adsense_slots) = 'object'),
  consent_version integer not null default 1 check (consent_version >= 1),
  updated_by uuid,
  updated_at timestamptz not null default now()
);
insert into public.ad_settings (id) values (true);

create table public.ad_impressions_daily (
  day date not null default current_date,
  placement text not null check (placement in ('history', 'share')),
  tier text not null check (tier in ('guest', 'free')),
  count integer not null default 0 check (count >= 0),
  primary key (day, placement, tier)
);

-- Who agreed to what, for accountability (PDPA / Google's consent policy).
create table public.ad_consents (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users (id) on delete cascade,
  version integer not null check (version >= 1),
  personalised boolean not null,
  created_at timestamptz not null default now()
);
create index ad_consents_user on public.ad_consents (user_id, created_at desc);
create index ad_consents_created on public.ad_consents (created_at desc);

alter table public.ad_settings enable row level security;
alter table public.ad_impressions_daily enable row level security;
alter table public.ad_consents enable row level security;
-- No client policies: the API (service role) reads and writes all three.
revoke all on public.ad_settings, public.ad_impressions_daily, public.ad_consents from anon, authenticated;
grant all on public.ad_settings, public.ad_impressions_daily, public.ad_consents to service_role;

create or replace function public.record_ad_impression(p_placement text, p_tier text) returns void
language sql security definer set search_path = public as $$
  insert into public.ad_impressions_daily (day, placement, tier, count)
  values (current_date, p_placement, p_tier, 1)
  on conflict (day, placement, tier) do update set count = public.ad_impressions_daily.count + 1;
$$;
revoke execute on function public.record_ad_impression(text, text) from public, anon, authenticated;
grant execute on function public.record_ad_impression(text, text) to service_role;
