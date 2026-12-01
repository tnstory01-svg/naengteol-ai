// 관리자 계정 권한·상태 관리, IP 차단 및 운영 현황(overview) 핸들러
//
// 보호 규칙:
//   - 자기 보호: 관리자는 본인의 역할(role)이나 계정 상태(status)를 스스로 변경할 수 없다.
//   - 최소 관리자 유지: 시스템에 마지막으로 남은 관리자 또는 마지막 활성 관리자는 강등·정지할 수 없다.
//   - IP 차단 안전장치: 관리자 계정 IP는 대상에서 제외하고, 현재 요청을 보낸 관리자의 IP도 자가 차단을 막기 위해 건너뛴다.

import { randomUUID } from "node:crypto";
import { hashClientAddress } from "./auth.js";
import { HttpError, getClientIp, readJson, sendJson } from "./http.js";
import { asArray, asObject, clampInt, normalizeShortText, uniqueValues } from "./shared.js";

export const USER_ROLES = new Set(["user", "admin"]);
export const USER_STATUSES = new Set(["active", "suspended"]);

export function isAdminUser(user) {
  return normalizeUserRole(user?.role) === "admin" && normalizeUserStatus(user?.status) === "active";
}

export function normalizeUserRole(value) {
  const role = String(value || "user").trim().toLowerCase();
  return USER_ROLES.has(role) ? role : "user";
}

export function normalizeUserStatus(value) {
  const status = String(value || "active").trim().toLowerCase();
  return USER_STATUSES.has(status) ? status : "active";
}

export function parseUserRole(value) {
  const role = String(value || "").trim().toLowerCase();
  if (!USER_ROLES.has(role)) {
    throw new HttpError(400, "Invalid account role.");
  }
  return role;
}

export function parseUserStatus(value) {
  const status = String(value || "").trim().toLowerCase();
  if (!USER_STATUSES.has(status)) {
    throw new HttpError(400, "Invalid account status.");
  }
  return status;
}

export function countAdminUsers(data) {
  return asArray(data?.users).filter((user) => normalizeUserRole(user.role) === "admin").length;
}

export function countActiveAdminUsers(data) {
  return asArray(data?.users).filter((user) => isAdminUser(user)).length;
}

export function formatIpFingerprint(ipHash) {
  const value = String(ipHash || "");
  return value ? `ip:${value.slice(0, 8)}...${value.slice(-6)}` : "ip:unknown";
}

function buildPageMeta(page, pageSize, total) {
  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize))
  };
}

// 관리자 현황 응답을 조합한다.
// Supabase 스냅샷처럼 pagination이 이미 계산되어 온 경우에는 그대로 유지하고,
// LocalDatabase처럼 전체 컬렉션이 전달된 경우에는 전체 통계를 구한 뒤 요청된 페이지로 자른다.
export function buildAdminOverview(data, currentUserId, options = {}) {
  const allUsers = asArray(data.users)
    .map((user) => buildAdminUser(user, data))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const activeSessions = asArray(data.sessions).filter(
    (session) => new Date(session.expiresAt).getTime() > Date.now()
  );
  const allIpBlocks = asArray(data.ipBlocks)
    .map((block) => buildPublicIpBlock(block, data))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  const stats = options.stats || {
    totalUsers: allUsers.length,
    activeUsers: allUsers.filter((user) => user.status === "active").length,
    suspendedUsers: allUsers.filter((user) => user.status === "suspended").length,
    adminUsers: allUsers.filter((user) => user.role === "admin").length,
    activeSessions: activeSessions.length,
    blockedIps: allIpBlocks.length
  };

  if (options.pagination) {
    return {
      currentUserId,
      stats,
      pagination: options.pagination,
      users: allUsers,
      ipBlocks: allIpBlocks
    };
  }

  const userPage = options.userPage ?? 1;
  const userPageSize = options.userPageSize ?? 25;
  const ipBlockPage = options.ipBlockPage ?? 1;
  const ipBlockPageSize = options.ipBlockPageSize ?? 50;
  const userStart = (userPage - 1) * userPageSize;
  const ipBlockStart = (ipBlockPage - 1) * ipBlockPageSize;

  return {
    currentUserId,
    stats,
    pagination: {
      users: buildPageMeta(userPage, userPageSize, allUsers.length),
      ipBlocks: buildPageMeta(ipBlockPage, ipBlockPageSize, allIpBlocks.length)
    },
    users: allUsers.slice(userStart, userStart + userPageSize),
    ipBlocks: allIpBlocks.slice(ipBlockStart, ipBlockStart + ipBlockPageSize)
  };
}

