-- Private storage bucket and per-user object access rules for Doc Vault.
-- Safe to run in Supabase SQL Editor after 001_initial_schema.sql.

insert into storage.buckets (id, name, public, file_size_limit)
values ('vault-files', 'vault-files', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

drop policy if exists "Users read own vault objects" on storage.objects;
create policy "Users read own vault objects" on storage.objects
for select to authenticated
using (bucket_id = 'vault-files' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Users upload own vault objects" on storage.objects;
create policy "Users upload own vault objects" on storage.objects
for insert to authenticated
with check (bucket_id = 'vault-files' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Users update own vault objects" on storage.objects;
create policy "Users update own vault objects" on storage.objects
for update to authenticated
using (bucket_id = 'vault-files' and (storage.foldername(name))[1] = (select auth.uid())::text)
with check (bucket_id = 'vault-files' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Users delete own vault objects" on storage.objects;
create policy "Users delete own vault objects" on storage.objects
for delete to authenticated
using (bucket_id = 'vault-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
