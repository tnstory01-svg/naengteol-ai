/**
 * 홈 화면 메인 오케스트레이터.
 * 서비스 워커 등록, 서버 상태·세션 부트스트랩, 재료 DB/기록 제어 및 하위 모듈(탐색기·추천·관리자) 연결을 담당한다.
 *
 * [UX 원칙 — DESIGN.md "사용자를 번거롭게 하지 않는 5원칙"]
 * - No Memorizing: 담은 재료는 1단계 안의 "담은 재료" 칸에 늘 보이고, 마지막에 담은 재료·조리 시간은 이 기기에 기억한다.
 *   입력란이 비어 있으면 저장해 둔 냉장고 재료를 자동으로 채운다.
 * - No Change: 재료를 담아도 사용자가 정한 조건(조리 시간 등)과 적어 둔 내용을 덮어쓰지 않는다.
 * - No Misguidance: 눌러도 실패하는 버튼을 만들지 않고, 재료를 지우면 "되돌리기"를 준다.
 * - No Useless Info: 서버·DB·AI 상태 배지는 없앴다. 문제가 있을 때만 사용자 말로 알린다.
 * - No Forced Choice: 재료 칩은 "담기/빼기" 한 동작뿐이고, 2단계 조건은 건너뛰고 바로 메뉴를 찾을 수 있다.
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
  isFirstTime,
  parseHistorySnapshot,
  readLocalJson,
  replayAnimation,
  scrollToStep,
  setFormLoading,
  setStatusMessage,
  showUndoMessage,
  splitIngredientText,
  writeLocalJson
} from "./shared/ui-utils.js";

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch((error) => {
    console.error("Service worker registration failed.", error);
  });
}

const form = document.querySelector("#recommendForm");
const ingredientsInput = document.querySelector("#ingredientsText");
const maxCookTimeSelect = document.querySelector("#maxCookTimeMinutes");
const demoButton = document.querySelector("#demoButton");
const message = document.querySelector("#message");
const recipesContainer = document.querySelector("#recipes");
const serviceNotice = document.querySelector("#serviceNotice");
const reportPanel = document.querySelector("#reportPanel");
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
const pantryStatus = document.querySelector("#pantryStatus");
const usePantryButton = document.querySelector("#usePantryButton");
const historyList = document.querySelector("#historyList");
const totalSavings = document.querySelector("#totalSavings");
const majorCategories = document.querySelector("#majorCategories");
const mediumCategories = document.querySelector("#mediumCategories");
const smallCategories = document.querySelector("#smallCategories");
const requestCategoryButton = document.querySelector("#requestCategoryButton");
const drillPath = document.querySelector("#drillPath");
const mediumLevel = document.querySelector("#mediumLevel");
const itemLevel = document.querySelector("#itemLevel");
const pickedList = document.querySelector("#pickedList");
const pickedCount = document.querySelector("#pickedCount");
const pickedSource = document.querySelector("#pickedSource");
const pickedStatus = document.querySelector("#pickedStatus");
const clearPickedButton = document.querySelector("#clearPickedButton");
const resultsStep = document.querySelector("#step-results");
const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

const DEDUPED_GET_PATHS = new Set(["/health", "/api/admin/overview"]);
// 마지막에 담은 재료와 조리 시간을 이 기기에 기억해, 다시 열었을 때 처음부터 고르지 않게 한다.
const LAST_REQUEST_KEY = "naengteol:last-request";
const DEMO_INGREDIENTS = "계란, 김치, 두부, 밥, 대파";

const state = {
  authenticated: false,
  user: null,
  csrfToken: null,
  guestCsrfToken: null,
  // 서버가 DB를 쓰지 않는 모드(/health의 storageMode="none")면 true. 로그인·저장 UI를 숨긴다.
  storageDisabled: false,
  // AI 추천이 켜진 서버면 true. 이때만 결과에 반영되는 조건(목표·인분·먼저 처리할 재료)을 보여 준다.
  aiReady: false,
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
    reportPanel,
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
    drillPath,
    mediumLevel,
    itemLevel
  },
  state,
  isPicked: (name) => readIngredients().some((entry) => ingredientNamesMatch(entry, name)),
  onToggleIngredient: toggleIngredient,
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
restoreLastRequest();
explorer.render();
renderPicked();
// 서버 상태(/health)를 먼저 확인한다. DB를 쓰지 않는 배포에서는 게스트 세션·로그인 확인을
// 건너뛰고 로그인·재료 저장·기록 칸을 숨긴다. 추천은 그대로 쓸 수 있다.
await hydrateHealth();
if (state.storageDisabled) {
  applyStorageDisabledUi();
} else {
  await hydrateGuestSession();
  await hydrateSession();
  fillFromPantryIfEmpty();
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

  // 저장한 재료를 지금 담은 재료에 "더한다". 이미 적어 둔 재료는 지우지 않는다(No Change).
  usePantryButton.addEventListener("click", () => {
    const added = addIngredients(state.pantry.map((item) => item.name));
    setPickedStatus(added ? `저장한 재료 ${added}개를 담았습니다.` : "저장한 재료는 이미 모두 담겨 있습니다.");
  });

  // 예시 재료는 입력란이 비어 있을 때만 보이고, 재료만 채운다(조건은 건드리지 않음).
  demoButton.addEventListener("click", () => {
    if (readIngredients().length) {
      return;
    }
    writeIngredients(splitIngredientText(DEMO_INGREDIENTS));
  });

  ingredientsInput.addEventListener("input", () => {
    pickedSource.hidden = true;
    renderPicked();
  });
  maxCookTimeSelect.addEventListener("change", saveLastRequest);

  pickedList.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-remove-ingredient]");
    if (chip) {
      toggleIngredient(chip.dataset.removeIngredient);
    }
  });

  clearPickedButton.addEventListener("click", () => {
    const previous = readIngredients();
    writeIngredients([]);
    showUndoMessage(pickedStatus, `담은 재료 ${previous.length}개를 비웠습니다.`, () => writeIngredients(previous));
  });

  requestCategoryButton.addEventListener("click", requestRecommendation);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await requestRecommendation();
  });

  explorer.bindEvents();
  adminPanel.bindEvents();
}

/* ───────────── 담은 재료(입력란이 유일한 원본) ───────────── */

