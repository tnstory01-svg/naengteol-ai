/**
 * 홈 화면 관리자 패널 모듈.
 * 관리자 요약 지표, 사용자 목록·페이지네이션, IP 차단/해제 조회 및 제어를 담당한다.
 */

import { formatApiError } from "../shared/api-client.js";
import {
  escapeAttr,
  escapeHtml,
  formatDateTime,
  formatKrw,
  formPayload,
  setFormLoading,
  setStatusMessage
} from "../shared/ui-utils.js";

/**
 * 현재 세션 사용자가 활성 관리자 계정인지 확인한다.
 */
export function isAdminUser(state) {
  return state.authenticated && state.user?.role === "admin" && state.user?.status === "active";
}

/**
 * 관리자 개요 API 요청 URL을 페이지 번호와 함께 생성한다.
 */
export function adminOverviewUrl(page = 1) {
  const params = new URLSearchParams({
    userPage: String(Math.max(1, Number(page || 1))),
    userPageSize: "25"
  });
  return `/api/admin/overview?${params.toString()}`;
}

/**
 * 관리자 패널 내부 안내 메시지를 갱신한다.
 */
function setAdminMessage(elements, text, isError) {
  setStatusMessage(elements.adminMessage, text, isError);
}

/**
 * 관리자 개요 데이터를 서버에서 새로 불러와 패널을 다시 그린다.
 */
export async function refreshAdminOverview(context) {
  const { elements, state, apiFetch } = context;
  if (!isAdminUser(state)) {
    state.adminOverview = null;
    renderAdminPanel(context);
    return;
  }

  elements.adminRefreshButton.disabled = true;
  try {
    const [overview, breaches] = await Promise.all([
      apiFetch(adminOverviewUrl(state.adminUserPage)),
      apiFetch("/api/admin/breaches").catch(() => ({ incidents: [] }))
    ]);
    state.adminOverview = overview;
    state.adminBreaches = Array.isArray(breaches?.incidents) ? breaches.incidents : [];
    renderAdminPanel(context);
    setAdminMessage(elements, "Admin data refreshed.", false);
  } catch (error) {
    setAdminMessage(elements, formatApiError(error), true);
  } finally {
    elements.adminRefreshButton.disabled = false;
  }
}

/**
 * 선택한 사용자의 역할(role)과 상태(status) 변경을 서버에 저장한다.
 */
export async function saveAdminUser(context, userId) {
  const { elements, apiFetch } = context;
  const row = [...elements.adminUserList.querySelectorAll("[data-admin-user]")].find(
    (item) => item.dataset.adminUser === userId
  );
  if (!row) {
    return;
  }

  const role = row.querySelector("[data-admin-role]")?.value || "user";
  const status = row.querySelector("[data-admin-status]")?.value || "active";

  try {
    await apiFetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
      method: "PATCH",
      body: JSON.stringify({ role, status })
    });
    await refreshAdminOverview(context);
    setAdminMessage(elements, "Account permissions updated.", false);
  } catch (error) {
    setAdminMessage(elements, formatApiError(error), true);
  }
}

/**
 * 선택한 사용자의 활성 세션 IP 지문을 차단한다.
 */
export async function blockAdminUserIp(context, userId) {
  const { elements, apiFetch } = context;
  const reason = window.prompt("Block reason", "Suspicious activity");
  if (reason === null) {
    return;
  }

  try {
    const result = await apiFetch(`/api/admin/users/${encodeURIComponent(userId)}/block-ip`, {
      method: "POST",
      body: JSON.stringify({ reason })
    });
    await refreshAdminOverview(context);
    setAdminMessage(elements, `Blocked ${result.blockedCount} IP fingerprint(s).`, false);
  } catch (error) {
    setAdminMessage(elements, formatApiError(error), true);
  }
}

/**
 * IP 차단 항목을 해제한다.
 */
export async function unblockAdminIp(context, blockId) {
  const { elements, apiFetch } = context;
  try {
    await apiFetch(`/api/admin/ip-blocks/${encodeURIComponent(blockId)}`, {
      method: "DELETE"
    });
    await refreshAdminOverview(context);
    setAdminMessage(elements, "IP block removed.", false);
  } catch (error) {
    setAdminMessage(elements, formatApiError(error), true);
  }
}

