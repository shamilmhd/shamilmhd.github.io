    -- Drive files remain in Google Drive. This table is only a per-user metadata index.
    create table if not exists public.drive_file_metadata (
    user_id uuid not null references auth.users(id) on delete cascade,
    drive_file_id text not null,
    name text not null,
    mime_type text not null,
    size_bytes bigint,
    modified_at timestamptz,
    web_view_link text,
    thumbnail_link text,
    synced_at timestamptz not null default now(),
    primary key (user_id, drive_file_id)
    );

    create index if not exists drive_file_metadata_user_name_idx
    on public.drive_file_metadata (user_id, lower(name));

    alter table public.drive_file_metadata enable row level security;
    drop policy if exists "Users read own Drive file metadata" on public.drive_file_metadata;
    create policy "Users read own Drive file metadata" on public.drive_file_metadata
    for select to authenticated using ((select auth.uid()) = user_id);
    grant select on public.drive_file_metadata to authenticated;
    grant all on public.drive_file_metadata to service_role;

    -- OAuth refresh tokens are encrypted by the Edge Function and inaccessible to browser roles.
    create table if not exists public.google_drive_credentials (
    user_id uuid primary key references auth.users(id) on delete cascade,
    refresh_token_ciphertext text not null,
    encryption_iv text not null,
    updated_at timestamptz not null default now()
    );
    alter table public.google_drive_credentials enable row level security;
    revoke all on public.google_drive_credentials from public, anon, authenticated;
    grant all on public.google_drive_credentials to service_role;
