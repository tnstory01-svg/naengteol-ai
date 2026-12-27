// Supabase PostgREST(service_role) 데이터베이스 어댑터
//
// 설계 경계:
//   - 단건·목록 CRUD 및 관리자 페이징 조회는 PostgREST 테이블 쿼리로 직접 처리한다.
//   - 게스트 세션 해석·정리, 메뉴 선택 멱등 기록, 게스트->계정 병합 등 원자성이 필요한 작업은 PostgreSQL RPC로 위임한다.

import {
  asArray,
  asObject,
  assertOwner,
  clampInt,
  trimTrailingSlash,
  uniqueValues
} from "./shared.js";
import { filterPublicRecipes, normalizePublicRecipeRecord } from "./public-data/recipe-store.js";
import { filterIngredientPrices, normalizeIngredientPriceRecord } from "./public-data/price-store.js";
import { filterIngredientNutrition, normalizeIngredientNutritionRecord } from "./public-data/nutrition-store.js";

const USER_COLUMNS = "id,email,display_name,password_hash,role,status,permissions,created_at,updated_at";
const SESSION_COLUMNS = "id,user_id,token_hash,csrf_token,user_agent,ip_hash,created_at,last_seen_at,expires_at";
const IP_BLOCK_COLUMNS = "id,ip_hash,reason,user_id,created_by_user_id,created_at";
const PANTRY_COLUMNS = "id,user_id,guest_session_id,stable_id,anonymous_id,name,quantity,expires_at,created_at,updated_at";
const RECOMMENDATION_LOG_COLUMNS = "id,user_id,anonymous_id,input_ingredients,preferences,ai_response,created_at";
const GUEST_SESSION_COLUMNS = "id,token_hash,csrf_token,created_at,last_seen_at,expires_at,revoked_at";
const RECOMMENDATION_EXPOSURE_COLUMNS = "id,user_id,anonymous_id,input_ingredients,preferences,ai_response,created_at";
const MENU_SELECTION_COLUMNS = "id,user_id,guest_session_id,recommendation_id,recipe_id,idempotency_key,recipe_snapshot,estimated_savings,selected_at";
const SHORTCUT_COLUMNS = "id,user_id,guest_session_id,shortcut_id,shortcut_snapshot,created_at,updated_at";
const MERGE_TRANSACTION_COLUMNS = "id,guest_session_id,user_id,idempotency_key,status,created_at,completed_at,error";
const MERGE_STEP_COLUMNS = "id,merge_transaction_id,category,status,attempts,added_count,account_kept_count,skipped_count,failed_count,error_code,started_at,completed_at,error";
// 식약처 공공 레시피 테이블(public_recipes)의 PostgREST 조회·UPSERT 컬럼 목록
const PUBLIC_RECIPE_COLUMNS = "external_id,source_api,name,category,cooking_method,cook_time_minutes,difficulty,servings,reason,required_ingredients,optional_ingredients,equipment,steps,doneness,nutrition,thumbnail_url,source_refs,reviewed_at,adaptation_note,synced_at";
const PUBLIC_RECIPE_UPSERT_BATCH_SIZE = 200;
// KAMIS·유통 식재료 시세 테이블(ingredient_prices)의 PostgREST 조회·UPSERT 컬럼 목록
const INGREDIENT_PRICE_COLUMNS = "ingredient_key,ingredient_name,aliases,category,unit_label,retail_price_krw,prev_week_price_krw,change_rate_pct,serving_cost_krw,shopping_item_id,source_api,price_date,synced_at";
const INGREDIENT_PRICE_UPSERT_BATCH_SIZE = 200;
// 식약처 영양성분·소비기한 테이블(ingredient_nutrition)의 PostgREST 조회·UPSERT 컬럼 목록
const INGREDIENT_NUTRITION_COLUMNS = "ingredient_key,food_code,ingredient_name,aliases,category,serving_size_g,calories_kcal,carbs_g,protein_g,fat_g,sodium_mg,storage_method,recommended_shelf_life_days,storage_tip,source_api,synced_at";
const INGREDIENT_NUTRITION_UPSERT_BATCH_SIZE = 200;
const BREACH_INCIDENT_COLUMNS = "id,title,detected_at,deadline_at,occurred_at,leaked_items,summary,mitigation_steps,response_measures,contact_info,affected_user_count,involves_sensitive_or_external_attack,publish_notice,status,notified_users_at,reported_to_authority_at,created_by_user_id,created_at,updated_at";
const OAUTH_IDENTITY_COLUMNS = "id,user_id,provider,provider_user_id,provider_email,provider_display_name,created_at,updated_at";
const PASSWORD_RESET_COLUMNS = "id,user_id,token_hash,expires_at,used_at,requested_ip_hash,created_at";

const MERGE_CATEGORY_TO_ENTITY = {
  pantry_items: "pantryItems",
  shortcuts: "userShortcuts",
  menu_selections: "menuSelections",
  recommendation_logs: "recommendationLogs",
  savings_logs: "savingsLogs"
};

export class SupabaseDatabase {
  constructor({ url, serviceRoleKey, schema = "public", maxRows = 5000 }) {
    this.url = trimTrailingSlash(url);
    this.serviceRoleKey = serviceRoleKey;
    this.schema = schema || "public";
    this.maxRows = maxRows;
    this.initialized = false;
    this.provider = "supabase";
  }

  async init() {
    this.initialized = true;
  }

  /**
   * 필수 DB RPC·스키마 버전(check_database_health)을 확인하고, 미적용 시 DATABASE_SCHEMA_OUTDATED를 던진다.
   */
  async checkHealth() {
    let result;
    try {
      result = await this.#request("POST", "rpc/check_database_health", {});
    } catch (error) {
      if (error?.upstreamStatus === 404 || error?.upstreamCode === "PGRST202") {
        const outdated = new Error("Database schema migration is required.");
        outdated.code = "DATABASE_SCHEMA_OUTDATED";
        outdated.retryable = false;
        outdated.upstreamStatus = error.upstreamStatus;
        outdated.upstreamCode = error.upstreamCode;
        outdated.target = "rpc/check_database_health";
        throw outdated;
      }
      throw error;
    }

    const payload = unwrapSingleRpcResult(result);
    return {
      ok: payload?.ok !== false,
      schemaVersion: payload?.schema_version || "unknown"
    };
  }