/**
 * 관리자 권한 여부에 따라 패널 전체를 표시하거나 초기화한다.
 */
export function renderAdminPanel(context) {
  const { elements, state } = context;
  const visible = isAdminUser(state);
  elements.adminPanel.classList.toggle("hidden", !visible);

  if (!visible) {
    elements.adminSummary.innerHTML = "";
    elements.adminUserList.innerHTML = '<span class="empty-state">Admin access is required.</span>';
    renderAdminUserPager(elements.adminUserPager, null);
    elements.adminIpBlockList.innerHTML = '<span class="empty-state">Admin access is required.</span>';
    if (elements.adminBreachList) {
      elements.adminBreachList.innerHTML = '<span class="empty-state">Admin access is required.</span>';
    }
    setAdminMessage(elements, "", false);
    return;
  }

  const overview = state.adminOverview;
  if (!overview) {
    elements.adminSummary.innerHTML = "";
    elements.adminUserList.innerHTML = '<span class="empty-state">Loading admin data.</span>';
    renderAdminUserPager(elements.adminUserPager, null);
    elements.adminIpBlockList.innerHTML = '<span class="empty-state">Loading blocked IPs.</span>';
    if (elements.adminBreachList) {
      elements.adminBreachList.innerHTML = '<span class="empty-state">Loading breach incidents.</span>';
    }
    return;
  }

  renderAdminSummary(elements.adminSummary, overview.stats || {});
  renderAdminUsers(elements.adminUserList, overview.users || [], state.user?.id);
  renderAdminUserPager(elements.adminUserPager, overview.pagination?.users || null);
  renderAdminIpBlocks(elements.adminIpBlockList, overview.ipBlocks || []);
  if (elements.adminBreachList) {
    renderAdminBreaches(elements.adminBreachList, state.adminBreaches || []);
  }
}

/**
 * 관리자 상단 통계 요약(전체 사용자, 활성, 정지 등)을 렌더링한다.
 */
export function renderAdminSummary(container, stats = {}) {
  container.innerHTML = [
    ["Users", stats.totalUsers],
    ["Active", stats.activeUsers],
    ["Suspended", stats.suspendedUsers],
    ["Admins", stats.adminUsers],
    ["Sessions", stats.activeSessions],
    ["Blocked IPs", stats.blockedIps]
  ]
    .map(
      ([label, value]) => `
        <div>
          <span class="metric-label">${escapeHtml(label)}</span>
          <strong>${Number(value || 0).toLocaleString("ko-KR")}</strong>
        </div>
      `
    )
    .join("");
}

/**
 * 관리자 화면의 사용자 목록과 권한·IP 제어 버튼을 렌더링한다.
 */
export function renderAdminUsers(container, users, currentUserId) {
  container.innerHTML = "";

  if (!users.length) {
    container.innerHTML = '<span class="empty-state">No users found.</span>';
    return;
  }

  for (const user of users) {
    const row = document.createElement("div");
    const isSelf = user.id === currentUserId;
    const isAdminAccount = user.role === "admin";
    const sessionTags = (user.sessions || [])
      .map(
        (session) => `
          <span class="${session.blocked ? "blocked" : ""}">
            ${escapeHtml(session.ipFingerprint)} · ${escapeHtml(formatDateTime(session.lastSeenAt))}
          </span>
        `
      )
      .join("");
    const lastSeenLabel = user.lastSeenAt ? (formatDateTime(user.lastSeenAt) || "never") : "never";

    row.className = "data-row admin-user-row";
    row.dataset.adminUser = user.id;
    row.innerHTML = `
      <div class="admin-user-main">
        <strong>${escapeHtml(user.email)}</strong>
        <span>${escapeHtml(user.displayName || "-")} · ${escapeHtml(user.role)} · ${escapeHtml(user.status)}</span>
        <span>${Number(user.recommendationCount || 0).toLocaleString("ko-KR")} recs · ${formatKrw(
          user.savingsTotal
        )} saved · ${Number(user.activeSessionCount || 0).toLocaleString("ko-KR")} active sessions</span>
        <span>Last seen ${escapeHtml(lastSeenLabel)}</span>
        <div class="admin-session-list">${sessionTags || "<span>No active session IPs</span>"}</div>
      </div>
      <div class="admin-controls">
        <select data-admin-role ${isSelf ? "disabled" : ""}>
          <option value="user" ${user.role === "user" ? "selected" : ""}>User</option>
          <option value="admin" ${user.role === "admin" ? "selected" : ""}>Admin</option>
        </select>
        <select data-admin-status ${isSelf ? "disabled" : ""}>
          <option value="active" ${user.status === "active" ? "selected" : ""}>Active</option>
          <option value="suspended" ${user.status === "suspended" ? "selected" : ""}>Suspended</option>
        </select>
        <button type="button" class="secondary-button" data-admin-save-user="${escapeAttr(user.id)}" ${
          isSelf ? "disabled" : ""
        }>Save</button>
        <button type="button" class="text-button" data-admin-block-ip="${escapeAttr(user.id)}" ${
          isSelf || isAdminAccount ? "disabled" : ""
        }>Block IP</button>
      </div>
    `;
    container.append(row);
  }
}

