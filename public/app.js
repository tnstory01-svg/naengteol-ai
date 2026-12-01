/**
 * 홈 화면 메인 오케스트레이터.
 * 서비스 워커 등록, 서버 상태·세션 부트스트랩, 재료 DB/기록 제어 및 하위 모듈(탐색기·추천·관리자) 연결을 담당한다.
 */

import { FOOD_CATALOG as CATEGORY_DATA, ingredientNamesMatch } from "./food-catalog.js";
import { createAdminPanel } from "./home/admin-panel.js";
import { createCategoryExplorer, getDefaultExplorerSelection } from "./home/explorer.js";
import { createRecommendationView } from "./home/recommendations.js";
import { createApiClient, formatApiError } from "./shared/api-client.js";
import {
  escapeAttr,
  escapeHtml,
  formatDate,
  formatDateTime,
  formatKrw,
  formPayload,
  parseHistorySnapshot,
  scrollToStep,
  setFormLoading,
  setStatusMessage
} from "./shared/ui-utils.js";

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch((error) => {
    console.error("Service worker registration failed.", error);
  });
}

const form = document.querySelector("#recommendForm");
const ingredientsInput = document.querySelector("#ingredientsText");
const priorityNotesInput = document.querySelector("#priorityNotes");
const goalSelect = document.querySelector("#goal");
const servingsInput = document.querySelector("#servings");
const maxCookTimeSelect = document.querySelector("#maxCookTimeMinutes");
const demoButton = document.querySelector("#demoButton");
const message = document.querySelector("#message");
const recipesContainer = document.querySelector("#recipes");
const aiStatus = document.querySelector("#aiStatus");
const dbStatus = document.querySelector("#dbStatus");
const authStatus = document.querySelector("#authStatus");
const bestSavings = document.querySelector("#bestSavings");
const deliveryCost = document.querySelector("#deliveryCost");
const homeCost = document.querySelector("#homeCost");
const savingsBarFill = document.querySelector("#savingsBarFill");
const priorityIngredients = document.querySelector("#priorityIngredients");
const authEntry = document.querySelector("#authEntry");
const sessionPanel = document.querySelector("#sessionPanel");
const accountEmail = document.querySelector("#accountEmail");
const accountName = document.querySelector("#accountName");
const authMessage = document.querySelector("#authMessage");
const logoutButton = document.querySelector("#logoutButton");
const adminPanelEl = document.querySelector("#adminPanel");
const adminSummary = document.querySelector("#adminSummary");
const adminRefreshButton = document.querySelector("#adminRefreshButton");
const adminUserList = document.querySelector("#adminUserList");
const adminUserPager = document.querySelector("#adminUserPager");
const adminIpBlockList = document.querySelector("#adminIpBlockList");
const adminMessage = document.querySelector("#adminMessage");
const pantryForm = document.querySelector("#pantryForm");
const pantryList = document.querySelector("#pantryList");
const usePantryButton = document.querySelector("#usePantryButton");
const historyList = document.querySelector("#historyList");
const totalSavings = document.querySelector("#totalSavings");
const majorCategories = document.querySelector("#majorCategories");
const mediumCategories = document.querySelector("#mediumCategories");
const smallCategories = document.querySelector("#smallCategories");
const selectedIngredientSummary = document.querySelector("#selectedIngredientSummary");
const categoryRecipes = document.querySelector("#categoryRecipes");
const applyCategoryButton = document.querySelector("#applyCategoryButton");
const requestCategoryButton = document.querySelector("#requestCategoryButton");
const drillPath = document.querySelector("#drillPath");
const mediumLevel = document.querySelector("#mediumLevel");
const itemLevel = document.querySelector("#itemLevel");
const previewLevel = document.querySelector("#previewLevel");
const inputStep = document.querySelector("#step-input");
const resultsStep = document.querySelector("#step-results");
const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

const DEDUPED_GET_PATHS = new Set(["/health", "/api/admin/overview"]);

