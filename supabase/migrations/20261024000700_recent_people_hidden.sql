-- "Previously added" people can be cleared, one by one or all at once.
-- A hidden person comes back only when added to a newer bill. person_key is
-- "u:<account id>" for a Zeno account, "n:<lower-case name>" for a name, or
-- "*" for "clear all" (everyone from bills before then).
create table public.recent_people_hidden (
  user_id uuid not null references auth.users (id) on delete cascade,
  person_key text not null check (person_key = '*' or person_key ~ '^(u:[0-9a-f-]{36}|n:.{1,60})$'),
  hidden_at timestamptz not null default now(),
  primary key (user_id, person_key)
);
alter table public.recent_people_hidden enable row level security;
-- No client policies: the API (service role) reads and writes it.
revoke all on public.recent_people_hidden from anon, authenticated;
grant all on public.recent_people_hidden to service_role;