/**
 * 사용자 목록 페이지네이션(Prev / Next) 버튼을 렌더링한다.
 */
export function renderAdminUserPager(container, pagination) {
  if (!pagination || Number(pagination.totalPages || 0) <= 1) {
    container.classList.add("hidden");
    container.innerHTML = "";
    return;
  }

  const page = Number(pagination.page || 1);
  const totalPages = Number(pagination.totalPages || 1);
  container.classList.remove("hidden");
  container.innerHTML = `
    <button type="button" class="secondary-button compact-button" data-admin-user-page="${page - 1}" ${
      page <= 1 ? "disabled" : ""
    }>Prev</button>
    <span>${page.toLocaleString("ko-KR")} / ${totalPages.toLocaleString("ko-KR")}</span>
    <button type="button" class="secondary-button compact-button" data-admin-user-page="${page + 1}" ${
      page >= totalPages ? "disabled" : ""
    }>Next</button>
  `;
}

/**
 * 차단된 IP 지문 목록을 렌더링한다.
 */
export function renderAdminIpBlocks(container, blocks) {
  container.innerHTML = "";

  if (!blocks.length) {
    container.innerHTML = '<span class="empty-state">No blocked IPs.</span>';
    return;
  }

  for (const block of blocks) {
    const row = document.createElement("div");
    row.className = "data-row";
    row.innerHTML = `
      <div>
        <strong>${escapeHtml(block.ipFingerprint)}</strong>
        <span>${escapeHtml(block.user?.email || "Unknown user")} · ${escapeHtml(
          block.reason || "No reason"
        )}</span>
        <span>${escapeHtml(formatDateTime(block.createdAt))}</span>
      </div>
      <button type="button" class="secondary-button compact-button" data-admin-unblock-ip="${escapeAttr(
        block.id
      )}">Unblock</button>
    `;
    container.append(row);
  }
}