const state = {
  authenticated: false,
  user: null,
  csrfToken: null,
  guestCsrfToken: null,
  // 서버가 DB를 쓰지 않는 모드(/health의 storageMode="none")면 true. 로그인·저장 UI를 숨긴다.
  storageDisabled: false,
  latestRecommendationId: null,
  pantry: [],
  history: [],
  totalSavings: 0,
  adminOverview: null,
  adminUserPage: 1,
  explorer: getDefaultExplorerSelection()
};

// 분리 출처 배포(GitHub Pages ↔ 백엔드 API)에서도 쿠키 인증이 동작하도록 baseUrl과 credentials를 명시한다.
const { apiFetch } = createApiClient({
  baseUrl: window.NAENGTEOL_API_BASE_URL,
  credentials: "include",
  getCsrfToken: () => (state.authenticated ? state.csrfToken : state.guestCsrfToken),
  dedupeGetPaths: DEDUPED_GET_PATHS
});

const recommendations = createRecommendationView({
  elements: {
    recipesContainer,
    bestSavings,
    deliveryCost,
    homeCost,
    savingsBarFill,
    priorityIngredients
  },
  state,
  apiFetch,
  showMessage,
  refreshHistory
});

const explorer = createCategoryExplorer({
  elements: {
    majorCategories,
    mediumCategories,
    smallCategories,
    selectedIngredientSummary,
    categoryRecipes,
    applyCategoryButton,
    requestCategoryButton,
    drillPath,
    mediumLevel,
    itemLevel,
    previewLevel,
    inputStep,
    ingredientsInput,
    priorityNotesInput,
    goalSelect,
    servingsInput,
    maxCookTimeSelect
  },
  state,
  getPantryNames: () => state.pantry.map((entry) => entry.name),
  showMessage,
  onSelectRecommendation: (recommendation) => recommendations.renderRecommendation(recommendation),
  onRequestRecommendation: requestRecommendation,
  prefersReducedMotion
});

const adminPanel = createAdminPanel({
  elements: {
    adminPanel: adminPanelEl,
    adminSummary,
    adminRefreshButton,
    adminUserList,
    adminUserPager,
    adminIpBlockList,
    adminMessage
  },
  state,
  apiFetch
});

bindEvents();
explorer.render();
// 서버 상태(/health)를 먼저 확인한다. DB를 쓰지 않는 배포에서는 게스트 세션·로그인 확인을
// 건너뛰고 로그인·재료 저장·기록 칸을 숨긴다. 추천은 그대로 쓸 수 있다.
await hydrateHealth();
if (state.storageDisabled) {
  applyStorageDisabledUi();
} else {
  await hydrateGuestSession();
  await hydrateSession();
}

/**
 * 홈 화면의 계정·재료 DB·추천 폼 이벤트와 하위 모듈 이벤트를 연결한다.
 */
function bindEvents() {
  logoutButton.addEventListener("click", async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
      clearAuthState();
      renderAll();
      setAuthMessage("로그아웃되었습니다.", false);
    } catch (error) {
      setAuthMessage(formatApiError(error), true);
    }
  });

  pantryForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    await createPantryItem();
  });

  pantryList.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-delete-pantry]");
    if (!button) {
      return;
    }
    await deletePantryItem(button.dataset.deletePantry);
  });

  usePantryButton.addEventListener("click", () => {
    const names = state.pantry.map((item) => item.name);
    if (names.length) {
      ingredientsInput.value = names.join(", ");
      setAuthMessage("저장된 재료를 입력란에 반영했습니다.", false);
    }
  });

  demoButton.addEventListener("click", () => {
    ingredientsInput.value = "계란, 김치, 두부, 밥, 대파";
    priorityNotesInput.value = "두부 유통기한 임박";
    goalSelect.value = "save_money";
    servingsInput.value = "1";
    maxCookTimeSelect.value = "20";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await requestRecommendation();
  });

  explorer.bindEvents();
  adminPanel.bindEvents();
}

