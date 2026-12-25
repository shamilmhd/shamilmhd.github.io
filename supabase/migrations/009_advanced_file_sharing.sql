-- Doc Vault managed sharing links. Tokens and passwords are stored only as hashes.
create table if not exists public.docvault_shared_links (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  drive_file_id text not null,
  file_name text not null,
  mime_type text not null default 'application/octet-stream',
  token_hash text not null unique,
  password_salt text,
  password_hash text,
  expires_at timestamptz,
  allow_download boolean not null default false,
  max_downloads integer,
  download_count integer not null default 0,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists docvault_shared_links_owner_idx on public.docvault_shared_links(owner_id, created_at desc);
create table if not exists public.docvault_share_events (
  id bigint generated always as identity primary key,
  share_id uuid not null references public.docvault_shared_links(id) on delete cascade,
  event_type text not null check (event_type in ('view','download','failed_password')),
  created_at timestamptz not null default now()
);
create index if not exists docvault_share_events_share_idx on public.docvault_share_events(share_id, created_at desc);
alter table public.docvault_shared_links enable row level security;
alter table public.docvault_share_events enable row level security;
-- All operations go through the Edge Function using the service role; no direct client access.
revoke all on public.docvault_shared_links from anon, authenticated;
revoke all on public.docvault_share_events from anon, authenticated;
