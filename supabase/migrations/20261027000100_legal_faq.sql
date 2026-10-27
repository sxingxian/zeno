-- Terms of use, privacy policy and FAQ, edited in the admin portal.
--
-- Legal pages are versioned. A published version is permanent (it can't be
-- edited or deleted), so Zeno can always show what someone agreed to. Each
-- doc has at most one draft. Publishing is one atomic function that numbers
-- the version, checks its start date and queues any notice emails.
--
--   small fix ("minor")      2 → 2.1, starts now (or with the scheduled version it corrects), nobody told
--   important ("material")   2.1 → 3, starts on a chosen date, with up to 3 plain-language points;
--                            optional notice in the app, email to account holders and, for the
--                            terms only, "accept to continue" from the start date
--
-- Acknowledgements record who agreed at sign-up, saw a notice or accepted.
-- Notice emails are a queue the API works through in batches within a daily cap.

create type public.legal_doc as enum ('terms', 'privacy');

create or replace function public.text_array_max_len(p text[]) returns integer
language sql immutable set search_path = '' as $$
  select coalesce(max(char_length(x)), 0) from unnest(p) as x;
$$;

create table public.legal_versions (
  id uuid primary key default gen_random_uuid(),
  doc public.legal_doc not null,
  status text not null default 'draft' check (status in ('draft', 'published')),
  version text check (version is null or version ~ '^[0-9]{1,4}(\.[0-9]{1,4})?$'),
  seq integer check (seq is null or seq > 0),
  kind text check (kind is null or kind in ('initial', 'minor', 'material')),
  body_md text not null check (char_length(body_md) between 1 and 60000),
  summary text[] not null default '{}'
    check (cardinality(summary) <= 3 and public.text_array_max_len(summary) <= 120),
  effective_at timestamptz,
  notice_app boolean not null default false,
  notice_email boolean not null default false,
  require_acceptance boolean not null default false,
  early_reason text check (early_reason is null or char_length(early_reason) between 3 and 500),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  published_by uuid,
  published_at timestamptz,
  constraint legal_published_complete check (
    status = 'draft'
    or (version is not null and seq is not null and kind is not null
        and effective_at is not null and published_at is not null)
  ),
  constraint legal_material_summary check (kind is distinct from 'material' or cardinality(summary) >= 1),
  constraint legal_notice_only_material check (
    kind = 'material' or not (notice_app or notice_email or require_acceptance)
  ),
  constraint legal_accept_terms_only check (not require_acceptance or doc = 'terms'),
  unique (doc, version),
  unique (doc, seq)
);
create unique index legal_versions_one_draft on public.legal_versions (doc) where status = 'draft';
create index legal_versions_published on public.legal_versions (doc, seq desc) where status = 'published';

-- Published versions are permanent; drafts can change until they are published.
create or replace function public.legal_versions_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'published' then raise exception 'published legal versions are permanent'; end if;
    return old;
  end if;
  if old.status = 'published' then raise exception 'published legal versions are permanent'; end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger legal_versions_guard before update or delete on public.legal_versions
  for each row execute function public.legal_versions_guard();

create table public.legal_acknowledgements (
  user_id uuid not null references public.profiles (id) on delete cascade,
  version_id uuid not null references public.legal_versions (id),
  action text not null check (action in ('agreed', 'seen', 'accepted')),
  platform text check (platform is null or platform in ('pwa', 'desktop', 'ios', 'android', 'signup')),
  created_at timestamptz not null default now(),
  primary key (user_id, version_id, action)
);
create index legal_acknowledgements_version on public.legal_acknowledgements (version_id, action);

-- One row per account per emailed version: who was told, and how it went.
create table public.legal_notice_emails (
  version_id uuid not null references public.legal_versions (id),
  user_id uuid not null references auth.users (id) on delete cascade,
  status text not null default 'queued'
    check (status in ('queued', 'sending', 'sent', 'failed', 'bounced', 'skipped')),
  attempts smallint not null default 0 check (attempts between 0 and 10),
  provider_id text check (provider_id is null or char_length(provider_id) <= 100),
  claimed_at timestamptz,
  sent_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (version_id, user_id)
);
create index legal_notice_emails_todo on public.legal_notice_emails (version_id, status)
  where status in ('queued', 'sending');
