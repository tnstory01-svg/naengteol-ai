-- Self-service account deletion RPC & 72-hour personal-data breach incident tracking (202612260001).
--
-- 설계 원칙:
--   1. delete_user_account(p_user_id): 마지막 활성 관리자 보호 + 외래키 순서(menu_selections -> recommendation_logs -> ...)에 따라
--      사용자 소유 데이터를 단일 트랜잭션으로 영구 파기한다(개인정보 보호법 제36조).
--   2. security_breach_incidents: 개인정보 유출 인지 후 72시간 내 통지·신고(제34조) 이력 및 공개 긴급 공지 상태를 저장한다.
--   3. RLS 활성화 및 public/anon/authenticated 권한 회수, service_role 전용 권한 부여.
begin;

create table if not exists public.security_breach_incidents (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  detected_at timestamptz not null default now(),
  deadline_at timestamptz not null,
  occurred_at text not null default '',
  leaked_items text not null,
  summary text not null,
  mitigation_steps text not null default '',
  response_measures text not null default '',
  contact_info text not null default '',
  affected_user_count integer not null default 0 check (affected_user_count >= 0),
  involves_sensitive_or_external_attack boolean not null default false,
  publish_notice boolean not null default false,
  status text not null default 'investigating' check (status in ('investigating', 'notified', 'reported', 'resolved')),
  notified_users_at timestamptz,
  reported_to_authority_at timestamptz,
  created_by_user_id uuid references public.app_users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists security_breach_incidents_detected_idx
  on public.security_breach_incidents (detected_at desc);
create index if not exists security_breach_incidents_published_idx
  on public.security_breach_incidents (publish_notice, status, detected_at desc);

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

  -- menu_selections.recommendation_id는 recommendation_logs(id) on delete restrict이므로 반드시 먼저 삭제한다.
  delete from public.menu_selections where user_id = p_user_id;
  delete from public.recommendation_logs where user_id = p_user_id;
  delete from public.savings_logs where user_id = p_user_id;
  delete from public.pantry_items where user_id = p_user_id;
  delete from public.user_shortcuts where user_id = p_user_id;
  delete from public.app_user_sessions where user_id = p_user_id;
  delete from public.merge_transactions where user_id = p_user_id;
  delete from public.app_users where id = p_user_id;

  return jsonb_build_object('outcome', 'deleted');
end $$;

alter table public.security_breach_incidents enable row level security;
revoke all on table public.security_breach_incidents from public;
revoke all on function public.delete_user_account(uuid) from public;

do $security$
declare role_name text;
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on table public.security_breach_incidents from %I', role_name);
      execute format('revoke all on function public.delete_user_account(uuid) from %I', role_name);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table public.security_breach_incidents to service_role;
    grant execute on function public.delete_user_account(uuid) to service_role;
  end if;
end $security$;

notify pgrst, 'reload schema';
commit;