function readIngredients() {
  return splitIngredientText(ingredientsInput.value);
}

/**
 * 담은 재료를 입력란에 쓰고, 담은 재료 칸·탐색기 ✓ 표시·버튼 상태를 함께 맞춘다.
 */
function writeIngredients(list) {
  ingredientsInput.value = list.join(", ");
  pickedSource.hidden = true;
  renderPicked();
}

/**
 * 재료를 담거나(없으면) 뺀다(있으면). 별칭(달걀=계란)도 같은 재료로 본다.
 */
function toggleIngredient(name) {
  const current = readIngredients();
  const exists = current.some((entry) => ingredientNamesMatch(entry, name));
  writeIngredients(exists ? current.filter((entry) => !ingredientNamesMatch(entry, name)) : [...current, name]);
  if (!exists) {
    replayAnimation(pickedList.lastElementChild, "field-flash", prefersReducedMotion);
  }
}

/**
 * 여러 재료를 이미 담긴 것과 겹치지 않게 더한다. 실제로 더한 개수를 돌려준다.
 */
function addIngredients(names) {
  const current = readIngredients();
  const additions = names.filter((name) => name && !current.some((entry) => ingredientNamesMatch(entry, name)));
  if (additions.length) {
    writeIngredients([...current, ...additions]);
  }
  return additions.length;
}

function renderPicked() {
  const list = readIngredients();
  pickedCount.textContent = String(list.length);
  pickedList.replaceChildren();
  if (!list.length) {
    const empty = document.createElement("span");
    empty.className = "empty-state";
    empty.textContent = "위에서 재료를 누르면 여기에 담겨요. 직접 적어도 됩니다.";
    pickedList.append(empty);
  }
  for (const name of list) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip picked-chip";
    chip.dataset.removeIngredient = name;
    chip.setAttribute("aria-label", `${name} 빼기`);
    chip.innerHTML = `${escapeHtml(name)}<span aria-hidden="true">×</span>`;
    pickedList.append(chip);
  }
  clearPickedButton.hidden = list.length === 0;
  requestCategoryButton.disabled = list.length === 0;
  demoButton.hidden = list.length > 0;
  explorer.syncPicked();
  saveLastRequest();
}

function setPickedStatus(text) {
  setStatusMessage(pickedStatus, text, false);
}

function saveLastRequest() {
  writeLocalJson(LAST_REQUEST_KEY, {
    ingredients: readIngredients(),
    maxCookTimeMinutes: maxCookTimeSelect.value
  });
}

/**
 * 지난번에 담은 재료와 조리 시간을 되살린다. 다시 열 때마다 처음부터 고르지 않게 한다.
 */
function restoreLastRequest() {
  const saved = readLocalJson(LAST_REQUEST_KEY, null);
  if (!saved || typeof saved !== "object") {
    return;
  }
  if ([...maxCookTimeSelect.options].some((option) => option.value === String(saved.maxCookTimeMinutes))) {
    maxCookTimeSelect.value = String(saved.maxCookTimeMinutes);
  }
  const names = Array.isArray(saved.ingredients) ? splitIngredientText(saved.ingredients.join(",")) : [];
  if (names.length && !readIngredients().length) {
    ingredientsInput.value = names.join(", ");
    pickedSource.textContent = "지난번에 담은 재료예요. 필요 없는 재료는 눌러서 빼세요.";
    pickedSource.hidden = false;
  }
}

/**
 * 입력란이 비어 있고 저장해 둔 냉장고 재료가 있으면 그 재료로 채운다.
 */
