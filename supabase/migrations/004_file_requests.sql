create table if not exists public.file_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,
  title text not null,
  description text not null default '',
  destination_folder_id text not null,
  destination_folder_name text not null default 'Google Drive folder',
  max_file_size_bytes bigint not null default 10485760,
  allowed_mime_types text[] not null default '{}',
  expires_at timestamptz,
  is_open boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists file_requests_owner_created_idx on public.file_requests(owner_id, created_at desc);
create table if not exists public.file_request_uploads (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.file_requests(id) on delete cascade,
  file_name text not null,
  mime_type text not null,
  size_bytes bigint not null,
  drive_file_id text not null,
  uploaded_at timestamptz not null default now()
);
create index if not exists file_request_uploads_request_idx on public.file_request_uploads(request_id, uploaded_at desc);
alter table public.file_requests enable row level security;
alter table public.file_request_uploads enable row level security;
revoke all on public.file_requests, public.file_request_uploads from anon, authenticated;
grant all on public.file_requests, public.file_request_uploads to service_role;