create index legal_notice_emails_sent on public.legal_notice_emails (sent_at) where sent_at is not null;
create unique index legal_notice_emails_provider on public.legal_notice_emails (provider_id)
  where provider_id is not null;

create table public.legal_notice_jobs (
  version_id uuid primary key references public.legal_versions (id),
  total integer not null default 0,
  paused boolean not null default false,
  created_at timestamptz not null default now(),
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create table public.faq_revisions (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'draft' check (status in ('draft', 'published')),
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) <= 20),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  published_by uuid,
  published_at timestamptz,
  constraint faq_published_complete check (status = 'draft' or published_at is not null)
);
create unique index faq_revisions_one_draft on public.faq_revisions ((true)) where status = 'draft';
create index faq_revisions_published on public.faq_revisions (published_at desc) where status = 'published';

create or replace function public.faq_revisions_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'published' then raise exception 'published FAQ revisions are permanent'; end if;
    return old;
  end if;
  if old.status = 'published' then raise exception 'published FAQ revisions are permanent'; end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger faq_revisions_guard before update or delete on public.faq_revisions
  for each row execute function public.faq_revisions_guard();

-- Access: nothing for clients except reading your own acknowledgements (data export).
alter table public.legal_versions enable row level security;
alter table public.legal_acknowledgements enable row level security;
alter table public.legal_notice_emails enable row level security;
alter table public.legal_notice_jobs enable row level security;
alter table public.faq_revisions enable row level security;
revoke all on public.legal_versions, public.legal_acknowledgements, public.legal_notice_emails,
  public.legal_notice_jobs, public.faq_revisions from anon, authenticated;
grant all on public.legal_versions, public.legal_acknowledgements, public.legal_notice_emails,
  public.legal_notice_jobs, public.faq_revisions to service_role;
grant select on public.legal_acknowledgements to authenticated;
create policy "own legal acknowledgements" on public.legal_acknowledgements for select to authenticated
  using (user_id = (select auth.uid()));

insert into public.app_settings (key, value) values ('legal_email_daily_cap', '50'::jsonb)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Functions (service role only)
-- ---------------------------------------------------------------------------

/** The version in effect for each doc right now. */
create or replace function public.legal_current(p_doc public.legal_doc, p_at timestamptz default now())
returns public.legal_versions
language sql stable set search_path = '' as $$
  select v.* from public.legal_versions v
  where v.doc = p_doc and v.status = 'published' and v.effective_at <= p_at
  order by v.seq desc limit 1;
$$;

/**
 * Publish a doc's draft. p_expected is the draft's updated_at the editor
 * reviewed, so a draft changed meanwhile (another tab, a colleague) is not
 * published unseen.
 */
