-- Scans for watching an ad (Google rewarded ads, Ad Manager). Guests and free
-- accounts choose to watch one full-screen ad and get extra scans for this
-- allowance period. Google allows rewards only for rewarded inventory, never
-- for ordinary display ads, so this is separate from the History/share slots.
--
-- Set in the admin portal: on/off, the rewarded ad unit, and per plan how many
-- scans an ad gives and how many ads a day and a month count. A network cap
-- (hashed IP) stops one network collecting rewards across many guest sessions.

alter table public.ad_settings
  add column rewarded_enabled boolean not null default false,
  add column rewarded_ad_unit text
    check (rewarded_ad_unit is null or rewarded_ad_unit ~ '^/[0-9]{3,20}(/[A-Za-z0-9_.-]{1,100}){1,5}$'),
  add column rewarded_publisher_id text
    check (rewarded_publisher_id is null or rewarded_publisher_id ~ '^pub-[0-9]{10,20}$'),
  add column rewarded_ip_daily integer not null default 10 check (rewarded_ip_daily between 0 and 1000);

create table public.ad_reward_rules (
  tier text primary key check (tier in ('guest', 'free')),
  scans_per_ad integer not null check (scans_per_ad between 1 and 50),
  per_day integer not null check (per_day between 0 and 20),
  per_month integer not null check (per_month between 0 and 100),
  updated_at timestamptz not null default now()
);
insert into public.ad_reward_rules (tier, scans_per_ad, per_day, per_month) values
  ('guest', 1, 1, 2),
  ('free', 2, 2, 3)
on conflict (tier) do nothing;

-- Extra scans for one allowance period (same subject and period as scan_usage).
create table public.scan_bonus (
  subject text not null check (char_length(subject) between 1 and 100),
  platform public.platform not null,
  period_start date not null,
  scans integer not null default 0 check (scans >= 0),
  updated_at timestamptz not null default now(),
  primary key (subject, platform, period_start)
);

-- One row per ad someone started; granted once Google says it was watched.
create table public.ad_rewards (
  id uuid primary key default gen_random_uuid(),
  subject text not null check (char_length(subject) between 1 and 100),
  tier text not null check (tier in ('guest', 'free')),
  platform public.platform not null default 'pwa',
  ip_hash text check (ip_hash is null or length(ip_hash) <= 64),
  scans integer not null check (scans between 1 and 50),
  status text not null default 'started' check (status in ('started', 'granted')),
  created_at timestamptz not null default now(),
  granted_at timestamptz
);
create index ad_rewards_subject on public.ad_rewards (subject, created_at desc);
create index ad_rewards_ip on public.ad_rewards (ip_hash, created_at desc) where ip_hash is not null;
create index ad_rewards_granted on public.ad_rewards (granted_at desc) where status = 'granted';

alter table public.ad_reward_rules enable row level security;
alter table public.scan_bonus enable row level security;
alter table public.ad_rewards enable row level security;
revoke all on public.ad_reward_rules, public.scan_bonus, public.ad_rewards from anon, authenticated;
grant all on public.ad_reward_rules, public.scan_bonus, public.ad_rewards to service_role;

create or replace function public.scan_bonus_for(p_subject text, p_platform public.platform, p_start date)
returns integer language sql stable security definer set search_path = '' as $$
  select coalesce((select b.scans from public.scan_bonus b
    where b.subject = p_subject and b.platform = p_platform and b.period_start = p_start), 0);
$$;
revoke execute on function public.scan_bonus_for(text, public.platform, date) from public, anon, authenticated;
grant execute on function public.scan_bonus_for(text, public.platform, date) to service_role;

-- Start of today and of this month in Singapore time, as instants.
create or replace function public.sg_day_start() returns timestamptz
language sql stable set search_path = '' as $$
  select (public.period_start_sg('day')::timestamp) at time zone 'Asia/Singapore';
$$;
create or replace function public.sg_month_start() returns timestamptz
language sql stable set search_path = '' as $$
  select (public.period_start_sg('month')::timestamp) at time zone 'Asia/Singapore';
$$;

/**
 * Whether this person can earn scans with an ad right now, and how many are
 * left today and this month. Status: ok | off | unlimited | day | month | network.
 */
