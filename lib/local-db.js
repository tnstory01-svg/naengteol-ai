// 로컬 JSON 파일 기반 영속화 어댑터
//
// 동작 불변식:
//   - 모든 변경 작업은 writeQueue로 직렬화해 동시 수정으로 인한 레이스 컨디션을 방지한다.
//   - 디스크 기록(#write)은 임시 파일 작성 후 rename으로 원자적 교체를 수행한다.

import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { asArray, asObject, assertOwner, clampInt, cloneJson } from "./shared.js";
import { filterPublicRecipes, normalizePublicRecipeRecord } from "./public-data/recipe-store.js";
import { filterIngredientPrices, normalizeIngredientPriceRecord } from "./public-data/price-store.js";
import { filterIngredientNutrition, normalizeIngredientNutritionRecord } from "./public-data/nutrition-store.js";

const EMPTY_DATA = {
  schemaVersion: 2,
  users: [], sessions: [], ipBlocks: [], pantryItems: [], recommendationLogs: [], savingsLogs: [],
  guestSessions: [], userShortcuts: [], menuSelections: [], mergeTransactions: [], mergeTransactionSteps: [],
  publicRecipes: [],
  ingredientPrices: [],
  ingredientNutrition: [],
  breachIncidents: [],
  oauthIdentities: [],
  passwordResetTokens: []
};

const ENTITY_TO_CATEGORY = {
  pantryItems: "pantry_items",
  userShortcuts: "shortcuts",
  menuSelections: "menu_selections"
};

export class LocalDatabase {
  constructor(filePath) {
    this.filePath = filePath; this.data = null; this.initialized = false; this.initPromise = null;
    this.writeQueue = Promise.resolve(); this.provider = "local";
  }
  async init() {
    if (this.initialized) return;
    if (!this.initPromise) this.initPromise = this.#load().catch((error) => { this.initPromise = null; throw error; });
    await this.initPromise;
  }

  async checkHealth() {
    return { ok: true, schemaVersion: "local-v2" };
  }

