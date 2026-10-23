-- Failed scans never count. The API now checks the allowance first (read-only,
-- below), runs OCR, and only calls consume_scan once a receipt has been read.
-- Nothing is reserved up front, so a crash or timeout mid-scan costs nothing.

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

  select coalesce(max(u.count), 0) into v_used from public.scan_usage u
  where u.subject = p_user_subject and u.platform = p_platform
    and u.period_start = public.period_start_sg(v_period);

  v_ok := v_max is null or v_used < v_max;

  -- Extra abuse subjects (e.g. hashed IP for guests), counted per day
  if v_ok and p_extra_subjects is not null and p_extra_daily_max is not null then
    select coalesce(max(u.count), 0) into v_extra from public.scan_usage u
    where u.subject = any (p_extra_subjects) and u.platform = p_platform
      and u.period_start = public.period_start_sg('day');
    v_ok := v_extra < p_extra_daily_max;
  end if;

  return query select v_ok, v_used, v_max, v_period, public.period_end_sg(v_period);
end;
$$;

revoke execute on function public.scan_allowed(text, text[], public.platform, public.tier, integer)
  from public, anon, authenticated;
grant execute on function public.scan_allowed(text, text[], public.platform, public.tier, integer)
  to service_role;
