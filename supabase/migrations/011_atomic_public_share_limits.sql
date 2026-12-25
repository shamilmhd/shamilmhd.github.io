-- Make public-share password lockouts and download limits atomic under concurrency.
-- These RPCs are called only by the google-drive Edge Function using the service role.

create or replace function public.record_docvault_share_password_failure(p_share_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_attempts integer;
begin
  update public.docvault_shared_links
  set
    failed_attempts = coalesce(failed_attempts, 0) + 1,
    locked_until = case
      when coalesce(failed_attempts, 0) + 1 >= 8 then now() + interval '15 minutes'
      else null
    end
  where id = p_share_id
  returning failed_attempts into v_attempts;

  return coalesce(v_attempts, 0);
end;
$$;

create or replace function public.consume_docvault_share_download(p_share_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  update public.docvault_shared_links
  set download_count = coalesce(download_count, 0) + 1
  where id = p_share_id
    and (max_downloads is null or coalesce(download_count, 0) < max_downloads)
  returning id into v_id;

  return v_id is not null;
end;
$$;

revoke all on function public.record_docvault_share_password_failure(uuid) from public, anon, authenticated;
revoke all on function public.consume_docvault_share_download(uuid) from public, anon, authenticated;
grant execute on function public.record_docvault_share_password_failure(uuid) to service_role;
grant execute on function public.consume_docvault_share_download(uuid) to service_role;
