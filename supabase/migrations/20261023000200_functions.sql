-- Zeno · server functions (quota, participant actions, retention) and defaults.

-- ---------------------------------------------------------------------------
-- Defaults (admins change these in the admin portal)
-- ---------------------------------------------------------------------------
insert into public.scan_limits (platform, tier, max_scans, period) values
  ('pwa', 'guest', 3, 'month'),
  ('pwa', 'free', 10, 'month'),
  ('pwa', 'paid', 100, 'month'),
  ('ios', 'guest', 5, 'month'),
  ('ios', 'free', 30, 'month'),
  ('ios', 'paid', 300, 'month'),
  ('android', 'guest', 5, 'month'),
  ('android', 'free', 30, 'month'),
  ('android', 'paid', 300, 'month')
on conflict (platform, tier) do nothing;

insert into public.app_settings (key, value) values
  ('history_days_free', '90'::jsonb),
  ('history_days_paid', '1825'::jsonb),
  ('guest_ip_daily_scans', '20'::jsonb),
  ('ocr_model', '"@cf/meta/llama-4-scout-17b-16e-instruct"'::jsonb)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Scan quota. Called only by the API (service role).
-- Consumes one scan for every subject atomically: if any subject is over its
-- limit, nothing is consumed.
-- ---------------------------------------------------------------------------
create or replace function public.period_start_sg(p_period public.limit_period, p_now timestamptz default now())
returns date
language sql
stable
set search_path = ''
as $$
  select case p_period
    when 'day' then (p_now at time zone 'Asia/Singapore')::date
    when 'week' then date_trunc('week', p_now at time zone 'Asia/Singapore')::date
    else date_trunc('month', p_now at time zone 'Asia/Singapore')::date
  end;
$$;

create or replace function public.period_end_sg(p_period public.limit_period, p_now timestamptz default now())
returns date
language sql
stable
set search_path = ''
as $$
  select case p_period
    when 'day' then public.period_start_sg(p_period, p_now) + 1
    when 'week' then public.period_start_sg(p_period, p_now) + 7
    else (public.period_start_sg(p_period, p_now) + interval '1 month')::date
  end;
$$;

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

  begin
    -- the user's own allowance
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

    -- extra abuse subjects (e.g. hashed IP for guests), counted per day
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

-- Give a scan back when OCR failed for reasons outside the user's control.
create or replace function public.refund_scan(p_subjects text[], p_platform public.platform)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.scan_usage u
  set count = greatest(u.count - 1, 0), updated_at = now()
  where u.subject = any (p_subjects)
    and u.platform = p_platform
    and u.period_start = (
      select max(u2.period_start) from public.scan_usage u2
      where u2.subject = u.subject and u2.platform = p_platform
    );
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
    l.max_scans,
    l.period,
    public.period_end_sg(l.period)
  from public.scan_limits l
  where l.platform = p_platform and l.tier = p_tier;
$$;

-- ---------------------------------------------------------------------------
-- Participant actions (the participant is not the bill owner, so these run as
-- security definer with explicit checks instead of broad update grants).
-- ---------------------------------------------------------------------------
create or replace function public.respond_to_bill(p_participant_id uuid, p_action text)
returns public.invite_status
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.bill_participants;
  v_owner uuid;
  v_new public.invite_status;
begin
  if not public.mfa_satisfied() then
    raise exception 'mfa_required' using errcode = '42501';
  end if;
  select * into v_row from public.bill_participants where id = p_participant_id for update;
  if not found or v_row.user_id is distinct from (select auth.uid()) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  v_new := case p_action
    when 'accept' then 'accepted'::public.invite_status
    when 'decline' then 'declined'::public.invite_status
    when 'leave' then 'left'::public.invite_status
    else null end;
  if v_new is null then
    raise exception 'bad_action' using errcode = '22023';
  end if;
  if v_new = 'accepted' and v_row.invite_status <> 'pending' then
    raise exception 'not_pending' using errcode = '22023';
  end if;
  update public.bill_participants set invite_status = v_new where id = p_participant_id;
  if v_new = 'accepted' then
    select owner_id into v_owner from public.bills where id = v_row.bill_id;
    if v_owner is not null and v_owner <> v_row.user_id then
      insert into public.friendships (user_a, user_b)
      values (least(v_owner, v_row.user_id), greatest(v_owner, v_row.user_id))
      on conflict do nothing;
    end if;
  end if;
  if v_new in ('declined', 'left') then
    -- detach: the bill stays with its owner, shown there as a name only
    update public.bill_participants set user_id = null where id = p_participant_id;
  end if;
  return v_new;
