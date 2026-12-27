create extension if not exists pgcrypto;

create table if not exists public.app_users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  display_name text not null,
  password_hash text not null,
  role text not null default 'user' check (role in ('user', 'admin')),
  status text not null default 'active' check (status in ('active', 'suspended')),
  permissions jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists app_users_email_unique_idx
  on public.app_users (lower(email));

create table if not exists public.app_user_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.app_users (id) on delete cascade,
  token_hash text not null unique,
  csrf_token text not null,
  user_agent text,
  ip_hash text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists app_user_sessions_user_id_expires_at_idx
  on public.app_user_sessions (user_id, expires_at desc);

create table if not exists public.ip_blocks (
  id uuid primary key default gen_random_uuid(),
  ip_hash text not null unique,
  reason text,
  user_id uuid references public.app_users (id) on delete set null,
  created_by_user_id uuid references public.app_users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists ip_blocks_user_id_created_at_idx
  on public.ip_blocks (user_id, created_at desc);

create table if not exists public.anonymous_users (
  id uuid primary key default gen_random_uuid(),
  anonymous_id text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.pantry_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.app_users (id) on delete cascade,
  anonymous_id text,
  name text not null,
  quantity text,
  expires_at date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists pantry_items_user_id_expires_at_idx
  on public.pantry_items (user_id, expires_at asc);

create index if not exists pantry_items_anonymous_id_idx
  on public.pantry_items (anonymous_id);

create table if not exists public.recommendation_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.app_users (id) on delete set null,
  anonymous_id text not null,
  input_ingredients jsonb not null,
  preferences jsonb,
  ai_response jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists recommendation_logs_user_id_created_at_idx
  on public.recommendation_logs (user_id, created_at desc);

create index if not exists recommendation_logs_anonymous_id_created_at_idx
  on public.recommendation_logs (anonymous_id, created_at desc);

create table if not exists public.savings_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.app_users (id) on delete set null,
  anonymous_id text not null,
  recipe_name text not null,
  estimated_savings integer not null check (estimated_savings >= 0),
  created_at timestamptz not null default now()
);

create index if not exists savings_logs_user_id_created_at_idx
  on public.savings_logs (user_id, created_at desc);

create index if not exists savings_logs_anonymous_id_created_at_idx
  on public.savings_logs (anonymous_id, created_at desc);

alter table public.app_users enable row level security;
alter table public.app_user_sessions enable row level security;
alter table public.ip_blocks enable row level security;
alter table public.anonymous_users enable row level security;
alter table public.pantry_items enable row level security;
alter table public.recommendation_logs enable row level security;
alter table public.savings_logs enable row level security;

-- The app server uses SUPABASE_SERVICE_ROLE_KEY for server-side writes.
-- Do not add broad anon/authenticated policies unless browser-side Supabase access is intentionally introduced.
-- Additive guest selection/merge contract. Existing legacy logs remain immutable in meaning:
-- recommendation_logs and savings_logs rows predating menu selections are exposure/legacy
-- records; no migration converts them into realized savings. Rollback is intentionally
-- non-destructive: remove functions only after dependent application code is retired.
create table if not exists public.guest_ownership_quarantine (
  id uuid primary key default gen_random_uuid(),
  source_table text not null,
  source_id uuid not null,
  row_data jsonb not null,
  reason text not null,
  quarantined_at timestamptz not null default now()
);
create index if not exists guest_ownership_quarantine_source_idx
  on public.guest_ownership_quarantine(source_table, quarantined_at desc);
create table if not exists public.guest_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  csrf_token text not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);

create index if not exists guest_sessions_expires_at_idx
  on public.guest_sessions (expires_at);
create index if not exists guest_sessions_last_seen_at_idx
  on public.guest_sessions (last_seen_at desc);

-- Pantry ownership is upgraded before validation. Ambiguous legacy rows are preserved
-- verbatim in quarantine and removed from the live owned-row surface.
alter table public.pantry_items add column if not exists guest_session_id uuid references public.guest_sessions(id) on delete cascade;
alter table public.pantry_items add column if not exists stable_id text;
update public.pantry_items set stable_id=id::text where stable_id is null;
create unique index if not exists guest_ownership_quarantine_reason_uidx
  on public.guest_ownership_quarantine(source_table,source_id,reason);
insert into public.guest_ownership_quarantine(source_table,source_id,row_data,reason)
select 'pantry_items',id,to_jsonb(p),case when user_id is null and guest_session_id is null then 'orphan_owner' else 'dual_owner' end
from public.pantry_items p
where (user_id is null) = (guest_session_id is null)
on conflict (source_table,source_id,reason) do nothing;
delete from public.pantry_items where (user_id is null) = (guest_session_id is null);
alter table public.pantry_items alter column stable_id set not null;
alter table public.pantry_items drop constraint if exists pantry_items_owner_xor_ck;
alter table public.pantry_items add constraint pantry_items_owner_xor_ck
  check ((user_id is not null) <> (guest_session_id is not null)) not valid;
alter table public.pantry_items validate constraint pantry_items_owner_xor_ck;
create unique index if not exists pantry_items_user_stable_uidx
  on public.pantry_items(user_id,stable_id) where user_id is not null;
create unique index if not exists pantry_items_guest_stable_uidx
  on public.pantry_items(guest_session_id,stable_id) where guest_session_id is not null;
create index if not exists pantry_items_guest_expiry_idx
  on public.pantry_items(guest_session_id,expires_at asc) where guest_session_id is not null;

create table if not exists public.user_shortcuts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.app_users(id) on delete cascade,
  guest_session_id uuid references public.guest_sessions(id) on delete cascade,
  shortcut_id text not null,
  shortcut_snapshot jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_shortcuts_owner_xor_ck
    check ((user_id is not null) <> (guest_session_id is not null))
);
create unique index if not exists user_shortcuts_user_stable_uidx
  on public.user_shortcuts(user_id, shortcut_id) where user_id is not null;
create unique index if not exists user_shortcuts_guest_stable_uidx
  on public.user_shortcuts(guest_session_id, shortcut_id) where guest_session_id is not null;

create table if not exists public.menu_selections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.app_users(id) on delete cascade,
  guest_session_id uuid references public.guest_sessions(id) on delete cascade,
  recommendation_id uuid not null references public.recommendation_logs(id) on delete restrict,
  recipe_id text not null,
  idempotency_key text not null,
  recipe_snapshot jsonb not null,
  estimated_savings integer not null default 0 check (estimated_savings >= 0),
  selected_at timestamptz not null default now(),
  constraint menu_selections_owner_xor_ck
    check ((user_id is not null) <> (guest_session_id is not null))
);
create unique index if not exists menu_selections_user_idempotency_uidx
  on public.menu_selections(user_id, idempotency_key) where user_id is not null;
create unique index if not exists menu_selections_guest_idempotency_uidx
  on public.menu_selections(guest_session_id, idempotency_key) where guest_session_id is not null;
create unique index if not exists menu_selections_user_recommendation_uidx
  on public.menu_selections(user_id, recommendation_id) where user_id is not null;
