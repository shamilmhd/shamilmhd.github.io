-- Doc Vault document approval workflow.
-- All reads and writes are performed by the google-drive Edge Function using the service role.
create table if not exists public.docvault_approval_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  approver_id uuid not null references auth.users(id) on delete cascade,
  approver_email text not null,
  drive_file_id text not null,
  file_name text not null,
  request_message text not null default '',
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  reviewer_comment text not null default '',
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  constraint docvault_approval_different_users check (owner_id <> approver_id)
);
create index if not exists docvault_approval_owner_idx
  on public.docvault_approval_requests(owner_id, created_at desc);
create index if not exists docvault_approval_approver_idx
  on public.docvault_approval_requests(approver_id, status, created_at desc);
alter table public.docvault_approval_requests enable row level security;
revoke all on public.docvault_approval_requests from anon, authenticated;
