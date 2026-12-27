-- Password reset single-use token hashes (202612270002).
begin;

create table if not exists public.user_password_resets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.app_users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  requested_ip_hash text,
  created_at timestamptz not null default now()
);

create index if not exists user_password_resets_user_id_idx
  on public.user_password_resets (user_id);

create index if not exists user_password_resets_expires_at_idx
  on public.user_password_resets (expires_at);

create or replace function public.delete_user_account(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_user public.app_users;
  v_active_admins integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('app_users:delete_account', 0));

  select * into v_user
    from public.app_users
   where id = p_user_id
   for update;

  if v_user.id is null then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  if v_user.role = 'admin' and v_user.status = 'active' then
    select count(*)::integer into v_active_admins
      from public.app_users
     where role = 'admin' and status = 'active';
    if v_active_admins <= 1 then
      return jsonb_build_object('outcome', 'last_active_admin');
    end if;
  end if;

  delete from public.menu_selections where user_id = p_user_id;
  delete from public.recommendation_logs where user_id = p_user_id;
  delete from public.savings_logs where user_id = p_user_id;
  delete from public.pantry_items where user_id = p_user_id;
  delete from public.user_shortcuts where user_id = p_user_id;
  delete from public.user_oauth_identities where user_id = p_user_id;
  delete from public.user_password_resets where user_id = p_user_id;
  delete from public.app_user_sessions where user_id = p_user_id;
  delete from public.merge_transactions where user_id = p_user_id;
  delete from public.app_users where id = p_user_id;

  return jsonb_build_object('outcome', 'deleted');
end $$;

alter table public.user_password_resets enable row level security;
revoke all on table public.user_password_resets from public;
revoke all on function public.delete_user_account(uuid) from public;

do $security$
declare role_name text;
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on table public.user_password_resets from %I', role_name);
      execute format('revoke all on function public.delete_user_account(uuid) from %I', role_name);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table public.user_password_resets to service_role;
    grant execute on function public.delete_user_account(uuid) to service_role;
  end if;
end $security$;

notify pgrst, 'reload schema';
commit;
