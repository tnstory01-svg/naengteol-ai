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
    state.adminOverview = await apiFetch(adminOverviewUrl(state.adminUserPage));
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
    setAdminMessage(elements, "", false);
    return;
  }

  const overview = state.adminOverview;
  if (!overview) {
    elements.adminSummary.innerHTML = "";
    elements.adminUserList.innerHTML = '<span class="empty-state">Loading admin data.</span>';
    renderAdminUserPager(elements.adminUserPager, null);
    elements.adminIpBlockList.innerHTML = '<span class="empty-state">Loading blocked IPs.</span>';
    return;
  }

  renderAdminSummary(elements.adminSummary, overview.stats || {});
  renderAdminUsers(elements.adminUserList, overview.users || [], state.user?.id);
  renderAdminUserPager(elements.adminUserPager, overview.pagination?.users || null);
  renderAdminIpBlocks(elements.adminIpBlockList, overview.ipBlocks || []);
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
  }

  async function hydrateOverview() {
    if (isAdminUser(state)) {
      state.adminOverview = await apiFetch(adminOverviewUrl(state.adminUserPage));
    } else {
      state.adminOverview = null;
    }
  }

  return {
    bindEvents,
    hydrateOverview,
    render: () => renderAdminPanel(context),
    refresh: () => refreshAdminOverview(context)
  };
}