  /**
   * 단일 RPC 호출로 요청의 IP 차단, 활성 사용자 세션·계정, 게스트 세션을 한 번에 해석한다.
   */
  async resolveRequestContext({
    sessionTokenHash = null,
    guestTokenHash = null,
    ipHash = null,
    nowIso = new Date().toISOString()
  } = {}) {
    if (!sessionTokenHash && !guestTokenHash && !ipHash) {
      return { ipBlock: null, auth: null, guest: null };
    }

    const result = await this.#request("POST", "rpc/resolve_request_context", {
      p_session_token_hash: sessionTokenHash || null,
      p_guest_token_hash: guestTokenHash || null,
      p_ip_hash: ipHash || null,
      p_now: nowIso
    });
    const payload = unwrapSingleRpcResult(result);
    return {
      ipBlock: payload?.ip_block ? fromIpBlockRow(payload.ip_block) : null,
      auth:
        payload?.session && payload?.user
          ? { session: fromSessionRow(payload.session), user: fromUserRow(payload.user) }
          : null,
      guest: payload?.guest ? fromGuestSessionRow(payload.guest) : null
    };
  }

  async findUserByEmail(email) {
    const rows = await this.#request(
      "GET",
      `app_users?select=${USER_COLUMNS}&email=eq.${encodeFilterValue(email)}&limit=1`
    );
    return rows[0] ? fromUserRow(rows[0]) : null;
  }

  async findUserById(userId) {
    const rows = await this.#request(
      "GET",
      `app_users?select=${USER_COLUMNS}&id=eq.${encodeFilterValue(userId)}&limit=1`
    );
    return rows[0] ? fromUserRow(rows[0]) : null;
  }

  async insertUser(record) {
    const rows = await this.#request("POST", `app_users?select=${USER_COLUMNS}`, toUserRow(record), {
      Prefer: "return=representation"
    });
    return rows[0] ? fromUserRow(rows[0]) : record;
  }

  async ensureAdminUser(record) {
    const result = await this.#request("POST", "rpc/ensure_admin_user", {
      p_id: record.id,
      p_email: record.email,
      p_display_name: record.displayName,
      p_password_hash: record.passwordHash,
      p_permissions: asObject(record.permissions),
      p_now: record.updatedAt || record.createdAt || new Date().toISOString()
    });
    const row = unwrapSingleRpcResult(result);
    return row ? fromUserRow(row) : null;
  }

  // 만료되지 않은 세션과 active 상태 계정이 모두 일치할 때만 활성 인증 정보를 단일 쿼리로 반환한다.
  async findActiveSessionAuth(tokenHash, nowIso = new Date().toISOString()) {
    const rows = await this.#request(
      "GET",
      `app_user_sessions?select=${SESSION_COLUMNS},app_users!inner(${USER_COLUMNS})&token_hash=eq.${encodeFilterValue(tokenHash)}&expires_at=gt.${encodeFilterValue(nowIso)}&app_users.status=eq.active&limit=1`
    );
    const row = rows?.[0];
    const userRow = Array.isArray(row?.app_users) ? row.app_users[0] : row?.app_users;
    if (!row || !userRow) {
      return null;
    }

    return {
      session: fromSessionRow(row),
      user: fromUserRow(userRow)
    };
  }

  async createSession(record) {
    await this.#request("POST", "app_user_sessions", toSessionRow(record), {
      Prefer: "return=minimal"
    });
  }

  async deleteSessionByTokenHash(tokenHash) {
    await this.#request(
      "DELETE",
      `app_user_sessions?token_hash=eq.${encodeFilterValue(tokenHash)}`,
      null,
      { Prefer: "return=minimal" }
    );
  }

  async deleteSessionsByUserId(userId) {
    await this.#request(
      "DELETE",
      `app_user_sessions?user_id=eq.${encodeFilterValue(userId)}`,
      null,
      { Prefer: "return=minimal" }
    );
  }

  async deleteOtherSessionsByUserId(userId, keepTokenHash) {
    const query = keepTokenHash
      ? `app_user_sessions?user_id=eq.${encodeFilterValue(userId)}&token_hash=neq.${encodeFilterValue(keepTokenHash)}`
      : `app_user_sessions?user_id=eq.${encodeFilterValue(userId)}`;
    await this.#request("DELETE", query, null, { Prefer: "return=minimal" });
  }

  async revokeOtherSessions(keepSessionTokenHash = null) {
    const query = keepSessionTokenHash
      ? `app_user_sessions?token_hash=neq.${encodeFilterValue(keepSessionTokenHash)}&select=id`
      : "app_user_sessions?id=not.is.null&select=id";
    const rows = await this.#request("DELETE", query, null, { Prefer: "return=representation" });
    return { revokedCount: asArray(rows).length };
  }

  async deleteUserAccount(userId) {
    try {
      const result = await this.#request("POST", "rpc/delete_user_account", {
        p_user_id: userId
      });
      const payload = unwrapSingleRpcResult(result);
      return { outcome: payload?.outcome || "deleted" };
    } catch (error) {
      if (error?.upstreamStatus !== 404 && error?.upstreamCode !== "PGRST202") {
        throw error;
      }
    }

    // 마이그레이션 적용 전 폴백: 외래키 순서(menu_selections -> recommendation_logs -> ...)에 맞춰 순차 삭제한다.
    const user = await this.findUserById(userId);
    if (!user) {
      return { outcome: "not_found" };
    }
    if (String(user.role || "").toLowerCase() === "admin" && String(user.status || "").toLowerCase() === "active") {
      const activeAdmins = await this.countUsers({ role: "admin", status: "active" });
      if (activeAdmins <= 1) {
        return { outcome: "last_active_admin" };
      }
    }
    const encoded = encodeFilterValue(userId);
    for (const table of [
      "menu_selections",
      "recommendation_logs",
      "savings_logs",
      "pantry_items",
      "user_shortcuts",
      "app_user_sessions",
      "merge_transactions"
    ]) {
      await this.#request("DELETE", `${table}?user_id=eq.${encoded}`, null, { Prefer: "return=minimal" });
    }
    try {
      await this.#request("DELETE", `user_oauth_identities?user_id=eq.${encoded}`, null, { Prefer: "return=minimal" });
    } catch (error) {
      if (!isMissingTableError(error)) {
        throw error;
      }
    }
    try {
      await this.#request("DELETE", `user_password_resets?user_id=eq.${encoded}`, null, { Prefer: "return=minimal" });
    } catch (error) {
      if (!isMissingTableError(error)) {
        throw error;
      }
    }
    await this.#request("DELETE", `app_users?id=eq.${encoded}`, null, { Prefer: "return=minimal" });
    return { outcome: "deleted" };
  }

  async updateUserPassword(userId, passwordHash, updatedAt = new Date().toISOString()) {
    const rows = await this.#request(
      "PATCH",
      `app_users?id=eq.${encodeFilterValue(userId)}&select=${USER_COLUMNS}`,
      { password_hash: passwordHash, updated_at: updatedAt },
      { Prefer: "return=representation" }
    );
    return rows[0] ? fromUserRow(rows[0]) : null;
  }

  async findOAuthIdentity(provider, providerUserId) {
    const p = String(provider || "").trim().toLowerCase();
    const uid = String(providerUserId || "").trim();
    if (!p || !uid) return null;
    try {
      const rows = await this.#request(
        "GET",
        `user_oauth_identities?select=${OAUTH_IDENTITY_COLUMNS}&provider=eq.${encodeFilterValue(p)}&provider_user_id=eq.${encodeFilterValue(uid)}&limit=1`
      );
      return rows[0] ? fromOAuthIdentityRow(rows[0]) : null;
    } catch (error) {
      if (isMissingTableError(error)) {
        return null;
      }
      throw error;
    }
  }

  async listOAuthIdentitiesByUserId(userId) {
    if (!userId) return [];
    try {
      const rows = await this.#request(
        "GET",
        `user_oauth_identities?select=${OAUTH_IDENTITY_COLUMNS}&user_id=eq.${encodeFilterValue(userId)}&order=created_at.asc`
      );
      return asArray(rows).map(fromOAuthIdentityRow);
    } catch (error) {
      if (isMissingTableError(error)) {
        return [];
      }
      throw error;
    }
  }

  async insertOAuthIdentity(record) {
    const rows = await this.#request(
      "POST",
      `user_oauth_identities?select=${OAUTH_IDENTITY_COLUMNS}`,
      toOAuthIdentityRow(record),
      { Prefer: "return=representation" }
    );
    return rows[0] ? fromOAuthIdentityRow(rows[0]) : record;
  }

  async deleteOAuthIdentity(userId, provider) {
    const p = String(provider || "").trim().toLowerCase();
    if (!userId || !p) return false;
    const rows = await this.#request(
      "DELETE",
      `user_oauth_identities?user_id=eq.${encodeFilterValue(userId)}&provider=eq.${encodeFilterValue(p)}&select=id`,
      null,
      { Prefer: "return=representation" }
    );
    return asArray(rows).length > 0;
  }

  async createPasswordResetToken(record) {
    const now = record?.createdAt || new Date().toISOString();
    try {
      await this.#request(
        "PATCH",
        `user_password_resets?user_id=eq.${encodeFilterValue(record.userId)}&used_at=is.null`,
        { used_at: now },
        { Prefer: "return=minimal" }
      );
    } catch (error) {
      if (!isMissingTableError(error)) {
        throw error;
      }
    }
    const rows = await this.#request(
      "POST",
      `user_password_resets?select=${PASSWORD_RESET_COLUMNS}`,
      toPasswordResetRow(record),
      { Prefer: "return=representation" }
    );
    return rows[0] ? fromPasswordResetRow(rows[0]) : record;
  }

  async findActivePasswordResetTokenByHash(tokenHash, nowIso = new Date().toISOString()) {
    if (!tokenHash) return null;
    try {
      const rows = await this.#request(
        "GET",
        `user_password_resets?select=${PASSWORD_RESET_COLUMNS}&token_hash=eq.${encodeFilterValue(tokenHash)}&used_at=is.null&expires_at=gt.${encodeFilterValue(nowIso)}&limit=1`
      );
      return rows[0] ? fromPasswordResetRow(rows[0]) : null;
    } catch (error) {
      if (isMissingTableError(error)) {
        return null;
      }
      throw error;
    }
  }

  async markPasswordResetTokenUsed(id, usedAt = new Date().toISOString()) {
    if (!id) return null;
    try {
      const rows = await this.#request(
        "PATCH",
        `user_password_resets?id=eq.${encodeFilterValue(id)}&used_at=is.null&select=${PASSWORD_RESET_COLUMNS}`,
        { used_at: usedAt },
        { Prefer: "return=representation" }
      );
      return rows[0] ? fromPasswordResetRow(rows[0]) : null;
    } catch (error) {
      if (isMissingTableError(error)) {
        return null;
      }
      throw error;
    }
  }

  async deletePasswordResetTokensByUserId(userId) {
    if (!userId) return;
    try {
      await this.#request(
        "DELETE",
        `user_password_resets?user_id=eq.${encodeFilterValue(userId)}`,
        null,
        { Prefer: "return=minimal" }
      );
    } catch (error) {
      if (!isMissingTableError(error)) {
        throw error;
      }
    }
  }

  async listBreachIncidents() {
    try {
      const rows = await this.#request(
        "GET",
        `security_breach_incidents?select=${BREACH_INCIDENT_COLUMNS}&order=detected_at.desc`
      );
      return asArray(rows).map(fromBreachIncidentRow);
    } catch (error) {
      if (isMissingTableError(error)) {
        return [];
      }
      throw error;
    }
  }

  async listPublishedBreachIncidents() {
    try {
      const rows = await this.#request(
        "GET",
        `security_breach_incidents?select=${BREACH_INCIDENT_COLUMNS}&publish_notice=eq.true&status=neq.resolved&order=detected_at.desc`
      );
      return asArray(rows).map(fromBreachIncidentRow);
    } catch (error) {
      if (isMissingTableError(error)) {
        return [];
      }
      throw error;
    }
  }

  async findBreachIncidentById(incidentId) {
    const rows = await this.#request(
      "GET",
      `security_breach_incidents?select=${BREACH_INCIDENT_COLUMNS}&id=eq.${encodeFilterValue(incidentId)}&limit=1`
    );
    return rows?.[0] ? fromBreachIncidentRow(rows[0]) : null;
  }

  async createBreachIncident(record) {
    const rows = await this.#request(
      "POST",
      `security_breach_incidents?select=${BREACH_INCIDENT_COLUMNS}`,
      toBreachIncidentRow(record),
      { Prefer: "return=representation" }
    );
    return rows?.[0] ? fromBreachIncidentRow(rows[0]) : record;
  }

  async updateBreachIncident(incidentId, patch) {
    const rows = await this.#request(
      "PATCH",
      `security_breach_incidents?id=eq.${encodeFilterValue(incidentId)}&select=${BREACH_INCIDENT_COLUMNS}`,
      toBreachIncidentPatch(patch),
      { Prefer: "return=representation" }
    );
    return rows?.[0] ? fromBreachIncidentRow(rows[0]) : null;
  }

  async listSessionsByUserId(userId) {
    const rows = await this.#request(
      "GET",
      `app_user_sessions?select=${SESSION_COLUMNS}&user_id=eq.${encodeFilterValue(userId)}&order=last_seen_at.desc.nullslast,created_at.desc`
    );
    return rows.map(fromSessionRow);
  }

  async findIpBlockByHash(ipHash) {
    const rows = await this.#request(
      "GET",
      `ip_blocks?select=${IP_BLOCK_COLUMNS}&ip_hash=eq.${encodeFilterValue(ipHash)}&limit=1`
    );
    return rows[0] ? fromIpBlockRow(rows[0]) : null;
  }

  async findIpBlocksByHashes(ipHashes) {
    const filter = encodeInFilter(ipHashes);
    if (!filter) {
      return [];
    }

    const rows = await this.#request(
      "GET",
      `ip_blocks?select=${IP_BLOCK_COLUMNS}&ip_hash=in.(${filter})`
    );
    return rows.map(fromIpBlockRow);
  }

  async insertIpBlocks(records) {
    if (!records.length) {
      return [];
    }

    const rows = await this.#request(
      "POST",
      `ip_blocks?select=${IP_BLOCK_COLUMNS}`,
      records.map(toIpBlockRow),
      { Prefer: "return=representation" }
    );
    return rows.map(fromIpBlockRow);
  }

  async deleteIpBlockById(blockId) {
    const rows = await this.#request(
      "DELETE",
      `ip_blocks?id=eq.${encodeFilterValue(blockId)}&select=${IP_BLOCK_COLUMNS}`,
      null,
      { Prefer: "return=representation" }
    );
    return rows[0] ? fromIpBlockRow(rows[0]) : null;
  }

  async insertPantryItem(record) {
    assertOwner(record);
    const rows = await this.#request("POST", `pantry_items?select=${PANTRY_COLUMNS}`, toPantryItemRow(record), {
      Prefer: "return=representation"
    });
    return rows[0] ? fromPantryItemRow(rows[0]) : record;
  }

  async listPantryItems({ userId, guestSessionId }) {
    assertOwner({ userId, guestSessionId });
    const rows = await this.#request("GET", `pantry_items?select=${PANTRY_COLUMNS}&${ownerFilters({ userId, guestSessionId }).join("&")}&order=expires_at.asc.nullslast,created_at.desc`);
    return rows.map(fromPantryItemRow);
  }

  async updateOwnedPantryItem({ userId, guestSessionId }, itemId, patch) {
    assertOwner({ userId, guestSessionId });
    const rows = await this.#request("PATCH", `pantry_items?id=eq.${encodeFilterValue(itemId)}&${ownerFilters({ userId, guestSessionId }).join("&")}&select=${PANTRY_COLUMNS}`, toPantryItemPatch(patch), { Prefer: "return=representation" });
    return rows[0] ? fromPantryItemRow(rows[0]) : null;
  }

  async deleteOwnedPantryItem({ userId, guestSessionId }, itemId) {
    assertOwner({ userId, guestSessionId });
    const rows = await this.#request("DELETE", `pantry_items?id=eq.${encodeFilterValue(itemId)}&${ownerFilters({ userId, guestSessionId }).join("&")}&select=id`, null, { Prefer: "return=representation" });
    return rows.length > 0;
  }

  async updatePantryItem(userId, itemId, patch) {
    const rows = await this.#request(
      "PATCH",
      `pantry_items?id=eq.${encodeFilterValue(itemId)}&user_id=eq.${encodeFilterValue(userId)}&select=${PANTRY_COLUMNS}`,
      toPantryItemPatch(patch),
      { Prefer: "return=representation" }
    );
    return rows[0] ? fromPantryItemRow(rows[0]) : null;
  }

  async deletePantryItem(userId, itemId) {
    const rows = await this.#request(
      "DELETE",
      `pantry_items?id=eq.${encodeFilterValue(itemId)}&user_id=eq.${encodeFilterValue(userId)}&select=id`,
      null,
      { Prefer: "return=representation" }
    );
    return Array.isArray(rows) && rows.length > 0;
  }

  async updateUserAccount(userId, patch) {
    const rows = await this.#request(
      "PATCH",
      `app_users?id=eq.${encodeFilterValue(userId)}&select=${USER_COLUMNS}`,
      toUserRow(patch),
      { Prefer: "return=representation" }
    );
    return rows[0] ? fromUserRow(rows[0]) : null;
  }

  async countUsers({ role = null, status = null } = {}) {
    const filters = [];
    if (role) {
      filters.push(`role=eq.${encodeFilterValue(role)}`);
    }
    if (status) {
      filters.push(`status=eq.${encodeFilterValue(status)}`);
    }
    return this.#count("app_users", filters);
  }

  /**
   * 자기 보호 및 최소 관리자 유지 규칙을 DB 트랜잭션 안에서 원자적으로 검증하고 역할·상태를 갱신한다.
   */
  async adminUpdateUserAccount({
    actorUserId,
    targetUserId,
    role = null,
    status = null,
    nowIso = new Date().toISOString()
  }) {
    const result = await this.#request("POST", "rpc/admin_update_user_account", {
      p_actor_user_id: actorUserId,
      p_target_user_id: targetUserId,
      p_role: role,
      p_status: status,
      p_now: nowIso
    });
    const payload = unwrapSingleRpcResult(result);
    return {
      outcome: payload?.outcome,
      user: payload?.user ? fromUserRow(payload.user) : null
    };
  }

  // 관리자 대시보드용 스냅샷을 조회한다. 사용자·IP 차단 목록은 Range 페이징으로 가져오고 하위 집계는 SQL RPC로 조회한다.
  async getAdminOverviewSnapshot({ userPage, userPageSize, ipBlockPage, ipBlockPageSize, nowIso }) {
    const userFrom = (userPage - 1) * userPageSize;
    const userTo = userFrom + userPageSize - 1;
    const ipBlockFrom = (ipBlockPage - 1) * ipBlockPageSize;
    const ipBlockTo = ipBlockFrom + ipBlockPageSize - 1;

    const [
      usersResult,
      activeUsers,
      suspendedUsers,
      adminUsers,
      activeSessions,
      ipBlocksResult
    ] = await Promise.all([
      this.#requestWithMeta(
        "GET",
        `app_users?select=${USER_COLUMNS}&order=created_at.desc`,
        null,
        {
          Prefer: "count=exact",
          Range: `${userFrom}-${userTo}`
        }
      ),
      this.#count("app_users", ["status=eq.active"]),
      this.#count("app_users", ["status=eq.suspended"]),
      this.#count("app_users", ["role=eq.admin"]),
      this.#count("app_user_sessions", [`expires_at=gt.${encodeFilterValue(nowIso)}`]),
      this.#requestWithMeta(
        "GET",
        `ip_blocks?select=${IP_BLOCK_COLUMNS}&order=created_at.desc`,
        null,
        {
          Prefer: "count=exact",
          Range: `${ipBlockFrom}-${ipBlockTo}`
        }
      )
    ]);

    const users = (usersResult.body || []).map(fromUserRow);
    const ipBlocks = (ipBlocksResult.body || []).map(fromIpBlockRow);
    const userIds = users.map((user) => user.id);
    const userIdFilter = encodeInFilter(userIds);
    const [sessions, metricsRows] = userIdFilter
      ? await Promise.all([
          this.#request(
            "GET",
            `app_user_sessions?select=${SESSION_COLUMNS}&user_id=in.(${userIdFilter})&order=last_seen_at.desc.nullslast,created_at.desc`
          ),
          this.#request("POST", "rpc/get_admin_user_metrics", { p_user_ids: userIds })
        ])
      : [[], []];

    const userMetrics = Object.fromEntries(
      userIds.map((userId) => [userId, { pantryCount: 0, recommendationCount: 0, savingsTotal: 0 }])
    );
    for (const row of asArray(metricsRows)) {
      if (!row?.user_id) {
        continue;
      }
      userMetrics[row.user_id] = {
        pantryCount: Number(row.pantry_count || 0),
        recommendationCount: Number(row.recommendation_count || 0),
        savingsTotal: Number(row.savings_total || 0)
      };
    }

    const sessionIpFilter = encodeInFilter(
      sessions.map((session) => session.ip_hash).filter(Boolean)
    );
    const sessionIpBlocks = sessionIpFilter
      ? await this.#request(
          "GET",
          `ip_blocks?select=${IP_BLOCK_COLUMNS}&ip_hash=in.(${sessionIpFilter})`
        )
      : [];
    const mergedIpBlocks = mergeRowsById([...ipBlocks.map(toIpBlockRow), ...sessionIpBlocks]).map(fromIpBlockRow);
    const ipBlockUserIds = uniqueValues([
      ...mergedIpBlocks.map((block) => block.userId).filter(Boolean),
      ...mergedIpBlocks.map((block) => block.createdByUserId).filter(Boolean)
    ]);
    const ipBlockUsers = await this.#listUsersByIds(ipBlockUserIds);

    return {
      data: {
        users,
        sessions: sessions.map(fromSessionRow),
        ipBlocks: mergedIpBlocks,
        ipBlockUsers,
        userMetrics
      },
      stats: {
        totalUsers: parseContentRangeTotal(usersResult.headers.get("content-range")),
        activeUsers,
        suspendedUsers,
        adminUsers,
        activeSessions,
        blockedIps: parseContentRangeTotal(ipBlocksResult.headers.get("content-range"))
      },
      pagination: {
        users: pageMeta(userPage, userPageSize, parseContentRangeTotal(usersResult.headers.get("content-range"))),
        ipBlocks: pageMeta(
          ipBlockPage,
          ipBlockPageSize,
          parseContentRangeTotal(ipBlocksResult.headers.get("content-range"))
        )
      }
    };
  }

  async getRecommendationHistory(userId, limit = 10) {
    const [selections, totalSavings] = await Promise.all([
      this.listMenuSelections({ userId, limit }),
      this.getRealizedSavingsTotal({ userId })
    ]);
    return { logs: selections, selections, totalSavings, legacySavingsExcluded: true };
  }

  async findGuestSessionByTokenHash(tokenHash, nowIso = new Date().toISOString()) {
    const rows = await this.#request("GET", `guest_sessions?select=${GUEST_SESSION_COLUMNS}&token_hash=eq.${encodeFilterValue(tokenHash)}&revoked_at=is.null&expires_at=gt.${encodeFilterValue(nowIso)}&limit=1`);
    return rows[0] ? fromGuestSessionRow(rows[0]) : null;
  }

  async createGuestSession(record) {
    const rows = await this.#request("POST", `guest_sessions?select=${GUEST_SESSION_COLUMNS}`, { id: record.id, token_hash: record.tokenHash, csrf_token: record.csrfToken, created_at: record.createdAt, last_seen_at: record.lastSeenAt, expires_at: record.expiresAt, revoked_at: record.revokedAt || null }, { Prefer: "return=representation" });
    return rows[0] ? fromGuestSessionRow(rows[0]) : null;
  }

  async cleanupExpiredSessions(limit = 500, nowIso = new Date().toISOString()) {
    const result = await this.#request("POST", "rpc/cleanup_expired_sessions", {
      p_limit: limit,
      p_now: nowIso
    });
    const payload = unwrapSingleRpcResult(result);
    let expiredPasswordResetTokens = 0;
    try {
      const deletedResets = await this.#request(
        "DELETE",
        `user_password_resets?or=(used_at.not.is.null,expires_at.lte.${encodeFilterValue(nowIso)})&select=id`,
        null,
        { Prefer: "return=representation" }
      );
      expiredPasswordResetTokens = asArray(deletedResets).length;
    } catch (error) {
      if (!isMissingTableError(error)) {
        throw error;
      }
    }
    return {
      expiredUserSessions: Number(payload?.expired_user_sessions || 0),
      expiredGuestSessions: Number(payload?.expired_guest_sessions || 0),
      expiredPasswordResetTokens
    };
  }

  async cleanupExpiredGuestSessions(limit = 500) {
    const result = await this.#request("POST", "rpc/cleanup_expired_guest_sessions", { p_limit: limit });
    return Number(Array.isArray(result) ? result[0] : result || 0);
  }

  async listMenuSelections({ userId, guestSessionId, limit = 10 }) {
    assertOwner({ userId, guestSessionId });
    const rows = await this.#request("GET", `menu_selections?select=${MENU_SELECTION_COLUMNS}&${ownerFilters({ userId, guestSessionId }).join("&")}&order=selected_at.desc&limit=${encodeFilterValue(limit)}`);
    return rows.map(fromMenuSelectionRow);
  }

  async resolveGuestSession({ tokenHash, csrfToken }) {
    if (!tokenHash || !csrfToken) throw new Error("tokenHash and csrfToken are required.");
    const rows = await this.#request("POST", "rpc/resolve_guest_session", {
      p_token_hash: tokenHash,
      p_csrf_token: csrfToken
    });
    return rows[0] ? { id: rows[0].guest_session_id, csrfToken: rows[0].csrf_token, expiresAt: rows[0].expires_at } : null;
  }

  // 추천 노출을 기록한다. 로그인 사용자는 user-${userId} 형식으로 직접 저장하고, 게스트는 RPC(guest:${guestSessionId})로 위임한다.
  async recordRecommendationExposure({ userId, guestSessionId, recommendationId, inputIngredients, preferences, snapshot, source, createdAt }) {
    assertOwner({ userId, guestSessionId });
    if (userId) {
      const rows = await this.#request("POST", `recommendation_logs?select=${RECOMMENDATION_LOG_COLUMNS}`, {
        id: recommendationId, user_id: userId, anonymous_id: `user-${userId}`,
        input_ingredients: inputIngredients || [], preferences: preferences || {},
        ai_response: { ...(snapshot || {}), source }, created_at: createdAt
      }, { Prefer: "return=representation" });
      return fromRecommendationLogRow(rows[0]);
    }
    const result = await this.#request("POST", "rpc/record_recommendation_exposure", {
      p_guest_session_id: guestSessionId,
      p_recommendation_id: recommendationId,
      p_input_ingredients: inputIngredients || [],
      p_preferences: preferences || {},
      p_ai_response: { ...(snapshot || {}), source }
    });
    return { id: Array.isArray(result) ? result[0] : result, recommendationId, guestSessionId, snapshot, source, createdAt };
  }

  // 노출 이력을 조회한다. 로그인 사용자는 user_id로, 게스트는 guest_session_id FK 및 레거시 anonymous_id(guest:${guestSessionId}) 형식으로 필터링한다.
  async getRecommendationExposure({ recommendationId, userId, guestSessionId }) {
    assertOwner({ userId, guestSessionId });
    if (!recommendationId) throw new Error("recommendationId is required.");
    const ownerFilter = userId
      ? `user_id=eq.${encodeFilterValue(userId)}`
      : `or=(guest_session_id.eq.${encodeFilterValue(guestSessionId)},anonymous_id.eq.${encodeFilterValue(`guest:${guestSessionId}`)})`;
    const rows = await this.#request("GET", `recommendation_logs?select=${RECOMMENDATION_EXPOSURE_COLUMNS}&id=eq.${encodeFilterValue(recommendationId)}&${ownerFilter}&limit=1`);
    return rows[0] ? fromRecommendationLogRow(rows[0]) : null;
  }

  async findMenuSelection({ userId, guestSessionId, idempotencyKey, recommendationId }) {
    assertOwner({ userId, guestSessionId });
    const identity = idempotencyKey ? `idempotency_key=eq.${encodeFilterValue(idempotencyKey)}` : `recommendation_id=eq.${encodeFilterValue(recommendationId)}`;
    const rows = await this.#request("GET", `menu_selections?select=${MENU_SELECTION_COLUMNS}&${ownerFilters({ userId, guestSessionId }).join("&")}&${identity}&limit=1`);
    return rows[0] ? fromMenuSelectionRow(rows[0]) : null;
  }

  // 메뉴 선택과 절약 금액 반영을 트랜잭션 PostgreSQL RPC(rpc/record_menu_selection)에 위임한다.
  async recordMenuSelection({ userId, guestSessionId, recommendationId, recipeId, idempotencyKey }) {
    assertOwner({ userId, guestSessionId });
    if (!recommendationId || !recipeId || !idempotencyKey) {
      throw new Error("recommendationId, recipeId, and idempotencyKey are required.");
    }
    const result = await this.#request("POST", "rpc/record_menu_selection", {
      p_owner_user_id: userId || null,
      p_guest_session_id: guestSessionId || null,
      p_recommendation_id: recommendationId,
      p_recipe_id: recipeId,
      p_idempotency_key: idempotencyKey
    });
    const payload = Array.isArray(result) ? result[0] : result;
    const row = payload?.selection || payload;
    return row ? { ...fromMenuSelectionRow(row), outcome: payload?.outcome || "created" } : null;
  }

  async getRealizedSavingsTotal({ userId, guestSessionId }) {
    assertOwner({ userId, guestSessionId });
    if (userId) {
      const result = await this.#request("POST", "rpc/get_realized_savings_total", { p_user_id: userId });
      return Number(Array.isArray(result) ? result[0] : result || 0);
    }
    const rows = await this.#request("GET", `menu_selections?select=estimated_savings&guest_session_id=eq.${encodeFilterValue(guestSessionId)}`);
    return rows.reduce((sum, row) => sum + Number(row.estimated_savings || 0), 0);
  }

  async listShortcuts({ userId, guestSessionId }) {
    assertOwner({ userId, guestSessionId });
    const rows = await this.#request("GET", `user_shortcuts?select=${SHORTCUT_COLUMNS}&${ownerFilters({ userId, guestSessionId }).join("&")}&order=created_at.asc`);
    return rows.map(fromShortcutRow);
  }

  async getShortcutsByOwner(owner) { return this.listShortcuts(owner); }

  async recordShortcut({ userId, guestSessionId, shortcutId, shortcutSnapshot, createdAt, updatedAt }) {
    assertOwner({ userId, guestSessionId });
    const rows = await this.#request("POST", "user_shortcuts", toShortcutRow({ userId, guestSessionId, shortcutId, shortcutSnapshot, createdAt, updatedAt }), { Prefer: "return=representation" });
    return rows[0] ? fromShortcutRow(rows[0]) : null;
  }

  async deleteShortcut({ userId, guestSessionId, shortcutId }) {
    assertOwner({ userId, guestSessionId });
    const rows = await this.#request("DELETE", `user_shortcuts?shortcut_id=eq.${encodeFilterValue(shortcutId)}&${ownerFilters({ userId, guestSessionId }).join("&")}&select=id`, null, { Prefer: "return=representation" });
    return rows.length > 0;
  }

  // 게스트 소유 데이터의 계정 병합을 트랜잭션 PostgreSQL RPC(rpc/merge_guest_into_account)로 실행한 뒤 트랜잭션 상태를 조회한다.
  async mergeGuestIntoAccount({ guestSessionId, userId, idempotencyKey }) {
    if (!guestSessionId || !userId || !idempotencyKey) throw new Error("guestSessionId, userId, and idempotencyKey are required.");
    const result = await this.#request("POST", "rpc/merge_guest_into_account", {
      p_guest_session_id: guestSessionId, p_user_id: userId, p_idempotency_key: idempotencyKey
    });
    const transactionId = Array.isArray(result) ? result[0] : result;
    return this.getMergeTransaction({ id: transactionId });
  }

  // 회원가입·병합 직후 게스트가 보고 있던 추천 노출 로그도 새 계정 소유로 이어받아 즉시 메뉴 선택이 가능하도록 한다.
  async transferGuestRecommendationExposures(guestSessionId, userId) {
    if (!guestSessionId || !userId) {
      return;
    }
    await this.#request(
      "PATCH",
      `recommendation_logs?guest_session_id=eq.${encodeFilterValue(guestSessionId)}&user_id=is.null`,
      { user_id: userId, anonymous_id: `user-${userId}`, guest_session_id: null },
      { Prefer: "return=minimal" }
    );
  }

  async getMergeTransaction({ id, guestSessionId, userId, idempotencyKey }) {
    const filters = [];
    if (id) filters.push(`id=eq.${encodeFilterValue(id)}`);
    if (guestSessionId) filters.push(`guest_session_id=eq.${encodeFilterValue(guestSessionId)}`);
    if (userId) filters.push(`user_id=eq.${encodeFilterValue(userId)}`);
    if (idempotencyKey) filters.push(`idempotency_key=eq.${encodeFilterValue(idempotencyKey)}`);
    if (!filters.length) throw new Error("A merge transaction identifier is required.");
    const rows = await this.#request("GET", `merge_transactions?select=${MERGE_TRANSACTION_COLUMNS},merge_transaction_steps(${MERGE_STEP_COLUMNS})&${filters.join("&")}&limit=1`);
    return rows[0] ? fromMergeTransactionRow(rows[0]) : null;
  }

  /**
   * 공공 레시피를 external_id 기준 배치 UPSERT(최대 200건/청크, return=minimal)로 동기화해 무료 플랜 전송량을 절약한다.
   */
  async upsertPublicRecipes(records = []) {
    const nowIso = new Date().toISOString();
    const rows = asArray(records)
      .map((record) => normalizePublicRecipeRecord(record, nowIso))
      .filter((record) => record.externalId && record.name)
      .map((record) => toPublicRecipeRow(record, nowIso));

    if (!rows.length) {
      return { upsertedCount: 0 };
    }

    for (let offset = 0; offset < rows.length; offset += PUBLIC_RECIPE_UPSERT_BATCH_SIZE) {
      const chunk = rows.slice(offset, offset + PUBLIC_RECIPE_UPSERT_BATCH_SIZE);
      await this.#request(
        "POST",
        "public_recipes?on_conflict=external_id",
        chunk,
        { Prefer: "resolution=merge-duplicates,return=minimal" }
      );
    }

    return { upsertedCount: rows.length };
  }

  /**
   * Supabase public_recipes 테이블에서 공공 레시피를 조회한다.
   * - category·maxCookTimeMinutes는 PostgREST 파라미터로 안전하게 인코딩해 전달한다.
   * - query 검색어는 PostgREST 인젝션 위험을 원천 차단하기 위해 조회 결과를 메모리에서 필터링한다.
   * - 마이그레이션 적용 전 테이블 미존재(404/PGRST205/42P01) 시 fallbackOnMissing=true이면 빈 배열을 반환한다.
   */
  async listPublicRecipes({
    category = "",
    query = "",
    maxCookTimeMinutes = null,
    limit = 100,
    fallbackOnMissing = true
  } = {}) {
    const safeLimit = clampInt(limit, 1, 500, 100);
    const trimmedCategory = String(category || "").trim();
    const trimmedQuery = String(query || "").trim();
    const parsedMaxCookTime =
      maxCookTimeMinutes !== null && maxCookTimeMinutes !== undefined && maxCookTimeMinutes !== ""
        ? Number.parseInt(maxCookTimeMinutes, 10)
        : null;

    const filters = [`select=${PUBLIC_RECIPE_COLUMNS}`];
    if (trimmedCategory) {
      filters.push(`category=eq.${encodeFilterValue(trimmedCategory)}`);
    }
    if (Number.isFinite(parsedMaxCookTime) && parsedMaxCookTime > 0) {
      filters.push(`cook_time_minutes=lte.${encodeFilterValue(parsedMaxCookTime)}`);
    }
    filters.push("order=cook_time_minutes.asc,external_id.asc");
    // 검색어가 있을 때는 PostgREST limit으로 후보가 잘리지 않도록 최대 500건을 받아 메모리 필터링 후 자른다.
    filters.push(`limit=${trimmedQuery ? 500 : safeLimit}`);

    let rows;
    try {
      rows = await this.#request("GET", `public_recipes?${filters.join("&")}`);
    } catch (error) {
      const isMissingTable =
        error?.upstreamStatus === 404 ||
        error?.upstreamCode === "PGRST205" ||
        error?.upstreamCode === "42P01";
      if (fallbackOnMissing && isMissingTable) {
        return [];
      }
      throw error;
    }

    const mapped = asArray(rows).map(fromPublicRecipeRow);
    return filterPublicRecipes(mapped, {
      category: trimmedCategory,
      query: trimmedQuery,
      maxCookTimeMinutes: parsedMaxCookTime,
      limit: safeLimit
    });
  }

  /**
   * 식재료 시세를 ingredient_key 기준 배치 UPSERT(최대 200건/청크, return=minimal)로 덮어쓴다.
   * - 날짜별 이력을 쌓지 않고 최신 시세만 덮어써 Supabase 무료 500MB 저장 한도를 보호한다.
   */
  async upsertIngredientPrices(records = []) {
    const nowIso = new Date().toISOString();
    const dedupedByKey = new Map();
    for (const rawRecord of asArray(records)) {
      const normalized = normalizeIngredientPriceRecord(rawRecord, nowIso);
      if (!normalized.ingredientKey || !normalized.ingredientName) {
        continue;
      }
      // 동일 요청 배치 내 중복 키가 있으면 마지막 값으로 정리해 PostgREST ON CONFLICT 오류를 예방한다.
      dedupedByKey.set(normalized.ingredientKey, toIngredientPriceRow(normalized, nowIso));
    }

    const rows = [...dedupedByKey.values()];
    if (!rows.length) {
      return { upsertedCount: 0 };
    }

    for (let offset = 0; offset < rows.length; offset += INGREDIENT_PRICE_UPSERT_BATCH_SIZE) {
      const chunk = rows.slice(offset, offset + INGREDIENT_PRICE_UPSERT_BATCH_SIZE);
      await this.#request(
        "POST",
        "ingredient_prices?on_conflict=ingredient_key",
        chunk,
        { Prefer: "resolution=merge-duplicates,return=minimal" }
      );
    }

    return { upsertedCount: rows.length };
  }

  /**
   * Supabase ingredient_prices 테이블에서 식재료 시세 목록을 조회한다.
   * - category·bargainsOnly는 PostgREST 파라미터로 안전하게 인코딩하고, query 검색어는 메모리에서 필터링한다.
   * - 마이그레이션 적용 전 테이블 미존재(404/PGRST205/42P01) 시 fallbackOnMissing=true이면 빈 배열을 반환한다.
   */
  async listIngredientPrices({
    category = "",
    query = "",
    bargainsOnly = false,
    limit = 200,
    fallbackOnMissing = false
  } = {}) {
    const safeLimit = clampInt(limit, 1, 500, 200);
    const trimmedCategory = String(category || "").trim();
    const trimmedQuery = String(query || "").trim();
    const onlyBargains = Boolean(bargainsOnly);

    const filters = [`select=${INGREDIENT_PRICE_COLUMNS}`];
    if (trimmedCategory) {
      filters.push(`category=eq.${encodeFilterValue(trimmedCategory)}`);
    }
    if (onlyBargains) {
      filters.push("change_rate_pct=lt.0");
    }
    filters.push("order=change_rate_pct.asc,ingredient_key.asc");
    // 검색어가 있을 때는 PostgREST limit으로 후보가 잘리지 않도록 최대 500건을 받아 메모리 필터링 후 자른다.
    filters.push(`limit=${trimmedQuery ? 500 : safeLimit}`);

    let rows;
    try {
      rows = await this.#request("GET", `ingredient_prices?${filters.join("&")}`);
    } catch (error) {
      const isMissingTable =
        error?.upstreamStatus === 404 ||
        error?.upstreamCode === "PGRST205" ||
        error?.upstreamCode === "42P01";
      if (fallbackOnMissing && isMissingTable) {
        return [];
      }
      throw error;
    }

    const mapped = asArray(rows).map(fromIngredientPriceRow);
    return filterIngredientPrices(mapped, {
      category: trimmedCategory,
      query: trimmedQuery,
      bargainsOnly: onlyBargains,
      limit: safeLimit
    });
  }

  /**
   * 식재료 영양·소비기한 카탈로그를 ingredient_key 기준 배치 UPSERT(최대 200건/청크, return=minimal)로 적재한다.
   * - 자취 핵심 식재료만 중복 없이 덮어써 Supabase 무료 500MB 저장 한도를 보호한다.
   */
  async upsertIngredientNutrition(records = []) {
    const nowIso = new Date().toISOString();
    const dedupedByKey = new Map();
    for (const rawRecord of asArray(records)) {
      const normalized = normalizeIngredientNutritionRecord(rawRecord, nowIso);
      if (!normalized.ingredientKey || !normalized.ingredientName) {
        continue;
      }
      // 동일 요청 배치 내 중복 키가 있으면 마지막 값으로 정리해 PostgREST ON CONFLICT 오류를 예방한다.
      dedupedByKey.set(normalized.ingredientKey, toIngredientNutritionRow(normalized, nowIso));
    }

    const rows = [...dedupedByKey.values()];
    if (!rows.length) {
      return { upsertedCount: 0 };
    }

    for (let offset = 0; offset < rows.length; offset += INGREDIENT_NUTRITION_UPSERT_BATCH_SIZE) {
      const chunk = rows.slice(offset, offset + INGREDIENT_NUTRITION_UPSERT_BATCH_SIZE);
      await this.#request(
        "POST",
        "ingredient_nutrition?on_conflict=ingredient_key",
        chunk,
        { Prefer: "resolution=merge-duplicates,return=minimal" }
      );
    }

    return { upsertedCount: rows.length };
  }

  /**
   * Supabase ingredient_nutrition 테이블에서 식재료 영양·소비기한 목록을 조회한다.
   * - category·storageMethod는 PostgREST 파라미터로 안전하게 인코딩하고, query 검색어는 메모리에서 필터링한다.
   * - 마이그레이션 적용 전 테이블 미존재(404/PGRST205/42P01) 시 fallbackOnMissing=true이면 빈 배열을 반환한다.
   */
  async listIngredientNutrition({
    category = "",
    query = "",
    storageMethod = "",
    limit = 200,
    fallbackOnMissing = false
  } = {}) {
    const safeLimit = clampInt(limit, 1, 500, 200);
    const trimmedCategory = String(category || "").trim();
    const trimmedQuery = String(query || "").trim();
    const trimmedStorageMethod = String(storageMethod || "").trim();

    const filters = [`select=${INGREDIENT_NUTRITION_COLUMNS}`];
    if (trimmedCategory) {
      filters.push(`category=eq.${encodeFilterValue(trimmedCategory)}`);
    }
    if (trimmedStorageMethod) {
      filters.push(`storage_method=eq.${encodeFilterValue(trimmedStorageMethod)}`);
    }
    filters.push("order=recommended_shelf_life_days.asc,ingredient_key.asc");
    // 검색어가 있을 때는 PostgREST limit으로 후보가 잘리지 않도록 최대 500건을 받아 메모리 필터링 후 자른다.
    filters.push(`limit=${trimmedQuery ? 500 : safeLimit}`);

    let rows;
    try {
      rows = await this.#request("GET", `ingredient_nutrition?${filters.join("&")}`);
    } catch (error) {
      const isMissingTable =
        error?.upstreamStatus === 404 ||
        error?.upstreamCode === "PGRST205" ||
        error?.upstreamCode === "42P01";
      if (fallbackOnMissing && isMissingTable) {
        return [];
      }
      throw error;
    }

    const mapped = asArray(rows).map(fromIngredientNutritionRow);
    return filterIngredientNutrition(mapped, {
      category: trimmedCategory,
      query: trimmedQuery,
      storageMethod: trimmedStorageMethod,
      limit: safeLimit
    });
  }

  /**
   * Supabase 무료 500MB 용량 보호: menu_selections에 선택되지 않은 오래된 추천 노출 로그를 배치 삭제 RPC로 정리한다.
   * - 마이그레이션 적용 전 RPC 미존재(404/PGRST202)인 경우에는 에러 대신 0을 반환해 기존 배포 안전성을 유지한다.
   */
  async cleanupOldUnselectedExposures(
    retentionDays = 30,
    limit = 500,
    nowIso = new Date().toISOString()
  ) {
    const parsedDays = Number(retentionDays);
    const safeDays = Math.max(7, Math.min(Number.isFinite(parsedDays) ? Math.trunc(parsedDays) : 30, 365));
    const parsedLimit = Number(limit);
    const safeLimit = Math.max(1, Math.min(Number.isFinite(parsedLimit) ? Math.trunc(parsedLimit) : 500, 5000));

    try {
      const result = await this.#request("POST", "rpc/cleanup_old_unselected_exposures", {
        p_retention_days: safeDays,
        p_limit: safeLimit,
        p_now: nowIso
      });
      return Number(Array.isArray(result) ? result[0] : result || 0);
    } catch (error) {
      if (error?.upstreamStatus === 404 || error?.upstreamCode === "PGRST202") {
        return 0;
      }
      throw error;
    }
  }

  async #count(table, filters = []) {
    const query = filters.length ? `&${filters.join("&")}` : "";
    const result = await this.#requestWithMeta("GET", `${table}?select=id${query}&limit=1`, null, {
      Prefer: "count=exact"
    });
    return parseContentRangeTotal(result.headers.get("content-range"));
  }

  async #listUsersByIds(ids) {
    const filter = encodeInFilter(ids);
    if (!filter) {
      return [];
    }

    const rows = await this.#request("GET", `app_users?select=${USER_COLUMNS}&id=in.(${filter})`);
    return rows.map(fromUserRow);
  }

  async #request(method, path, body = null, extraHeaders = {}) {
    return (await this.#requestWithMeta(method, path, body, extraHeaders)).body;
  }

  // PostgREST 공통 요청기: 10초 타임아웃을 적용하고 업스트림 오류는 SQL·비밀정보·쿼리 파라미터 노출 없이 안전한 구조화 메타데이터만 남긴다.
  async #requestWithMeta(method, path, body = null, extraHeaders = {}) {
    if (!this.url || !this.serviceRoleKey) {
      throw new Error("Supabase URL and service role key are required.");
    }

    const target = String(path || "").split("?")[0];
    const headers = {
      apikey: this.serviceRoleKey,
      Authorization: `Bearer ${this.serviceRoleKey}`,
      Accept: "application/json",
      ...profileHeaders(this.schema),
      ...extraHeaders
    };

    if (body !== null) {
      headers["Content-Type"] = "application/json";
    }

    let response;
    let text;
    try {
      response = await fetch(`${this.url}/rest/v1/${path}`, {
        method,
        headers,
        body: body === null ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000)
      });
      text = await response.text();
    } catch (err) {
      const error = new Error("Database request failed.");
      error.code = "DATABASE_UNAVAILABLE";
      error.retryable = true;
      error.target = target;
      error.failureKind = err?.name === "TimeoutError" ? "timeout" : "network";
      throw error;
    }

    if (!response.ok) {
      const error = new Error(`Database request failed with status ${response.status}.`);
      error.code = "DATABASE_UNAVAILABLE";
      error.retryable = response.status === 429 || response.status >= 500;
      error.upstreamStatus = response.status;
      error.target = target;
      error.failureKind = "http_status";
      // [주의] 업스트림 SQL 원문·메시지·세부사항은 절대 노출하지 않고 표준 SQLSTATE(5자) 또는 PGRSTxxx 코드만 선별해 보존한다.
      let safeCode;
      try {
        const parsed = text ? JSON.parse(text) : null;
        const candidate = typeof parsed?.code === "string" ? parsed.code.trim() : "";
        if (/^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(candidate)) {
          safeCode = candidate;
        }
      } catch {}
      error.upstreamCode = safeCode || undefined;
      if (response.status === 409 && safeCode === "23505") {
        error.databaseCode = "23505";
      }
      throw error;
    }

    if (!text) {
      return { body: null, headers: response.headers };
    }

    return { body: JSON.parse(text), headers: response.headers };
  }
}

