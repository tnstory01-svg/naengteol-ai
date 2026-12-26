// 관리자 계정 권한·상태 관리, IP 차단 및 운영 현황(overview) 핸들러
//
// 보호 규칙:
//   - 자기 보호: 관리자는 본인의 역할(role)이나 계정 상태(status)를 스스로 변경할 수 없다.
//   - 최소 관리자 유지: 시스템에 마지막으로 남은 관리자 또는 마지막 활성 관리자는 강등·정지할 수 없다.
//   - IP 차단 안전장치: 관리자 계정 IP는 대상에서 제외하고, 현재 요청을 보낸 관리자의 IP도 자가 차단을 막기 위해 건너뛴다.

import { randomUUID } from "node:crypto";
import { hashClientAddress } from "./auth.js";
import {
  enrichBreachIncident,
  normalizeBreachCreatePayload,
  normalizeBreachPatchPayload
} from "./breach.js";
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
  const metrics = data?.userMetrics?.[user.id];
  const pantryCount = metrics
    ? Number(metrics.pantryCount || 0)
    : asArray(data.pantryItems).filter((item) => item.userId === user.id).length;
  const recommendationCount = metrics
    ? Number(metrics.recommendationCount || 0)
    : asArray(data.recommendationLogs).filter((log) => log.userId === user.id).length;
  const savingsTotal = metrics
    ? Number(metrics.savingsTotal || 0)
    : asArray(data.menuSelections)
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
    pantryCount,
    recommendationCount,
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

const ADMIN_UPDATE_OUTCOME_ERRORS = {
  not_found: [404, "User not found."],
  self_forbidden: [400, "You cannot change your own admin role or account status."],
  last_admin: [400, "At least one admin account must remain."],
  last_active_admin: [400, "At least one active admin account must remain."]
};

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

    const snapshot = await db.getAdminOverviewSnapshot({
      userPage,
      userPageSize,
      ipBlockPage,
      ipBlockPageSize,
      nowIso: new Date().toISOString()
    });
    const overview = buildAdminOverview(snapshot.data, auth.user.id, {
      stats: snapshot.stats,
      pagination: snapshot.pagination
    });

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

    const result = await db.adminUpdateUserAccount({
      actorUserId: auth.user.id,
      targetUserId: userId,
      role: requestedRole,
      status: requestedStatus,
      nowIso: now
    });

    const outcomeError = ADMIN_UPDATE_OUTCOME_ERRORS[result?.outcome];
    if (outcomeError) {
      throw new HttpError(outcomeError[0], outcomeError[1]);
    }
    if (result?.outcome !== "updated" || !result?.user) {
      throw new HttpError(404, "User not found.");
    }

    const user = buildAdminUser(result.user, {
      users: [result.user],
      sessions: [],
      ipBlocks: [],
      pantryItems: [],
      recommendationLogs: [],
      menuSelections: []
    });

    clearAdminOverviewCache();
    sendJson(response, 200, { user });
  }

  async function handleAdminUserIpBlock(request, response, userId) {
    const auth = await requireAdmin(request, { requireCsrf: true });
    const payload = asObject(await readJson(request, 16_000));
    const reason = normalizeShortText(payload.reason, 180) || "Suspicious activity";
    const currentAdminIpHash = hashClientAddress(getClientIp(request));
    const now = new Date().toISOString();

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

    const result = formatIpBlockResult({
      createdBlocks,
      ipHashesToBlock,
      targetIpHashes,
      userData: { users: [target, auth.user] }
    });

    clearAdminOverviewCache();
    sendJson(response, 200, result);
  }

  async function handleAdminIpUnblock(request, response, blockId) {
    await requireAdmin(request, { requireCsrf: true });
    const removed = await db.deleteIpBlockById(blockId);
    if (!removed) {
      throw new HttpError(404, "IP block not found.");
    }
    const block = buildPublicIpBlock(removed, {});

    clearAdminOverviewCache();
    sendJson(response, 200, { ok: true, block });
  }

  async function handleAdminBreachList(request, response) {
    await requireAdmin(request);
    const incidents = typeof db.listBreachIncidents === "function" ? await db.listBreachIncidents() : [];
    const nowMs = Date.now();
    sendJson(response, 200, {
      incidents: incidents.map((incident) => enrichBreachIncident(incident, nowMs))
    });
  }

  async function handleAdminBreachCreate(request, response) {
    const auth = await requireAdmin(request, { requireCsrf: true });
    const payload = asObject(await readJson(request, 24_000));
    const nowIso = new Date().toISOString();
    let defaultAffectedCount = 0;
    if (typeof db.countUsers === "function") {
      try {
        defaultAffectedCount = await db.countUsers({ status: "active" });
      } catch {
        defaultAffectedCount = 0;
      }
    } else if (typeof db.getAdminOverviewSnapshot === "function") {
      try {
        const snapshot = await db.getAdminOverviewSnapshot({
          userPage: 1,
          userPageSize: 5,
          ipBlockPage: 1,
          ipBlockPageSize: 5,
          nowIso
        });
        defaultAffectedCount = Number(snapshot?.stats?.activeUsers || 0);
      } catch {
        defaultAffectedCount = 0;
      }
    }
    const normalized = normalizeBreachCreatePayload(payload, { defaultAffectedCount, nowIso });
    const record = {
      id: randomUUID(),
      ...normalized,
      createdByUserId: auth.user.id,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    const created = await db.createBreachIncident(record);
    sendJson(response, 201, { incident: enrichBreachIncident(created) });
  }

  async function handleAdminBreachUpdate(request, response, incidentId) {
    await requireAdmin(request, { requireCsrf: true });
    const payload = asObject(await readJson(request, 24_000));
    const patch = normalizeBreachPatchPayload(payload, { nowIso: new Date().toISOString() });
    const updated = await db.updateBreachIncident(incidentId, patch);
    if (!updated) {
      throw new HttpError(404, "유출 사고 기록을 찾을 수 없습니다.");
    }
    sendJson(response, 200, { incident: enrichBreachIncident(updated) });
  }

  async function handleAdminBreachRevokeSessions(request, response, incidentId) {
    const auth = await requireAdmin(request, { requireCsrf: true });
    const incident = await db.findBreachIncidentById(incidentId);
    if (!incident) {
      throw new HttpError(404, "유출 사고 기록을 찾을 수 없습니다.");
    }
    const result = await db.revokeOtherSessions(auth.session.tokenHash);
    clearAdminOverviewCache();
    sendJson(response, 200, { ok: true, revokedCount: Number(result?.revokedCount || 0) });
  }

  return {
    handleAdminOverview,
    handleAdminUserUpdate,
    handleAdminUserIpBlock,
    handleAdminIpUnblock,
    handleAdminBreachList,
    handleAdminBreachCreate,
    handleAdminBreachUpdate,
    handleAdminBreachRevokeSessions,
    clearAdminOverviewCache
  };
}