/**
 * 비로그인 사용자를 위한 게스트 세션 쿠키와 CSRF 토큰을 발급받는다.
 */
async function hydrateGuestSession() {
  try {
    const data = await apiFetch("/api/guest/session", {
      method: "POST",
      body: "{}",
      csrfToken: null
    });
    state.guestCsrfToken = data.csrfToken;
  } catch (error) {
    showMessage(formatApiError(error), true);
  }
}

/**
 * /health 상태 표시를 서비스 점검 필요 상태로 갱신한다.
 */
function setHealthUnavailable() {
  aiStatus.textContent = "서비스 연결 확인 필요";
  aiStatus.className = "status-pill fallback";
  dbStatus.textContent = "DB 연결 불가";
  dbStatus.className = "status-pill fallback";
}

/**
 * 서버 /health를 조회해 AI·DB 준비 상태와 storageMode를 반영한다.
 * DEDUPED_GET_PATHS 정책을 따르도록 apiFetch("/health")를 사용한다.
 */
async function hydrateHealth() {
  try {
    const data = await apiFetch("/health");
    if (!data.ok) {
      setHealthUnavailable();
      return;
    }

    state.storageDisabled = data.storageMode === "none";
    const aiReady = Boolean(data.groqConfigured || data.aiConfigured);
    aiStatus.textContent = aiReady ? "Groq 연결 준비" : "Fallback 데모 모드";
    aiStatus.className = `status-pill ${aiReady ? "ready" : "fallback"}`;

    if (state.storageDisabled) {
      dbStatus.textContent = "저장 없이 사용";
      dbStatus.className = "status-pill ready";
      return;
    }

    const dbReady = data.localDbConfigured || data.supabaseDatabaseConfigured;
    dbStatus.textContent = data.supabaseDatabaseConfigured
      ? "Supabase DB 준비"
      : data.supabaseConfigured
        ? "Supabase 로그 준비"
        : "로컬 DB 준비";
    dbStatus.className = `status-pill ${dbReady ? "ready" : "fallback"}`;
  } catch (error) {
    // 503 등 HTTP 응답 오류는 DB 연결 불가로, 네트워크 연결 실패는 정적 데모 상태로 구분한다.
    if (typeof error?.status === "number") {
      setHealthUnavailable();
      return;
    }
    aiStatus.textContent = "정적 데모 모드";
    aiStatus.className = "status-pill fallback";
    dbStatus.textContent = "서버 연결 불가";
    dbStatus.className = "status-pill fallback";
  }
}

/**
 * DB를 쓰지 않는 모드에서 '내 냉장고 관리' 구분선과 저장·계정·관리자 패널을 모두 숨긴다.
 */
function applyStorageDisabledUi() {
  for (const selector of ["[data-storage-only]", ".step-divider-quiet", ".auth-panel", ".pantry-panel", ".history-panel", "#adminPanel"]) {
    document.querySelectorAll(selector).forEach((element) => element.classList.add("hidden"));
  }
}

/**
 * 현재 로그인 세션을 확인하고 보호된 데이터 또는 게스트 재료 목록을 불러온다.
 */
async function hydrateSession() {
  try {
    const data = await apiFetch("/api/auth/session");
    if (data.authenticated) {
      applyAuthState(data);
      await hydrateProtectedData();
    } else {
      clearAuthState();
      await refreshPantry();
    }
  } catch {
    clearAuthState();
  }
  renderAll();
}

/**
 * 로그인된 사용자의 재료 DB, 선택 기록, 관리자 개요를 병렬로 불러온다.
 */
async function hydrateProtectedData() {
  if (!state.authenticated) {
    return;
  }

  const [pantry, history] = await Promise.all([
    apiFetch("/api/pantry"),
    apiFetch("/api/recommendations?limit=8")
  ]);

  state.pantry = pantry.items || [];
  state.history = history.logs || [];
  state.totalSavings = history.totalSavings || 0;

  await adminPanel.hydrateOverview();
}

