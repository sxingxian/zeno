-- Zeno database tests: legal versions, notices, acknowledgements, notice emails, FAQ.
begin;

create or replace function pg_temp.ok(cond boolean, label text) returns void language plpgsql as $$
begin
  if cond is not true then raise exception 'FAILED: %', label; end if;
  raise notice 'ok - %', label;
end $$;

create or replace function pg_temp.as_user(p_sub uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1', 'is_anonymous', false)::text, true);
end $$;

-- Seeded version 1 of each page and the FAQ
select pg_temp.ok((select count(*) from public.legal_versions where status = 'published' and version = '1') = 2,
  'version 1 of terms and privacy seeded');
select pg_temp.ok((select body_md from public.legal_versions where doc = 'privacy') like '%{#ads}%',
  'privacy keeps the #ads anchor the app links to');
select pg_temp.ok((select jsonb_array_length(items) from public.faq_revisions where status = 'published') = 8,
  'FAQ seeded with 8 questions');

-- Sign-up records agreement to the versions in effect; guests agree to nothing
insert into auth.users (id, email, is_anonymous, email_confirmed_at) values
  ('00000000-0000-0000-0000-0000000000a1', 'alicia@example.com', false, now()),
  ('00000000-0000-0000-0000-0000000000b1', 'ben@example.com', false, now()),
  ('00000000-0000-0000-0000-0000000000c1', 'chen@example.com', false, null),
  ('00000000-0000-0000-0000-0000000000e1', null, true, null);
select pg_temp.ok((select count(*) from public.legal_acknowledgements
  where user_id = '00000000-0000-0000-0000-0000000000a1' and action = 'agreed') = 2, 'sign-up agrees to terms and privacy');
select pg_temp.ok(not exists (select 1 from public.legal_acknowledgements
  where user_id = '00000000-0000-0000-0000-0000000000e1'), 'guests agree to nothing');
update auth.users set is_anonymous = false, email = 'eve@example.com', email_confirmed_at = now()
where id = '00000000-0000-0000-0000-0000000000e1';
select pg_temp.ok((select count(*) from public.legal_acknowledgements
  where user_id = '00000000-0000-0000-0000-0000000000e1') = 2, 'a guest who makes an account agrees then');

-- Published versions are permanent
do $$ begin
  update public.legal_versions set body_md = 'changed' where doc = 'terms' and version = '1';
  raise exception 'FAILED: edited a published version';
exception when raise_exception then raise notice 'ok - published versions cannot be edited';
end $$;
do $$ begin
  delete from public.legal_versions where doc = 'terms' and version = '1';
  raise exception 'FAILED: deleted a published version';
exception when raise_exception then raise notice 'ok - published versions cannot be deleted';
end $$;

-- One draft per page
insert into public.legal_versions (doc, body_md) values ('terms', 'Draft one');
do $$ begin
  insert into public.legal_versions (doc, body_md) values ('terms', 'Draft two');
  raise exception 'FAILED: two drafts';
exception when unique_violation then raise notice 'ok - one draft per page';
end $$;

set local role service_role;

-- A small fix: 1 → 1.1, live now, nobody told
create temp table r (j jsonb);
insert into r select public.legal_publish('terms', 'minor', '{}', null, false, false, false, null,
  '00000000-0000-0000-0000-0000000000a1', (select updated_at from public.legal_versions where doc = 'terms' and status = 'draft'));
select pg_temp.ok((select j->>'version' from r) = '1.1', 'small fix numbered 1.1');
select pg_temp.ok((select effective_at <= now() from public.legal_versions where doc = 'terms' and version = '1.1'), 'small fix is live now');
select pg_temp.ok((public.legal_current('terms')).version = '1.1', 'current terms are 1.1');

-- Publishing checks what was reviewed, and that something changed
insert into public.legal_versions (doc, body_md) values ('terms', 'Draft one');
do $$ begin
  perform public.legal_publish('terms', 'minor', '{}', null, false, false, false, null, null, now() - interval '1 day');
  raise exception 'FAILED: published a draft that changed after review';
exception when serialization_failure then raise notice 'ok - a draft changed since review is not published';
end $$;
do $$ begin
  perform public.legal_publish('terms', 'minor', '{}', null, false, false, false, null, null,
    (select updated_at from public.legal_versions where doc = 'terms' and status = 'draft'));
  raise exception 'FAILED: published with no changes';
exception when invalid_parameter_value then raise notice 'ok - nothing to publish when the text is the same';
end $$;
update public.legal_versions set body_md = 'Terms version two' where doc = 'terms' and status = 'draft';

-- Important changes: summary, at least 14 days or a reason, notices only for these
do $$ begin
  perform public.legal_publish('terms', 'material', '{}', now() + interval '20 days', true, false, false, null, null,
    (select updated_at from public.legal_versions where doc = 'terms' and status = 'draft'));
  raise exception 'FAILED: material without summary';
exception when invalid_parameter_value then raise notice 'ok - important changes need a summary';
end $$;
do $$ begin
  perform public.legal_publish('terms', 'material', '{"New ads rule"}', now() + interval '3 days', true, false, false, null, null,
    (select updated_at from public.legal_versions where doc = 'terms' and status = 'draft'));
  raise exception 'FAILED: short notice without a reason';
exception when invalid_parameter_value then raise notice 'ok - under 14 days needs a reason';
end $$;
do $$ begin
  perform public.legal_publish('terms', 'minor', '{}', null, true, false, false, null, null,
    (select updated_at from public.legal_versions where doc = 'terms' and status = 'draft'));
  raise exception 'FAILED: small fix with a notice';
exception when invalid_parameter_value then raise notice 'ok - small fixes never notify';
end $$;
do $$ begin
  perform public.legal_publish('terms', 'material', '{"x x"}', now() - interval '2 days', true, false, false, 'urgent', null,
    (select updated_at from public.legal_versions where doc = 'terms' and status = 'draft'));
  raise exception 'FAILED: start date in the past';
exception when invalid_parameter_value then raise notice 'ok - start date cannot be in the past';
end $$;

delete from r;
insert into r select public.legal_publish('terms', 'material', '{"New: extra scans for ads","Lifetime wording"}',
  now() + interval '20 days', true, true, true, null, '00000000-0000-0000-0000-0000000000a1',
  (select updated_at from public.legal_versions where doc = 'terms' and status = 'draft'));
select pg_temp.ok((select j->>'version' from r) = '2', 'important change numbered 2');
select pg_temp.ok((select (j->>'emailsQueued')::int from r) = 3, 'emails queued for confirmed account holders only (3 of 4)');
select pg_temp.ok((public.legal_current('terms')).version = '1.1', '1.1 stays in effect until the start date');

-- A later version can't start before the scheduled one
insert into public.legal_versions (doc, body_md) values ('terms', 'Terms version three');
do $$ begin
  perform public.legal_publish('terms', 'material', '{"x x x"}', now() + interval '15 days', false, false, false, null, null,
    (select updated_at from public.legal_versions where doc = 'terms' and status = 'draft'));
  raise exception 'FAILED: started before the scheduled version';
exception when invalid_parameter_value then raise notice 'ok - versions start in order';
end $$;
-- A small fix to the scheduled version starts with it
delete from r;
insert into r select public.legal_publish('terms', 'minor', '{}', null, false, false, false, null, null,
  (select updated_at from public.legal_versions where doc = 'terms' and status = 'draft'));
select pg_temp.ok((select j->>'version' from r) = '2.1', 'fix to the scheduled version numbered 2.1');
select pg_temp.ok((select effective_at from public.legal_versions where doc = 'terms' and version = '2.1')
  = (select effective_at from public.legal_versions where doc = 'terms' and version = '2'), 'and starts with it');

-- Notices
select pg_temp.ok(jsonb_array_length(public.legal_pending('00000000-0000-0000-0000-0000000000a1')->'notices') = 1,
  'an important change is pending for an account holder');
select pg_temp.ok(jsonb_array_length(public.legal_pending('00000000-0000-0000-0000-0000000000a1')->'acceptRequired') = 0,
  'acceptance is not required before the start date');
select pg_temp.ok(public.legal_acknowledge('00000000-0000-0000-0000-0000000000a1',
  (select id from public.legal_versions where doc = 'terms' and version = '2'), 'seen', 'pwa'), 'record seen');
select pg_temp.ok(jsonb_array_length(public.legal_pending('00000000-0000-0000-0000-0000000000a1')->'notices') = 0,
  'seen notices are not shown again');
do $$ begin
  perform public.legal_acknowledge('00000000-0000-0000-0000-0000000000a1',
    (select id from public.legal_versions where doc = 'privacy' and version = '1'), 'accepted', 'pwa');
  raise exception 'FAILED: accepted the privacy policy';
exception when invalid_parameter_value then raise notice 'ok - only the terms are accepted';
end $$;
do $$ begin
  perform public.legal_acknowledge('00000000-0000-0000-0000-0000000000a1',
    (select id from public.legal_versions where doc = 'terms' and status = 'draft' limit 1), 'seen', 'pwa');
  raise exception 'FAILED: acknowledged a draft';
exception when no_data_found then raise notice 'ok - drafts cannot be acknowledged';
end $$;

-- After the start date, accepting is required (seen isn't enough)
reset role;
alter table public.legal_versions disable trigger legal_versions_guard;
update public.legal_versions set effective_at = now() - interval '1 minute' where doc = 'terms' and version in ('2', '2.1');
alter table public.legal_versions enable trigger legal_versions_guard;
set local role service_role;
select pg_temp.ok((public.legal_current('terms')).version = '2.1', '2.1 in effect after the start date');
select pg_temp.ok(jsonb_array_length(public.legal_pending('00000000-0000-0000-0000-0000000000a1')->'acceptRequired') = 1,
  'must accept after the start date');
select public.legal_acknowledge('00000000-0000-0000-0000-0000000000a1',
  (select id from public.legal_versions where doc = 'terms' and version = '2'), 'accepted', 'pwa');
select pg_temp.ok(jsonb_array_length(public.legal_pending('00000000-0000-0000-0000-0000000000a1')->'acceptRequired') = 0,
  'accepted');

-- Someone who signs up now agrees to 2.1, which covers 2
reset role;
insert into auth.users (id, email, is_anonymous, email_confirmed_at) values
  ('00000000-0000-0000-0000-0000000000d1', 'dana@example.com', false, now());
set local role service_role;
select pg_temp.ok(public.legal_pending('00000000-0000-0000-0000-0000000000d1') =
  '{"notices": [], "acceptRequired": []}'::jsonb, 'new accounts have nothing pending');
-- Scheduling another "accept" version doesn't switch off the one in force for people who haven't accepted
select pg_temp.ok(jsonb_array_length(public.legal_pending('00000000-0000-0000-0000-0000000000b1')->'acceptRequired') = 1,
  'ben still has to accept version 2');
insert into public.legal_versions (doc, body_md) values ('terms', 'Terms version four');
select public.legal_publish('terms', 'material', '{"Another change"}', now() + interval '20 days', true, false, true, null, null,
  (select updated_at from public.legal_versions where doc = 'terms' and status = 'draft'));
select pg_temp.ok(jsonb_array_length(public.legal_pending('00000000-0000-0000-0000-0000000000b1')->'acceptRequired') = 1,
  'a scheduled accept version leaves the one in force required');

-- Notice emails: daily cap, pause, retries, bounces
update public.app_settings set value = '2'::jsonb where key = 'legal_email_daily_cap';
create temp table c as select * from public.legal_email_claim(10);
select pg_temp.ok((select count(*) from c) = 2, 'claims no more than the daily cap');
select pg_temp.ok((select count(*) from public.legal_email_claim(10)) = 0, 'nothing more today once the cap is used');
select public.legal_email_mark((select jsonb_agg(jsonb_build_object('versionId', version_id, 'userId', user_id,
  'ok', email = 'alicia@example.com', 'providerId', 're_' || left(email, 3))) from c));
select pg_temp.ok((select count(*) from public.legal_notice_emails where status = 'sent') = 1, 'sent marked');
select pg_temp.ok((select count(*) from public.legal_notice_emails where status = 'queued') = 2, 'failure goes back to the queue');
select pg_temp.ok(public.legal_email_bounced('re_ali'), 'bounce recorded');
select pg_temp.ok((select email from public.legal_undelivered(
  (select id from public.legal_versions where doc = 'terms' and version = '2'))) = 'alicia@example.com',
  'undelivered list has the bounced address');
select pg_temp.ok((public.legal_notice_stats((select id from public.legal_versions where doc = 'terms' and version = '2'))
  ->'emails'->>'bounced')::int = 1, 'stats count the bounce');
update public.app_settings set value = '100'::jsonb where key = 'legal_email_daily_cap';
update public.legal_notice_jobs set paused = true;
select pg_temp.ok((select count(*) from public.legal_email_claim(10)) = 0, 'paused jobs send nothing');
update public.legal_notice_jobs set paused = false;
reset role;
update auth.users set email_confirmed_at = null where id = '00000000-0000-0000-0000-0000000000b1';
set local role service_role;
select pg_temp.ok((select count(*) from public.legal_email_claim(10)) = 1, 'unconfirmed accounts are skipped');
select pg_temp.ok((select count(*) from public.legal_notice_emails where status = 'skipped') = 1, 'and marked skipped');
select pg_temp.ok((select (s->>'accountHolders')::int from public.legal_notice_stats(
  (select id from public.legal_versions where doc = 'terms' and version = '2')) s) = 5, 'stats count account holders');

-- A send stuck after its last try is marked failed, not left queued
reset role;
update public.legal_notice_emails set status = 'sending', attempts = 3, claimed_at = now() - interval '1 hour'
where user_id = '00000000-0000-0000-0000-0000000000e1';
set local role service_role;
select count(*) from public.legal_email_claim(10);
select pg_temp.ok((select status from public.legal_notice_emails where user_id = '00000000-0000-0000-0000-0000000000e1') = 'failed',
  'stuck after 3 tries is failed');

-- FAQ: one draft, permanent once published
reset role;
insert into public.faq_revisions (items) values ('[]'::jsonb);
do $$ begin
  insert into public.faq_revisions (items) values ('[]'::jsonb);
  raise exception 'FAILED: two FAQ drafts';
exception when unique_violation then raise notice 'ok - one FAQ draft';
end $$;
set local role service_role;
select public.faq_publish(null, (select updated_at from public.faq_revisions where status = 'draft'));
select pg_temp.ok((select count(*) from public.faq_revisions where status = 'published') = 2, 'FAQ published');
do $$ begin
  update public.faq_revisions set items = '[]'::jsonb where status = 'published';
  raise exception 'FAILED: edited a published FAQ';
exception when raise_exception then raise notice 'ok - published FAQ revisions are permanent';
end $$;

-- Clients see none of it, except their own acknowledgements
reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ begin
  perform 1 from public.legal_versions;
  raise exception 'FAILED: user read legal_versions';
exception when insufficient_privilege then raise notice 'ok - legal versions are API-only';
end $$;
do $$ begin
  perform 1 from public.legal_notice_emails;
  raise exception 'FAILED: user read notice emails';
exception when insufficient_privilege then raise notice 'ok - notice emails are API-only';
end $$;
do $$ begin
  perform public.legal_acknowledge('00000000-0000-0000-0000-0000000000b1',
    (select id from public.legal_versions limit 1), 'accepted', 'pwa');
  raise exception 'FAILED: user called legal_acknowledge';
exception when insufficient_privilege then raise notice 'ok - acknowledgements are recorded by the API only';
end $$;
select pg_temp.ok((select count(*) from public.legal_acknowledgements) > 0
  and (select bool_and(user_id = '00000000-0000-0000-0000-0000000000a1') from public.legal_acknowledgements),
  'users read only their own acknowledgements');

rollback;