function fromUserRow(row) {
  const permissions = asObject(row.permissions);
  const consent = asObject(permissions.consent);
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    passwordHash: row.password_hash ?? null,
    role: row.role,
    status: row.status,
    permissions,
    privacyConsentAt: row.privacy_consent_at || consent.privacyConsentAt || null,
    privacyConsentVersion: row.privacy_consent_version || consent.version || null,
    ageConfirmedAt: row.age_confirmed_at || consent.ageConfirmedAt || null,
    signupProvider: row.signup_provider || consent.signupProvider || "email",
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function toUserRow(record) {
  return omitUndefined({
    id: record.id,
    email: record.email,
    display_name: record.displayName,
    password_hash: record.passwordHash ?? null,
    role: record.role || "user",
    status: record.status || "active",
    permissions: asObject(record.permissions),
    created_at: record.createdAt,
    updated_at: record.updatedAt
  });
}

function fromOAuthIdentityRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    provider: row.provider,
    providerUserId: row.provider_user_id,
    providerEmail: row.provider_email || null,
    providerDisplayName: row.provider_display_name || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function toOAuthIdentityRow(record) {
  return omitUndefined({
    id: record.id,
    user_id: record.userId,
    provider: String(record.provider || "").trim().toLowerCase(),
    provider_user_id: String(record.providerUserId || "").trim(),
    provider_email: record.providerEmail || null,
    provider_display_name: record.providerDisplayName || null,
    created_at: record.createdAt,
    updated_at: record.updatedAt
  });
}

function fromSessionRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    tokenHash: row.token_hash,
    csrfToken: row.csrf_token,
    userAgent: row.user_agent || "",
    ipHash: row.ip_hash || "",
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at
  };
}

