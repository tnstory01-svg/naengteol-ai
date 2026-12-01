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
