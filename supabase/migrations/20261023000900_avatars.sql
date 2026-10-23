-- Profile pictures. Files live in a private Storage bucket that only the API
-- (service role) reads and writes; people see them through short-lived signed
-- links, and only for themselves, their Zeno friends and people on a shared bill.

alter table public.profiles
  add column avatar_path text
    check (avatar_path is null or avatar_path ~ '^[0-9a-f-]{36}/[0-9a-f]{32}\.(jpg|webp)$');

-- avatar_path is set by the API only: it stays out of the column grant for
-- "authenticated" (display_name, currency, theme, app_icon, report_opt_in).

do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('avatars', 'avatars', false, 65536, array['image/jpeg', 'image/webp'])
    on conflict (id) do update
      set public = false,
          file_size_limit = excluded.file_size_limit,
          allowed_mime_types = excluded.allowed_mime_types;
  end if;
end
$$;
