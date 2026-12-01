import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const schema = await readFile(new URL("../supabase/schema.sql", import.meta.url), "utf8");
const migration = await readFile(new URL("../supabase/migrations/202607110001_guest_selection_merge.sql", import.meta.url), "utf8");
const hardening = await readFile(new URL("../supabase/migrations/202612010001_db_connection_and_rpc_hardening.sql", import.meta.url), "utf8");

for (const [name, sql] of [["bootstrap", schema], ["migration", migration]]) {
  test(`${name} defines owned guest and realized-selection entities`, () => {
    for (const table of ["guest_sessions", "user_shortcuts", "menu_selections", "merge_transactions", "merge_transaction_steps"]) {
      assert.match(sql, new RegExp(`create table if not exists public\\.${table}`));
    }
    assert.match(sql, /legacy_exposure/);
    assert.match(sql, /menu_selections_owner_xor_ck/);
    assert.match(sql, /pantry_items_owner_xor_ck/);
    assert.match(sql, /guest_ownership_quarantine[\s\S]*insert into public\.guest_ownership_quarantine/i);
    assert.match(sql, /delete from public\.pantry_items where \(user_id is null\) = \(guest_session_id is null\)/i);
    assert.match(sql, /pantry_items_guest_stable_uidx/);
    assert.match(sql, /guest_sessions_expires_at_idx/);
  });

  test(`${name} locks down transactional RPC contracts`, () => {
    assert.match(sql, /security definer set search_path = public, pg_catalog/i);
    assert.match(sql, /record_menu_selection[\s\S]*p_recipe_id text/i);
    assert.match(sql, /merge_guest_into_account[\s\S]*p_idempotency_key text/i);
    assert.match(sql, /merge_guest_into_account[\s\S]*update public\.pantry_items set user_id=p_user_id,guest_session_id=null/i);
    assert.match(sql, /cleanup_expired_guest_sessions/i);
    assert.match(sql, /record_menu_selection[\s\S]*returns jsonb/i);
    assert.match(sql, /pg_advisory_xact_lock/);
    for (const category of ["shortcuts", "menu_selections", "pantry_items"]) assert.match(sql, new RegExp(`category='${category}' and status<>'succeeded'`));
    assert.match(sql, /a\.recommendation_id=g\.recommendation_id or a\.idempotency_key=g\.idempotency_key/);
    assert.match(sql, /revoke all on function public\.record_menu_selection/i);
    assert.match(sql, /grant execute on function[\s\S]*public\.merge_guest_into_account/i);
  });
}

for (const [name, sql] of [["bootstrap", schema], ["hardening", hardening]]) {
  test(`${name} defines recommendation_logs.guest_session_id and locks down hardened RPCs`, () => {
    assert.match(sql, /alter table public\.recommendation_logs\s+add column if not exists guest_session_id uuid references public\.guest_sessions\(id\) on delete set null/i);
    assert.match(sql, /create index if not exists recommendation_logs_guest_session_created_at_idx/i);
    assert.match(sql, /set search_path = pg_catalog, public, pg_temp/i);
    for (const fn of [
      "record_recommendation_exposure",
      "record_menu_selection",
      "merge_guest_into_account",
      "cleanup_expired_guest_sessions",
      "check_database_health",
      "resolve_request_context",
      "ensure_admin_user",
      "admin_update_user_account",
      "get_admin_user_metrics",
      "cleanup_expired_sessions"
    ]) {
      assert.match(sql, new RegExp(`create or replace function public\\.${fn}\\b`, "i"));
      assert.match(sql, new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public`, "i"));
      assert.match(sql, new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from %I`, "i"));
      assert.match(sql, new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to service_role`, "i"));
    }
  });
}
