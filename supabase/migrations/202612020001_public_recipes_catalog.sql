-- Public recipe catalog (202612020001).
-- 식약처 조리식품 레시피(COOKRCP01) 공공데이터 카탈로그 테이블 추가 마이그레이션
--
-- Supabase 무료 플랜(DB 500MB / 월 Egress 5GB) 보호 설계:
--   1. 원본 응답의 빈 MANUAL01~MANUAL20 컬럼을 제거하고 비어 있지 않은 단계만 steps JSON 배열로 압축 저장한다.
--   2. 이미지 바이너리를 DB에 저장하지 않고 외부 URL 문자열(thumbnail_url)만 참조한다.
--   3. external_id 기본키(PK) 기준 UPSERT만 허용해 재동기화 시 중복 레코드 누적을 방지한다.
--   4. anon/authenticated 역할에는 모든 권한을 회수하고 RLS를 활성화해 서버(service_role) 전용으로 잠근다.
begin;

create table if not exists public.public_recipes (
  external_id text primary key,
  source_api text not null default 'mfds_cookrcp01',
  name text not null,
  category text not null default '',
  cooking_method text not null default '',
  cook_time_minutes smallint not null default 15 check (cook_time_minutes between 1 and 180),
  difficulty text not null default 'easy' check (difficulty in ('easy', 'medium', 'hard')),
  servings smallint not null default 1 check (servings between 1 and 10),
  reason text not null default '',
  required_ingredients jsonb not null default '[]'::jsonb,
  optional_ingredients jsonb not null default '[]'::jsonb,
  equipment jsonb not null default '[]'::jsonb,
  steps jsonb not null default '[]'::jsonb,
  doneness text not null default '',
  nutrition jsonb not null default '{}'::jsonb,
  thumbnail_url text,
  source_refs jsonb not null default '["mfds-cookrcp01"]'::jsonb,
  reviewed_at text not null default '',
  adaptation_note text not null default '',
  synced_at timestamptz not null default now()
);

-- 분류(국/찌개, 반찬 등) 및 조리 시간 필터 성능을 위한 보조 인덱스
create index if not exists public_recipes_category_idx on public.public_recipes (category);
create index if not exists public_recipes_cook_time_idx on public.public_recipes (cook_time_minutes asc);

-- RLS 활성화 및 public/anon/authenticated 권한 회수 (service_role 전용 접근)
alter table public.public_recipes enable row level security;
revoke all on table public.public_recipes from public;

do $security$
declare role_name text;
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on table public.public_recipes from %I', role_name);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table public.public_recipes to service_role;
  end if;
end $security$;

notify pgrst, 'reload schema';
commit;