function fillFromPantryIfEmpty() {
  if (readIngredients().length || !state.pantry.length) {
    return;
  }
  writeIngredients(splitIngredientText(state.pantry.map((item) => item.name).join(",")));
  pickedSource.textContent = "저장해 둔 냉장고 재료를 담아 두었어요. 필요 없는 재료는 눌러서 빼세요.";
  pickedSource.hidden = false;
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
    // 서버 문제를 이미 위에서 알렸다면 같은 내용을 한 번 더 띄우지 않는다.
    if (serviceNotice.hidden) {
      showMessage(formatApiError(error), true);
    }
  }
}

/**
 * 서버에 문제가 있을 때만 사용자 말로 알린다. 평소(정상)에는 아무것도 보여 주지 않는다.
 */
function showServiceNotice(text) {
  serviceNotice.textContent = text;
  serviceNotice.hidden = !text;
}

/**
 * 서버 /health를 조회해 storageMode(저장 사용 여부)와 AI 사용 여부를 반영한다.
 * DEDUPED_GET_PATHS 정책을 따르도록 apiFetch("/health")를 사용한다.
 */
async function hydrateHealth() {
  try {
    const data = await apiFetch("/health");
    if (!data.ok) {
      showServiceNotice("서버 점검 중이라 재료 저장과 기록이 잠시 안 될 수 있어요.");
      return;
    }
    state.storageDisabled = data.storageMode === "none";
    state.aiReady = Boolean(data.groqConfigured || data.aiConfigured);
    // AI가 켜져 있을 때만 결과에 반영되는 조건을 보여 준다. 반영되지 않는 칸은 채우게 하지 않는다.
    document.querySelectorAll("[data-ai-option]").forEach((element) => {
      element.hidden = !state.aiReady;
    });
  } catch (error) {
    // 503 등 HTTP 응답 오류는 저장 기능 문제로, 네트워크 연결 실패는 서버 연결 문제로 구분해 알린다.
    showServiceNotice(typeof error?.status === "number"
      ? "서버 점검 중이라 재료 저장과 기록이 잠시 안 될 수 있어요."
      : "서버에 연결하지 못했어요. 인터넷 연결을 확인한 뒤 새로고침해 주세요.");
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
    // 로그인 권유는 이 브라우저에서 처음 한 번만 붙인다.
    const loginHint = !state.authenticated && isFirstTime("naengteol:hint:pantry-login")
      ? " 다른 기기에서도 보려면 내 정보에서 로그인하세요."
      : "";
    setPantryStatus(`${payload.name}을(를) 저장했습니다.${loginHint}`, false);
  } catch (error) {
    setPantryStatus(formatApiError(error), true);
  } finally {
    setFormLoading(pantryForm, false);
  }
}

/**
 * 재료 DB에서 선택한 항목을 삭제하고, 실수로 지웠을 때 되살릴 수 있게 "되돌리기"를 준다.
 */
async function deletePantryItem(itemId) {
  const removed = state.pantry.find((item) => String(item.id) === String(itemId));
  try {
    await apiFetch(`/api/pantry/${encodeURIComponent(itemId)}`, { method: "DELETE" });
    await refreshPantry();
    if (!removed) {
      setPantryStatus("재료를 삭제했습니다.", false);
      return;
    }
    showUndoMessage(pantryStatus, `${removed.name}을(를) 삭제했습니다.`, async () => {
      try {
        await apiFetch("/api/pantry", {
          method: "POST",
          body: JSON.stringify({ name: removed.name, quantity: removed.quantity || "", expiresAt: removed.expiresAt || "" })
        });
        await refreshPantry();
        setPantryStatus(`${removed.name}을(를) 되살렸습니다.`, false);
      } catch (error) {
        setPantryStatus(formatApiError(error), true);
      }
    });
  } catch (error) {
    setPantryStatus(formatApiError(error), true);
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
    setPickedStatus("재료를 한 가지 이상 담거나 적어 주세요.");
    ingredientsInput.focus();
    return;
  }

  // 결과를 기다리는 동안 같은 요청을 두 번 보내지 않도록 1단계 버튼도 잠근다.
  requestCategoryButton.disabled = true;
  setFormLoading(form, true, "냉장고 털이 중");
  try {
    const data = await apiFetch("/api/recommend", {
      method: "POST",
      body: JSON.stringify({ ingredientsText, preferences })
    });

    recommendations.renderRecommendation(data);
    saveLastRequest();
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
    requestCategoryButton.disabled = readIngredients().length === 0;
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
    accountEmail.textContent = state.user.email;
    accountName.textContent = [state.user.displayName, state.user.role === "admin" ? "Admin" : ""]
      .filter(Boolean)
      .join(" · ");
  } else {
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

function setPantryStatus(text, isError) {
  setStatusMessage(pantryStatus, text, isError);
}

function showMessage(text, isError) {
  setStatusMessage(message, text, isError);
}
