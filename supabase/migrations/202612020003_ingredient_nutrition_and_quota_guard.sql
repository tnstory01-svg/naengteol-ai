-- Public ingredient nutrition and free-tier quota guard (202612020003).
-- 식약처 영양성분·소비기한 카탈로그 테이블 및 미선택 추천 로그 배치 정리 RPC 마이그레이션
--
-- Supabase 무료 플랜(DB 500MB / 월 Egress 5GB) 보호 설계:
--   1. 전체 식약처 식품 DB(수만 건)를 통째로 적재하지 않고 자취 핵심 식재료만 선별해
--      `ingredient_key` 기본키(PK) 기준 UPSERT로 적재함으로써 테이블 용량을 3~5MB 이내로 유지한다.
--   2. 사용자가 메뉴로 선택(`menu_selections`)하지 않은 오래된 추천 노출 로그(`recommendation_logs`의
--      용량이 큰 `ai_response` JSONB)만 배치 단위로 안전하게 정리하는 `cleanup_old_unselected_exposures`
--      RPC를 제공해 Supabase 무료 500MB 한도를 장기적으로 보호한다.
begin;

create table if not exists public.ingredient_nutrition (
  ingredient_key text primary key,
  food_code text not null default '',
  ingredient_name text not null,
  aliases jsonb not null default '[]'::jsonb,
  category text not null default '',
  serving_size_g smallint not null default 100 check (serving_size_g > 0),
  calories_kcal numeric(7,2) not null default 0,
  carbs_g numeric(6,2) not null default 0,
  protein_g numeric(6,2) not null default 0,
  fat_g numeric(6,2) not null default 0,
  sodium_mg numeric(7,2) not null default 0,
  storage_method text not null default 'refrigerated' check (storage_method in ('refrigerated', 'frozen', 'room_temp')),
  recommended_shelf_life_days smallint not null default 7 check (recommended_shelf_life_days between 1 and 1095),
  storage_tip text not null default '',
  source_api text not null default 'mfds_food_nutr',
  synced_at timestamptz not null default now()
);

-- 분류(채소류, 축산물 등) 및 소비기한 짧은 우선 소진 재료 조회 성능을 위한 보조 인덱스
create index if not exists ingredient_nutrition_category_idx on public.ingredient_nutrition (category);
create index if not exists ingredient_nutrition_shelf_life_idx on public.ingredient_nutrition (recommended_shelf_life_days asc);

-- Supabase 무료 500MB 용량 보호: 메뉴 선택(menu_selections)으로 이어지지 않은 오래된 추천 노출 로그만 안전하게 정리한다.
create or replace function public.cleanup_old_unselected_exposures(
  p_retention_days integer default 30,
  p_limit integer default 500,
  p_now timestamptz default now()
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_days integer := greatest(7, least(coalesce(p_retention_days, 30), 365));
  v_limit integer := greatest(1, least(coalesce(p_limit, 500), 5000));
  v_cutoff timestamptz := coalesce(p_now, now()) - make_interval(days => v_days);
  v_deleted integer := 0;
begin
  with stale_logs as (
    select r.id
      from public.recommendation_logs r
     where r.created_at <= v_cutoff
       and not exists (
         select 1
           from public.menu_selections m
          where m.recommendation_id = r.id
       )
     order by r.created_at asc
     limit v_limit
     for update of r skip locked
  )
  delete from public.recommendation_logs r
   using stale_logs s
   where r.id = s.id;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end $$;

-- RLS 활성화 및 public/anon/authenticated 권한 회수 (service_role 전용 접근)
alter table public.ingredient_nutrition enable row level security;
revoke all on table public.ingredient_nutrition from public;
revoke all on function public.cleanup_old_unselected_exposures(integer, integer, timestamptz) from public;

do $security$
declare role_name text;
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on table public.ingredient_nutrition from %I', role_name);
      execute format('revoke all on function public.cleanup_old_unselected_exposures(integer, integer, timestamptz) from %I', role_name);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table public.ingredient_nutrition to service_role;
    grant execute on function public.cleanup_old_unselected_exposures(integer, integer, timestamptz) to service_role;
  end if;
end $security$;

notify pgrst, 'reload schema';
commit;