end;
$$;

create or replace function public.set_participant_paid(p_participant_id uuid, p_paid boolean)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.bill_participants;
  v_allowed boolean;
  v_at timestamptz := case when p_paid then now() else null end;
begin
  if not public.mfa_satisfied() then
    raise exception 'mfa_required' using errcode = '42501';
  end if;
  select * into v_row from public.bill_participants where id = p_participant_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  v_allowed := public.owns_bill(v_row.bill_id)
    or (v_row.user_id = (select auth.uid()) and v_row.invite_status = 'accepted');
  if not v_allowed then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  update public.bill_participants set paid_at = v_at where id = p_participant_id;
  return v_at;
end;
$$;

grant execute on function public.respond_to_bill(uuid, text) to authenticated;
grant execute on function public.set_participant_paid(uuid, boolean) to authenticated;
revoke execute on function public.consume_scan(text, text[], public.platform, public.tier, integer) from public, anon, authenticated;
revoke execute on function public.refund_scan(text[], public.platform) from public, anon, authenticated;
revoke execute on function public.scan_quota(text, public.platform, public.tier) from public, anon, authenticated;
grant execute on function public.consume_scan(text, text[], public.platform, public.tier, integer) to service_role;
grant execute on function public.refund_scan(text[], public.platform) to service_role;
grant execute on function public.scan_quota(text, public.platform, public.tier) to service_role;
grant execute on function public.period_start_sg(public.limit_period, timestamptz) to anon, authenticated, service_role;
grant execute on function public.period_end_sg(public.limit_period, timestamptz) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Shared-bill view for history and the desktop Splits page: one row per bill
-- the caller can see, with *their own* share (what counts toward spending).
-- security_invoker keeps RLS in force.
-- ---------------------------------------------------------------------------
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
  (select count(*) from public.bill_participants c where c.bill_id = b.id) as people
from public.bills b
left join public.bill_participants me
  on me.bill_id = b.id and me.user_id = (select auth.uid());

grant select on public.my_bills to authenticated;

-- ---------------------------------------------------------------------------
-- Retention (run daily by the API Worker's cron with the service role)
-- ---------------------------------------------------------------------------
create or replace function public.purge_expired()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_free_days integer := coalesce((select (value)::text::integer from public.app_settings where key = 'history_days_free'), 90);
  v_paid_days integer := coalesce((select (value)::text::integer from public.app_settings where key = 'history_days_paid'), 1825);
  v_bills integer;
  v_events integer;
  v_usage integer;
  v_invites integer;
begin
  with doomed as (
    select b.id from public.bills b
    left join public.entitlements e on e.user_id = b.owner_id
    where b.created_at < now() - make_interval(days =>
      case when e.tier = 'paid' and e.status in ('active', 'trialing', 'past_due') then v_paid_days else v_free_days end)
  )
  delete from public.bills where id in (select id from doomed);
  get diagnostics v_bills = row_count;

  delete from public.scan_events where created_at < now() - interval '90 days';
  get diagnostics v_events = row_count;

  delete from public.scan_usage where period_start < (now() - interval '400 days')::date;
  get diagnostics v_usage = row_count;

  update public.bill_invites set email = null
  where email is not null and (resolved_at is not null or expires_at < now());
  get diagnostics v_invites = row_count;

  delete from public.admin_invites where expires_at < now() - interval '7 days';

  return jsonb_build_object('bills', v_bills, 'scan_events', v_events, 'scan_usage', v_usage, 'invites_cleared', v_invites);
end;
$$;
revoke execute on function public.purge_expired() from public, anon, authenticated;
grant execute on function public.purge_expired() to service_role;