create unique index if not exists menu_selections_guest_recommendation_uidx
  on public.menu_selections(guest_session_id, recommendation_id) where guest_session_id is not null;
create index if not exists menu_selections_selected_at_idx
  on public.menu_selections(selected_at desc);

create table if not exists public.merge_transactions (
  id uuid primary key default gen_random_uuid(),
  guest_session_id uuid not null references public.guest_sessions(id) on delete restrict,
  user_id uuid not null references public.app_users(id) on delete cascade,
  idempotency_key text not null,
  status text not null default 'pending' check (status in ('pending','running','succeeded','partial','failed')),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  error jsonb
);
create unique index if not exists merge_transactions_guest_user_key_uidx
  on public.merge_transactions(guest_session_id, user_id, idempotency_key);
create index if not exists merge_transactions_user_created_idx
  on public.merge_transactions(user_id, created_at desc);

create table if not exists public.merge_transaction_steps (
  id uuid primary key default gen_random_uuid(),
  merge_transaction_id uuid not null references public.merge_transactions(id) on delete cascade,
  category text not null check (category in ('shortcuts','menu_selections','pantry_items','recommendation_logs','savings_logs')),
  status text not null default 'pending' check (status in ('pending','running','succeeded','failed')),
  attempts integer not null default 0 check (attempts >= 0),
  added_count integer not null default 0,
  account_kept_count integer not null default 0,
  skipped_count integer not null default 0,
  failed_count integer not null default 0,
  error_code text,
  started_at timestamptz,
  completed_at timestamptz,
  error jsonb,
  unique (merge_transaction_id, category)
);
create index if not exists merge_transaction_steps_retry_idx
  on public.merge_transaction_steps(merge_transaction_id, status);

alter table public.savings_logs
  add column if not exists savings_classification text not null default 'legacy_exposure';
alter table public.savings_logs
  drop constraint if exists savings_logs_savings_classification_ck;
alter table public.savings_logs
  add constraint savings_logs_savings_classification_ck
  check (savings_classification in ('legacy_exposure','realized_selection'));

alter table public.guest_sessions enable row level security;
alter table public.user_shortcuts enable row level security;
alter table public.menu_selections enable row level security;
alter table public.merge_transactions enable row level security;
alter table public.merge_transaction_steps enable row level security;

create or replace function public.resolve_guest_session(p_token_hash text, p_csrf_token text)
returns table (guest_session_id uuid, expires_at timestamptz, csrf_token text)
language sql stable security definer set search_path = public, pg_catalog
as $$
  select id, expires_at, csrf_token
    from public.guest_sessions
   where token_hash = p_token_hash and csrf_token = p_csrf_token
     and revoked_at is null and expires_at > now()
$$;

create or replace function public.record_recommendation_exposure(
  p_guest_session_id uuid, p_recommendation_id uuid, p_input_ingredients jsonb, p_preferences jsonb, p_ai_response jsonb)
returns uuid
language plpgsql security definer set search_path = public, pg_catalog
as $$
begin
  if not exists (select 1 from public.guest_sessions where id=p_guest_session_id and revoked_at is null and expires_at>now()) then
    raise exception 'guest session not active';
  end if;
  insert into public.recommendation_logs(id,anonymous_id,input_ingredients,preferences,ai_response)
  values (p_recommendation_id,'guest:' || p_guest_session_id::text,p_input_ingredients,p_preferences,p_ai_response);
  delete from public.recommendation_logs old
   where old.id in (select rl.id from public.recommendation_logs rl
     where rl.anonymous_id='guest:' || p_guest_session_id::text
       and not exists(select 1 from public.menu_selections ms where ms.recommendation_id=rl.id)
     order by rl.created_at desc offset 200);
  return p_recommendation_id;
end $$;