  // 직렬화 큐 대기 후 조회하며, 반환값은 cloneJson으로 복사해 외부 변이를 차단한다.
  async get(selector) { await this.writeQueue; await this.init(); return cloneJson(await selector(this.data)); }
  // 변경 작업을 writeQueue에 순차 연결한다. 오류 발생 시에도 체인이 끊기지 않도록 catch로 큐를 유지한다.
  async mutate(mutator) {
    const run = this.writeQueue.then(async () => { await this.init(); const result = await mutator(this.data); await this.#write(); return cloneJson(result); });
    this.writeQueue = run.catch(() => {}); return run;
  }

  /**
   * 단일 읽기 스냅샷에서 IP 차단, 활성 사용자 세션·계정, 게스트 세션을 함께 해석한다.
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
    const nowMs = new Date(nowIso).getTime();
    return this.get((data) => ({
      ipBlock: ipHash ? data.ipBlocks.find((block) => block.ipHash === ipHash) || null : null,
      auth: resolveSessionAuthFromData(data, sessionTokenHash, nowMs),
      guest: guestTokenHash ? findActiveGuestSession(data, guestTokenHash, nowMs) : null
    }));
  }

  async findUserByEmail(email) {
    const normalized = normalizeEmailKey(email);
    return this.get((data) => data.users.find((item) => normalizeEmailKey(item.email) === normalized) || null);
  }

  async findUserById(userId) {
    return this.get((data) => data.users.find((item) => item.id === userId) || null);
  }

  async insertUser(record) {
    const normalized = normalizeEmailKey(record.email);
    return this.mutate((data) => {
      if (data.users.some((item) => normalizeEmailKey(item.email) === normalized)) {
        const error = new Error("Duplicate user email.");
        error.databaseCode = "23505";
        throw error;
      }
      const user = cloneJson(record);
      data.users.push(user);
      return user;
    });
  }

  async ensureAdminUser(record) {
    const normalized = normalizeEmailKey(record.email);
    return this.mutate((data) => {
      const existing = data.users.find((item) => normalizeEmailKey(item.email) === normalized);
      if (existing) {
        existing.displayName = record.displayName;
        existing.passwordHash = record.passwordHash;
        existing.role = "admin";
        existing.status = "active";
        existing.permissions = asObject(record.permissions);
        existing.updatedAt = record.updatedAt || new Date().toISOString();
        return existing;
      }
      const created = {
        ...cloneJson(record),
        role: "admin",
        status: "active",
        permissions: asObject(record.permissions)
      };
      data.users.push(created);
      return created;
    });
  }

  async findActiveSessionAuth(tokenHash, nowIso = new Date().toISOString()) {
    const nowMs = new Date(nowIso).getTime();
    return this.get((data) => resolveSessionAuthFromData(data, tokenHash, nowMs));
  }

  async createSession(record) {
    return this.mutate((data) => {
      const created = cloneJson(record);
      data.sessions.push(created);
      return created;
    });
  }

  async deleteSessionByTokenHash(tokenHash) {
    return this.mutate((data) => {
      data.sessions = data.sessions.filter((session) => session.tokenHash !== tokenHash);
    });
  }

  async deleteSessionsByUserId(userId) {
    return this.mutate((data) => {
      data.sessions = data.sessions.filter((session) => session.userId !== userId);
    });
  }

  async deleteOtherSessionsByUserId(userId, keepTokenHash) {
    return this.mutate((data) => {
      const before = data.sessions.length;
      data.sessions = data.sessions.filter(
        (session) => session.userId !== userId || (keepTokenHash && session.tokenHash === keepTokenHash)
      );
      return { revokedCount: before - data.sessions.length };
    });
  }

  async revokeOtherSessions(keepSessionTokenHash = null) {
    return this.mutate((data) => {
      const before = data.sessions.length;
      data.sessions = keepSessionTokenHash
        ? data.sessions.filter((session) => session.tokenHash === keepSessionTokenHash)
        : [];
      return { revokedCount: before - data.sessions.length };
    });
  }

  async deleteUserAccount(userId) {
    return this.mutate((data) => {
      const target = data.users.find((item) => item.id === userId);
      if (!target) {
        return { outcome: "not_found" };
      }
      const isTargetActiveAdmin =
        normalizeRole(target.role) === "admin" && normalizeStatus(target.status) === "active";
      if (isTargetActiveAdmin) {
        const activeAdmins = data.users.filter(
          (item) => normalizeRole(item.role) === "admin" && normalizeStatus(item.status) === "active"
        ).length;
        if (activeAdmins <= 1) {
          return { outcome: "last_active_admin" };
        }
      }

      const removedTxIds = new Set(
        data.mergeTransactions.filter((tx) => tx.userId === userId).map((tx) => tx.id)
      );
      data.sessions = data.sessions.filter((row) => row.userId !== userId);
      data.pantryItems = data.pantryItems.filter((row) => row.userId !== userId && row.ownerId !== userId);
      data.userShortcuts = data.userShortcuts.filter((row) => row.userId !== userId && row.ownerId !== userId);
      data.menuSelections = data.menuSelections.filter((row) => row.userId !== userId && row.ownerId !== userId);
      data.recommendationLogs = data.recommendationLogs.filter((row) => row.userId !== userId && row.ownerId !== userId);
      data.savingsLogs = data.savingsLogs.filter((row) => row.userId !== userId);
      data.mergeTransactions = data.mergeTransactions.filter((tx) => tx.userId !== userId);
      data.mergeTransactionSteps = data.mergeTransactionSteps.filter((step) => !removedTxIds.has(step.transactionId));
      data.ipBlocks = data.ipBlocks.map((block) => ({
        ...block,
        userId: block.userId === userId ? null : block.userId,
        createdByUserId: block.createdByUserId === userId ? null : block.createdByUserId
      }));
      data.oauthIdentities = asArray(data.oauthIdentities).filter((row) => row.userId !== userId);
      data.passwordResetTokens = asArray(data.passwordResetTokens).filter((row) => row.userId !== userId);
      data.users = data.users.filter((item) => item.id !== userId);
      return { outcome: "deleted" };
    });
  }

  async updateUserPassword(userId, passwordHash, updatedAt = new Date().toISOString()) {
    return this.mutate((data) => {
      const user = data.users.find((item) => item.id === userId);
      if (!user) return null;
      user.passwordHash = passwordHash;
      user.updatedAt = updatedAt;
      return user;
    });
  }

  async findOAuthIdentity(provider, providerUserId) {
    const p = String(provider || "").trim().toLowerCase();
    const uid = String(providerUserId || "").trim();
    if (!p || !uid) return null;
    return this.get(
      (data) => asArray(data.oauthIdentities).find((row) => row.provider === p && row.providerUserId === uid) || null
    );
  }

  async listOAuthIdentitiesByUserId(userId) {
    if (!userId) return [];
    return this.get((data) =>
      asArray(data.oauthIdentities)
        .filter((row) => row.userId === userId)
        .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")))
    );
  }

  async insertOAuthIdentity(record) {
    const provider = String(record?.provider || "").trim().toLowerCase();
    const providerUserId = String(record?.providerUserId || "").trim();
    const userId = record?.userId;
    if (!provider || !providerUserId || !userId) {
      throw new Error("provider, providerUserId, and userId are required.");
    }
    return this.mutate((data) => {
      if (!Array.isArray(data.oauthIdentities)) {
        data.oauthIdentities = [];
      }
      const conflict = data.oauthIdentities.find(
        (row) =>
          (row.provider === provider && row.providerUserId === providerUserId) ||
          (row.userId === userId && row.provider === provider)
      );
      if (conflict) {
        const error = new Error("Duplicate OAuth identity.");
        error.databaseCode = "23505";
        throw error;
      }
      const now = new Date().toISOString();
      const row = cloneJson({
        id: record.id || randomUUID(),
        userId,
        provider,
        providerUserId,
        providerEmail: record.providerEmail || null,
        providerDisplayName: record.providerDisplayName || null,
        createdAt: record.createdAt || now,
        updatedAt: record.updatedAt || now
      });
      data.oauthIdentities.push(row);
      return row;
    });
  }

  async deleteOAuthIdentity(userId, provider) {
    const p = String(provider || "").trim().toLowerCase();
    if (!userId || !p) return false;
    return this.mutate((data) => {
      const current = asArray(data.oauthIdentities);
      const next = current.filter((row) => !(row.userId === userId && row.provider === p));
      data.oauthIdentities = next;
      return next.length !== current.length;
    });
  }

  async createPasswordResetToken(record) {
    const now = record?.createdAt || new Date().toISOString();
    return this.mutate((data) => {
      if (!Array.isArray(data.passwordResetTokens)) {
        data.passwordResetTokens = [];
      }
      // 같은 사용자의 기존 미사용 재설정 토큰은 즉시 무효화한다.
      for (const existing of data.passwordResetTokens) {
        if (existing.userId === record.userId && !existing.usedAt) {
          existing.usedAt = now;
        }
      }
      const created = cloneJson({
        id: record.id || randomUUID(),
        userId: record.userId,
        tokenHash: record.tokenHash,
        expiresAt: record.expiresAt,
        usedAt: null,
        requestedIpHash: record.requestedIpHash || null,
        createdAt: now
      });
      data.passwordResetTokens.push(created);
      return created;
    });
  }

  async findActivePasswordResetTokenByHash(tokenHash, nowIso = new Date().toISOString()) {
    if (!tokenHash) return null;
    const nowMs = new Date(nowIso).getTime();
    return this.get((data) =>
      asArray(data.passwordResetTokens).find(
        (row) =>
          row.tokenHash === tokenHash &&
          !row.usedAt &&
          row.expiresAt &&
          new Date(row.expiresAt).getTime() > nowMs
      ) || null
    );
  }

  async markPasswordResetTokenUsed(id, usedAt = new Date().toISOString()) {
    if (!id) return null;
    return this.mutate((data) => {
      const row = asArray(data.passwordResetTokens).find((item) => item.id === id);
      if (!row || row.usedAt) {
        return null;
      }
      row.usedAt = usedAt;
      return row;
    });
  }

  async deletePasswordResetTokensByUserId(userId) {
    if (!userId) return;
    return this.mutate((data) => {
      data.passwordResetTokens = asArray(data.passwordResetTokens).filter((row) => row.userId !== userId);
    });
  }

  async listBreachIncidents() {
    return this.get((data) =>
      [...asArray(data.breachIncidents)].sort((a, b) =>
        String(b.detectedAt || b.createdAt || "").localeCompare(String(a.detectedAt || a.createdAt || ""))
      )
    );
  }

  async listPublishedBreachIncidents() {
    return this.get((data) =>
      asArray(data.breachIncidents)
        .filter((item) => Boolean(item?.publishNotice) && item?.status !== "resolved")
        .sort((a, b) => String(b.detectedAt || b.createdAt || "").localeCompare(String(a.detectedAt || a.createdAt || "")))
    );
  }

  async findBreachIncidentById(incidentId) {
    return this.get((data) => asArray(data.breachIncidents).find((item) => item.id === incidentId) || null);
  }

  async createBreachIncident(record) {
    return this.mutate((data) => {
      if (!Array.isArray(data.breachIncidents)) data.breachIncidents = [];
      const created = cloneJson(record);
      data.breachIncidents.push(created);
      return created;
    });
  }

  async updateBreachIncident(incidentId, patch) {
    return this.mutate((data) => {
      if (!Array.isArray(data.breachIncidents)) data.breachIncidents = [];
      const record = data.breachIncidents.find((item) => item.id === incidentId);
      if (!record) return null;
      Object.assign(record, cloneJson(patch));
      return record;
    });
  }

  async listSessionsByUserId(userId) {
    return this.get((data) =>
      data.sessions
        .filter((session) => session.userId === userId)
        .sort((a, b) => String(b.lastSeenAt || b.createdAt || "").localeCompare(String(a.lastSeenAt || a.createdAt || "")))
    );
  }

  async findIpBlockByHash(ipHash) {
    return this.get((data) => data.ipBlocks.find((block) => block.ipHash === ipHash) || null);
  }

  async findIpBlocksByHashes(ipHashes) {
    const wanted = new Set(asArray(ipHashes).filter(Boolean));
    if (!wanted.size) return [];
    return this.get((data) => data.ipBlocks.filter((block) => wanted.has(block.ipHash)));
  }

  async insertIpBlocks(records) {
    if (!records.length) return [];
    return this.mutate((data) => {
      const existing = new Set(data.ipBlocks.map((block) => block.ipHash));
      const created = [];
      for (const record of records) {
        if (existing.has(record.ipHash)) continue;
        existing.add(record.ipHash);
        const copy = cloneJson(record);
        data.ipBlocks.push(copy);
        created.push(copy);
      }
      return created;
    });
  }

  async deleteIpBlockById(blockId) {
    return this.mutate((data) => {
      const index = data.ipBlocks.findIndex((item) => item.id === blockId);
      if (index === -1) return null;
      const [removed] = data.ipBlocks.splice(index, 1);
      return removed;
    });
  }

  /**
   * 관리자 역할·상태 변경을 writeQueue 안에서 원자적으로 검증·적용하고 정지 시 세션을 즉시 회수한다.
   */
  async adminUpdateUserAccount({
    actorUserId,
    targetUserId,
    role = null,
    status = null,
    nowIso = new Date().toISOString()
  }) {
    return this.mutate((data) => {
      const record = data.users.find((item) => item.id === targetUserId);
      if (!record) return { outcome: "not_found", user: null };

      const currentRole = normalizeRole(record.role);
      const currentStatus = normalizeStatus(record.status);
      const nextRole = role ? normalizeRole(role) : currentRole;
      const nextStatus = status ? normalizeStatus(status) : currentStatus;

      if (record.id === actorUserId && (nextRole !== currentRole || nextStatus !== currentStatus)) {
        return { outcome: "self_forbidden", user: null };
      }

      const adminCount = data.users.filter((item) => normalizeRole(item.role) === "admin").length;
      if (currentRole === "admin" && nextRole !== "admin" && adminCount <= 1) {
        return { outcome: "last_admin", user: null };
      }

      const activeAdminCount = data.users.filter(
        (item) => normalizeRole(item.role) === "admin" && normalizeStatus(item.status) === "active"
      ).length;
      if (
        currentRole === "admin" &&
        currentStatus === "active" &&
        (nextRole !== "admin" || nextStatus !== "active") &&
        activeAdminCount <= 1
      ) {
        return { outcome: "last_active_admin", user: null };
      }

      record.role = nextRole;
      record.status = nextStatus;
      record.permissions = asObject(record.permissions);
      record.updatedAt = nowIso;

      if (nextStatus !== "active") {
        data.sessions = data.sessions.filter((session) => session.userId !== record.id);
      }

      return { outcome: "updated", user: record };
    });
  }

  async getAdminOverviewSnapshot({
    userPage = 1,
    userPageSize = 25,
    ipBlockPage = 1,
    ipBlockPageSize = 50,
    nowIso = new Date().toISOString()
  } = {}) {
    const nowMs = new Date(nowIso).getTime();
    return this.get((data) => {
      const sortedUsers = [...data.users].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      const sortedIpBlocks = [...data.ipBlocks].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      const userStart = (userPage - 1) * userPageSize;
      const ipBlockStart = (ipBlockPage - 1) * ipBlockPageSize;
      const pagedUsers = sortedUsers.slice(userStart, userStart + userPageSize);
      const pagedIpBlocks = sortedIpBlocks.slice(ipBlockStart, ipBlockStart + ipBlockPageSize);
      const pagedUserIds = new Set(pagedUsers.map((user) => user.id));
      const sessions = data.sessions
        .filter((session) => pagedUserIds.has(session.userId))
        .sort((a, b) => String(b.lastSeenAt || b.createdAt || "").localeCompare(String(a.lastSeenAt || a.createdAt || "")));

      const userMetrics = Object.fromEntries(
        pagedUsers.map((user) => [user.id, { pantryCount: 0, recommendationCount: 0, savingsTotal: 0 }])
      );
      for (const item of data.pantryItems) {
        const uid = item.userId || (!item.guestSessionId ? item.ownerId : null);
        if (uid && userMetrics[uid]) userMetrics[uid].pantryCount += 1;
      }
      for (const log of data.recommendationLogs) {
        const uid = log.userId || (!log.guestSessionId ? log.ownerId : null);
        if (uid && userMetrics[uid]) userMetrics[uid].recommendationCount += 1;
      }
      for (const selection of data.menuSelections) {
        const uid = selection.userId || (!selection.guestSessionId ? selection.ownerId : null);
        if (uid && userMetrics[uid]) {
          userMetrics[uid].savingsTotal += Number(selection.realizedSavings ?? selection.estimatedSavings ?? 0);
        }
      }

      const sessionIpHashes = new Set(sessions.map((session) => session.ipHash).filter(Boolean));
      const sessionIpBlocks = sortedIpBlocks.filter((block) => sessionIpHashes.has(block.ipHash));
      const mergedIpBlocks = mergeRowsById([...pagedIpBlocks, ...sessionIpBlocks]);
      const ipBlockUserIds = new Set(
        mergedIpBlocks.flatMap((block) => [block.userId, block.createdByUserId]).filter(Boolean)
      );
      const ipBlockUsers = data.users.filter((user) => ipBlockUserIds.has(user.id));

      return {
        data: {
          users: pagedUsers,
          sessions,
          ipBlocks: mergedIpBlocks,
          ipBlockUsers,
          userMetrics
        },
        stats: {
          totalUsers: sortedUsers.length,
          activeUsers: sortedUsers.filter((user) => normalizeStatus(user.status) === "active").length,
          suspendedUsers: sortedUsers.filter((user) => normalizeStatus(user.status) === "suspended").length,
          adminUsers: sortedUsers.filter((user) => normalizeRole(user.role) === "admin").length,
          activeSessions: data.sessions.filter((session) => new Date(session.expiresAt).getTime() > nowMs).length,
          blockedIps: sortedIpBlocks.length
        },
        pagination: {
          users: pageMeta(userPage, userPageSize, sortedUsers.length),
          ipBlocks: pageMeta(ipBlockPage, ipBlockPageSize, sortedIpBlocks.length)
        }
      };
    });
  }

  async listPantryItems(owner) {
    assertOwner(owner);
    return this.get((data) => data.pantryItems.filter((row) => matchesOwner(row, owner)).sort(comparePantryItems));
  }

  async insertPantryItem(record) {
    assertOwner(record);
    return this.mutate((data) => {
      data.pantryItems.push(record);
      return record;
    });
  }

  async updateOwnedPantryItem(owner, itemId, patch) {
    assertOwner(owner);
    return this.mutate((data) => {
      const item = data.pantryItems.find((row) => row.id === itemId && matchesOwner(row, owner));
      if (!item) return null;
      Object.assign(item, patch);
      return item;
    });
  }

  async deleteOwnedPantryItem(owner, itemId) {
    assertOwner(owner);
    return this.mutate((data) => {
      const before = data.pantryItems.length;
      data.pantryItems = data.pantryItems.filter((row) => !(row.id === itemId && matchesOwner(row, owner)));
      return before !== data.pantryItems.length;
    });
  }

  async listShortcuts(owner) {
    assertOwner(owner);
    return this.get((data) => data.userShortcuts.filter((row) => matchesOwner(row, owner)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))));
  }