export function buildAdminUser(user, data) {
  const sessions = asArray(data.sessions)
    .filter((session) => session.userId === user.id)
    .sort((a, b) => String(b.lastSeenAt || b.createdAt).localeCompare(String(a.lastSeenAt || a.createdAt)));
  const activeSessions = sessions.filter((session) => new Date(session.expiresAt).getTime() > Date.now());
  const ipBlocks = asArray(data.ipBlocks);
  const pantryItems = asArray(data.pantryItems).filter((item) => item.userId === user.id);
  const recommendationLogs = asArray(data.recommendationLogs).filter((log) => log.userId === user.id);
  const savingsTotal = asArray(data.menuSelections)
    .filter((selection) => selection.userId === user.id)
    .reduce((sum, selection) => sum + Number(selection.realizedSavings || selection.estimatedSavings || 0), 0);

  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: normalizeUserRole(user.role),
    status: normalizeUserStatus(user.status),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    pantryCount: pantryItems.length,
    recommendationCount: recommendationLogs.length,
    savingsTotal,
    activeSessionCount: activeSessions.length,
    lastSeenAt: sessions[0]?.lastSeenAt || sessions[0]?.createdAt || null,
    sessions: sessions.slice(0, 5).map((session) => ({
      id: session.id,
      createdAt: session.createdAt,
      lastSeenAt: session.lastSeenAt || session.createdAt,
      expiresAt: session.expiresAt,
      userAgent: session.userAgent || "",
      ipFingerprint: formatIpFingerprint(session.ipHash),
      blocked: ipBlocks.some((block) => block.ipHash === session.ipHash)
    }))
  };
}

export function buildPublicIpBlock(block, data) {
  const users = Array.isArray(data.ipBlockUsers) ? data.ipBlockUsers : asArray(data.users);
  const target = users.find((user) => user.id === block.userId);
  const createdBy = users.find((user) => user.id === block.createdByUserId);

  return {
    id: block.id,
    ipFingerprint: formatIpFingerprint(block.ipHash),
    reason: block.reason || "",
    createdAt: block.createdAt,
    user: target
      ? {
          id: target.id,
          email: target.email,
          displayName: target.displayName
        }
      : null,
    createdBy: createdBy
      ? {
          id: createdBy.id,
          email: createdBy.email,
          displayName: createdBy.displayName
        }
      : null
  };
}

// LocalDatabase(db.mutate)와 SupabaseDatabase(직접 쿼리)가 공유하는 관리자 역할·상태 변경 검증 규칙
async function resolveAdminAccountTransition({
  record,
  actorUserId,
  requestedRole,
  requestedStatus,
  getAdminCount,
  getActiveAdminCount
}) {
  if (!record) {
    throw new HttpError(404, "User not found.");
  }

  const currentRole = normalizeUserRole(record.role);
  const currentStatus = normalizeUserStatus(record.status);
  const nextRole = requestedRole || currentRole;
  const nextStatus = requestedStatus || currentStatus;

  if (record.id === actorUserId && (nextRole !== currentRole || nextStatus !== currentStatus)) {
    throw new HttpError(400, "You cannot change your own admin role or account status.");
  }

  if (currentRole === "admin" && nextRole !== "admin" && (await getAdminCount()) <= 1) {
    throw new HttpError(400, "At least one admin account must remain.");
  }

  if (
    currentRole === "admin" &&
    currentStatus === "active" &&
    nextStatus !== "active" &&
    (await getActiveAdminCount()) <= 1
  ) {
    throw new HttpError(400, "At least one active admin account must remain.");
  }

  return { nextRole, nextStatus };
}

function assertBlockableTargetUser(target) {
  if (!target) {
    throw new HttpError(404, "User not found.");
  }
  if (isAdminUser(target)) {
    throw new HttpError(400, "Admin account IPs cannot be blocked from this action.");
  }
}

function selectBlockableIpHashes(sessions, targetUserId, currentAdminIpHash) {
  const targetIpHashes = uniqueValues(
    asArray(sessions)
      .filter((session) => session.userId === targetUserId)
      .map((session) => session.ipHash)
      .filter(Boolean)
  );
  const ipHashesToBlock = targetIpHashes.filter((ipHash) => ipHash !== currentAdminIpHash);

  if (ipHashesToBlock.length === 0) {
    throw new HttpError(400, "No blockable session IP was found for this user.");
  }

  return { targetIpHashes, ipHashesToBlock };
}