create or replace function public.record_menu_selection(
  p_owner_user_id uuid, p_guest_session_id uuid, p_recommendation_id uuid, p_recipe_id text, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = public, pg_catalog
as $$
declare v_row public.menu_selections; v_recipe jsonb;
begin
  if (p_owner_user_id is null) = (p_guest_session_id is null) then raise exception 'exactly one owner is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(coalesce(p_owner_user_id::text,'guest:'||p_guest_session_id::text)||':'||p_recommendation_id::text,0));
  select * into v_row from public.menu_selections where idempotency_key=p_idempotency_key
    and ((p_owner_user_id is not null and user_id=p_owner_user_id) or (p_guest_session_id is not null and guest_session_id=p_guest_session_id));
  if v_row.id is not null then return jsonb_build_object('outcome','replayed','selection',to_jsonb(v_row)); end if;
  select * into v_row from public.menu_selections where recommendation_id=p_recommendation_id
    and ((p_owner_user_id is not null and user_id=p_owner_user_id) or (p_guest_session_id is not null and guest_session_id=p_guest_session_id));
  if v_row.id is not null then return jsonb_build_object('outcome','conflict','selection',to_jsonb(v_row)); end if;
  select recipe into v_recipe from public.recommendation_logs rl
    cross join lateral jsonb_array_elements(rl.ai_response->'recipes') recipe
   where rl.id=p_recommendation_id and coalesce(recipe->>'id',recipe->>'recipeId')=p_recipe_id
     and ((p_owner_user_id is not null and rl.user_id=p_owner_user_id) or (p_guest_session_id is not null and rl.anonymous_id='guest:'||p_guest_session_id::text));
  if v_recipe is null then raise exception 'owned recommendation recipe not found'; end if;
  insert into public.menu_selections(user_id,guest_session_id,recommendation_id,recipe_id,idempotency_key,recipe_snapshot,estimated_savings)
  values (p_owner_user_id,p_guest_session_id,p_recommendation_id,p_recipe_id,p_idempotency_key,v_recipe,coalesce((v_recipe->>'estimatedSavings')::integer,0)) returning * into v_row;
  return jsonb_build_object('outcome','created','selection',to_jsonb(v_row));
end $$;

create or replace function public.get_realized_savings_total(p_user_id uuid)
returns bigint
language sql stable security definer set search_path = public, pg_catalog
as $$ select coalesce(sum(estimated_savings),0)::bigint from public.menu_selections where user_id=p_user_id $$;

create or replace function public.merge_guest_into_account(p_guest_session_id uuid, p_user_id uuid, p_idempotency_key text)
returns uuid
language plpgsql security definer set search_path = public, pg_catalog
as $$
declare v_tx uuid; v_status text; v_conflicts integer; v_moved integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(least(p_guest_session_id::text,p_user_id::text)||':'||greatest(p_guest_session_id::text,p_user_id::text),0));
  select id,status into v_tx,v_status from public.merge_transactions where guest_session_id=p_guest_session_id and user_id=p_user_id and idempotency_key=p_idempotency_key;
  if v_status='succeeded' then return v_tx; end if;
  if not exists(select 1 from public.guest_sessions where id=p_guest_session_id and revoked_at is null and expires_at>now()) then raise exception 'guest session not active'; end if;
  insert into public.merge_transactions(guest_session_id,user_id,idempotency_key,status) values (p_guest_session_id,p_user_id,p_idempotency_key,'running')
  on conflict (guest_session_id,user_id,idempotency_key) do update set status='running',error=null returning id into v_tx;
  insert into public.merge_transaction_steps(merge_transaction_id,category) values (v_tx,'shortcuts'),(v_tx,'menu_selections'),(v_tx,'pantry_items') on conflict do nothing;
  if exists(select 1 from public.merge_transaction_steps where merge_transaction_id=v_tx and category='shortcuts' and status<>'succeeded') then
    begin
      select count(*) into v_conflicts from public.user_shortcuts g where g.guest_session_id=p_guest_session_id and exists(select 1 from public.user_shortcuts a where a.user_id=p_user_id and a.shortcut_id=g.shortcut_id);
      delete from public.user_shortcuts g where g.guest_session_id=p_guest_session_id and exists(select 1 from public.user_shortcuts a where a.user_id=p_user_id and a.shortcut_id=g.shortcut_id);
      update public.user_shortcuts set user_id=p_user_id,guest_session_id=null,updated_at=now() where guest_session_id=p_guest_session_id; get diagnostics v_moved=row_count;
      update public.merge_transaction_steps set status='succeeded',attempts=attempts+1,added_count=v_moved,account_kept_count=v_conflicts,failed_count=0,completed_at=now(),error=null,error_code=null where merge_transaction_id=v_tx and category='shortcuts';
    exception when others then update public.merge_transaction_steps set status='failed',attempts=attempts+1,failed_count=1,error_code=sqlstate,error=jsonb_build_object('message',sqlerrm) where merge_transaction_id=v_tx and category='shortcuts'; end;
  end if;
  if exists(select 1 from public.merge_transaction_steps where merge_transaction_id=v_tx and category='menu_selections' and status<>'succeeded') then
    begin
      select count(*) into v_conflicts from public.menu_selections g where g.guest_session_id=p_guest_session_id and exists(select 1 from public.menu_selections a where a.user_id=p_user_id and (a.recommendation_id=g.recommendation_id or a.idempotency_key=g.idempotency_key));
      delete from public.menu_selections g where g.guest_session_id=p_guest_session_id and exists(select 1 from public.menu_selections a where a.user_id=p_user_id and (a.recommendation_id=g.recommendation_id or a.idempotency_key=g.idempotency_key));
      update public.menu_selections set user_id=p_user_id,guest_session_id=null where guest_session_id=p_guest_session_id; get diagnostics v_moved=row_count;
      update public.merge_transaction_steps set status='succeeded',attempts=attempts+1,added_count=v_moved,account_kept_count=v_conflicts,failed_count=0,completed_at=now(),error=null,error_code=null where merge_transaction_id=v_tx and category='menu_selections';
    exception when others then update public.merge_transaction_steps set status='failed',attempts=attempts+1,failed_count=1,error_code=sqlstate,error=jsonb_build_object('message',sqlerrm) where merge_transaction_id=v_tx and category='menu_selections'; end;
  end if;
  if exists(select 1 from public.merge_transaction_steps where merge_transaction_id=v_tx and category='pantry_items' and status<>'succeeded') then
    begin
      select count(*) into v_conflicts from public.pantry_items g where g.guest_session_id=p_guest_session_id and exists(select 1 from public.pantry_items a where a.user_id=p_user_id and a.stable_id=g.stable_id);
      delete from public.pantry_items g where g.guest_session_id=p_guest_session_id and exists(select 1 from public.pantry_items a where a.user_id=p_user_id and a.stable_id=g.stable_id);
      update public.pantry_items set user_id=p_user_id,guest_session_id=null,updated_at=now() where guest_session_id=p_guest_session_id; get diagnostics v_moved=row_count;
      update public.merge_transaction_steps set status='succeeded',attempts=attempts+1,added_count=v_moved,account_kept_count=v_conflicts,failed_count=0,completed_at=now(),error=null,error_code=null where merge_transaction_id=v_tx and category='pantry_items';
    exception when others then update public.merge_transaction_steps set status='failed',attempts=attempts+1,failed_count=1,error_code=sqlstate,error=jsonb_build_object('message',sqlerrm) where merge_transaction_id=v_tx and category='pantry_items'; end;
  end if;
  if exists(select 1 from public.merge_transaction_steps where merge_transaction_id=v_tx and status='failed') then update public.merge_transactions set status='partial' where id=v_tx;
  else update public.merge_transactions set status='succeeded',completed_at=now() where id=v_tx; update public.guest_sessions set revoked_at=now() where id=p_guest_session_id; end if;
  return v_tx;
end $$;

create or replace function public.get_merge_transaction(p_id uuid)
returns setof public.merge_transactions
language sql stable security definer set search_path = public, pg_catalog
as $$ select * from public.merge_transactions where id=p_id $$;

create or replace function public.cleanup_expired_guest_sessions(p_limit integer default 500)
returns integer
language plpgsql security definer set search_path = public, pg_catalog
as $$
declare v_ids uuid[]; v_count integer;
begin
  select coalesce(array_agg(id),array[]::uuid[]) into v_ids
  from (select id from public.guest_sessions where expires_at<=now() or revoked_at is not null order by expires_at asc limit greatest(1,least(p_limit,5000))) expired;
  delete from public.guest_sessions where id=any(v_ids); get diagnostics v_count=row_count;
  delete from public.recommendation_logs where anonymous_id in (select 'guest:' || guest_id::text from unnest(v_ids) as guest_id)
    and not exists(select 1 from public.menu_selections ms where ms.recommendation_id=recommendation_logs.id);
  return v_count;
end $$;

revoke all on function public.resolve_guest_session(text,text) from public;
revoke all on function public.record_recommendation_exposure(uuid,uuid,jsonb,jsonb,jsonb) from public;
revoke all on function public.record_menu_selection(uuid,uuid,uuid,text,text) from public;
revoke all on function public.get_realized_savings_total(uuid) from public;
revoke all on function public.merge_guest_into_account(uuid,uuid,text) from public;
revoke all on function public.get_merge_transaction(uuid) from public;
revoke all on function public.cleanup_expired_guest_sessions(integer) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname='service_role') then
    grant execute on function public.resolve_guest_session(text,text), public.record_recommendation_exposure(uuid,uuid,jsonb,jsonb,jsonb), public.record_menu_selection(uuid,uuid,uuid,text,text), public.get_realized_savings_total(uuid), public.merge_guest_into_account(uuid,uuid,text), public.get_merge_transaction(uuid), public.cleanup_expired_guest_sessions(integer) to service_role;
  end if;
end $$;

-- Security and cleanup repair (202609080001).
-- Existing databases: apply this migration only after confirming the guest schema exists.
-- No table reset or data rewrite. Historical migrations remain unchanged.
begin;

