-- Doc Vault: persistent Activity History
-- Run once in Supabase Dashboard > SQL Editor.

create table if not exists public.drive_activity (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null check (action in (
    'upload', 'create_folder', 'rename', 'copy', 'trash',
    'restore', 'delete', 'move', 'share'
  )),
  file_id text,
  file_name text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists drive_activity_user_created_idx
  on public.drive_activity (user_id, created_at desc);

create index if not exists drive_activity_user_action_created_idx
  on public.drive_activity (user_id, action, created_at desc);

alter table public.drive_activity enable row level security;

-- The application reads/writes activity through the authenticated Edge Function
-- using the Supabase service-role client. Direct client writes are not allowed.
drop policy if exists "Users can read their own drive activity" on public.drive_activity;
create policy "Users can read their own drive activity"
  on public.drive_activity for select
  to authenticated
  using (auth.uid() = user_id);

revoke insert, update, delete on public.drive_activity from anon, authenticated;
grant select on public.drive_activity to authenticated;

-- Identity sequence permissions are not needed by end users; Edge Function
-- inserts use the service role, which bypasses RLS.