create or replace function public.ad_reward_offer(p_subject text, p_tier text, p_ip_hash text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  s public.ad_settings%rowtype;
  r public.ad_reward_rules%rowtype;
  v_max integer;
  v_day integer;
  v_month integer;
  v_ip integer;
  v_status text := 'ok';
begin
  select * into s from public.ad_settings limit 1;
  if not found or not s.rewarded_enabled or s.rewarded_ad_unit is null then
    return jsonb_build_object('status', 'off');
  end if;
  select * into r from public.ad_reward_rules where tier = p_tier;
  if not found or r.per_day = 0 or r.per_month = 0 then
    return jsonb_build_object('status', 'off');
  end if;
  select l.max_scans into v_max from public.scan_limits l
  where l.platform = 'pwa' and l.tier = p_tier::public.tier;
  if found and v_max is null then
    return jsonb_build_object('status', 'unlimited');
  end if;

  select count(*) filter (where a.granted_at >= public.sg_day_start()),
         count(*) filter (where a.granted_at >= public.sg_month_start())
    into v_day, v_month
  from public.ad_rewards a
  where a.subject = p_subject and a.status = 'granted' and a.granted_at >= public.sg_month_start();

  if p_ip_hash is not null then
    select count(*) into v_ip from public.ad_rewards a
    where a.ip_hash = p_ip_hash and a.status = 'granted' and a.granted_at >= public.sg_day_start();
  end if;

  if v_month >= r.per_month then
    v_status := 'month';
  elsif v_day >= r.per_day then
    v_status := 'day';
  elsif coalesce(v_ip, 0) >= s.rewarded_ip_daily then
    v_status := 'network';
  end if;

  return jsonb_build_object(
    'status', v_status,
    'scans', r.scans_per_ad,
    'leftToday', greatest(0, least(r.per_day - v_day, r.per_month - v_month)),
    'leftThisMonth', greatest(0, r.per_month - v_month)
  );
end;
$$;
revoke execute on function public.ad_reward_offer(text, text, text) from public, anon, authenticated;
grant execute on function public.ad_reward_offer(text, text, text) to service_role;

/** Start one rewarded ad, if allowed. Returns the offer plus the reward's id. */
create or replace function public.start_ad_reward(p_subject text, p_tier text, p_ip_hash text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_offer jsonb;
  v_pending integer;
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('reward:' || p_subject, 0));
  v_offer := public.ad_reward_offer(p_subject, p_tier, p_ip_hash);
  if v_offer ->> 'status' <> 'ok' then
    return v_offer;
  end if;
  -- Ads started and not finished in the last 10 minutes: a few are normal (no fill, closed early).
  select count(*) into v_pending from public.ad_rewards a
  where a.subject = p_subject and a.status = 'started' and a.created_at > now() - interval '10 minutes';
  if v_pending >= 5 then
    return jsonb_build_object('status', 'busy');
  end if;
  insert into public.ad_rewards (subject, tier, ip_hash, scans)
  values (p_subject, p_tier, p_ip_hash, (v_offer ->> 'scans')::integer)
  returning id into v_id;
  return v_offer || jsonb_build_object('id', v_id);
end;
$$;
revoke execute on function public.start_ad_reward(text, text, text) from public, anon, authenticated;
grant execute on function public.start_ad_reward(text, text, text) to service_role;

/**
 * Give the scans for an ad watched to the end. Works once per ad, only for the
 * person who started it, no sooner than p_min_seconds after it started and no
 * later than 30 minutes; the limits are checked again. Status: ok | not_found |
 * used | too_soon | expired | off | unlimited | day | month | network.
 */
create or replace function public.grant_ad_reward(p_id uuid, p_subject text, p_min_seconds integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.ad_rewards%rowtype;
  v_offer jsonb;
  v_period public.limit_period;
  v_start date;
begin
  perform pg_advisory_xact_lock(hashtextextended('reward:' || p_subject, 0));
  select * into a from public.ad_rewards where id = p_id and subject = p_subject for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if a.status = 'granted' then
    return jsonb_build_object('status', 'used');
  end if;
  if now() - a.created_at < make_interval(secs => greatest(p_min_seconds, 0)) then
    return jsonb_build_object('status', 'too_soon');
  end if;
  if now() - a.created_at > interval '30 minutes' then
    return jsonb_build_object('status', 'expired');
  end if;
  v_offer := public.ad_reward_offer(p_subject, a.tier, a.ip_hash);
  if v_offer ->> 'status' <> 'ok' then
    return v_offer;
  end if;

  update public.ad_rewards set status = 'granted', granted_at = now() where id = a.id;

  select l.period into v_period from public.scan_limits l
  where l.platform = a.platform and l.tier = a.tier::public.tier;
  v_start := public.period_start_sg(coalesce(v_period, 'month'));
  insert into public.scan_bonus as b (subject, platform, period_start, scans)
  values (a.subject, a.platform, v_start, a.scans)
  on conflict (subject, platform, period_start) do update
    set scans = b.scans + excluded.scans, updated_at = now();

  return jsonb_build_object('status', 'ok', 'scans', a.scans);
end;
$$;
revoke execute on function public.grant_ad_reward(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.grant_ad_reward(uuid, text, integer) to service_role;

/** Counts for the admin portal (no personal data). */
create or replace function public.ad_reward_stats() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'grantedToday', (select count(*) from public.ad_rewards
      where status = 'granted' and granted_at >= public.sg_day_start()),
    'scansThisMonth', (select coalesce(sum(scans), 0) from public.ad_rewards
      where status = 'granted' and granted_at >= public.sg_month_start()),
    'peopleThisMonth', (select count(distinct subject) from public.ad_rewards
      where status = 'granted' and granted_at >= public.sg_month_start()),
    'notFinishedToday', (select count(*) from public.ad_rewards
      where status = 'started' and created_at >= public.sg_day_start()
        and created_at < now() - interval '2 minutes')
  );
$$;
revoke execute on function public.ad_reward_stats() from public, anon, authenticated;
grant execute on function public.ad_reward_stats() to service_role;

/** Nightly: rewards and bonus rows older than ~2 months go. */
create or replace function public.purge_ad_rewards() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v integer;
begin
  delete from public.ad_rewards where created_at < now() - interval '62 days';
  get diagnostics v = row_count;
  delete from public.scan_bonus where period_start < (now() - interval '62 days')::date;
  return v;
end;
$$;
revoke execute on function public.purge_ad_rewards() from public, anon, authenticated;
grant execute on function public.purge_ad_rewards() to service_role;

-- ---------------------------------------------------------------------------
-- Allowance checks now add the period's bonus scans to the limit.
-- ---------------------------------------------------------------------------
create or replace function public.consume_scan(
  p_user_subject text,
  p_extra_subjects text[],
  p_platform public.platform,
  p_tier public.tier,
  p_extra_daily_max integer default null
)
returns table (allowed boolean, used integer, max_scans integer, period public.limit_period, resets_on date)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer;
  v_period public.limit_period;
  v_start date;
  v_count integer;
  v_subject text;
  v_day date := public.period_start_sg('day');
begin
  select l.max_scans, l.period into v_max, v_period
  from public.scan_limits l where l.platform = p_platform and l.tier = p_tier;
  if not found then
    v_max := 0;
    v_period := 'month';
  end if;
  v_start := public.period_start_sg(v_period);
  if v_max is not null then
    v_max := v_max + public.scan_bonus_for(p_user_subject, p_platform, v_start);
  end if;
  begin
    if v_max is not null and v_max = 0 then
      raise exception using errcode = 'P0001', message = 'zeno_limit';
    end if;
    insert into public.scan_usage as u (subject, platform, period_start, count)
    values (p_user_subject, p_platform, v_start, 1)
    on conflict (subject, platform, period_start) do update
      set count = u.count + 1, updated_at = now()
      where v_max is null or u.count < v_max
    returning u.count into v_count;
    if v_count is null then
      raise exception using errcode = 'P0001', message = 'zeno_limit';
    end if;
    if p_extra_subjects is not null and p_extra_daily_max is not null then
      foreach v_subject in array p_extra_subjects loop
        insert into public.scan_usage as u (subject, platform, period_start, count)
        values (v_subject, p_platform, v_day, 1)
        on conflict (subject, platform, period_start) do update
          set count = u.count + 1, updated_at = now()
          where u.count < p_extra_daily_max
        returning u.count into strict v_count;
      end loop;
    end if;
  exception
    when sqlstate 'P0001' or no_data_found then
      select coalesce(max(u.count), 0) into v_count from public.scan_usage u
      where u.subject = p_user_subject and u.platform = p_platform and u.period_start = v_start;
      return query select false, v_count, v_max, v_period, public.period_end_sg(v_period);
      return;
  end;
  select u.count into v_count from public.scan_usage u
  where u.subject = p_user_subject and u.platform = p_platform and u.period_start = v_start;
  return query select true, v_count, v_max, v_period, public.period_end_sg(v_period);
end;
$$;

create or replace function public.scan_allowed(
  p_user_subject text,
  p_extra_subjects text[],
  p_platform public.platform,
  p_tier public.tier,
  p_extra_daily_max integer default null
)
returns table (allowed boolean, used integer, max_scans integer, period public.limit_period, resets_on date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_max integer;
  v_period public.limit_period;
  v_used integer;
  v_extra integer;
  v_ok boolean;
begin
  select l.max_scans, l.period into v_max, v_period
  from public.scan_limits l where l.platform = p_platform and l.tier = p_tier;
  if not found then
    v_max := 0;
    v_period := 'month';
  end if;
  if v_max is not null then
    v_max := v_max + public.scan_bonus_for(p_user_subject, p_platform, public.period_start_sg(v_period));
  end if;

  select coalesce(max(u.count), 0) into v_used from public.scan_usage u
  where u.subject = p_user_subject and u.platform = p_platform
    and u.period_start = public.period_start_sg(v_period);

  v_ok := v_max is null or v_used < v_max;

  if v_ok and p_extra_subjects is not null and p_extra_daily_max is not null then
    select coalesce(max(u.count), 0) into v_extra from public.scan_usage u
    where u.subject = any (p_extra_subjects) and u.platform = p_platform
      and u.period_start = public.period_start_sg('day');
    v_ok := v_extra < p_extra_daily_max;
  end if;

  return query select v_ok, v_used, v_max, v_period, public.period_end_sg(v_period);
end;
$$;

create or replace function public.scan_quota(p_subject text, p_platform public.platform, p_tier public.tier)
returns table (used integer, max_scans integer, period public.limit_period, resets_on date)
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce((select u.count from public.scan_usage u
              where u.subject = p_subject and u.platform = p_platform
                and u.period_start = public.period_start_sg(l.period)), 0),
    case when l.max_scans is null then null
      else l.max_scans + public.scan_bonus_for(p_subject, p_platform, public.period_start_sg(l.period)) end,
    l.period,
    public.period_end_sg(l.period)
  from public.scan_limits l
  where l.platform = p_platform and l.tier = p_tier;
$$;