/**
 * 재료 DB 폼 입력을 서버에 저장하고 목록을 새로고침한다.
 */
async function createPantryItem() {
  const payload = formPayload(pantryForm);
  setFormLoading(pantryForm, true);
  try {
    await apiFetch("/api/pantry", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    pantryForm.reset();
    await refreshPantry();
    setAuthMessage(
      state.authenticated
        ? "재료가 저장되었습니다."
        : "게스트 재료가 저장되었습니다. 다른 기기와 동기화하려면 내 정보에서 로그인하세요.",
      false
    );
  } catch (error) {
    setAuthMessage(formatApiError(error), true);
  } finally {
    setFormLoading(pantryForm, false);
  }
}

/**
 * 재료 DB에서 선택한 항목을 삭제하고 목록을 새로고침한다.
 */
async function deletePantryItem(itemId) {
  try {
    await apiFetch(`/api/pantry/${encodeURIComponent(itemId)}`, { method: "DELETE" });
    await refreshPantry();
    setAuthMessage("재료를 삭제했습니다.", false);
  } catch (error) {
    setAuthMessage(formatApiError(error), true);
  }
}

/**
 * 저장된 재료 목록을 다시 조회해 화면을 갱신한다.
 */
async function refreshPantry() {
  const data = await apiFetch("/api/pantry");
  state.pantry = data.items || [];
  renderPantry();
}

/**
 * 로그인 사용자의 선택 기록과 누적 절약 금액을 다시 조회해 화면을 갱신한다.
 */
async function refreshHistory() {
  const data = await apiFetch("/api/recommendations?limit=8");
  state.history = data.logs || [];
  state.totalSavings = data.totalSavings || 0;
  renderHistory();
}

/**
 * 입력한 재료와 조건으로 /api/recommend에 레시피 추천을 요청한다.
 */
async function requestRecommendation() {
  // setFormLoading이 필드를 비활성화하기 전에 폼 값을 먼저 읽는다.
  const payload = formPayload(form);
  const ingredientsText = String(payload.ingredientsText || "");
  const preferences = {
    goal: payload.goal,
    servings: Number(payload.servings),
    maxCookTimeMinutes: Number(payload.maxCookTimeMinutes),
    priorityNotes: payload.priorityNotes
  };

  if (!ingredientsText.trim()) {
    showMessage("재료를 한 가지 이상 입력해 주세요.", true);
    return;
  }

  setFormLoading(form, true, "냉장고 털이 중");
  try {
    const data = await apiFetch("/api/recommend", {
      method: "POST",
      body: JSON.stringify({ ingredientsText, preferences })
    });

    recommendations.renderRecommendation(data);
    // 톱다운 흐름: 결과가 나오면 다음 단계(3. 메뉴 보기)로 내려간다.
    scrollToStep(resultsStep, { force: true, prefersReducedMotion });
    if (state.authenticated) {
      await refreshHistory();
    }
  } catch (error) {
    recipesContainer.innerHTML = "";
    showMessage(formatApiError(error), true);
  } finally {
    setFormLoading(form, false, "냉장고 털이 중");
  }
}

/**
 * 인증 응답을 상태에 반영한다.
 */
function applyAuthState(data) {
  state.authenticated = Boolean(data.authenticated);
  state.user = data.user || null;
  state.csrfToken = data.csrfToken || null;
}

/**
 * 로그아웃 또는 비인증 시 계정·보유 재료·관리자 상태를 초기화한다.
 */
function clearAuthState() {
  state.authenticated = false;
  state.user = null;
  state.csrfToken = null;
  state.pantry = [];
  state.history = [];
  state.totalSavings = 0;
  state.adminOverview = null;
  state.adminUserPage = 1;
}

/**
 * 계정, 관리자, 재료 DB, 선택 기록 패널을 한 번에 다시 그린다.
 */
function renderAll() {
  renderAuth();
  adminPanel.render();
  renderPantry();
  renderHistory();
}

/**
 * 상단 상태 배지와 계정 패널의 로그인 상태를 렌더링한다.
 */
function renderAuth() {
  authEntry.classList.toggle("hidden", state.authenticated);
  sessionPanel.classList.toggle("hidden", !state.authenticated);

  if (state.authenticated && state.user) {
    authStatus.textContent = `${state.user.email} 로그인`;
    authStatus.className = "status-pill ready";
    accountEmail.textContent = state.user.email;
    accountName.textContent = [state.user.displayName, state.user.role === "admin" ? "Admin" : ""]
      .filter(Boolean)
      .join(" · ");
  } else {
    authStatus.textContent = "비로그인";
    authStatus.className = "status-pill fallback";
    accountEmail.textContent = "-";
    accountName.textContent = "";
  }
}

/**
 * 저장된 재료 목록과 '재료 입력에 반영' 버튼 활성 상태를 렌더링한다.
 */
function renderPantry() {
  usePantryButton.disabled = state.pantry.length === 0;
  pantryList.innerHTML = "";

  if (!state.pantry.length) {
    pantryList.innerHTML = '<span class="empty-state">아직 저장된 재료가 없습니다.</span>';
    return;
  }

  for (const item of state.pantry) {
    const row = document.createElement("div");
    row.className = "data-row";
    const expiresLabel = formatDate(item.expiresAt);
    const meta = [item.quantity, expiresLabel ? `소비 기한 ${expiresLabel}` : ""]
      .filter(Boolean)
      .join(" · ");
    row.innerHTML = `
      <div>
        <strong>${renderIngredientLink(item.name)}</strong>
        <span>${escapeHtml(meta || "수량 미입력")}</span>
      </div>
      <button type="button" class="text-button" data-delete-pantry="${escapeAttr(item.id)}">삭제</button>
    `;
    pantryList.append(row);
  }
}

/**
 * 로그인 사용자의 냉장고 털기(메뉴 선택) 기록과 누적 절약 금액을 렌더링한다.
 */
function renderHistory() {
  totalSavings.textContent = formatKrw(state.totalSavings);
  historyList.innerHTML = "";

  if (!state.authenticated) {
    historyList.innerHTML = '<span class="empty-state">로그인 후 냉장고 털기 기록이 저장됩니다.</span>';
    return;
  }

  if (!state.history.length) {
    historyList.innerHTML = '<span class="empty-state">저장된 냉장고 털기 기록이 없습니다.</span>';
    return;
  }

  for (const entry of state.history) {
    const { title, savings } = parseHistorySnapshot(entry);
    const row = document.createElement("div");
    row.className = "data-row history-row";
    row.innerHTML = `
      <div>
        <strong>${escapeHtml(title || "털어낸 메뉴")}</strong>
        <span>${escapeHtml(formatDateTime(entry.createdAt))} · ${formatKrw(savings)} 절약</span>
      </div>
    `;
    historyList.append(row);
  }
}

/**
 * 재료 이름이 카탈로그 도감 항목과 일치하면 상세 페이지 링크로 감싼다.
 */
function renderIngredientLink(name) {
  const item = findCatalogItemByIngredientName(name);
  return item
    ? `<a class="text-link" href="./ingredient.html?id=${encodeURIComponent(item.id)}">${escapeHtml(name)}</a>`
    : escapeHtml(name);
}

/**
 * 카탈로그에서 재료 이름 또는 별칭이 일치하는 항목을 찾는다.
 */
function findCatalogItemByIngredientName(name) {
  return CATEGORY_DATA.flatMap((major) => major.children)
    .flatMap((medium) => medium.items)
    .find((item) => [item.name, ...item.aliases].some((candidate) => ingredientNamesMatch(candidate, name))) || null;
}

function setAuthMessage(text, isError) {
  setStatusMessage(authMessage, text, isError);
}

function showMessage(text, isError) {
  setStatusMessage(message, text, isError);
}
