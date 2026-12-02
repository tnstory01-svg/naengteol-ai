-- Public ingredient prices catalog (202612020002).
-- KAMIS·유통 소매 식재료 시세 카탈로그 테이블 추가 마이그레이션
--
-- Supabase 무료 플랜(DB 500MB / 월 Egress 5GB) 보호 설계:
--   1. 날짜별 시계열 누적 INSERT 대신 `ingredient_key` 기본키(PK) 기준 최신 시세 덮어쓰기(UPSERT)만 수행한다.
--   2. 이를 통해 전체 행 수를 200개 미만(테이블 용량 1MB 미만)으로 고정해 Supabase 무료 500MB 한도를 보호한다.
--   3. anon/authenticated 역할에는 모든 테이블 권한을 회수하고 RLS를 활성화해 서버(service_role) 전용으로 잠근다.
begin;

create table if not exists public.ingredient_prices (
  ingredient_key text primary key,
  ingredient_name text not null,
  aliases jsonb not null default '[]'::jsonb,
  category text not null default '',
  unit_label text not null default '',
  retail_price_krw integer not null check (retail_price_krw >= 0),
  prev_week_price_krw integer check (prev_week_price_krw is null or prev_week_price_krw >= 0),
  change_rate_pct numeric(6,2) not null default 0,
  serving_cost_krw integer not null check (serving_cost_krw >= 0),
  shopping_item_id text,
  source_api text not null default 'kamis_daily_price',
  price_date date not null default current_date,
  synced_at timestamptz not null default now()
);

-- 분류(채소류, 축산물 등) 및 전주 대비 하락폭(알뜰 식재료) 정렬 성능을 위한 보조 인덱스
create index if not exists ingredient_prices_category_idx on public.ingredient_prices (category);
create index if not exists ingredient_prices_change_rate_idx on public.ingredient_prices (change_rate_pct asc);

-- RLS 활성화 및 public/anon/authenticated 권한 회수 (service_role 전용 접근)
alter table public.ingredient_prices enable row level security;
revoke all on table public.ingredient_prices from public;

do $security$
declare role_name text;
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on table public.ingredient_prices from %I', role_name);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table public.ingredient_prices to service_role;
  end if;
end $security$;

notify pgrst, 'reload schema';
commit;