function toSessionRow(record) {
  return omitUndefined({
    id: record.id,
    user_id: record.userId,
    token_hash: record.tokenHash,
    csrf_token: record.csrfToken,
    user_agent: record.userAgent || null,
    ip_hash: record.ipHash || null,
    created_at: record.createdAt,
    last_seen_at: record.lastSeenAt,
    expires_at: record.expiresAt
  });
}

function fromIpBlockRow(row) {
  return {
    id: row.id,
    ipHash: row.ip_hash,
    reason: row.reason || "",
    userId: row.user_id || null,
    createdByUserId: row.created_by_user_id || null,
    createdAt: row.created_at
  };
}

function toIpBlockRow(record) {
  return omitUndefined({
    id: record.id,
    ip_hash: record.ipHash,
    reason: record.reason || null,
    user_id: record.userId || null,
    created_by_user_id: record.createdByUserId || null,
    created_at: record.createdAt
  });
}

function fromPantryItemRow(row) {
  return {
    id: row.id,
    userId: row.user_id || null,
    guestSessionId: row.guest_session_id || null,
    stableId: row.stable_id || row.id,
    anonymousId: row.anonymous_id || null,
    name: row.name,
    quantity: row.quantity || "",
    expiresAt: row.expires_at || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function toPantryItemPatch(patch) {
  return omitUndefined({
    name: patch.name,
    quantity: patch.quantity,
    expires_at: patch.expiresAt,
    updated_at: patch.updatedAt
  });
}

function toPantryItemRow(record) {
  return omitUndefined({
    id: record.id,
    user_id: record.userId || null,
    guest_session_id: record.guestSessionId || null,
    stable_id: record.stableId || record.id,
    anonymous_id: record.anonymousId || null,
    name: record.name,
    quantity: record.quantity || null,
    expires_at: record.expiresAt || null,
    created_at: record.createdAt,
    updated_at: record.updatedAt
  });
}

function fromRecommendationLogRow(row) {
  const aiResponse = asObject(row.ai_response);
  const source = typeof aiResponse.source === "string" ? aiResponse.source : "unknown";
  const recommendation = { ...aiResponse };
  delete recommendation.source;

  return {
    id: row.id,
    userId: row.user_id || null,
    guestSessionId: row.guest_session_id || null,
    anonymousId: row.anonymous_id,
    inputIngredients: asArray(row.input_ingredients),
    preferences: asObject(row.preferences),
    recommendation,
    source,
    createdAt: row.created_at
  };
}

function fromGuestSessionRow(row) {
  return { id: row.id, tokenHash: row.token_hash, csrfToken: row.csrf_token, createdAt: row.created_at, lastSeenAt: row.last_seen_at, expiresAt: row.expires_at, revokedAt: row.revoked_at || null };
}

function ownerFilters({ userId, guestSessionId }) {
  return userId ? [`user_id=eq.${encodeFilterValue(userId)}`] : [`guest_session_id=eq.${encodeFilterValue(guestSessionId)}`];
}

function fromMenuSelectionRow(row) {
  const snapshot = asObject(row.recipe_snapshot);
  return {
    id: row.id,
    userId: row.user_id || null,
    guestSessionId: row.guest_session_id || null,
    recommendationId: row.recommendation_id,
    recipeId: row.recipe_id,
    idempotencyKey: row.idempotency_key,
    recipeSnapshot: snapshot,
    snapshot,
    realizedSavings: Number(row.estimated_savings || 0),
    createdAt: row.selected_at
  };
}

function fromShortcutRow(row) {
  return { id: row.id, userId: row.user_id || null, guestSessionId: row.guest_session_id || null, shortcutId: row.shortcut_id, shortcutSnapshot: asObject(row.shortcut_snapshot), createdAt: row.created_at, updatedAt: row.updated_at };
}

function toShortcutRow(value) {
  return omitUndefined({ id: value.id, user_id: value.userId || null, guest_session_id: value.guestSessionId || null, shortcut_id: value.shortcutId, shortcut_snapshot: value.shortcutSnapshot || {}, created_at: value.createdAt, updated_at: value.updatedAt });
}

// 공공 레시피 camelCase <-> snake_case 행 매퍼
function fromPublicRecipeRow(row) {
  return normalizePublicRecipeRecord({
    externalId: row.external_id,
    sourceApi: row.source_api || "mfds_cookrcp01",
    name: row.name,
    category: row.category || "",
    cookingMethod: row.cooking_method || "",
    cookTimeMinutes: row.cook_time_minutes,
    difficulty: row.difficulty || "easy",
    servings: row.servings,
    reason: row.reason || "",
    requiredIngredients: asArray(row.required_ingredients),
    optionalIngredients: asArray(row.optional_ingredients),
    equipment: asArray(row.equipment),
    steps: asArray(row.steps),
    doneness: row.doneness || "",
    nutrition: asObject(row.nutrition),
    thumbnailUrl: row.thumbnail_url || null,
    sourceRefs: asArray(row.source_refs),
    reviewedAt: row.reviewed_at || "",
    adaptationNote: row.adaptation_note || "",
    syncedAt: row.synced_at || ""
  });
}

function toPublicRecipeRow(record, syncedAtDefault = new Date().toISOString()) {
  const normalized = normalizePublicRecipeRecord(record, syncedAtDefault);
  return {
    external_id: normalized.externalId,
    source_api: normalized.sourceApi,
    name: normalized.name,
    category: normalized.category,
    cooking_method: normalized.cookingMethod,
    cook_time_minutes: normalized.cookTimeMinutes,
    difficulty: normalized.difficulty,
    servings: normalized.servings,
    reason: normalized.reason,
    required_ingredients: normalized.requiredIngredients,
    optional_ingredients: normalized.optionalIngredients,
    equipment: normalized.equipment,
    steps: normalized.steps,
    doneness: normalized.doneness,
    nutrition: normalized.nutrition,
    thumbnail_url: normalized.thumbnailUrl || null,
    source_refs: normalized.sourceRefs,
    reviewed_at: normalized.reviewedAt,
    adaptation_note: normalized.adaptationNote,
    synced_at: normalized.syncedAt || syncedAtDefault
  };
}

// 식재료 시세 camelCase <-> snake_case 행 매퍼 (numeric 컬럼인 change_rate_pct는 Number로 변환)
function fromIngredientPriceRow(row) {
  return normalizeIngredientPriceRecord({
    ingredientKey: row.ingredient_key,
    ingredientName: row.ingredient_name,
    aliases: asArray(row.aliases),
    category: row.category || "",
    unitLabel: row.unit_label || "",
    retailPriceKrw: row.retail_price_krw,
    prevWeekPriceKrw: row.prev_week_price_krw ?? null,
    changeRatePct: Number(row.change_rate_pct ?? 0),
    servingCostKrw: row.serving_cost_krw,
    shoppingItemId: row.shopping_item_id || null,
    sourceApi: row.source_api || "kamis_daily_price",
    priceDate: row.price_date || "",
    syncedAt: row.synced_at || ""
  });
}

function toIngredientPriceRow(record, syncedAtDefault = new Date().toISOString()) {
  const normalized = normalizeIngredientPriceRecord(record, syncedAtDefault);
  return {
    ingredient_key: normalized.ingredientKey,
    ingredient_name: normalized.ingredientName,
    aliases: normalized.aliases,
    category: normalized.category,
    unit_label: normalized.unitLabel,
    retail_price_krw: normalized.retailPriceKrw,
    prev_week_price_krw: normalized.prevWeekPriceKrw,
    change_rate_pct: Number(normalized.changeRatePct ?? 0),
    serving_cost_krw: normalized.servingCostKrw,
    shopping_item_id: normalized.shoppingItemId || null,
    source_api: normalized.sourceApi,
    price_date: normalized.priceDate || syncedAtDefault.slice(0, 10),
    synced_at: normalized.syncedAt || syncedAtDefault
  };
}

// 식재료 영양성분·소비기한 camelCase <-> snake_case 행 매퍼 (PostgREST numeric 문자열 컬럼은 Number로 변환)
function fromIngredientNutritionRow(row) {
  return normalizeIngredientNutritionRecord({
    ingredientKey: row.ingredient_key,
    foodCode: row.food_code || "",
    ingredientName: row.ingredient_name,
    aliases: asArray(row.aliases),
    category: row.category || "",
    servingSizeG: Number(row.serving_size_g ?? 100),
    caloriesKcal: Number(row.calories_kcal ?? 0),
    carbsG: Number(row.carbs_g ?? 0),
    proteinG: Number(row.protein_g ?? 0),
    fatG: Number(row.fat_g ?? 0),
    sodiumMg: Number(row.sodium_mg ?? 0),
    storageMethod: row.storage_method || "refrigerated",
    recommendedShelfLifeDays: Number(row.recommended_shelf_life_days ?? 7),
    storageTip: row.storage_tip || "",
    sourceApi: row.source_api || "mfds_food_nutr",
    syncedAt: row.synced_at || ""
  });
}

function toIngredientNutritionRow(record, syncedAtDefault = new Date().toISOString()) {
  const normalized = normalizeIngredientNutritionRecord(record, syncedAtDefault);
  return {
    ingredient_key: normalized.ingredientKey,
    food_code: normalized.foodCode,
    ingredient_name: normalized.ingredientName,
    aliases: normalized.aliases,
    category: normalized.category,
    serving_size_g: normalized.servingSizeG,
    calories_kcal: Number(normalized.caloriesKcal ?? 0),
    carbs_g: Number(normalized.carbsG ?? 0),
    protein_g: Number(normalized.proteinG ?? 0),
    fat_g: Number(normalized.fatG ?? 0),
    sodium_mg: Number(normalized.sodiumMg ?? 0),
    storage_method: normalized.storageMethod,
    recommended_shelf_life_days: normalized.recommendedShelfLifeDays,
    storage_tip: normalized.storageTip,
    source_api: normalized.sourceApi,
    synced_at: normalized.syncedAt || syncedAtDefault
  };
}

function fromMergeTransactionRow(row) {
  return {
    id: row.id,
    guestSessionId: row.guest_session_id,
    userId: row.user_id,
    idempotencyKey: row.idempotency_key,
    status: row.status,
    completed: ["completed", "succeeded"].includes(row.status),
    error: row.error || null,
    createdAt: row.created_at,
    completedAt: row.completed_at || null,
    steps: asArray(row.merge_transaction_steps).map((step) => ({
      id: step.id,
      category: step.category,
      entity: MERGE_CATEGORY_TO_ENTITY[step.category] || step.category,
      status: step.status,
      completed: ["completed", "succeeded"].includes(step.status),
      attempts: Number(step.attempts || 0),
      addedCount: Number(step.added_count || 0),
      accountKeptCount: Number(step.account_kept_count || 0),
      skippedCount: Number(step.skipped_count || 0),
      failedCount: Number(step.failed_count || 0),
      errorCode: step.error_code || null
    }))
  };
}

function unwrapSingleRpcResult(result) {
  return Array.isArray(result) ? result[0] || null : result || null;
}

function profileHeaders(schema) {
  if (!schema || schema === "public") {
    return {};
  }

  return {
    "Accept-Profile": schema,
    "Content-Profile": schema
  };
}

function omitUndefined(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
}

function encodeFilterValue(value) {
  return encodeURIComponent(String(value));
}

function encodeInFilter(values) {
  return uniqueValues(values).map((value) => encodeFilterValue(value)).join(",");
}

function mergeRowsById(rows) {
  const byId = new Map();
  for (const row of rows) {
    if (row?.id) {
      byId.set(row.id, row);
    }
  }
  return [...byId.values()];
}

function parseContentRangeTotal(value) {
  const match = String(value || "").match(/\/(\d+)$/);
  return match ? Number(match[1]) : 0;
}

function pageMeta(page, pageSize, total) {
  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize))
  };
}