create or replace function public.merge_guest_into_account(p_guest_session_id uuid, p_user_id uuid, p_idempotency_key text)
returns uuid
language plpgsql security definer set search_path = public, pg_catalog
as $$
declare v_tx uuid; v_status text; v_conflicts integer; v_moved integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('guest-merge:'||p_guest_session_id::text,0));
  select id,status into v_tx,v_status from public.merge_transactions where guest_session_id=p_guest_session_id and user_id=p_user_id and idempotency_key=p_idempotency_key;
  if v_status='succeeded' then return v_tx; end if;
  -- Coordinate with cleanup before moving any owned rows.
  perform 1 from public.guest_sessions where id=p_guest_session_id and revoked_at is null and expires_at>now() for update;
  if not found then raise exception 'guest session not active'; end if;
  insert into public.merge_transactions(guest_session_id,user_id,idempotency_key,status) values (p_guest_session_id,p_user_id,p_idempotency_key,'running')
  on conflict (guest_session_id,user_id,idempotency_key) do update set status='running',error=null returning id into v_tx;
  insert into public.merge_transaction_steps(merge_transaction_id,category) values (v_tx,'shortcuts'),(v_tx,'menu_selections'),(v_tx,'pantry_items') on conflict do nothing;
  if exists(select 1 from public.merge_transaction_steps where merge_transaction_id=v_tx and category='shortcuts' and status<>'succeeded') then
    begin
      select count(*) into v_conflicts from public.user_shortcuts g where g.guest_session_id=p_guest_session_id and exists(select 1 from public.user_shortcuts a where a.user_id=p_user_id and a.shortcut_id=g.shortcut_id);
      delete from public.user_shortcuts g where g.guest_session_id=p_guest_session_id and exists(select 1 from public.user_shortcuts a where a.user_id=p_user_id and a.shortcut_id=g.shortcut_id);
      update public.user_shortcuts set user_id=p_user_id,guest_session_id=null,updated_at=now() where guest_session_id=p_guest_session_id; get diagnostics v_moved=row_count;
      update public.merge_transaction_steps set status='succeeded',attempts=attempts+1,added_count=v_moved,account_kept_count=v_conflicts,failed_count=0,completed_at=now(),error=null,error_code=null where merge_transaction_id=v_tx and category='shortcuts';
    exception when others then update public.merge_transaction_steps set status='failed',attempts=attempts+1,failed_count=1,error_code=sqlstate,error=jsonb_build_object('message',sqlerrm) where merge_transaction_id=v_tx and category='shortcuts'; end;
  end if;
  if exists(select 1 from public.merge_transaction_steps where merge_transaction_id=v_tx and category='menu_selections' and status<>'succeeded') then
    begin
      select count(*) into v_conflicts from public.menu_selections g where g.guest_session_id=p_guest_session_id and exists(select 1 from public.menu_selections a where a.user_id=p_user_id and (a.recommendation_id=g.recommendation_id or a.idempotency_key=g.idempotency_key));
      delete from public.menu_selections g where g.guest_session_id=p_guest_session_id and exists(select 1 from public.menu_selections a where a.user_id=p_user_id and (a.recommendation_id=g.recommendation_id or a.idempotency_key=g.idempotency_key));
      update public.menu_selections set user_id=p_user_id,guest_session_id=null where guest_session_id=p_guest_session_id; get diagnostics v_moved=row_count;
      update public.merge_transaction_steps set status='succeeded',attempts=attempts+1,added_count=v_moved,account_kept_count=v_conflicts,failed_count=0,completed_at=now(),error=null,error_code=null where merge_transaction_id=v_tx and category='menu_selections';
    exception when others then update public.merge_transaction_steps set status='failed',attempts=attempts+1,failed_count=1,error_code=sqlstate,error=jsonb_build_object('message',sqlerrm) where merge_transaction_id=v_tx and category='menu_selections'; end;
  end if;
  if exists(select 1 from public.merge_transaction_steps where merge_transaction_id=v_tx and category='pantry_items' and status<>'succeeded') then
    begin
      select count(*) into v_conflicts from public.pantry_items g where g.guest_session_id=p_guest_session_id and exists(select 1 from public.pantry_items a where a.user_id=p_user_id and a.stable_id=g.stable_id);
      delete from public.pantry_items g where g.guest_session_id=p_guest_session_id and exists(select 1 from public.pantry_items a where a.user_id=p_user_id and a.stable_id=g.stable_id);
      update public.pantry_items set user_id=p_user_id,guest_session_id=null,updated_at=now() where guest_session_id=p_guest_session_id; get diagnostics v_moved=row_count;
      update public.merge_transaction_steps set status='succeeded',attempts=attempts+1,added_count=v_moved,account_kept_count=v_conflicts,failed_count=0,completed_at=now(),error=null,error_code=null where merge_transaction_id=v_tx and category='pantry_items';
    exception when others then update public.merge_transaction_steps set status='failed',attempts=attempts+1,failed_count=1,error_code=sqlstate,error=jsonb_build_object('message',sqlerrm) where merge_transaction_id=v_tx and category='pantry_items'; end;
  end if;
  if exists(select 1 from public.merge_transaction_steps where merge_transaction_id=v_tx and status='failed') then update public.merge_transactions set status='partial' where id=v_tx;
  else update public.merge_transactions set status='succeeded',completed_at=now() where id=v_tx; update public.guest_sessions set revoked_at=now() where id=p_guest_session_id; end if;
  return v_tx;
end $$;

create or replace function public.cleanup_expired_guest_sessions(p_limit integer default 500)
returns integer
language plpgsql security definer set search_path = public, pg_catalog
as $$
declare v_ids uuid[]; v_count integer;
begin
  select coalesce(array_agg(id),array[]::uuid[]) into v_ids
  from (select g.id from public.guest_sessions g
    where (g.expires_at<=now() or g.revoked_at is not null)
      -- Retain tombstones referenced by merge audit records; ON DELETE RESTRICT is intentional.
      and not exists(select 1 from public.merge_transactions mt where mt.guest_session_id=g.id)
    order by g.expires_at asc limit greatest(1,least(coalesce(p_limit,500),5000)) for update of g skip locked) expired;
  delete from public.guest_sessions where id=any(v_ids); get diagnostics v_count=row_count;
  delete from public.recommendation_logs where anonymous_id in (select 'guest:' || guest_id::text from unnest(v_ids) as guest_id)
    and not exists(select 1 from public.menu_selections ms where ms.recommendation_id=recommendation_logs.id);
  return v_count;
end $$;

alter table public.app_users enable row level security;
revoke all on table public.app_users from public;
alter table public.app_user_sessions enable row level security;
revoke all on table public.app_user_sessions from public;
alter table public.ip_blocks enable row level security;
revoke all on table public.ip_blocks from public;
alter table public.anonymous_users enable row level security;
revoke all on table public.anonymous_users from public;
alter table public.pantry_items enable row level security;
revoke all on table public.pantry_items from public;
alter table public.recommendation_logs enable row level security;
revoke all on table public.recommendation_logs from public;
alter table public.savings_logs enable row level security;
revoke all on table public.savings_logs from public;
alter table public.guest_ownership_quarantine enable row level security;
revoke all on table public.guest_ownership_quarantine from public;
alter table public.guest_sessions enable row level security;
revoke all on table public.guest_sessions from public;
alter table public.user_shortcuts enable row level security;
revoke all on table public.user_shortcuts from public;
alter table public.menu_selections enable row level security;
revoke all on table public.menu_selections from public;
alter table public.merge_transactions enable row level security;
revoke all on table public.merge_transactions from public;
alter table public.merge_transaction_steps enable row level security;
revoke all on table public.merge_transaction_steps from public;