create or replace function public.legal_publish(
  p_doc public.legal_doc,
  p_kind text,
  p_summary text[],
  p_effective_at timestamptz,
  p_notice_app boolean,
  p_notice_email boolean,
  p_require_acceptance boolean,
  p_early_reason text,
  p_actor uuid,
  p_expected timestamptz
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_draft public.legal_versions;
  v_latest public.legal_versions;
  v_major integer;
  v_minor integer;
  v_version text;
  v_effective timestamptz;
  v_queued integer := 0;
begin
  if p_kind not in ('minor', 'material') then raise exception 'bad_kind' using errcode = '22023'; end if;
  -- One publish per doc at a time.
  perform pg_advisory_xact_lock(hashtext('legal_publish:' || p_doc::text));

  select * into v_draft from public.legal_versions
  where doc = p_doc and status = 'draft' for update;
  if v_draft.id is null then raise exception 'no_draft' using errcode = 'P0002'; end if;
  if p_expected is null or v_draft.updated_at <> p_expected then
    raise exception 'draft_changed' using errcode = '40001';
  end if;

  select * into v_latest from public.legal_versions
  where doc = p_doc and status = 'published' order by seq desc limit 1;
  if v_latest.id is not null and v_latest.body_md = v_draft.body_md then
    raise exception 'no_changes' using errcode = '22023';
  end if;

  v_major := coalesce(split_part(v_latest.version, '.', 1)::integer, 0);
  v_minor := coalesce(nullif(split_part(v_latest.version, '.', 2), '')::integer, 0);

  if p_kind = 'minor' then
    if v_latest.id is null then raise exception 'first_version_is_material' using errcode = '22023'; end if;
    v_version := v_major || '.' || (v_minor + 1);
    -- A fix to a scheduled version starts with it; otherwise straight away.
    v_effective := greatest(now(), v_latest.effective_at);
    if p_notice_app or p_notice_email or p_require_acceptance then
      raise exception 'minor_has_no_notice' using errcode = '22023';
    end if;
  else
    v_version := (v_major + 1)::text;
    v_effective := p_effective_at;
    if v_effective is null or v_effective < now() - interval '5 minutes' then
      raise exception 'effective_in_past' using errcode = '22023';
    end if;
    if v_latest.id is not null and v_effective < v_latest.effective_at then
      raise exception 'effective_before_latest' using errcode = '22023';
    end if;
    if cardinality(coalesce(p_summary, '{}')) = 0 then
      raise exception 'summary_required' using errcode = '22023';
    end if;
    -- At least 14 Singapore calendar days' notice, unless a reason is given (kept with the version).
    if ((v_effective at time zone 'Asia/Singapore')::date - (now() at time zone 'Asia/Singapore')::date) < 14
       and nullif(trim(p_early_reason), '') is null then
      raise exception 'early_reason_required' using errcode = '22023';
    end if;
    if p_require_acceptance and p_doc <> 'terms' then
      raise exception 'accept_terms_only' using errcode = '22023';
    end if;
  end if;

  update public.legal_versions set
    status = 'published',
    version = v_version,
    seq = coalesce(v_latest.seq, 0) + 1,
    kind = p_kind,
    summary = case when p_kind = 'material' then p_summary else '{}' end,
    effective_at = v_effective,
    notice_app = p_kind = 'material' and p_notice_app,
    notice_email = p_kind = 'material' and p_notice_email,
    require_acceptance = p_kind = 'material' and p_require_acceptance,
    early_reason = case when p_kind = 'material' then nullif(trim(p_early_reason), '') end,
    updated_by = p_actor,
    published_by = p_actor,
    published_at = now()
  where id = v_draft.id;

  if p_kind = 'material' and p_notice_email then
    insert into public.legal_notice_emails (version_id, user_id)
    select v_draft.id, u.id from auth.users u
    where coalesce(u.is_anonymous, false) = false
      and u.email is not null
      and u.email_confirmed_at is not null
      and (u.banned_until is null or u.banned_until < now())
    on conflict do nothing;
    get diagnostics v_queued = row_count;
    insert into public.legal_notice_jobs (version_id, total, updated_by) values (v_draft.id, v_queued, p_actor);
  end if;

  return jsonb_build_object(
    'id', v_draft.id, 'version', v_version, 'effectiveAt', v_effective, 'emailsQueued', v_queued
  );
end;
$$;

/**
 * Notices an account holder hasn't dealt with, per doc: the latest important
 * change they haven't seen (or agreed to, or accepted, in that version or a
 * later one), and whether they must accept the terms before carrying on.
 */
create or replace function public.legal_pending(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_doc public.legal_doc;
  v_m public.legal_versions;
  v_r public.legal_versions;
  v_notices jsonb := '[]'::jsonb;
  v_required jsonb := '[]'::jsonb;
  v_covered boolean;
begin
  foreach v_doc in array array['terms', 'privacy']::public.legal_doc[] loop
    -- Must the latest "accept to continue" version already in effect be accepted now?
    -- (A later one that hasn't started yet doesn't switch it off.)
    select * into v_r from public.legal_versions
    where doc = v_doc and status = 'published' and kind = 'material' and require_acceptance
      and effective_at <= now()
    order by seq desc limit 1;
    if v_r.id is not null then
      select exists (
        select 1 from public.legal_acknowledgements a join public.legal_versions v on v.id = a.version_id
        where a.user_id = p_user and v.doc = v_doc and v.seq >= v_r.seq and a.action in ('agreed', 'accepted')
      ) into v_covered;
      if not v_covered then
        v_required := v_required || jsonb_build_object(
          'id', v_r.id, 'doc', v_doc, 'version', v_r.version, 'effectiveAt', v_r.effective_at,
          'summary', to_jsonb(v_r.summary));
      end if;
    end if;

    -- The latest important change with an in-app notice.
    select * into v_m from public.legal_versions
    where doc = v_doc and status = 'published' and kind = 'material' and notice_app
    order by seq desc limit 1;
    if v_m.id is not null then
      select exists (
        select 1 from public.legal_acknowledgements a join public.legal_versions v on v.id = a.version_id
        where a.user_id = p_user and v.doc = v_doc and v.seq >= v_m.seq
      ) into v_covered;
      if not v_covered then
        v_notices := v_notices || jsonb_build_object(
          'id', v_m.id, 'doc', v_doc, 'version', v_m.version, 'effectiveAt', v_m.effective_at,
          'summary', to_jsonb(v_m.summary), 'requireAcceptance', v_m.require_acceptance);
      end if;
    end if;
  end loop;
  return jsonb_build_object('notices', v_notices, 'acceptRequired', v_required);
end;
$$;

/** Record that someone saw a notice or accepted a version. Only published versions. */
create or replace function public.legal_acknowledge(p_user uuid, p_version uuid, p_action text, p_platform text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v public.legal_versions;
begin
  if p_action not in ('seen', 'accepted') then raise exception 'bad_action' using errcode = '22023'; end if;
  select * into v from public.legal_versions where id = p_version and status = 'published';
  if v.id is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  if p_action = 'accepted' and v.doc <> 'terms' then raise exception 'accept_terms_only' using errcode = '22023'; end if;
  insert into public.legal_acknowledgements (user_id, version_id, action, platform)
  values (p_user, p_version, p_action, p_platform)
  on conflict do nothing;
  return true;
end;
$$;

/** At sign-up the person agrees to the versions in effect (the sign-up screen says so). */
create or replace function public.legal_record_agreement(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.legal_acknowledgements (user_id, version_id, action, platform)
  select p_user, v.id, 'agreed', 'signup'
  from unnest(array['terms', 'privacy']::public.legal_doc[]) as d(doc)
  cross join lateral (
    select x.id from public.legal_versions x
    where x.doc = d.doc and x.status = 'published' and x.effective_at <= now()
    order by x.seq desc limit 1
  ) v
  on conflict do nothing;
end;
$$;

create or replace function public.handle_new_user() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id) on conflict (id) do nothing;
  if coalesce(new.is_anonymous, false) = false then
    insert into public.entitlements (user_id) values (new.id) on conflict (user_id) do nothing;
    perform public.legal_record_agreement(new.id);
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
    perform public.legal_record_agreement(new.id);
  end if;
  return new;
end;
$$;

/**
 * Take the next notice emails to send, within the daily cap (Singapore day,
 * shared with nothing else, so sign-in codes always have room). Rows stuck in
 * "sending" for 15 minutes go back to the queue.
 */
create or replace function public.legal_email_claim(p_limit integer)
returns table (version_id uuid, user_id uuid, email text, display_name text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_cap integer;
  v_used integer;
  v_take integer;
begin
  -- One claim at a time (the cron and a send started from the admin portal can overlap),
  -- so the daily cap holds.
  perform pg_advisory_xact_lock(hashtext('legal_email_claim'));

  update public.legal_notice_emails e
  set status = case when e.attempts >= 3 then 'failed' else 'queued' end, updated_at = now()
  where e.status = 'sending' and e.claimed_at < now() - interval '15 minutes';

  -- Accounts deleted, unconfirmed or blocked since publishing: not sent.
  update public.legal_notice_emails e set status = 'skipped', updated_at = now()
  from auth.users u
  where u.id = e.user_id and e.status = 'queued'
    and (u.email is null or u.email_confirmed_at is null or (u.banned_until is not null and u.banned_until > now()));

  select coalesce((select (s.value #>> '{}')::integer from public.app_settings s
                   where s.key = 'legal_email_daily_cap'), 50) into v_cap;
  select count(*) into v_used from public.legal_notice_emails e
  where e.sent_at >= public.sg_day_start() or e.status = 'sending';
  v_take := least(greatest(coalesce(p_limit, 0), 0), greatest(v_cap - v_used, 0), 500);
  if v_take = 0 then return; end if;

  return query
  with picked as (
    select e.version_id, e.user_id from public.legal_notice_emails e
    join public.legal_notice_jobs j on j.version_id = e.version_id and not j.paused
    where e.status = 'queued' and e.attempts < 3
    order by e.version_id, e.user_id
    limit v_take
    for update of e skip locked
  ), upd as (
    update public.legal_notice_emails e
    set status = 'sending', attempts = e.attempts + 1, claimed_at = now(), updated_at = now()
    from picked p where e.version_id = p.version_id and e.user_id = p.user_id
    returning e.version_id, e.user_id
  )
  select upd.version_id, upd.user_id, u.email::text, p.display_name
  from upd join auth.users u on u.id = upd.user_id
  left join public.profiles p on p.id = upd.user_id;
end;
$$;

/** Results from the email provider: [{versionId, userId, ok, providerId}]. Failures retry up to 3 times. */
create or replace function public.legal_email_mark(p_results jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_n integer;
begin
  update public.legal_notice_emails e set
    status = case when (r->>'ok')::boolean then 'sent' when e.attempts >= 3 then 'failed' else 'queued' end,
    provider_id = case when (r->>'ok')::boolean then nullif(left(r->>'providerId', 100), '') else e.provider_id end,
    sent_at = case when (r->>'ok')::boolean then now() else e.sent_at end,
    updated_at = now()
  from jsonb_array_elements(p_results) r
  where e.version_id = (r->>'versionId')::uuid and e.user_id = (r->>'userId')::uuid and e.status = 'sending';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

create or replace function public.legal_email_bounced(p_provider_id text) returns boolean
language sql security definer set search_path = '' as $$
  update public.legal_notice_emails set status = 'bounced', updated_at = now()
  where provider_id = p_provider_id and status = 'sent'
  returning true;
$$;

/** Addresses a notice email didn't reach (bounced or failed), for the admin portal's export. */
create or replace function public.legal_undelivered(p_version uuid)
returns table (email text, status text, attempts smallint, updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select coalesce(u.email::text, '(deleted)'), e.status, e.attempts, e.updated_at
  from public.legal_notice_emails e
  left join auth.users u on u.id = e.user_id
  where e.version_id = p_version and e.status in ('bounced', 'failed')
  order by e.updated_at
  limit 5000;
$$;

/** Numbers for the admin portal: emails by status, and how many account holders have seen it. */
create or replace function public.legal_notice_stats(p_version uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v public.legal_versions;
  v_out jsonb;
begin
  select * into v from public.legal_versions where id = p_version and status = 'published';
  if v.id is null then return null; end if;
  select jsonb_build_object(
    'accountHolders', (select count(*) from auth.users u where coalesce(u.is_anonymous, false) = false),
    'seen', (select count(distinct a.user_id) from public.legal_acknowledgements a
             join public.legal_versions x on x.id = a.version_id
             where x.doc = v.doc and x.seq >= v.seq),
    'accepted', (select count(distinct a.user_id) from public.legal_acknowledgements a
                 join public.legal_versions x on x.id = a.version_id
                 where x.doc = v.doc and x.seq >= v.seq and a.action in ('accepted', 'agreed')),
    'emails', (select jsonb_build_object(
        'total', coalesce(j.total, 0),
        'paused', coalesce(j.paused, false),
        'queued', count(*) filter (where e.status = 'queued'),
        'sending', count(*) filter (where e.status = 'sending'),
        'sent', count(*) filter (where e.status in ('sent', 'bounced')),
        'failed', count(*) filter (where e.status = 'failed'),
        'bounced', count(*) filter (where e.status = 'bounced'),
        'skipped', count(*) filter (where e.status = 'skipped'))
      from public.legal_notice_jobs j
      left join public.legal_notice_emails e on e.version_id = j.version_id
      where j.version_id = v.id
      group by j.total, j.paused)
  ) into v_out;
  return v_out;
end;
$$;

/** Publish the FAQ draft (same "what you reviewed" check as legal pages). */
create or replace function public.faq_publish(p_actor uuid, p_expected timestamptz) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_draft public.faq_revisions;
  v_latest public.faq_revisions;
begin
  perform pg_advisory_xact_lock(hashtext('faq_publish'));
  select * into v_draft from public.faq_revisions where status = 'draft' for update;
  if v_draft.id is null then raise exception 'no_draft' using errcode = 'P0002'; end if;
  if p_expected is null or v_draft.updated_at <> p_expected then
    raise exception 'draft_changed' using errcode = '40001';
  end if;
  select * into v_latest from public.faq_revisions where status = 'published' order by published_at desc limit 1;
  if v_latest.id is not null and v_latest.items = v_draft.items then
    raise exception 'no_changes' using errcode = '22023';
  end if;
  update public.faq_revisions
  set status = 'published', published_by = p_actor, published_at = now(), updated_by = p_actor
  where id = v_draft.id;
  return jsonb_build_object('id', v_draft.id, 'publishedAt', now());
end;
$$;

revoke execute on function public.text_array_max_len(text[]) from public, anon, authenticated;
revoke execute on function public.legal_current(public.legal_doc, timestamptz) from public, anon, authenticated;
revoke execute on function public.legal_publish(public.legal_doc, text, text[], timestamptz, boolean, boolean, boolean, text, uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.legal_pending(uuid) from public, anon, authenticated;
revoke execute on function public.legal_acknowledge(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.legal_record_agreement(uuid) from public, anon, authenticated;
revoke execute on function public.legal_email_claim(integer) from public, anon, authenticated;
revoke execute on function public.legal_email_mark(jsonb) from public, anon, authenticated;
revoke execute on function public.legal_email_bounced(text) from public, anon, authenticated;
revoke execute on function public.legal_notice_stats(uuid) from public, anon, authenticated;
revoke execute on function public.legal_undelivered(uuid) from public, anon, authenticated;
revoke execute on function public.faq_publish(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.legal_versions_guard() from public, anon, authenticated;
revoke execute on function public.faq_revisions_guard() from public, anon, authenticated;
grant execute on function public.text_array_max_len(text[]) to service_role;
grant execute on function public.legal_current(public.legal_doc, timestamptz) to service_role;
grant execute on function public.legal_publish(public.legal_doc, text, text[], timestamptz, boolean, boolean, boolean, text, uuid, timestamptz) to service_role;
grant execute on function public.legal_pending(uuid) to service_role;
grant execute on function public.legal_acknowledge(uuid, uuid, text, text) to service_role;
grant execute on function public.legal_record_agreement(uuid) to service_role;
grant execute on function public.legal_email_claim(integer) to service_role;
grant execute on function public.legal_email_mark(jsonb) to service_role;
grant execute on function public.legal_email_bounced(text) to service_role;
grant execute on function public.legal_notice_stats(uuid) to service_role;
grant execute on function public.legal_undelivered(uuid) to service_role;
grant execute on function public.faq_publish(uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- Version 1: today's pages and FAQ, word for word, so nothing changes on deploy.
-- ---------------------------------------------------------------------------
insert into public.legal_versions (doc, status, version, seq, kind, body_md, effective_at, published_at)
values
  ('terms', 'published', '1', 1, 'initial', $md$These terms apply when you use Zeno, an app by Midnight Poetry Studio in Singapore. By using Zeno you agree to them.

## What Zeno does

Zeno reads receipts and works out who owes what. It does not move money, hold payments or collect debts. You and your friends settle up yourselves. Please check the amounts Zeno reads before you share them; the AI can make mistakes, and you are responsible for the bills you send.

## Your account

- Keep access to your email (and authenticator app, if you use one) safe. You are responsible for activity on your account.
- You can delete your account at any time.
- Only add people to a bill if they were actually part of it.

## Fair use

Scans are limited by plan and by platform. Don't misuse Zeno: no automated scanning, attempts to get around limits or security, or uploading anything that isn't a receipt. We may suspend accounts that do.

## Zeno Plus

Plus is a subscription billed monthly or yearly through Stripe on the web, or through the App Store or Google Play in our apps. It renews automatically until you cancel. You can cancel at any time; Plus stays on until the end of the period you paid for. Deleting your account cancels a Stripe subscription straight away, with no further charges and no refund for the rest of the period. When we offer Lifetime Plus, it is a single payment, available only during the sale period shown, that gives Plus for as long as Zeno offers Plus; it does not renew, and a refunded payment ends it. Prices are in Singapore dollars and include any GST, VAT or other sales tax that applies.

## Promo codes

Promo codes have no cash value, can be used once per account, and may expire.

## Liability

Zeno is provided as is. To the extent the law allows, we are not liable for indirect losses, or for disagreements between people about a bill. Nothing in these terms limits rights you have under Singapore law that cannot be limited.

## Changes

We may update these terms. If a change is important, we'll tell you in the app or by email before it takes effect.

## Contact

Questions? Email [zeno-support@app.midnightpoetry.studio](mailto:zeno-support@app.midnightpoetry.studio). These terms are governed by the laws of Singapore.
$md$, '2026-10-23 00:00:00+08', now()),
  ('privacy', 'published', '1', 1, 'initial', $md$Zeno is a bill-splitting app by Midnight Poetry Studio, based in Singapore. This policy explains what personal data we collect, why, and the choices you have. We follow Singapore's Personal Data Protection Act 2012 (PDPA).

## Receipt photos

When you scan a receipt in the web app, your phone first removes location and device details from the photo. The photo is then sent to our servers, read by an AI model running on Cloudflare, and discarded straight away. We never store receipt images. We keep only the items and amounts you confirm.

In our iPhone and Android apps, receipts are read on your phone, and only the text you confirm is sent to us.

## What we collect

- **Account:** your email address, the name and username you choose, your profile photo if you add one, and your settings. The photo is cropped and shrunk on your phone (removing location and camera details), stored privately in Singapore, and shown only to your Zeno friends and people on bills you share, through links that expire within hours. Removing it or deleting your account deletes it.
- **Bills:** merchant, date, items, amounts, the names you give people on a bill, and who has paid.
- **Friends on Zeno:** when someone accepts a bill you added them to, we record that you are connected.
- **Plan:** your subscription status. Payments are handled by Stripe, Apple or Google; we never see your card number.
- **Security and abuse prevention:** sign-in events, a one-way hash of your network address, and scan counts.

Guests' bills stay on their own phone and are not sent to us, except the receipt photo while it is being read. Ending a guest session deletes them from the phone.

To keep free guest scans to one allowance per device, a guest's scan requests include the screen size and time zone. We combine them with a one-way hash of the network address and the type of device (for example iPhone or Android) into a single hashed key; we don't store the screen size, time zone or address themselves, and the key is used only to count free scans.

## How we use it

- To read receipts, calculate fair shares and show your history.
- To send sign-in codes, bill requests you or a friend start, and the monthly report if you turn it on.
- To keep the service secure, prevent abuse and enforce scan limits.

We don't sell personal data, use it for advertising, or let our AI providers train on your receipts.

## Who we share it with

People on a bill see that bill only. Our service providers process data for us under contract: Supabase (database and sign-in, Singapore region), Cloudflare (hosting and AI receipt reading), Resend (email), Stripe (payments), and, only if you allow personalised ads, Google (advertising). Some providers may process data outside Singapore; when they do, we make sure it is protected to a standard comparable to the PDPA.

## Ads on the free plan {#ads}

Free and guest users may see one small sponsored card, in History or after sharing a bill. By default it is Zeno’s own promotion and uses no ad cookies. If we switch on Google AdSense, we first ask whether you allow personalised ads; only if you agree (and confirm you are 18 or older) does Google’s ad code load, and Google may then use cookies to choose ads. Your receipts, bills, names and amounts are never shared with advertisers. We count how many ads are shown per day, without linking them to you, and we keep a record of your choice. You can change it any time in Account › Ad choices. Plus has no ads.

## How long we keep it

Free accounts keep bill history for 90 days, and Plus accounts for up to 5 years. Older bills are deleted automatically every night. When you delete your account, we delete your data, except bills other people own, where you remain by name only.

## Your choices and rights

- Download a copy of your data at any time in Account › Your data.
- Delete your account and history yourself in Account › Your data.
- Ask us to correct your data, explain how it's used, or withdraw consent, from Account › Your data or by email.

We reply to requests within 30 days.

## Security

Data is encrypted in transit and at rest. Every sign-in is confirmed with an email code, and you can add an authenticator app. Staff access is limited by role, requires an authenticator, and every action is logged.

## Contact our Data Protection Officer {#contact}

Email [zeno-support@app.midnightpoetry.studio](mailto:zeno-support@app.midnightpoetry.studio) with "PDPA" in the subject.
$md$, '2026-10-23 00:00:00+08', now());

insert into public.faq_revisions (status, items, published_at)
values ('published', $faq$[
  {
    "id": "account",
    "q": "Do I need an account?",
    "a": "No. Open Zeno on your phone and start as a guest. A free account keeps your history if you change phones.",
    "privacyLink": false,
    "visible": true
  },
  {
    "id": "friends",
    "q": "Do my friends need Zeno?",
    "a": "No. They get a picture of who owes what and why, and settle up with you however your group usually does.",
    "privacyLink": false,
    "visible": true
  },
  {
    "id": "photos",
    "q": "What happens to my receipt photos?",
    "a": "They are read by our AI and then discarded. We never store the image, only the items and amounts you confirm. Location data is removed on your phone before upload.",
    "privacyLink": false,
    "visible": true
  },
  {
    "id": "zenofriends",
    "q": "Can I add friends who use Zeno?",
    "a": "Yes. With an account, add anyone by name, or add a friend's Zeno account. They choose whether to accept; then their share appears in their own history, and on their computer too if they're on Plus.",
    "privacyLink": false,
    "visible": true
  },
  {
    "id": "dataprotect",
    "q": "How is my data protected?",
    "a": "Everything is encrypted in transit and at rest, and kept in Singapore. We follow Singapore's Personal Data Protection Act, and you can download or delete your account and history yourself at any time.",
    "privacyLink": true,
    "visible": true
  },
  {
    "id": "security",
    "q": "How do I keep my account secure?",
    "a": "Each sign-in is confirmed with a code sent to your email. For extra protection, add an authenticator app in Account › Security.",
    "privacyLink": false,
    "visible": true
  },
  {
    "id": "paying",
    "q": "Do I pay my friends through Zeno?",
    "a": "No. Zeno never handles money or payment details. Everyone settles their own way, and you mark people as paid.",
    "privacyLink": false,
    "visible": true
  },
  {
    "id": "computer",
    "q": "Why is the computer version only on Plus?",
    "a": "Scanning and splitting happen best on your phone. On a computer, Zeno is built for looking back: your dashboard, insights and reports.",
    "privacyLink": false,
    "visible": true
  }
]$faq$::jsonb, now());

