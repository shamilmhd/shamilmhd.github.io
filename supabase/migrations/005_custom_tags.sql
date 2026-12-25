-- Custom tags and labels for Google Drive items managed by Doc Vault.
-- File contents remain in Google Drive; this stores only user-owned labels and associations.
create table if not exists public.file_tags (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 32),
  color text not null default '#7650e8' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_at timestamptz not null default now(),
  unique (user_id, id)
);

create table if not exists public.file_tag_assignments (
  user_id uuid not null references auth.users(id) on delete cascade,
  tag_id uuid not null,
  drive_file_id text not null check (char_length(drive_file_id) > 0),
  created_at timestamptz not null default now(),
  primary key (user_id, tag_id, drive_file_id),
  constraint file_tag_assignments_tag_owner_fk
    foreign key (user_id, tag_id) references public.file_tags(user_id, id) on delete cascade
);

create unique index if not exists file_tags_user_name_uidx on public.file_tags(user_id, lower(name));
create index if not exists file_tag_assignments_user_file_idx on public.file_tag_assignments(user_id, drive_file_id);
create index if not exists file_tag_assignments_user_tag_idx on public.file_tag_assignments(user_id, tag_id);

alter table public.file_tags enable row level security;
alter table public.file_tag_assignments enable row level security;

drop policy if exists "Users manage their own file tags" on public.file_tags;
create policy "Users manage their own file tags" on public.file_tags
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage their own file tag assignments" on public.file_tag_assignments;
create policy "Users manage their own file tag assignments" on public.file_tag_assignments
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.file_tags to authenticated;
grant select, insert, update, delete on public.file_tag_assignments to authenticated;