do $security$
declare role_name text;
begin
  foreach role_name in array array['anon','authenticated'] loop
    if exists(select 1 from pg_roles where rolname=role_name) then
      execute format('revoke all on table public.app_users from %I',role_name);
      execute format('revoke all on table public.app_user_sessions from %I',role_name);
      execute format('revoke all on table public.ip_blocks from %I',role_name);
      execute format('revoke all on table public.anonymous_users from %I',role_name);
      execute format('revoke all on table public.pantry_items from %I',role_name);
      execute format('revoke all on table public.recommendation_logs from %I',role_name);
      execute format('revoke all on table public.savings_logs from %I',role_name);
      execute format('revoke all on table public.guest_ownership_quarantine from %I',role_name);
      execute format('revoke all on table public.guest_sessions from %I',role_name);
      execute format('revoke all on table public.user_shortcuts from %I',role_name);
      execute format('revoke all on table public.menu_selections from %I',role_name);
      execute format('revoke all on table public.merge_transactions from %I',role_name);
      execute format('revoke all on table public.merge_transaction_steps from %I',role_name);
      execute format('revoke all on function public.resolve_guest_session(text,text) from %I',role_name);
      execute format('revoke all on function public.record_recommendation_exposure(uuid,uuid,jsonb,jsonb,jsonb) from %I',role_name);
      execute format('revoke all on function public.record_menu_selection(uuid,uuid,uuid,text,text) from %I',role_name);
      execute format('revoke all on function public.get_realized_savings_total(uuid) from %I',role_name);
      execute format('revoke all on function public.merge_guest_into_account(uuid,uuid,text) from %I',role_name);
      execute format('revoke all on function public.get_merge_transaction(uuid) from %I',role_name);
      execute format('revoke all on function public.cleanup_expired_guest_sessions(integer) from %I',role_name);
    end if;
  end loop;
  if exists(select 1 from pg_roles where rolname='service_role') then
    grant select, insert, update, delete on table public.app_users to service_role;
    grant select, insert, update, delete on table public.app_user_sessions to service_role;
    grant select, insert, update, delete on table public.ip_blocks to service_role;
    grant select, insert, update, delete on table public.anonymous_users to service_role;
    grant select, insert, update, delete on table public.pantry_items to service_role;
    grant select, insert, update, delete on table public.recommendation_logs to service_role;
    grant select, insert, update, delete on table public.savings_logs to service_role;
    grant select, insert, update, delete on table public.guest_ownership_quarantine to service_role;
    grant select, insert, update, delete on table public.guest_sessions to service_role;
    grant select, insert, update, delete on table public.user_shortcuts to service_role;
    grant select, insert, update, delete on table public.menu_selections to service_role;
    grant select, insert, update, delete on table public.merge_transactions to service_role;
    grant select, insert, update, delete on table public.merge_transaction_steps to service_role;
    grant execute on function public.resolve_guest_session(text,text) to service_role;
    grant execute on function public.record_recommendation_exposure(uuid,uuid,jsonb,jsonb,jsonb) to service_role;
    grant execute on function public.record_menu_selection(uuid,uuid,uuid,text,text) to service_role;
    grant execute on function public.get_realized_savings_total(uuid) to service_role;
    grant execute on function public.merge_guest_into_account(uuid,uuid,text) to service_role;
    grant execute on function public.get_merge_transaction(uuid) to service_role;
    grant execute on function public.cleanup_expired_guest_sessions(integer) to service_role;
  end if;
end $security$;

revoke all on function public.resolve_guest_session(text,text) from public;
alter function public.resolve_guest_session(text,text) set search_path = pg_catalog, public, pg_temp;
revoke all on function public.record_recommendation_exposure(uuid,uuid,jsonb,jsonb,jsonb) from public;
alter function public.record_recommendation_exposure(uuid,uuid,jsonb,jsonb,jsonb) set search_path = pg_catalog, public, pg_temp;
revoke all on function public.record_menu_selection(uuid,uuid,uuid,text,text) from public;
alter function public.record_menu_selection(uuid,uuid,uuid,text,text) set search_path = pg_catalog, public, pg_temp;
revoke all on function public.get_realized_savings_total(uuid) from public;
alter function public.get_realized_savings_total(uuid) set search_path = pg_catalog, public, pg_temp;
revoke all on function public.merge_guest_into_account(uuid,uuid,text) from public;
alter function public.merge_guest_into_account(uuid,uuid,text) set search_path = pg_catalog, public, pg_temp;
revoke all on function public.get_merge_transaction(uuid) from public;
alter function public.get_merge_transaction(uuid) set search_path = pg_catalog, public, pg_temp;
revoke all on function public.cleanup_expired_guest_sessions(integer) from public;
alter function public.cleanup_expired_guest_sessions(integer) set search_path = pg_catalog, public, pg_temp;

notify pgrst, 'reload schema';
commit;

-- Connection, query, and RPC hardening (202612010001).
begin;

alter table public.recommendation_logs
  add column if not exists guest_session_id uuid references public.guest_sessions(id) on delete set null;

update public.recommendation_logs rl
   set guest_session_id = substring(rl.anonymous_id from 7)::uuid
 where rl.guest_session_id is null
   and rl.anonymous_id ~ '^guest:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
   and exists (
     select 1
       from public.guest_sessions g
      where g.id = case
        when rl.anonymous_id ~ '^guest:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        then substring(rl.anonymous_id from 7)::uuid
        else null
      end
   );

create index if not exists recommendation_logs_guest_session_created_at_idx
  on public.recommendation_logs (guest_session_id, created_at desc)
  where guest_session_id is not null;