function renderAdminBreaches(container, incidents) {
  container.innerHTML = "";
  if (!incidents.length) {
    container.innerHTML = '<span class="empty-state">등록된 개인정보 유출 사고가 없습니다.</span>';
    return;
  }

  const statusLabels = {
    investigating: "조사 중",
    notified: "이용자 통지 완료",
    reported: "당국 신고 완료",
    resolved: "조치 완료"
  };

  for (const incident of incidents) {
    const row = document.createElement("article");
    row.className = "breach-incident-card";
    row.dataset.breachId = incident.id;
    const deadlineText = incident.overdue
      ? `72시간 마감 초과 (${formatDateTime(incident.deadlineAt) || incident.deadlineAt})`
      : `72시간 마감까지 약 ${Math.max(0, Number(incident.remainingHours || 0))}시간 (${formatDateTime(incident.deadlineAt) || incident.deadlineAt})`;
    const authorityBadge = incident.authorityReportRequired
      ? '<span class="breach-deadline-badge">당국 72시간 신고 필수</span>'
      : '<span class="tag">자진 신고 검토</span>';
    row.innerHTML = `
      <div class="breach-incident-head">
        <strong>${escapeHtml(incident.title)}</strong>
        <div class="recipe-meta">
          <span class="tag">${escapeHtml(statusLabels[incident.status] || incident.status)}</span>
          ${authorityBadge}
          <span class="tag">${incident.publishNotice ? "사이트 공지 게시 중" : "공지 비공개"}</span>
        </div>
      </div>
      <p class="muted-copy">${escapeHtml(deadlineText)} · 추정 피해 ${Number(incident.affectedUserCount || 0).toLocaleString("ko-KR")}명</p>
      <p><strong>유출 항목:</strong> ${escapeHtml(incident.leakedItems)}</p>
      <p class="muted-copy">이용자 통지: ${escapeHtml(incident.notifiedUsersAt ? formatDateTime(incident.notifiedUsersAt) : "미완료")} · 당국 신고: ${escapeHtml(incident.reportedToAuthorityAt ? formatDateTime(incident.reportedToAuthorityAt) : "미완료")}</p>
      <div class="button-row compact-row">
        <button type="button" class="secondary-button compact-button" data-breach-copy-notice="${escapeAttr(incident.id)}">통지문 복사</button>
        <button type="button" class="secondary-button compact-button" data-breach-copy-report="${escapeAttr(incident.id)}">신고 초안 복사</button>
        <button type="button" class="secondary-button compact-button" data-breach-toggle-publish="${escapeAttr(incident.id)}">${incident.publishNotice ? "공지 내리기" : "긴급 공지 게시"}</button>
        <button type="button" class="secondary-button compact-button" data-breach-mark-notified="${escapeAttr(incident.id)}">통지 완료 기록</button>
        <button type="button" class="secondary-button compact-button" data-breach-mark-reported="${escapeAttr(incident.id)}">당국 신고 기록</button>
        <button type="button" class="danger-button compact-button" data-breach-revoke-sessions="${escapeAttr(incident.id)}">다른 세션 일괄 폐기</button>
        ${incident.status !== "resolved" ? `<button type="button" class="secondary-button compact-button" data-breach-resolve="${escapeAttr(incident.id)}">조치 완료</button>` : ""}
      </div>
    `;
    container.append(row);
  }
}

async function copyText(text, elements, successLabel) {
  try {
    await navigator.clipboard.writeText(String(text || ""));
    setAdminMessage(elements, successLabel, false);
  } catch {
    setAdminMessage(elements, "클립보드 복사에 실패했습니다. 브라우저 권한을 확인해 주세요.", true);
  }
}