function isMissingTableError(error) {
  return (
    error?.upstreamStatus === 404 ||
    error?.upstreamCode === "PGRST205" ||
    error?.upstreamCode === "42P01"
  );
}

function fromBreachIncidentRow(row) {
  return {
    id: row.id,
    title: row.title || "",
    detectedAt: row.detected_at || "",
    deadlineAt: row.deadline_at || "",
    occurredAt: row.occurred_at || "",
    leakedItems: row.leaked_items || "",
    summary: row.summary || "",
    mitigationSteps: row.mitigation_steps || "",
    responseMeasures: row.response_measures || "",
    contactInfo: row.contact_info || "",
    affectedUserCount: Number(row.affected_user_count || 0),
    involvesSensitiveOrExternalAttack: Boolean(row.involves_sensitive_or_external_attack),
    publishNotice: Boolean(row.publish_notice),
    status: row.status || "investigating",
    notifiedUsersAt: row.notified_users_at || null,
    reportedToAuthorityAt: row.reported_to_authority_at || null,
    createdByUserId: row.created_by_user_id || null,
    createdAt: row.created_at || "",
    updatedAt: row.updated_at || ""
  };
}

function toBreachIncidentRow(record) {
  return omitUndefined({
    id: record.id,
    title: record.title,
    detected_at: record.detectedAt,
    deadline_at: record.deadlineAt,
    occurred_at: record.occurredAt,
    leaked_items: record.leakedItems,
    summary: record.summary,
    mitigation_steps: record.mitigationSteps,
    response_measures: record.responseMeasures,
    contact_info: record.contactInfo,
    affected_user_count: Number(record.affectedUserCount || 0),
    involves_sensitive_or_external_attack: Boolean(record.involvesSensitiveOrExternalAttack),
    publish_notice: Boolean(record.publishNotice),
    status: record.status || "investigating",
    notified_users_at: record.notifiedUsersAt ?? null,
    reported_to_authority_at: record.reportedToAuthorityAt ?? null,
    created_by_user_id: record.createdByUserId ?? null,
    created_at: record.createdAt,
    updated_at: record.updatedAt
  });
}