  async recordShortcut({ userId, guestSessionId, shortcutId, shortcutSnapshot, createdAt, updatedAt }) {
    assertOwner({ userId, guestSessionId });
    return this.mutate((data) => {
      const row = { id: randomUUID(), ownerId: userId || guestSessionId, userId, guestSessionId, shortcutId, shortcutSnapshot, createdAt, updatedAt };
      data.userShortcuts.push(row);
      return row;
    });
  }

  async deleteShortcut({ userId, guestSessionId, shortcutId }) {
    assertOwner({ userId, guestSessionId });
    return this.mutate((data) => {
      const before = data.userShortcuts.length;
      data.userShortcuts = data.userShortcuts.filter((row) => !(
        row.shortcutId === shortcutId && matchesOwner(row, { userId, guestSessionId })
      ));
      return before !== data.userShortcuts.length;
    });
  }

  async findGuestSessionByTokenHash(tokenHash, nowIso = new Date().toISOString()) {
    const nowMs = new Date(nowIso).getTime();
    return this.get((data) => findActiveGuestSession(data, tokenHash, nowMs));
  }

  // 만료된 사용자 세션과 만료·폐기된 게스트 세션을 함께 정리한다.
  async cleanupExpiredSessions(limit = 500, nowIso = new Date().toISOString()) {
    const maxCount = Math.max(1, Math.min(Number(limit) || 500, 5000));
    const nowMs = new Date(nowIso).getTime();
    return this.mutate((data) => {
      const expiredSessionIds = new Set(
        data.sessions
          .filter((row) => row.expiresAt && new Date(row.expiresAt).getTime() <= nowMs)
          .slice(0, maxCount)
          .map((row) => row.id)
      );
      if (expiredSessionIds.size) {
        data.sessions = data.sessions.filter((row) => !expiredSessionIds.has(row.id));
      }
      const expiredResetIds = new Set(
        asArray(data.passwordResetTokens)
          .filter((row) => row.usedAt || (row.expiresAt && new Date(row.expiresAt).getTime() <= nowMs))
          .slice(0, maxCount)
          .map((row) => row.id)
      );
      if (expiredResetIds.size) {
        data.passwordResetTokens = asArray(data.passwordResetTokens).filter((row) => !expiredResetIds.has(row.id));
      }
      const expiredGuestSessions = pruneExpiredGuestRecords(data, maxCount, nowMs);
      return {
        expiredUserSessions: expiredSessionIds.size,
        expiredGuestSessions,
        expiredPasswordResetTokens: expiredResetIds.size
      };
    });
  }