function buildNewIpBlockRecords({ ipHashesToBlock, existingIpHashes, reason, targetUserId, adminUserId, now }) {
  return ipHashesToBlock
    .filter((ipHash) => !existingIpHashes.has(ipHash))
    .map((ipHash) => ({
      id: randomUUID(),
      ipHash,
      reason,
      userId: targetUserId,
      createdByUserId: adminUserId,
      createdAt: now
    }));
}

function formatIpBlockResult({ createdBlocks, ipHashesToBlock, targetIpHashes, userData }) {
  return {
    blockedCount: createdBlocks.length,
    alreadyBlockedCount: ipHashesToBlock.length - createdBlocks.length,
    skippedCurrentAdminIp: targetIpHashes.length !== ipHashesToBlock.length,
    blocks: createdBlocks.map((block) => buildPublicIpBlock(block, userData))
  };
}

function pruneExpiredCache(cache, now = Date.now()) {
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) {
      cache.delete(key);
    }
  }
}

export function createAdminHandlers({ db, requireAdmin, cacheTtlMs = 10_000 }) {
  const overviewCache = new Map();

  function clearAdminOverviewCache() {
    overviewCache.clear();
  }

  async function handleAdminOverview(request, response, url) {
    const auth = await requireAdmin(request);
    const userPage = clampInt(url.searchParams.get("userPage"), 1, 100_000, 1);
    const userPageSize = clampInt(url.searchParams.get("userPageSize"), 5, 100, 25);
    const ipBlockPage = clampInt(url.searchParams.get("ipBlockPage"), 1, 100_000, 1);
    const ipBlockPageSize = clampInt(url.searchParams.get("ipBlockPageSize"), 5, 100, 50);
    const cacheKey = [auth.user.id, userPage, userPageSize, ipBlockPage, ipBlockPageSize].join(":");

    const now = Date.now();
    pruneExpiredCache(overviewCache, now);
    const cachedOverview = overviewCache.get(cacheKey);
    if (cachedOverview && cachedOverview.expiresAt > now) {
      sendJson(response, 200, cachedOverview.value, { "X-Admin-Overview-Cache": "hit" });
      return;
    }

    const overview = typeof db.getAdminOverviewSnapshot === "function"
      ? await (async () => {
          const snapshot = await db.getAdminOverviewSnapshot({
            userPage,
            userPageSize,
            ipBlockPage,
            ipBlockPageSize,
            nowIso: new Date().toISOString()
          });
          return buildAdminOverview(snapshot.data, auth.user.id, {
            stats: snapshot.stats,
            pagination: snapshot.pagination
          });
        })()
      : await db.get((data) =>
          buildAdminOverview(data, auth.user.id, {
            userPage,
            userPageSize,
            ipBlockPage,
            ipBlockPageSize
          })
        );

    overviewCache.set(cacheKey, {
      value: overview,
      expiresAt: Date.now() + cacheTtlMs
    });
    sendJson(response, 200, overview, { "X-Admin-Overview-Cache": "miss" });
  }

  async function handleAdminUserUpdate(request, response, userId) {
    const auth = await requireAdmin(request, { requireCsrf: true });
    const payload = asObject(await readJson(request, 16_000));
    const hasRole = Object.hasOwn(payload, "role");
    const hasStatus = Object.hasOwn(payload, "status");

    if (!hasRole && !hasStatus) {
      throw new HttpError(400, "No account changes were provided.");
    }

    const requestedRole = hasRole ? parseUserRole(payload.role) : null;
    const requestedStatus = hasStatus ? parseUserStatus(payload.status) : null;
    const now = new Date().toISOString();

    const user = typeof db.updateUserAccount === "function"
      ? await updateAdminUserDirect({ auth, userId, requestedRole, requestedStatus, now })
      : await db.mutate(async (data) => {
          const record = data.users.find((item) => item.id === userId);
          const { nextRole, nextStatus } = await resolveAdminAccountTransition({
            record,
            actorUserId: auth.user.id,
            requestedRole,
            requestedStatus,
            getAdminCount: () => countAdminUsers(data),
            getActiveAdminCount: () => countActiveAdminUsers(data)
          });

          record.role = nextRole;
          record.status = nextStatus;
          record.permissions = asObject(record.permissions);
          record.updatedAt = now;

          if (nextStatus !== "active") {
            data.sessions = data.sessions.filter((session) => session.userId !== record.id);
          }

          return buildAdminUser(record, data);
        });

    clearAdminOverviewCache();
    sendJson(response, 200, { user });
  }

  async function updateAdminUserDirect({ auth, userId, requestedRole, requestedStatus, now }) {
    const record = await db.findUserById(userId);
    const { nextRole, nextStatus } = await resolveAdminAccountTransition({
      record,
      actorUserId: auth.user.id,
      requestedRole,
      requestedStatus,
      getAdminCount: () => db.countUsers({ role: "admin" }),
      getActiveAdminCount: () => db.countUsers({ role: "admin", status: "active" })
    });

    const updated = await db.updateUserAccount(record.id, {
      role: nextRole,
      status: nextStatus,
      permissions: asObject(record.permissions),
      updatedAt: now
    });
    if (!updated) {
      throw new HttpError(404, "User not found.");
    }

    if (nextStatus !== "active") {
      await db.deleteSessionsByUserId(record.id);
    }

    return buildAdminUser(updated, {
      users: [updated],
      sessions: [],
      ipBlocks: [],
      pantryItems: [],
      recommendationLogs: [],
      savingsLogs: []
    });
  }

  async function handleAdminUserIpBlock(request, response, userId) {
    const auth = await requireAdmin(request, { requireCsrf: true });
    const payload = asObject(await readJson(request, 16_000));
    const reason = normalizeShortText(payload.reason, 180) || "Suspicious activity";
    const currentAdminIpHash = hashClientAddress(getClientIp(request));
    const now = new Date().toISOString();

    const result = typeof db.insertIpBlocks === "function"
      ? await blockAdminUserIpDirect({ auth, userId, reason, currentAdminIpHash, now })
      : await db.mutate((data) => {
          const target = data.users.find((item) => item.id === userId);
          assertBlockableTargetUser(target);
          const { targetIpHashes, ipHashesToBlock } = selectBlockableIpHashes(
            data.sessions,
            target.id,
            currentAdminIpHash
          );

          data.ipBlocks = Array.isArray(data.ipBlocks) ? data.ipBlocks : [];
          const existingIpHashes = new Set(data.ipBlocks.map((block) => block.ipHash));
          const createdBlocks = buildNewIpBlockRecords({
            ipHashesToBlock,
            existingIpHashes,
            reason,
            targetUserId: target.id,
            adminUserId: auth.user.id,
            now
          });
          data.ipBlocks.push(...createdBlocks);
          data.sessions = data.sessions.filter((session) => session.userId !== target.id);

          return formatIpBlockResult({
            createdBlocks,
            ipHashesToBlock,
            targetIpHashes,
            userData: data
          });
        });

    clearAdminOverviewCache();
    sendJson(response, 200, result);
  }

  async function blockAdminUserIpDirect({ auth, userId, reason, currentAdminIpHash, now }) {
    const target = await db.findUserById(userId);
    assertBlockableTargetUser(target);

    const sessions = await db.listSessionsByUserId(target.id);
    const { targetIpHashes, ipHashesToBlock } = selectBlockableIpHashes(
      sessions,
      target.id,
      currentAdminIpHash
    );

    const existingBlocks = await db.findIpBlocksByHashes(ipHashesToBlock);
    const existingIpHashes = new Set(existingBlocks.map((block) => block.ipHash));
    const blocksToCreate = buildNewIpBlockRecords({
      ipHashesToBlock,
      existingIpHashes,
      reason,
      targetUserId: target.id,
      adminUserId: auth.user.id,
      now
    });
    const createdBlocks = await db.insertIpBlocks(blocksToCreate);
    await db.deleteSessionsByUserId(target.id);

    return formatIpBlockResult({
      createdBlocks,
      ipHashesToBlock,
      targetIpHashes,
      userData: { users: [target, auth.user] }
    });
  }

  async function handleAdminIpUnblock(request, response, blockId) {
    await requireAdmin(request, { requireCsrf: true });
    const block = typeof db.deleteIpBlockById === "function"
      ? await (async () => {
          const removed = await db.deleteIpBlockById(blockId);
          if (!removed) {
            throw new HttpError(404, "IP block not found.");
          }
          return buildPublicIpBlock(removed, {});
        })()
      : await db.mutate((data) => {
          data.ipBlocks = Array.isArray(data.ipBlocks) ? data.ipBlocks : [];
          const index = data.ipBlocks.findIndex((item) => item.id === blockId);
          if (index === -1) {
            throw new HttpError(404, "IP block not found.");
          }

          const [removed] = data.ipBlocks.splice(index, 1);
          return buildPublicIpBlock(removed, data);
        });

    clearAdminOverviewCache();
    sendJson(response, 200, { ok: true, block });
  }

  return {
    handleAdminOverview,
    handleAdminUserUpdate,
    handleAdminUserIpBlock,
    handleAdminIpUnblock,
    clearAdminOverviewCache
  };
}
