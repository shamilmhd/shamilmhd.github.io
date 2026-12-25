-- Report drafts and history. Report content/metadata live in Supabase;
-- source documents and exported DOCX/PDF files remain in Google Drive.
create table if not exists public.report_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'Untitled Report' check (char_length(title) between 1 and 180),
  template text not null default 'executive',
  content text not null default '',
  is_draft boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists report_history_user_updated_idx
  on public.report_history(user_id, updated_at desc);

alter table public.report_history enable row level security;

drop policy if exists "Users manage their own report history" on public.report_history;
create policy "Users manage their own report history" on public.report_history
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.report_history to authenticated;