create or replace function public.record_recommendation_exposure(
  p_guest_session_id uuid,
  p_recommendation_id uuid,
  p_input_ingredients jsonb,
  p_preferences jsonb,
  p_ai_response jsonb
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if not exists (
    select 1
      from public.guest_sessions
     where id = p_guest_session_id
       and revoked_at is null
       and expires_at > now()
  ) then
    raise exception 'guest session not active';
  end if;

  insert into public.recommendation_logs (
    id,
    guest_session_id,
    anonymous_id,
    input_ingredients,
    preferences,
    ai_response
  )
  values (
    p_recommendation_id,
    p_guest_session_id,
    'guest:' || p_guest_session_id::text,
    p_input_ingredients,
    p_preferences,
    p_ai_response
  );

  delete from public.recommendation_logs old
   where old.id in (
     select rl.id
       from public.recommendation_logs rl
      where (
              rl.guest_session_id = p_guest_session_id
              or rl.anonymous_id = 'guest:' || p_guest_session_id::text
            )
        and not exists (
          select 1
            from public.menu_selections ms
           where ms.recommendation_id = rl.id
        )
      order by rl.created_at desc
      offset 200
   );

  return p_recommendation_id;
end $$;

create or replace function public.record_menu_selection(
  p_owner_user_id uuid,
  p_guest_session_id uuid,
  p_recommendation_id uuid,
  p_recipe_id text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_row public.menu_selections;
  v_recipe jsonb;
begin
  if (p_owner_user_id is null) = (p_guest_session_id is null) then
    raise exception 'exactly one owner is required';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(
      coalesce(p_owner_user_id::text, 'guest:' || p_guest_session_id::text) || ':' || p_recommendation_id::text,
      0
    )
  );

  select *
    into v_row
    from public.menu_selections
   where idempotency_key = p_idempotency_key
     and (
       (p_owner_user_id is not null and user_id = p_owner_user_id)
       or (p_guest_session_id is not null and guest_session_id = p_guest_session_id)
     );
  if v_row.id is not null then
    return jsonb_build_object('outcome', 'replayed', 'selection', to_jsonb(v_row));
  end if;

  select *
    into v_row
    from public.menu_selections
   where recommendation_id = p_recommendation_id
     and (
       (p_owner_user_id is not null and user_id = p_owner_user_id)
       or (p_guest_session_id is not null and guest_session_id = p_guest_session_id)
     );
  if v_row.id is not null then
    return jsonb_build_object('outcome', 'conflict', 'selection', to_jsonb(v_row));
  end if;

  select recipe
    into v_recipe
    from public.recommendation_logs rl
    cross join lateral jsonb_array_elements(rl.ai_response->'recipes') recipe
   where rl.id = p_recommendation_id
     and coalesce(recipe->>'id', recipe->>'recipeId') = p_recipe_id
     and (
       (p_owner_user_id is not null and rl.user_id = p_owner_user_id)
       or (
         p_guest_session_id is not null
         and (
           rl.guest_session_id = p_guest_session_id
           or rl.anonymous_id = 'guest:' || p_guest_session_id::text
         )
       )
     );
  if v_recipe is null then
    raise exception 'owned recommendation recipe not found';
  end if;

  insert into public.menu_selections (
    user_id,
    guest_session_id,
    recommendation_id,
    recipe_id,
    idempotency_key,
    recipe_snapshot,
    estimated_savings
  )
  values (
    p_owner_user_id,
    p_guest_session_id,
    p_recommendation_id,
    p_recipe_id,
    p_idempotency_key,
    v_recipe,
    coalesce((v_recipe->>'estimatedSavings')::integer, 0)
  )
  returning * into v_row;

  return jsonb_build_object('outcome', 'created', 'selection', to_jsonb(v_row));
end $$;

create or replace function public.merge_guest_into_account(
  p_guest_session_id uuid,
  p_user_id uuid,
  p_idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_tx uuid;
  v_status text;
  v_conflicts integer;
  v_moved integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('guest-merge:' || p_guest_session_id::text, 0));
  select id, status
    into v_tx, v_status
    from public.merge_transactions
   where guest_session_id = p_guest_session_id
     and user_id = p_user_id
     and idempotency_key = p_idempotency_key;
  if v_status = 'succeeded' then
    return v_tx;
  end if;

  -- Coordinate with cleanup before moving any owned rows.
  perform 1
    from public.guest_sessions
   where id = p_guest_session_id
     and revoked_at is null
     and expires_at > now()
     for update;
  if not found then
    raise exception 'guest session not active';
  end if;

  insert into public.merge_transactions (guest_session_id, user_id, idempotency_key, status)
  values (p_guest_session_id, p_user_id, p_idempotency_key, 'running')
  on conflict (guest_session_id, user_id, idempotency_key)
    do update set status = 'running', error = null
  returning id into v_tx;

  insert into public.merge_transaction_steps (merge_transaction_id, category)
  values (v_tx, 'shortcuts'), (v_tx, 'menu_selections'), (v_tx, 'pantry_items')
  on conflict do nothing;

  if exists (select 1 from public.merge_transaction_steps where merge_transaction_id = v_tx and category = 'shortcuts' and status <> 'succeeded') then
    begin
      select count(*)
        into v_conflicts
        from public.user_shortcuts g
       where g.guest_session_id = p_guest_session_id
         and exists (
           select 1
             from public.user_shortcuts a
            where a.user_id = p_user_id
              and a.shortcut_id = g.shortcut_id
         );
      delete from public.user_shortcuts g
       where g.guest_session_id = p_guest_session_id
         and exists (
           select 1
             from public.user_shortcuts a
            where a.user_id = p_user_id
              and a.shortcut_id = g.shortcut_id
         );
      update public.user_shortcuts
         set user_id = p_user_id,
             guest_session_id = null,
             updated_at = now()
       where guest_session_id = p_guest_session_id;
      get diagnostics v_moved = row_count;
      update public.merge_transaction_steps
         set status = 'succeeded',
             attempts = attempts + 1,
             added_count = v_moved,
             account_kept_count = v_conflicts,
             failed_count = 0,
             completed_at = now(),
             error = null,
             error_code = null
       where merge_transaction_id = v_tx
         and category = 'shortcuts';
    exception when others then
      update public.merge_transaction_steps
         set status = 'failed',
             attempts = attempts + 1,
             failed_count = 1,
             error_code = sqlstate,
             error = jsonb_build_object('message', sqlerrm)
       where merge_transaction_id = v_tx
         and category = 'shortcuts';
    end;
  end if;

  if exists (select 1 from public.merge_transaction_steps where merge_transaction_id = v_tx and category = 'menu_selections' and status <> 'succeeded') then
    begin
      select count(*)
        into v_conflicts
        from public.menu_selections g
       where g.guest_session_id = p_guest_session_id
         and exists (
           select 1
             from public.menu_selections a
            where a.user_id = p_user_id
              and (a.recommendation_id = g.recommendation_id or a.idempotency_key = g.idempotency_key)
         );
      delete from public.menu_selections g
       where g.guest_session_id = p_guest_session_id
         and exists (
           select 1
             from public.menu_selections a
            where a.user_id = p_user_id
              and (a.recommendation_id = g.recommendation_id or a.idempotency_key = g.idempotency_key)
         );
      update public.menu_selections
         set user_id = p_user_id,
             guest_session_id = null
       where guest_session_id = p_guest_session_id;
      get diagnostics v_moved = row_count;
      update public.merge_transaction_steps
         set status = 'succeeded',
             attempts = attempts + 1,
             added_count = v_moved,
             account_kept_count = v_conflicts,
             failed_count = 0,
             completed_at = now(),
             error = null,
             error_code = null
       where merge_transaction_id = v_tx
         and category = 'menu_selections';
    exception when others then
      update public.merge_transaction_steps
         set status = 'failed',
             attempts = attempts + 1,
             failed_count = 1,
             error_code = sqlstate,
             error = jsonb_build_object('message', sqlerrm)
       where merge_transaction_id = v_tx
         and category = 'menu_selections';
    end;
  end if;

  if exists (select 1 from public.merge_transaction_steps where merge_transaction_id = v_tx and category = 'pantry_items' and status <> 'succeeded') then
    begin
      select count(*)
        into v_conflicts
        from public.pantry_items g
       where g.guest_session_id = p_guest_session_id
         and exists (
           select 1
             from public.pantry_items a
            where a.user_id = p_user_id
              and a.stable_id = g.stable_id
         );
      delete from public.pantry_items g
       where g.guest_session_id = p_guest_session_id
         and exists (
           select 1
             from public.pantry_items a
            where a.user_id = p_user_id
              and a.stable_id = g.stable_id
         );
      update public.pantry_items
         set user_id = p_user_id,
             guest_session_id = null,
             updated_at = now()
       where guest_session_id = p_guest_session_id;
      get diagnostics v_moved = row_count;
      update public.merge_transaction_steps
         set status = 'succeeded',
             attempts = attempts + 1,
             added_count = v_moved,
             account_kept_count = v_conflicts,
             failed_count = 0,
             completed_at = now(),
             error = null,
             error_code = null
       where merge_transaction_id = v_tx
         and category = 'pantry_items';
    exception when others then
      update public.merge_transaction_steps
         set status = 'failed',
             attempts = attempts + 1,
             failed_count = 1,
             error_code = sqlstate,
             error = jsonb_build_object('message', sqlerrm)
       where merge_transaction_id = v_tx
         and category = 'pantry_items';
    end;
  end if;

  if exists (select 1 from public.merge_transaction_steps where merge_transaction_id = v_tx and status = 'failed') then
    update public.merge_transactions set status = 'partial' where id = v_tx;
  else
    update public.recommendation_logs
       set user_id = p_user_id,
           guest_session_id = null,
           anonymous_id = 'user-' || p_user_id::text
     where guest_session_id = p_guest_session_id
        or anonymous_id = 'guest:' || p_guest_session_id::text;
    update public.merge_transactions set status = 'succeeded', completed_at = now() where id = v_tx;
    update public.guest_sessions set revoked_at = now() where id = p_guest_session_id;
  end if;

  return v_tx;
end $$;

create or replace function public.cleanup_expired_guest_sessions(p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_ids uuid[];
  v_rec_ids uuid[];
  v_count integer;
begin
  select coalesce(array_agg(id), array[]::uuid[])
    into v_ids
    from (
      select g.id
        from public.guest_sessions g
       where (g.expires_at <= now() or g.revoked_at is not null)
         -- Retain tombstones referenced by merge audit records; ON DELETE RESTRICT is intentional.
         and not exists (
           select 1
             from public.merge_transactions mt
            where mt.guest_session_id = g.id
         )
       order by g.expires_at asc
       limit greatest(1, least(coalesce(p_limit, 500), 5000))
       for update of g skip locked
    ) expired;

  select coalesce(array_agg(rl.id), array[]::uuid[])
    into v_rec_ids
    from public.recommendation_logs rl
   where rl.guest_session_id = any(v_ids);

  delete from public.guest_sessions
   where id = any(v_ids);
  get diagnostics v_count = row_count;

  delete from public.recommendation_logs
   where (
           id = any(v_rec_ids)
           or guest_session_id = any(v_ids)
           or anonymous_id in (select 'guest:' || guest_id::text from unnest(v_ids) as guest_id)
         )
     and not exists (
       select 1
         from public.menu_selections ms
        where ms.recommendation_id = recommendation_logs.id
     );

  return v_count;
end $$;

create or replace function public.check_database_health()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  perform 1 from public.app_users limit 1;
  perform 1 from public.guest_sessions limit 1;
  perform 1 from public.pantry_items limit 1;
  perform 1 from public.menu_selections limit 1;
  perform 1 from public.user_shortcuts limit 1;
  perform 1 from public.merge_transactions limit 1;
  return jsonb_build_object('ok', true, 'schema_version', '202612010001');
end $$;

create or replace function public.resolve_request_context(
  p_session_token_hash text default null,
  p_guest_token_hash text default null,
  p_ip_hash text default null,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_ip_block jsonb := null;
  v_session jsonb := null;
  v_user jsonb := null;
  v_guest jsonb := null;
begin
  if p_ip_hash is not null and p_ip_hash <> '' then
    select to_jsonb(b)
      into v_ip_block
      from public.ip_blocks b
     where b.ip_hash = p_ip_hash
     limit 1;
  end if;

  if p_session_token_hash is not null and p_session_token_hash <> '' then
    select to_jsonb(s), to_jsonb(u)
      into v_session, v_user
      from public.app_user_sessions s
      join public.app_users u on u.id = s.user_id
     where s.token_hash = p_session_token_hash
       and s.expires_at > v_now
       and u.status = 'active'
     limit 1;
  end if;

  if p_guest_token_hash is not null and p_guest_token_hash <> '' then
    select to_jsonb(g)
      into v_guest
      from public.guest_sessions g
     where g.token_hash = p_guest_token_hash
       and g.revoked_at is null
       and g.expires_at > v_now
     limit 1;
  end if;

  return jsonb_build_object(
    'ip_block', v_ip_block,
    'session', v_session,
    'user', v_user,
    'guest', v_guest
  );
end $$;

create or replace function public.ensure_admin_user(
  p_id uuid,
  p_email text,
  p_display_name text,
  p_password_hash text,
  p_permissions jsonb default '{}'::jsonb,
  p_now timestamptz default now()
)
returns public.app_users
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_permissions jsonb := coalesce(p_permissions, '{}'::jsonb);
  v_user public.app_users;
begin
  perform pg_advisory_xact_lock(hashtextextended('admin-account-guard', 0));

  update public.app_users
     set display_name = p_display_name,
         password_hash = p_password_hash,
         role = 'admin',
         status = 'active',
         permissions = v_permissions,
         updated_at = v_now
   where lower(email) = lower(p_email)
   returning * into v_user;
  if found then
    return v_user;
  end if;

  insert into public.app_users (
    id,
    email,
    display_name,
    password_hash,
    role,
    status,
    permissions,
    created_at,
    updated_at
  )
  values (
    coalesce(p_id, gen_random_uuid()),
    lower(p_email),
    p_display_name,
    p_password_hash,
    'admin',
    'active',
    v_permissions,
    v_now,
    v_now
  )
  returning * into v_user;

  return v_user;
end $$;

create or replace function public.admin_update_user_account(
  p_actor_user_id uuid,
  p_target_user_id uuid,
  p_role text default null,
  p_status text default null,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_target public.app_users;
  v_next_role text;
  v_next_status text;
begin
  perform pg_advisory_xact_lock(hashtextextended('admin-account-guard', 0));

  select *
    into v_target
    from public.app_users
   where id = p_target_user_id
     for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  v_next_role := coalesce(p_role, v_target.role);
  v_next_status := coalesce(p_status, v_target.status);

  if v_target.id = p_actor_user_id and (v_next_role <> v_target.role or v_next_status <> v_target.status) then
    return jsonb_build_object('outcome', 'self_forbidden');
  end if;

  if v_target.role = 'admin'
     and v_next_role <> 'admin'
     and (select count(*) from public.app_users where role = 'admin') <= 1 then
    return jsonb_build_object('outcome', 'last_admin');
  end if;

  if v_target.role = 'admin'
     and v_target.status = 'active'
     and (v_next_role <> 'admin' or v_next_status <> 'active')
     and (select count(*) from public.app_users where role = 'admin' and status = 'active') <= 1 then
    return jsonb_build_object('outcome', 'last_active_admin');
  end if;

  update public.app_users
     set role = v_next_role,
         status = v_next_status,
         updated_at = v_now
   where id = v_target.id
   returning * into v_target;

  if v_next_status <> 'active' then
    delete from public.app_user_sessions where user_id = v_target.id;
  end if;

  return jsonb_build_object('outcome', 'updated', 'user', to_jsonb(v_target));
end $$;

create or replace function public.get_admin_user_metrics(p_user_ids uuid[])
returns table (
  user_id uuid,
  pantry_count bigint,
  recommendation_count bigint,
  savings_total bigint
)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  with requested as (
    select distinct u_id as user_id
      from unnest(coalesce(p_user_ids, array[]::uuid[])) as u_id
     where u_id is not null
  ),
  pantry_agg as (
    select p.user_id, count(*)::bigint as pantry_count
      from public.pantry_items p
     where p.user_id = any(coalesce(p_user_ids, array[]::uuid[]))
     group by p.user_id
  ),
  rec_agg as (
    select r.user_id, count(*)::bigint as recommendation_count
      from public.recommendation_logs r
     where r.user_id = any(coalesce(p_user_ids, array[]::uuid[]))
     group by r.user_id
  ),
  savings_agg as (
    select m.user_id, coalesce(sum(m.estimated_savings), 0)::bigint as savings_total
      from public.menu_selections m
     where m.user_id = any(coalesce(p_user_ids, array[]::uuid[]))
     group by m.user_id
  )
  select
    req.user_id,
    coalesce(pa.pantry_count, 0)::bigint as pantry_count,
    coalesce(ra.recommendation_count, 0)::bigint as recommendation_count,
    coalesce(sa.savings_total, 0)::bigint as savings_total
  from requested req
  left join pantry_agg pa on pa.user_id = req.user_id
  left join rec_agg ra on ra.user_id = req.user_id
  left join savings_agg sa on sa.user_id = req.user_id;
$$;

create or replace function public.cleanup_expired_sessions(
  p_limit integer default 500,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 500), 5000));
  v_now timestamptz := coalesce(p_now, now());
  v_user_count integer := 0;
  v_guest_count integer := 0;
begin
  with expired_user_sessions as (
    select s.id
      from public.app_user_sessions s
     where s.expires_at <= v_now
     order by s.expires_at asc
     limit v_limit
     for update of s skip locked
  )
  delete from public.app_user_sessions s
   using expired_user_sessions e
   where s.id = e.id;
  get diagnostics v_user_count = row_count;

  v_guest_count := public.cleanup_expired_guest_sessions(v_limit);

  return jsonb_build_object(
    'expired_user_sessions', v_user_count,
    'expired_guest_sessions', v_guest_count
  );
end $$;

revoke all on function public.record_recommendation_exposure(uuid, uuid, jsonb, jsonb, jsonb) from public;
revoke all on function public.record_menu_selection(uuid, uuid, uuid, text, text) from public;
revoke all on function public.merge_guest_into_account(uuid, uuid, text) from public;
revoke all on function public.cleanup_expired_guest_sessions(integer) from public;
revoke all on function public.check_database_health() from public;
revoke all on function public.resolve_request_context(text, text, text, timestamptz) from public;
revoke all on function public.ensure_admin_user(uuid, text, text, text, jsonb, timestamptz) from public;
revoke all on function public.admin_update_user_account(uuid, uuid, text, text, timestamptz) from public;
revoke all on function public.get_admin_user_metrics(uuid[]) from public;
revoke all on function public.cleanup_expired_sessions(integer, timestamptz) from public;

do $security$
declare role_name text;
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on function public.record_recommendation_exposure(uuid, uuid, jsonb, jsonb, jsonb) from %I', role_name);
      execute format('revoke all on function public.record_menu_selection(uuid, uuid, uuid, text, text) from %I', role_name);
      execute format('revoke all on function public.merge_guest_into_account(uuid, uuid, text) from %I', role_name);
      execute format('revoke all on function public.cleanup_expired_guest_sessions(integer) from %I', role_name);
      execute format('revoke all on function public.check_database_health() from %I', role_name);
      execute format('revoke all on function public.resolve_request_context(text, text, text, timestamptz) from %I', role_name);
      execute format('revoke all on function public.ensure_admin_user(uuid, text, text, text, jsonb, timestamptz) from %I', role_name);
      execute format('revoke all on function public.admin_update_user_account(uuid, uuid, text, text, timestamptz) from %I', role_name);
      execute format('revoke all on function public.get_admin_user_metrics(uuid[]) from %I', role_name);
      execute format('revoke all on function public.cleanup_expired_sessions(integer, timestamptz) from %I', role_name);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.record_recommendation_exposure(uuid, uuid, jsonb, jsonb, jsonb) to service_role;
    grant execute on function public.record_menu_selection(uuid, uuid, uuid, text, text) to service_role;
    grant execute on function public.merge_guest_into_account(uuid, uuid, text) to service_role;
    grant execute on function public.cleanup_expired_guest_sessions(integer) to service_role;
    grant execute on function public.check_database_health() to service_role;
    grant execute on function public.resolve_request_context(text, text, text, timestamptz) to service_role;
    grant execute on function public.ensure_admin_user(uuid, text, text, text, jsonb, timestamptz) to service_role;
    grant execute on function public.admin_update_user_account(uuid, uuid, text, text, timestamptz) to service_role;
    grant execute on function public.get_admin_user_metrics(uuid[]) to service_role;
    grant execute on function public.cleanup_expired_sessions(integer, timestamptz) to service_role;
  end if;
end $security$;

notify pgrst, 'reload schema';
commit;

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

-- Self-service account deletion RPC & 72-hour personal-data breach incident tracking (202612260001).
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

-- OAuth social login identities and PIPA consent audit columns (202612270001).
begin;

alter table public.app_users
  alter column password_hash drop not null;

alter table public.app_users
  add column if not exists privacy_consent_at timestamptz,
  add column if not exists privacy_consent_version text,
  add column if not exists age_confirmed_at timestamptz,
  add column if not exists signup_provider text not null default 'email';

create table if not exists public.user_oauth_identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.app_users(id) on delete cascade,
  provider text not null check (provider in ('google', 'kakao', 'naver')),
  provider_user_id text not null,
  provider_email text,
  provider_display_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_user_id),
  unique (user_id, provider)
);

create index if not exists user_oauth_identities_user_id_idx
  on public.user_oauth_identities (user_id);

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
  delete from public.app_user_sessions where user_id = p_user_id;
  delete from public.merge_transactions where user_id = p_user_id;
  delete from public.app_users where id = p_user_id;

  return jsonb_build_object('outcome', 'deleted');
end $$;

alter table public.user_oauth_identities enable row level security;
revoke all on table public.user_oauth_identities from public;
revoke all on function public.delete_user_account(uuid) from public;

do $security$
declare role_name text;
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on table public.user_oauth_identities from %I', role_name);
      execute format('revoke all on function public.delete_user_account(uuid) from %I', role_name);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table public.user_oauth_identities to service_role;
    grant execute on function public.delete_user_account(uuid) to service_role;
  end if;
end $security$;

notify pgrst, 'reload schema';
commit;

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