  // 만료·폐기된 게스트 세션을 삭제하고 게스트가 소유한 하위 컬렉션 레코드도 연쇄 정리한다.
  async cleanupExpiredGuestSessions(nowOrLimit = new Date().toISOString()) {
    const isLimit = typeof nowOrLimit === "number";
    const limit = isLimit ? Math.max(1, Math.min(nowOrLimit || 500, 5000)) : 5000;
    const nowMs = new Date(isLimit ? new Date().toISOString() : nowOrLimit).getTime();
    return this.mutate((data) => pruneExpiredGuestRecords(data, limit, nowMs));
  }

  async createGuestSession(record) {
    return this.mutate((data) => {
      const existing = data.guestSessions.find((row) => row.tokenHash === record.tokenHash);
      if (existing) return existing;
      data.guestSessions.push(cloneJson(record));
      return record;
    });
  }

  async listMenuSelections({ userId, guestSessionId, limit = 10 }) {
    assertOwner({ userId, guestSessionId });
    return this.get((data) =>
      data.menuSelections
        .filter((row) => matchesOwner(row, { userId, guestSessionId }))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, limit)
        .map(normalizeMenuSelectionRecord)
    );
  }

  async findMenuSelection({ userId, guestSessionId, idempotencyKey, recommendationId }) {
    assertOwner({ userId, guestSessionId });
    return this.get((data) => {
      const row = data.menuSelections.find(
        (item) =>
          matchesOwner(item, { userId, guestSessionId }) &&
          (idempotencyKey ? item.idempotencyKey === idempotencyKey : item.recommendationId === recommendationId)
      );
      return row ? normalizeMenuSelectionRecord(row) : null;
    });
  }

  async getRecommendationHistory(userId, limit = 10) {
    const [selections, totalSavings] = await Promise.all([
      this.listMenuSelections({ userId, limit }),
      this.getRealizedSavingsTotal({ userId })
    ]);
    return { logs: selections, selections, totalSavings, legacySavingsExcluded: true };
  }

  async getRecommendationExposure({ recommendationId, userId, guestSessionId }) {
    assertOwner({ userId, guestSessionId });
    if (!recommendationId) throw new Error("recommendationId is required.");
    return this.get(
      (data) =>
        data.recommendationLogs.find(
          (row) => row.recommendationId === recommendationId && matchesOwner(row, { userId, guestSessionId })
        ) || null
    );
  }

  async resolveGuestSession(input = {}) {
    const tokenHash = input.tokenHash || input.guestTokenHash;
    const csrfToken = input.csrfToken || input.guestCsrf;
    if (!tokenHash || !csrfToken) throw new Error("guest token hash and CSRF token are required");
    return this.mutate((data) => {
      const existing = data.guestSessions.find((row) => row.tokenHash === tokenHash);
      if (existing) return existing;
      const session = { id: input.id || randomUUID(), tokenHash, csrfToken, createdAt: input.createdAt || new Date().toISOString(), lastSeenAt: input.lastSeenAt || new Date().toISOString(), expiresAt: input.expiresAt || null };
      data.guestSessions.push(session); return session;
    });
  }

  // 추천 노출을 기록한다. 게스트 세션에서 선택되지 않은 노출 이력은 최근 200건만 유지한다.
  async recordRecommendationExposure(input = {}) {
    const ownerId = ownerOf(input); const recommendationId = input.recommendationId || input.id;
    if (!ownerId || !recommendationId) throw new Error("owner and recommendationId are required");
    return this.mutate((data) => {
      const key = input.idempotencyKey || input.requestId;
      const existing = key && data.recommendationLogs.find((row) => row.ownerId === ownerId && row.idempotencyKey === key && row.type === "exposure");
      if (existing) return existing;
      const row = { id: input.exposureId || randomUUID(), type: "exposure", ownerId, userId: input.userId || null, guestSessionId: input.guestSessionId || null, recommendationId, idempotencyKey: key || null, snapshot: cloneJson(input.snapshot || input.recommendation || null), createdAt: input.createdAt || new Date().toISOString() };
      data.recommendationLogs.push(row);
      if (input.guestSessionId) {
        const selected = new Set(data.menuSelections.filter((item) => ownerOf(item) === ownerId).map((item) => item.recommendationId));
        const removable = data.recommendationLogs.filter((item) => ownerOf(item) === ownerId && !selected.has(item.recommendationId)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(200);
        const removeIds = new Set(removable.map((item) => item.id));
        data.recommendationLogs = data.recommendationLogs.filter((item) => !removeIds.has(item.id));
      }
      return row;
    });
  }

  // 메뉴 선택을 멱등하게 기록한다. 동일 idempotencyKey 재요청은 재응답(replayed)하고, 같은 추천의 중복 선택은 DUPLICATE_SELECTION으로 거부한다.
  async recordMenuSelection(input = {}) {
    const ownerId = ownerOf(input); const recommendationId = input.recommendationId;
    if (!ownerId || !recommendationId) throw new Error("owner and recommendationId are required");
    return this.mutate((data) => {
      const key = input.idempotencyKey || input.requestId;
      const same = key && data.menuSelections.find((row) => row.ownerId === ownerId && row.idempotencyKey === key);
      if (same) return { ...normalizeMenuSelectionRecord(same), outcome: "replayed" };
      const duplicate = data.menuSelections.find((row) => row.ownerId === ownerId && row.recommendationId === recommendationId);
      if (duplicate) { const error = new Error("recommendation already selected"); error.code = "DUPLICATE_SELECTION"; throw error; }
      const snapshot = cloneJson(input.recipeSnapshot || input.snapshot || input.recommendation || null);
      const row = { id: input.selectionId || randomUUID(), ownerId, userId: input.userId || null, guestSessionId: input.guestSessionId || null, recommendationId, recipeId: input.recipeId || null, idempotencyKey: key || null, snapshot, recipeSnapshot: cloneJson(snapshot), realizedSavings: Number(input.realizedSavings ?? input.estimatedSavings ?? 0), createdAt: input.createdAt || new Date().toISOString() };
      data.menuSelections.push(row); return { ...normalizeMenuSelectionRecord(row), outcome: "created" };
    });
  }

  async getRealizedSavingsTotal(input = {}) {
    const ownerId = typeof input === "string" ? input : ownerOf(input);
    return this.get((data) => data.menuSelections.filter((row) => !ownerId || ownerOf(row) === ownerId).reduce((sum, row) => sum + Number(row.realizedSavings ?? row.estimatedSavings ?? 0), 0));
  }

  // 게스트 데이터를 계정으로 병합한다. 계정 우선 stableId 합집합과 단계별 재시도 상태 머신을 따르며, partial 실패 시 게스트 세션을 유지한다.
  async mergeGuestIntoAccount(input = {}) {
    const guestId = input.guestSessionId || input.guestId;
    const accountId = input.userId || input.accountId;
    const idempotencyKey = input.idempotencyKey;
    if (!guestId || !accountId || !idempotencyKey) throw new Error("guestSessionId, accountId, and idempotencyKey are required");
    return this.mutate((data) => {
      let tx = data.mergeTransactions.find((row) => row.guestSessionId === guestId && row.accountId === accountId && row.idempotencyKey === idempotencyKey);
      if (tx?.status === "completed") return mergeSummary(data, tx);
      const now = new Date().toISOString();
      if (!tx) {
        tx = { id: input.transactionId || randomUUID(), guestSessionId: guestId, accountId, idempotencyKey, status: "running", createdAt: now, updatedAt: now, completedAt: null };
        data.mergeTransactions.push(tx);
      }
      for (const entity of ["pantryItems", "userShortcuts", "menuSelections"]) {
        let step = data.mergeTransactionSteps.find((row) => row.transactionId === tx.id && row.entity === entity);
        if (step?.status === "completed") continue;
        if (!step) {
          step = { id: randomUUID(), transactionId: tx.id, entity, category: ENTITY_TO_CATEGORY[entity], status: "pending", attempts: 0, addedCount: 0, accountKeptCount: 0, skippedCount: 0, failedCount: 0, errorCode: null };
          data.mergeTransactionSteps.push(step);
        }
        Object.assign(step, { status: "running", attempts: step.attempts + 1, addedCount: 0, accountKeptCount: 0, skippedCount: 0, failedCount: 0, errorCode: null });
        try {
          if (input.failStep === entity) { const error = new Error(`injected ${entity} failure`); error.code = "RETRYABLE_STEP_FAILURE"; throw error; }
          const rows = data[entity].filter((row) => ownerOf(row) === guestId);
          for (const row of rows) {
            const stableId = stableItemId(row);
            if (!stableId) { step.skippedCount += 1; continue; }
            const conflict = data[entity].find((candidate) => ownerOf(candidate) === accountId && (entity === "menuSelections" ? candidate.recommendationId === row.recommendationId || candidate.idempotencyKey === row.idempotencyKey : stableItemId(candidate) === stableId));
            if (conflict) { data[entity] = data[entity].filter((candidate) => candidate !== row); step.accountKeptCount += 1; }
            else { row.ownerId = accountId; row.userId = accountId; row.guestSessionId = null; step.addedCount += 1; }
          }
          step.status = "completed";
          step.completedAt = new Date().toISOString();
        } catch (error) {
          step.status = "failed";
          step.failedCount = 1;
          step.errorCode = error.code || "MERGE_STEP_FAILED";
          step.error = String(error.message || error);
        }
      }
      const failed = data.mergeTransactionSteps.some((step) => step.transactionId === tx.id && step.status === "failed");
      tx.status = failed ? "partial" : "completed";
      tx.updatedAt = new Date().toISOString();
      tx.completedAt = failed ? null : tx.updatedAt;
      if (!failed) {
        for (const row of data.recommendationLogs) {
          if (ownerOf(row) === guestId) {
            row.ownerId = accountId;
            row.userId = accountId;
            row.guestSessionId = null;
          }
        }
        const guest = data.guestSessions.find((row) => row.id === guestId);
        if (guest) guest.revokedAt = tx.completedAt;
      }
      return mergeSummary(data, tx);
    });
  }

  async getMergeTransaction(query) {
    return this.get((data) => {
      const tx = typeof query === "string"
        ? data.mergeTransactions.find((row) => row.id === query)
        : data.mergeTransactions.find(
            (row) =>
              (!query?.id || row.id === query.id) &&
              (!query?.guestSessionId || row.guestSessionId === query.guestSessionId) &&
              (!query?.userId || row.accountId === query.userId || row.userId === query.userId) &&
              (!query?.idempotencyKey || row.idempotencyKey === query.idempotencyKey)
          );
      return tx ? mergeSummary(data, tx) : null;
    });
  }

  /**
   * 공공 레시피 목록을 externalId 기준으로 멱등 UPSERT한다(기존 항목은 덮어쓰고 syncedAt을 갱신).
   */
  async upsertPublicRecipes(records = []) {
    const incoming = asArray(records);
    if (!incoming.length) {
      return this.get((data) => ({
        upsertedCount: 0,
        totalCount: asArray(data.publicRecipes).length
      }));
    }

    return this.mutate((data) => {
      if (!Array.isArray(data.publicRecipes)) {
        data.publicRecipes = [];
      }
      const nowIso = new Date().toISOString();
      const indexById = new Map();
      data.publicRecipes.forEach((item, index) => {
        if (item?.externalId) {
          indexById.set(item.externalId, index);
        }
      });

      let upsertedCount = 0;
      for (const rawRecord of incoming) {
        const normalized = normalizePublicRecipeRecord(rawRecord, nowIso);
        if (!normalized.externalId || !normalized.name) {
          continue;
        }
        // 재동기화 시 syncedAt이 항상 최신 시점으로 갱신되도록 보장한다.
        normalized.syncedAt = rawRecord?.syncedAt || nowIso;
        const existingIndex = indexById.get(normalized.externalId);
        if (existingIndex !== undefined) {
          data.publicRecipes[existingIndex] = normalized;
        } else {
          indexById.set(normalized.externalId, data.publicRecipes.length);
          data.publicRecipes.push(normalized);
        }
        upsertedCount += 1;
      }

      return { upsertedCount, totalCount: data.publicRecipes.length };
    });
  }

  /**
   * 저장된 공공 레시피를 카테고리·검색어(메뉴명/필수재료명)·최대 조리 시간·limit 조건으로 조회한다.
   */
  async listPublicRecipes({ category = "", query = "", maxCookTimeMinutes = null, limit = 100 } = {}) {
    const safeLimit = clampInt(limit, 1, 500, 100);
    return this.get((data) =>
      filterPublicRecipes(data.publicRecipes, {
        category,
        query,
        maxCookTimeMinutes,
        limit: safeLimit
      })
    );
  }

  /**
   * 식재료 시세 목록을 ingredientKey 기준으로 덮어쓰기(UPSERT)한다.
   * - 시계열 행을 누적하지 않고 기존 키는 최신 시세로 교체해 로컬 DB 크기를 일정하게 유지한다.
   */
  async upsertIngredientPrices(records = []) {
    const incoming = asArray(records);
    if (!incoming.length) {
      return this.get((data) => ({
        upsertedCount: 0,
        totalCount: asArray(data.ingredientPrices).length
      }));
    }

    return this.mutate((data) => {
      if (!Array.isArray(data.ingredientPrices)) {
        data.ingredientPrices = [];
      }
      const nowIso = new Date().toISOString();
      const indexByKey = new Map();
      data.ingredientPrices.forEach((item, index) => {
        if (item?.ingredientKey) {
          indexByKey.set(item.ingredientKey, index);
        }
      });

      let upsertedCount = 0;
      for (const rawRecord of incoming) {
        const normalized = normalizeIngredientPriceRecord(rawRecord, nowIso);
        if (!normalized.ingredientKey || !normalized.ingredientName) {
          continue;
        }
        // 재동기화 시 syncedAt이 항상 최신 시점으로 갱신되도록 보장한다.
        normalized.syncedAt = rawRecord?.syncedAt || nowIso;
        const existingIndex = indexByKey.get(normalized.ingredientKey);
        if (existingIndex !== undefined) {
          data.ingredientPrices[existingIndex] = normalized;
        } else {
          indexByKey.set(normalized.ingredientKey, data.ingredientPrices.length);
          data.ingredientPrices.push(normalized);
        }
        upsertedCount += 1;
      }

      return { upsertedCount, totalCount: data.ingredientPrices.length };
    });
  }

  /**
   * 저장된 식재료 시세를 카테고리·검색어(품목명/별칭)·하락 품목 전용(bargainsOnly)·limit 조건으로 조회한다.
   */
  async listIngredientPrices({ category = "", query = "", bargainsOnly = false, limit = 200 } = {}) {
    const safeLimit = clampInt(limit, 1, 500, 200);
    return this.get((data) =>
      filterIngredientPrices(data.ingredientPrices, {
        category,
        query,
        bargainsOnly,
        limit: safeLimit
      })
    );
  }

  /**
   * 식재료 영양성분·소비기한 목록을 ingredientKey 기준으로 덮어쓰기(UPSERT)한다.
   * - 자취 핵심 식재료만 중복 없이 유지해 로컬 DB 용량 증가를 막는다.
   */
  async upsertIngredientNutrition(records = []) {
    const incoming = asArray(records);
    if (!incoming.length) {
      return this.get((data) => ({
        upsertedCount: 0,
        totalCount: asArray(data.ingredientNutrition).length
      }));
    }

    return this.mutate((data) => {
      if (!Array.isArray(data.ingredientNutrition)) {
        data.ingredientNutrition = [];
      }
      const nowIso = new Date().toISOString();
      const indexByKey = new Map();
      data.ingredientNutrition.forEach((item, index) => {
        if (item?.ingredientKey) {
          indexByKey.set(item.ingredientKey, index);
        }
      });

      let upsertedCount = 0;
      for (const rawRecord of incoming) {
        const normalized = normalizeIngredientNutritionRecord(rawRecord, nowIso);
        if (!normalized.ingredientKey || !normalized.ingredientName) {
          continue;
        }
        // 재동기화 시 syncedAt이 항상 최신 시점으로 갱신되도록 보장한다.
        normalized.syncedAt = rawRecord?.syncedAt || nowIso;
        const existingIndex = indexByKey.get(normalized.ingredientKey);
        if (existingIndex !== undefined) {
          data.ingredientNutrition[existingIndex] = normalized;
        } else {
          indexByKey.set(normalized.ingredientKey, data.ingredientNutrition.length);
          data.ingredientNutrition.push(normalized);
        }
        upsertedCount += 1;
      }

      return { upsertedCount, totalCount: data.ingredientNutrition.length };
    });
  }

  /**
   * 저장된 식재료 영양성분·소비기한 카탈로그를 카테고리·검색어·보관방법·limit 조건으로 조회한다.
   */
  async listIngredientNutrition({ category = "", query = "", storageMethod = "", limit = 200 } = {}) {
    const safeLimit = clampInt(limit, 1, 500, 200);
    return this.get((data) =>
      filterIngredientNutrition(data.ingredientNutrition, {
        category,
        query,
        storageMethod,
        limit: safeLimit
      })
    );
  }

  /**
   * 용량 보호: menu_selections에 선택되지 않고 보존 기간(7~365일)이 지난 오래된 추천 노출 로그만 배치 정리한다.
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
    const parsedNowMs = new Date(nowIso).getTime();
    const baseMs = Number.isFinite(parsedNowMs) ? parsedNowMs : Date.now();
    const cutoffMs = baseMs - safeDays * 24 * 60 * 60 * 1000;

    return this.mutate((data) => {
      const selectedIds = new Set(
        asArray(data.menuSelections)
          .map((item) => item?.recommendationId)
          .filter(Boolean)
      );

      // 가장 오래된 미선택 추천 로그부터 최대 safeLimit건까지 선별해 삭제한다.
      const candidates = asArray(data.recommendationLogs)
        .filter((row) => {
          if (!row) return false;
          if (selectedIds.has(row.recommendationId) || selectedIds.has(row.id)) {
            return false;
          }
          const createdMs = new Date(row.createdAt).getTime();
          return Number.isFinite(createdMs) && createdMs <= cutoffMs;
        })
        .sort((left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime())
        .slice(0, safeLimit);

      if (!candidates.length) {
        return 0;
      }
      const removeSet = new Set(candidates);
      data.recommendationLogs = data.recommendationLogs.filter((row) => !removeSet.has(row));
      return candidates.length;
    });
  }

  async #load() {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    if (!existsSync(this.filePath)) { this.data = freshData(); await this.#write(); this.initialized = true; return; }
    this.data = normalizeData(JSON.parse(await readFile(this.filePath, "utf8")));
    if (!Array.isArray(this.data.publicRecipes)) this.data.publicRecipes = [];
    if (!Array.isArray(this.data.ingredientPrices)) this.data.ingredientPrices = [];
    if (!Array.isArray(this.data.ingredientNutrition)) this.data.ingredientNutrition = [];
    if (!Array.isArray(this.data.breachIncidents)) this.data.breachIncidents = [];
    if (!Array.isArray(this.data.oauthIdentities)) this.data.oauthIdentities = [];
    if (!Array.isArray(this.data.passwordResetTokens)) this.data.passwordResetTokens = [];
    this.initialized = true;
  }
  // 임시 파일에 먼저 기록한 뒤 rename으로 원자적 교체를 수행해 쓰기 도중 파일 손상을 방지한다.
  async #write() { await mkdir(path.dirname(this.filePath), { recursive: true }); const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`; await writeFile(tempPath, `${JSON.stringify(this.data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 }); await rename(tempPath, this.filePath); }
}

function freshData() { return cloneJson(EMPTY_DATA); }
// v1 -> v2 무손실 스키마 마이그레이션: 누락된 컬렉션(publicRecipes, ingredientPrices, ingredientNutrition, breachIncidents 포함)을 보완하고 기존 savingsLogs에 legacy_exposure 출처를 부여한다.
function normalizeData(value) {
  const data = asObject(value);
  const result = { schemaVersion: 2, users: asArray(data.users), sessions: asArray(data.sessions), ipBlocks: asArray(data.ipBlocks), pantryItems: asArray(data.pantryItems), recommendationLogs: asArray(data.recommendationLogs), savingsLogs: asArray(data.savingsLogs), guestSessions: asArray(data.guestSessions), userShortcuts: asArray(data.userShortcuts), menuSelections: asArray(data.menuSelections), mergeTransactions: asArray(data.mergeTransactions), mergeTransactionSteps: asArray(data.mergeTransactionSteps), publicRecipes: asArray(data.publicRecipes), ingredientPrices: asArray(data.ingredientPrices), ingredientNutrition: asArray(data.ingredientNutrition), breachIncidents: asArray(data.breachIncidents), oauthIdentities: asArray(data.oauthIdentities), passwordResetTokens: asArray(data.passwordResetTokens) };
  result.savingsLogs = result.savingsLogs.map((row) => ({ ...row, source: row.source || "legacy_exposure", estimatedSavings: Number(row.estimatedSavings ?? row.amount ?? row.savings ?? 0) }));
  return result;
}
function mergeSummary(data, tx) {
  return {
    ...tx,
    completed: tx.status === "completed",
    steps: data.mergeTransactionSteps
      .filter((step) => step.transactionId === tx.id)
      .map((step) => ({
        ...step,
        category: step.category || ENTITY_TO_CATEGORY[step.entity] || step.entity,
        completed: step.status === "completed"
      }))
  };
}
function ownerOf(input) { return input.ownerId || input.userId || input.accountId || input.guestSessionId || input.guestId || null; }
function stableItemId(input) { return input.stableId || input.itemId || input.shortcutId || input.selectionId || input.id; }

function normalizeEmailKey(value) {
  return String(value || "").trim().toLowerCase();
}

function normalizeRole(value) {
  const role = String(value || "user").trim().toLowerCase();
  return role === "admin" ? "admin" : "user";
}

function normalizeStatus(value) {
  const status = String(value || "active").trim().toLowerCase();
  return status === "suspended" ? "suspended" : "active";
}

function resolveSessionAuthFromData(data, tokenHash, nowMs) {
  if (!tokenHash) return null;
  const session = data.sessions.find((item) => item.tokenHash === tokenHash && new Date(item.expiresAt).getTime() > nowMs);
  if (!session) return null;
  const user = data.users.find((item) => item.id === session.userId);
  if (!user || normalizeStatus(user.status) !== "active") return null;
  return { session, user };
}

function findActiveGuestSession(data, tokenHash, nowMs) {
  return (
    data.guestSessions.find(
      (row) =>
        row.tokenHash === tokenHash &&
        !row.revokedAt &&
        (!row.expiresAt || new Date(row.expiresAt).getTime() > nowMs)
    ) || null
  );
}

function pruneExpiredGuestRecords(data, limit, nowMs) {
  const mergedGuestIds = new Set(data.mergeTransactions.map((tx) => tx.guestSessionId).filter(Boolean));
  const expired = new Set(
    data.guestSessions
      .filter((row) => !mergedGuestIds.has(row.id) && (row.revokedAt || (row.expiresAt && new Date(row.expiresAt).getTime() <= nowMs)))
      .slice(0, limit)
      .map((row) => row.id)
  );
  if (!expired.size) return 0;
  data.guestSessions = data.guestSessions.filter((row) => !expired.has(row.id));
  for (const key of ["pantryItems", "userShortcuts", "menuSelections", "recommendationLogs"]) {
    data[key] = data[key].filter((row) => !expired.has(row.guestSessionId) && !expired.has(row.ownerId));
  }
  return expired.size;
}

function normalizeMenuSelectionRecord(row) {
  const snapshot = row.recipeSnapshot ?? row.snapshot ?? null;
  return { ...row, snapshot, recipeSnapshot: snapshot };
}

function mergeRowsById(rows) {
  const byId = new Map();
  for (const row of rows) {
    if (row?.id) byId.set(row.id, row);
  }
  return [...byId.values()];
}

function pageMeta(page, pageSize, total) {
  return { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

function matchesOwner(row, { userId, guestSessionId }) {
  return userId
    ? row.userId === userId || (!row.userId && !row.guestSessionId && row.ownerId === userId)
    : row.guestSessionId === guestSessionId || (!row.userId && !row.guestSessionId && row.ownerId === guestSessionId);
}

// 유통기한 오름차순(null·미입력은 뒤로) 후, 동일 조건에서는 최신 createdAt 순으로 정렬한다.
function comparePantryItems(a, b) {
  if (a.expiresAt && b.expiresAt && a.expiresAt !== b.expiresAt) return a.expiresAt.localeCompare(b.expiresAt);
  if (a.expiresAt && !b.expiresAt) return -1;
  if (!a.expiresAt && b.expiresAt) return 1;
  return String(b.createdAt).localeCompare(String(a.createdAt));
}