function toBreachIncidentPatch(patch) {
  const row = {};
  if (Object.hasOwn(patch, "title")) row.title = patch.title;
  if (Object.hasOwn(patch, "detectedAt")) row.detected_at = patch.detectedAt;
  if (Object.hasOwn(patch, "deadlineAt")) row.deadline_at = patch.deadlineAt;
  if (Object.hasOwn(patch, "occurredAt")) row.occurred_at = patch.occurredAt;
  if (Object.hasOwn(patch, "leakedItems")) row.leaked_items = patch.leakedItems;
  if (Object.hasOwn(patch, "summary")) row.summary = patch.summary;
  if (Object.hasOwn(patch, "mitigationSteps")) row.mitigation_steps = patch.mitigationSteps;
  if (Object.hasOwn(patch, "responseMeasures")) row.response_measures = patch.responseMeasures;
  if (Object.hasOwn(patch, "contactInfo")) row.contact_info = patch.contactInfo;
  if (Object.hasOwn(patch, "affectedUserCount")) row.affected_user_count = Number(patch.affectedUserCount || 0);
  if (Object.hasOwn(patch, "involvesSensitiveOrExternalAttack")) {
    row.involves_sensitive_or_external_attack = Boolean(patch.involvesSensitiveOrExternalAttack);
  }
  if (Object.hasOwn(patch, "publishNotice")) row.publish_notice = Boolean(patch.publishNotice);
  if (Object.hasOwn(patch, "status")) row.status = patch.status;
  if (Object.hasOwn(patch, "notifiedUsersAt")) row.notified_users_at = patch.notifiedUsersAt;
  if (Object.hasOwn(patch, "reportedToAuthorityAt")) row.reported_to_authority_at = patch.reportedToAuthorityAt;
  if (Object.hasOwn(patch, "updatedAt")) row.updated_at = patch.updatedAt;
  return row;
}

function fromPasswordResetRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    tokenHash: row.token_hash,
    expiresAt: row.expires_at,
    usedAt: row.used_at || null,
    requestedIpHash: row.requested_ip_hash || null,
    createdAt: row.created_at
  };
}

function toPasswordResetRow(record) {
  return omitUndefined({
    id: record.id,
    user_id: record.userId,
    token_hash: record.tokenHash,
    expires_at: record.expiresAt,
    used_at: record.usedAt ?? null,
    requested_ip_hash: record.requestedIpHash ?? null,
    created_at: record.createdAt
  });
}