async function createBreachIncident(context) {
  const { elements, apiFetch, onSecurityNoticeChanged } = context;
  const form = elements.adminBreachForm;
  if (!form) return;
  const raw = formPayload(form);
  const payload = {
    title: raw.title,
    leakedItems: raw.leakedItems,
    occurredAt: raw.occurredAt,
    summary: raw.summary,
    mitigationSteps: raw.mitigationSteps,
    responseMeasures: raw.responseMeasures,
    contactInfo: raw.contactInfo,
    involvesSensitiveOrExternalAttack: Boolean(form.querySelector("#breachExternalAttack")?.checked),
    publishNotice: Boolean(form.querySelector("#breachPublishNotice")?.checked)
  };
  setFormLoading(form, true, "등록 중");
  try {
    await apiFetch("/api/admin/breaches", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    form.reset();
    await refreshAdminOverview(context);
    await onSecurityNoticeChanged?.();
    setAdminMessage(elements, "유출 사고가 등록되었습니다. 72시간 내 통지·신고를 진행해 주세요.", false);
  } catch (error) {
    setAdminMessage(elements, formatApiError(error), true);
  } finally {
    setFormLoading(form, false, "등록 중");
  }
}

async function patchBreachIncident(context, incidentId, patch, successMessage) {
  const { elements, apiFetch, onSecurityNoticeChanged } = context;
  try {
    await apiFetch(`/api/admin/breaches/${encodeURIComponent(incidentId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    });
    await refreshAdminOverview(context);
    await onSecurityNoticeChanged?.();
    setAdminMessage(elements, successMessage, false);
  } catch (error) {
    setAdminMessage(elements, formatApiError(error), true);
  }
}

async function revokeSessionsForBreach(context, incidentId) {
  const { elements, apiFetch } = context;
  try {
    const result = await apiFetch(`/api/admin/breaches/${encodeURIComponent(incidentId)}/revoke-sessions`, {
      method: "POST",
      body: "{}"
    });
    await refreshAdminOverview(context);
    setAdminMessage(elements, `현재 관리자 세션을 제외한 활성 세션 ${Number(result.revokedCount || 0)}건을 일괄 폐기했습니다.`, false);
  } catch (error) {
    setAdminMessage(elements, formatApiError(error), true);
  }
}

/**
 * 관리자 패널 이벤트 바인딩과 초기화/렌더링 메서드를 묶은 컨트롤러를 생성한다.
 */
export function createAdminPanel(context) {
  const { elements, state, apiFetch } = context;

  function bindEvents() {
    elements.adminRefreshButton.addEventListener("click", async () => {
      await refreshAdminOverview(context);
    });

    elements.adminUserPager.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-admin-user-page]");
      if (!button) {
        return;
      }
      state.adminUserPage = Math.max(1, Number(button.dataset.adminUserPage || 1));
      await refreshAdminOverview(context);
    });

    elements.adminUserList.addEventListener("click", async (event) => {
      const saveButton = event.target.closest("[data-admin-save-user]");
      if (saveButton) {
        await saveAdminUser(context, saveButton.dataset.adminSaveUser);
        return;
      }

      const blockButton = event.target.closest("[data-admin-block-ip]");
      if (blockButton) {
        await blockAdminUserIp(context, blockButton.dataset.adminBlockIp);
      }
    });

    elements.adminIpBlockList.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-admin-unblock-ip]");
      if (!button) {
        return;
      }
      await unblockAdminIp(context, button.dataset.adminUnblockIp);
    });

    elements.adminBreachForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      await createBreachIncident(context);
    });

    elements.adminBreachList?.addEventListener("click", async (event) => {
      const target = event.target.closest("button");
      if (!target) return;
      const findIncident = (id) => (state.adminBreaches || []).find((item) => item.id === id);

      if (target.dataset.breachCopyNotice) {
        const incident = findIncident(target.dataset.breachCopyNotice);
        if (incident) await copyText(incident.userNoticeTemplate, elements, "제34조 이용자 통지문을 클립보드에 복사했습니다.");
        return;
      }
      if (target.dataset.breachCopyReport) {
        const incident = findIncident(target.dataset.breachCopyReport);
        if (incident) await copyText(incident.authorityReportDraft, elements, "당국 72시간 신고 초안을 클립보드에 복사했습니다.");
        return;
      }
      if (target.dataset.breachTogglePublish) {
        const incident = findIncident(target.dataset.breachTogglePublish);
        if (incident) {
          await patchBreachIncident(
            context,
            incident.id,
            { publishNotice: !incident.publishNotice },
            incident.publishNotice ? "사이트 긴급 공지를 내렸습니다." : "사이트 긴급 공지를 게시했습니다."
          );
        }
        return;
      }
      if (target.dataset.breachMarkNotified) {
        await patchBreachIncident(context, target.dataset.breachMarkNotified, { markUsersNotified: true }, "이용자 통지 완료 시각을 기록했습니다.");
        return;
      }
      if (target.dataset.breachMarkReported) {
        await patchBreachIncident(context, target.dataset.breachMarkReported, { markAuthorityReported: true }, "당국 신고 완료 시각을 기록했습니다.");
        return;
      }
      if (target.dataset.breachResolve) {
        await patchBreachIncident(context, target.dataset.breachResolve, { status: "resolved", publishNotice: false }, "사고 상태를 조치 완료로 변경했습니다.");
        return;
      }
      if (target.dataset.breachRevokeSessions) {
        await revokeSessionsForBreach(context, target.dataset.breachRevokeSessions);
      }
    });
  }

  async function hydrateOverview() {
    if (isAdminUser(state)) {
      const [overview, breaches] = await Promise.all([
        apiFetch(adminOverviewUrl(state.adminUserPage)),
        apiFetch("/api/admin/breaches").catch(() => ({ incidents: [] }))
      ]);
      state.adminOverview = overview;
      state.adminBreaches = Array.isArray(breaches?.incidents) ? breaches.incidents : [];
    } else {
      state.adminOverview = null;
      state.adminBreaches = [];
    }
  }

  return {
    bindEvents,
    hydrateOverview,
    render: () => renderAdminPanel(context),
    refresh: () => refreshAdminOverview(context)
  };
}
