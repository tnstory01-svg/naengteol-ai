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
 *
 * [긍정적 요소 — DESIGN.md "사용자를 배려하는 4원칙"]
 * - Care about Users: 찾은 메뉴와 고른 메뉴를 이 탭에 기억해, 도감·생활도구에 다녀와도 결과가 그대로 있다.
 *   인사말은 지금 시간(아침·점심·저녁·늦은 밤)에 맞춘다.
 * - Look ahead: 소비 기한이 임박한 재료를 먼저 알려 주고 담기를 제안한다. 기한 없이 저장하면 권장 소비 기한을
 *   한 번에 넣을 수 있게 제안한다. 재료 이름은 도감 이름으로 자동 완성된다.
 * - Common sense: 기한이 지난 재료는 자동으로 담지 않는다. "계란 김치 밥"처럼 띄어 써도, "계란 2개"처럼 수량을
 *   붙여도 재료로 알아듣는다. Ctrl(⌘)+Enter로 바로 메뉴를 찾는다.
 * - Adapt to the context: 재료 도감에서 "냉장고 털기에 담기"로 들어오면(?add=) 그 재료를 담은 채로 시작한다.
 */

import { FOOD_CATALOG as CATEGORY_DATA, getCatalogIngredientNames, ingredientNamesMatch } from "./food-catalog.js";
import { createAdminPanel } from "./home/admin-panel.js";
import { createCategoryExplorer, getDefaultExplorerSelection } from "./home/explorer.js";
import { createRecommendationView } from "./home/recommendations.js";
import { createApiClient, formatApiError } from "./shared/api-client.js";
import { createAuthModal, isPlainClick } from "./shared/auth-modal.js";
import {
  createLocalPantryItem,
  deleteLocalPantryItem,
  getLocalSession,
  listLocalHistory,
  listLocalPantry,
  logoutLocalAccount,
  updateLocalPantryItem
} from "./shared/local-account.js";
import { hydrateSecurityNotices } from "./shared/security-notice.js";
import {
  daysUntil,
  dueLabel,
  escapeAttr,
  escapeHtml,
  formatDate,
  formatDateTime,
  formatKrw,
  formPayload,
  isFirstTime,
  parseHistorySnapshot,
  readLocalJson,
  readSessionJson,
  replayAnimation,
  scrollToStep,
  setFormLoading,
  setStatusMessage,
  showActionMessage,
  showUndoMessage,
  splitIngredientText,
  uniqueValues,
  writeLocalJson,
  writeSessionJson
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
const authLocalNotice = document.querySelector("#authLocalNotice");
const guestModeBadge = document.querySelector("#guestModeBadge");
const accountButton = document.querySelector("#accountButton");
const pantryGuestNote = document.querySelector("#pantryGuestNote");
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
const adminBreachForm = document.querySelector("#breachForm");
const adminBreachList = document.querySelector("#adminBreachList");
const breachNoticeBanner = document.querySelector("#breachNoticeBanner");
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
const pickedTray = document.querySelector("#pickedTray");
const expiringHint = document.querySelector("#expiringHint");
const heroTitle = document.querySelector(".hero h1");
const ingredientNameOptions = document.querySelector("#ingredientNameOptions");
const resultsStep = document.querySelector("#step-results");
const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

const DEDUPED_GET_PATHS = new Set(["/health", "/api/admin/overview"]);
// 마지막에 담은 재료와 조리 시간을 이 기기에 기억해, 다시 열었을 때 처음부터 고르지 않게 한다.
const LAST_REQUEST_KEY = "naengteol:last-request";
const DEMO_INGREDIENTS = "계란, 김치, 두부, 밥, 대파";
// 이 탭에서 마지막으로 찾은 메뉴와 고른 메뉴. 다른 화면에 다녀와도 결과가 그대로 있게 한다.
const LAST_RESULT_KEY = "naengteol:last-result";
// 소비 기한이 이만큼 남았으면 "곧 끝나요"로 먼저 알린다.
const EXPIRING_SOON_DAYS = 2;
const CATALOG_INGREDIENT_NAMES = getCatalogIngredientNames();
const STORAGE_METHOD_LABELS = Object.freeze({ refrigerated: "냉장", frozen: "냉동", room_temp: "실온" });
// "계란 2개"의 "2개"처럼 수량만 있는 조각은 재료로 보지 않는다.
const QUANTITY_ONLY = /^[\d.,/]+\s*(개|g|kg|ml|l|팩|봉|봉지|인분|모|알|줄|장|컵|큰술|작은술|캔|병|단|쪽|포기)?$/i;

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
  adminBreaches: [],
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
  refreshHistory,
  promptLoginIfNeeded,
  onRecipeSelected: rememberSelectedRecipe
});

const authModal = createAuthModal({
  apiFetch,
  isLocalMode: () => state.storageDisabled,
  getGuestCsrfToken: () => state.guestCsrfToken,
  ensureGuestSession: async () => {
    if (!state.storageDisabled && !state.guestCsrfToken) {
      await hydrateGuestSession();
    }
    return state.guestCsrfToken;
  },
  onAuthenticated: handleModalAuthenticated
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
    adminBreachForm,
    adminBreachList,
    adminMessage
  },
  state,
  apiFetch,
  onSecurityNoticeChanged: () => hydrateSecurityNotices({ container: breachNoticeBanner, apiFetch })
});

bindEvents();
greetByMealTime();
fillIngredientNameOptions();
restoreLastRequest();
const addedFromCatalog = applyAddFromUrl();
explorer.render();
renderPicked();
restoreLastResult();
if (addedFromCatalog) {
  // 도감에서 담아 왔으면 담은 재료 칸을 바로 보여 준다.
  requestAnimationFrame(() => scrollToStep(pickedTray, { force: true, prefersReducedMotion }));
}
// 서버 상태(/health)를 먼저 확인한다.
// 서버 저장이 꺼져 있거나 연결 불가면 로그인·재료·기록을 숨기지 않고 이 브라우저 로컬 연결 모드로 동작한다.
await hydrateHealth();
await hydrateSecurityNotices({ container: breachNoticeBanner, apiFetch });
if (state.storageDisabled) {
  applyLocalOnlyUi();
  await hydrateSession();
  fillFromPantryIfEmpty();
} else {
  if (authLocalNotice) {
    authLocalNotice.hidden = true;
  }
  await hydrateGuestSession();
  await hydrateSession();
  fillFromPantryIfEmpty();
}

/**
 * 홈 화면의 계정·재료 DB·추천 폼 이벤트와 하위 모듈 이벤트를 연결한다.
 */
function bindEvents() {
  accountButton.addEventListener("click", (event) => {
    if (state.authenticated || !isPlainClick(event)) {
      return;
    }
    event.preventDefault();
    authModal.open({
      mode: "login",
      eyebrow: "게스트 모드",
      title: "로그인",
      subtitle: "계정으로 냉장고 재료와 털기 기록을 이어서 관리하세요."
    });
  });

  authEntry.addEventListener("click", (event) => {
    const link = event.target.closest("[data-auth-link]");
    if (!link || !isPlainClick(event)) {
      return;
    }
    event.preventDefault();
    const kind = link.dataset.authLink === "register" ? "register" : "login";
    authModal.open({
      mode: kind,
      eyebrow: "게스트 모드",
      title: kind === "register" ? "회원가입" : "로그인",
      subtitle: "계정으로 냉장고 재료와 털기 기록을 이어서 관리하세요."
    });
  });

  historyList.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-open-auth-modal]");
    if (!trigger) {
      return;
    }
    authModal.open({
      mode: "login",
      eyebrow: "게스트 모드",
      title: "로그인하고 털기 기록을 확인하세요",
      subtitle: "선택한 메뉴 기록과 누적 예상 절약 금액을 한눈에 볼 수 있어요."
    });
  });

  logoutButton.addEventListener("click", async () => {
    try {
      if (state.storageDisabled) {
        logoutLocalAccount();
        clearAuthState();
        state.pantry = listLocalPantry(null).items || [];
      } else {
        await apiFetch("/api/auth/logout", { method: "POST" });
        clearAuthState();
        await hydrateGuestSession();
        try {
          const pantry = await apiFetch("/api/pantry");
          state.pantry = pantry.items || [];
        } catch {
          state.pantry = [];
        }
      }
      authModal.clearGuestContinue();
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
  // 여러 줄 입력란에서도 Ctrl(⌘)+Enter로 바로 메뉴를 찾는다.
  ingredientsInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  // 곧 기한이 끝나는 재료를 한 번에 담는다.
  expiringHint.addEventListener("click", (event) => {
    if (!event.target.closest("[data-add-expiring]")) {
      return;
    }
    const names = expiringItems().map((item) => item.name);
    const added = addIngredients(names);
    setPickedStatus(added ? `기한이 임박한 재료 ${added}개를 담았습니다.` : "기한이 임박한 재료는 이미 담겨 있습니다.");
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
  return parseIngredientInput(ingredientsInput.value);
}

/**
 * 사람이 적는 방식 그대로 재료를 알아듣는다.
 * - 쉼표·줄바꿈·가운뎃점·빗금으로 나눈다.
 * - 쉼표 없이 띄어 쓴 "계란 김치 밥"은 나눠 읽되, "냉동 만두"처럼 도감에 있는 이름은 한 재료로 둔다.
 * - "2개" 같은 수량만 있는 조각은 뺀다.
 */
function parseIngredientInput(text) {
  const tokens = splitIngredientText(String(text ?? "").replace(/[·/、]/g, ","));
  return uniqueValues(tokens.flatMap((token) => {
    if (!/\s/.test(token) || isCatalogName(token)) {
      return [token];
    }
    return mergeCatalogWords(token.split(/\s+/).filter((part) => part && !QUANTITY_ONLY.test(part)));
  }).filter((token) => token && !QUANTITY_ONLY.test(token)));
}

function isCatalogName(value) {
  return CATALOG_INGREDIENT_NAMES.some((name) => ingredientNamesMatch(name, value));
}

/**
 * 띄어 쓴 낱말 중 이어 붙이면 도감 재료가 되는 두 낱말("냉동 만두")은 한 재료로 묶는다.
 */
function mergeCatalogWords(words) {
  const result = [];
  for (let index = 0; index < words.length; index += 1) {
    const pair = index + 1 < words.length ? `${words[index]} ${words[index + 1]}` : "";
    if (pair && isCatalogName(pair)) {
      result.push(pair);
      index += 1;
    } else {
      result.push(words[index]);
    }
  }
  return result;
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
  renderExpiringHint();
  saveLastRequest();
}

/* ───────────── 배려: 시간·기한·이어 보기 ───────────── */

/**
 * 인사말을 지금 끼니 시간에 맞춘다.
 */
function greetByMealTime(now = new Date()) {
  const hour = now.getHours();
  const label = hour >= 5 && hour < 10
    ? "오늘 아침"
    : hour >= 10 && hour < 15
      ? "오늘 점심"
      : hour >= 15 && hour < 21
        ? "오늘 저녁"
        : "늦은 밤";
  heroTitle.innerHTML = `${label}, 냉장고에<br />뭐가 남았나요?`;
}

/**
 * 재료 저장 칸에 도감 재료 이름 자동 완성을 붙인다(오타·다른 이름 방지).
 */
function fillIngredientNameOptions() {
  ingredientNameOptions.replaceChildren(...CATALOG_INGREDIENT_NAMES.map((name) => {
    const option = document.createElement("option");
    option.value = name;
    return option;
  }));
}

/**
 * 저장한 재료 중 소비 기한이 오늘~EXPIRING_SOON_DAYS일 안에 끝나는 것(가까운 순). 이미 지난 것은 뺀다.
 */
function expiringItems() {
  return state.pantry
    .map((item) => ({ ...item, days: daysUntil(item.expiresAt) }))
    .filter((item) => item.days !== null && item.days >= 0 && item.days <= EXPIRING_SOON_DAYS)
    .sort((left, right) => left.days - right.days);
}

/**
 * 담은 재료 칸 위에 "곧 기한이 끝나는 재료"를 먼저 알려 주고, 아직 안 담았으면 한 번에 담기를 제안한다.
 */
function renderExpiringHint() {
  const soon = expiringItems();
  if (!soon.length) {
    expiringHint.hidden = true;
    expiringHint.replaceChildren();
    return;
  }
  const picked = readIngredients();
  const notPicked = soon.filter((item) => !picked.some((entry) => ingredientNamesMatch(entry, item.name)));
  const names = soon.map((item) => `${escapeHtml(item.name)}(${dueLabel(item.days)})`).join(", ");
  expiringHint.innerHTML = notPicked.length
    ? `<span>곧 기한이 끝나요: ${names}</span> <button type="button" class="undo-button" data-add-expiring>먼저 담기</button>`
    : `<span>곧 기한이 끝나는 ${names}이(가) 담겨 있어요. 이 재료를 쓰는 메뉴부터 골라 보세요.</span>`;
  expiringHint.hidden = false;
}

/**
 * 재료 도감에서 "냉장고 털기에 담기"로 들어온 경우(?add=재료) 그 재료를 담고 주소를 정리한다.
 * 정해진 순서(① 분류 → ③ 재료)를 거치지 않아도 같은 결과가 되게 한다.
 */
function applyAddFromUrl() {
  const url = new URL(window.location.href);
  const names = uniqueValues(url.searchParams.getAll("add").map((name) => name.slice(0, 40))).slice(0, 10);
  if (!names.length) {
    return false;
  }
  url.searchParams.delete("add");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  const added = addIngredients(names);
  pickedSource.textContent = added
    ? `재료 도감에서 ${names.join(", ")}을(를) 담아 왔어요. 다른 재료도 더 담아 보세요.`
    : `${names.join(", ")}은(는) 이미 담겨 있어요.`;
  pickedSource.hidden = false;
  return true;
}

function sameIngredients(left, right) {
  return Array.isArray(left) && left.length === right.length && left.every((name, index) => name === right[index]);
}

/**
 * 이 탭에서 마지막으로 찾은 메뉴를 되살린다. 재료가 그때와 같을 때만 보여 준다(다른 재료의 결과를 섞지 않음).
 */
function restoreLastResult() {
  const saved = readSessionJson(LAST_RESULT_KEY, null);
  if (!saved?.data?.recipes?.length || !sameIngredients(saved.ingredients, readIngredients())) {
    return;
  }
  recommendations.renderRecommendation(saved.data);
  for (const recipeId of Array.isArray(saved.selected) ? saved.selected : []) {
    recommendations.markSelected(recipeId);
  }
  showMessage("아까 찾아 둔 메뉴예요. 재료를 바꿨다면 ‘메뉴 찾기’로 새로 찾아 주세요.", false);
}

function rememberLastResult(data) {
  writeSessionJson(LAST_RESULT_KEY, { ingredients: readIngredients(), data, selected: [] });
}

function rememberSelectedRecipe(recipeId) {
  const saved = readSessionJson(LAST_RESULT_KEY, null);
  if (!saved || !recipeId) {
    return;
  }
  saved.selected = uniqueValues([...(Array.isArray(saved.selected) ? saved.selected : []), String(recipeId)]);
  writeSessionJson(LAST_RESULT_KEY, saved);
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
  // 기한이 지난 재료는 담지 않고, 기한이 가까운 재료부터 앞에 둔다.
  const usable = sortPantryByDue(state.pantry).filter((item) => (item.days ?? 0) >= 0);
  if (readIngredients().length || !usable.length) {
    return;
  }
  writeIngredients(parseIngredientInput(usable.map((item) => item.name).join(",")));
  pickedSource.textContent = "저장해 둔 냉장고 재료를 기한이 가까운 순서로 담아 두었어요. 필요 없는 재료는 눌러서 빼세요.";
  pickedSource.hidden = false;
}

/**
 * 저장 재료를 소비 기한이 가까운 순서로 정렬한다(기한 없는 재료는 뒤로). days 필드를 붙여 돌려준다.
 */
function sortPantryByDue(items) {
  return items
    .map((item) => ({ ...item, days: daysUntil(item.expiresAt) }))
    .sort((left, right) => (left.days ?? Infinity) - (right.days ?? Infinity));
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
      state.storageDisabled = true;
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
    state.storageDisabled = true;
    // 503 등 HTTP 응답 오류는 저장 기능 문제로, 네트워크 연결 실패는 서버 연결 문제로 구분해 알린다.
    showServiceNotice(typeof error?.status === "number"
      ? "서버 점검 중이라 재료 저장과 기록이 잠시 안 될 수 있어요."
      : "서버에 연결하지 못했어요. 인터넷 연결을 확인한 뒤 새로고침해 주세요.");
  }
}

/**
 * 서버 저장 미연결 상태에서는 관리자 패널만 숨기고 계정·재료·기록 패널은 로컬 연결 모드로 유지한다.
 */
function applyLocalOnlyUi() {
  adminPanelEl?.classList.add("hidden");
  if (authLocalNotice) {
    authLocalNotice.hidden = false;
  }
}

/**
 * 현재 로그인 세션을 확인하고 보호된 데이터 또는 게스트 재료 목록을 불러온다.
 */
async function hydrateSession() {
  if (state.storageDisabled) {
    const data = getLocalSession();
    if (data.authenticated) {
      applyAuthState(data);
      const pantry = listLocalPantry(state.user.id);
      const history = listLocalHistory(state.user.id, 8);
      state.pantry = pantry.items || [];
      state.history = history.logs || [];
      state.totalSavings = history.totalSavings || 0;
    } else {
      clearAuthState();
      state.pantry = listLocalPantry(null).items || [];
    }
    renderAll();
    return;
  }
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
 * 모달에서 로그인·회원가입을 마쳤을 때 현재 화면을 유지한 채 계정 상태를 반영한다.
 */
async function handleModalAuthenticated(data) {
  applyAuthState(data);
  if (state.storageDisabled) {
    const pantry = listLocalPantry(state.user.id);
    const history = listLocalHistory(state.user.id, 8);
    state.pantry = pantry.items || [];
    state.history = history.logs || [];
    state.totalSavings = history.totalSavings || 0;
  } else {
    await hydrateProtectedData();
  }
  renderAll();
  fillFromPantryIfEmpty();
  setAuthMessage(`${state.user?.displayName || "계정"}으로 로그인되었습니다.`, false);
}

/**
 * 비로그인 사용자가 저장·선택 동작을 시도할 때 로그인 모달을 띄우고,
 * 로그인 완료 또는 "게스트로 임시 저장하고 계속하기" 선택 시 원래 동작을 이어서 수행하게 한다.
 */
async function promptLoginIfNeeded({ title, subtitle, guestActionLabel }) {
  if (state.authenticated || authModal.hasGuestContinue()) {
    return { proceed: true, justAuthenticated: false };
  }
  const result = await authModal.open({
    mode: "login",
    eyebrow: "게스트 모드",
    title,
    subtitle,
    guestActionLabel
  });
  if (result.outcome === "authenticated") {
    return { proceed: true, justAuthenticated: true };
  }
  if (result.outcome === "guest") {
    return { proceed: true, justAuthenticated: false };
  }
  return { proceed: false, justAuthenticated: false };
}

/**
 * 재료 DB 폼 입력을 서버에 저장하고 목록을 새로고침한다.
 */
async function createPantryItem() {
  const payload = formPayload(pantryForm);
  if (!String(payload.name || "").trim()) {
    pantryForm.reportValidity();
    return;
  }
  const gate = await promptLoginIfNeeded({
    title: "로그인하고 냉장고 재료를 저장할까요?",
    subtitle: state.storageDisabled
      ? `‘${payload.name.trim()}’ 등 저장한 재료를 계정에 보관할 수 있어요. 원하면 게스트로 임시 저장할 수도 있어요.`
      : `로그인하면 ‘${payload.name.trim()}’ 등 저장한 재료를 다른 기기에서도 그대로 볼 수 있어요.`,
    guestActionLabel: "게스트로 임시 저장하고 계속하기"
  });
  if (!gate.proceed) {
    return;
  }
  setFormLoading(pantryForm, true);
  try {
    let data;
    if (state.storageDisabled) {
      data = createLocalPantryItem(state.user?.id || null, payload);
      if (!payload.expiresAt && data?.item?.name) {
        try {
          const nutrition = await apiFetch(`/api/public-data/nutrition?ingredient=${encodeURIComponent(data.item.name)}`);
          if (nutrition?.hint?.suggestedExpiresAt) {
            data.shelfLifeHint = nutrition.hint;
          }
        } catch {
          // 소비기한 힌트 조회 실패 시 저장 성공 흐름은 유지한다.
        }
      }
    } else {
      data = await apiFetch("/api/pantry", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    }
    pantryForm.reset();
    await refreshPantry();
    // 로그인 권유는 이 브라우저에서 처음 한 번만 붙인다.
    const loginHint = !state.authenticated && isFirstTime("naengteol:hint:pantry-login")
      ? " 다른 기기에서도 보려면 내 정보에서 로그인하세요."
      : "";
    const days = daysUntil(payload.expiresAt);
    if (days !== null && days < 0) {
      // 상식: 이미 지난 날짜면 저장은 하되 먹기 전에 확인하라고 알린다.
      setPantryStatus(`${payload.name}을(를) 저장했습니다. 소비 기한이 이미 지났어요. 먹기 전에 상태를 확인하세요.${loginHint}`, true);
      return;
    }
    const hint = data?.shelfLifeHint;
    if (hint?.suggestedExpiresAt && data?.item?.id) {
      // 미리 챙기기: 기한 없이 저장하면 권장 소비 기한을 한 번에 넣을 수 있게 제안한다(무시해도 된다).
      offerSuggestedExpiry(data.item, hint, loginHint);
      return;
    }
    setPantryStatus(`${payload.name}을(를) 저장했습니다.${loginHint}`, false);
  } catch (error) {
    setPantryStatus(formatApiError(error), true);
  } finally {
    setFormLoading(pantryForm, false);
  }
}

/**
 * 공공 소비기한 정보로 권장 소비 기한을 제안한다. "넣기"를 누르면 그 날짜로 바로 저장한다.
 */
function offerSuggestedExpiry(item, hint, loginHint = "") {
  const method = STORAGE_METHOD_LABELS[hint.storageMethod] || "";
  const tip = hint.storageTip ? ` ${hint.storageTip}` : "";
  const text = `${item.name}을(를) 저장했습니다. 보통 ${method ? `${method} ` : ""}${hint.recommendedShelfLifeDays}일쯤 두고 먹어요.${tip} 소비 기한을 ${formatDate(hint.suggestedExpiresAt)}로 넣을까요?${loginHint}`;
  showActionMessage(pantryStatus, text, async () => {
    try {
      if (state.storageDisabled) {
        updateLocalPantryItem(state.user?.id || null, item.id, { expiresAt: hint.suggestedExpiresAt });
      } else {
        await apiFetch(`/api/pantry/${encodeURIComponent(item.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ expiresAt: hint.suggestedExpiresAt })
        });
      }
      await refreshPantry();
      setPantryStatus(`${item.name}의 소비 기한을 ${formatDate(hint.suggestedExpiresAt)}로 넣었습니다.`, false);
    } catch (error) {
      setPantryStatus(formatApiError(error), true);
    }
  }, { label: "넣기" });
}

/**
 * 재료 DB에서 선택한 항목을 삭제하고, 실수로 지웠을 때 되살릴 수 있게 "되돌리기"를 준다.
 */
async function deletePantryItem(itemId) {
  const removed = state.pantry.find((item) => String(item.id) === String(itemId));
  try {
    if (state.storageDisabled) {
      deleteLocalPantryItem(state.user?.id || null, itemId);
    } else {
      await apiFetch(`/api/pantry/${encodeURIComponent(itemId)}`, { method: "DELETE" });
    }
    await refreshPantry();
    if (!removed) {
      setPantryStatus("재료를 삭제했습니다.", false);
      return;
    }
    showUndoMessage(pantryStatus, `${removed.name}을(를) 삭제했습니다.`, async () => {
      try {
        const restorePayload = { name: removed.name, quantity: removed.quantity || "", expiresAt: removed.expiresAt || "" };
        if (state.storageDisabled) {
          createLocalPantryItem(state.user?.id || null, restorePayload);
        } else {
          await apiFetch("/api/pantry", {
            method: "POST",
            body: JSON.stringify(restorePayload)
          });
        }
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
  if (state.storageDisabled) {
    const data = listLocalPantry(state.user?.id || null);
    state.pantry = data.items || [];
    renderPantry();
    return;
  }
  const data = await apiFetch("/api/pantry");
  state.pantry = data.items || [];
  renderPantry();
}

/**
 * 로그인 사용자의 선택 기록과 누적 절약 금액을 다시 조회해 화면을 갱신한다.
 */
async function refreshHistory() {
  if (state.storageDisabled) {
    const data = listLocalHistory(state.user?.id || null, 8);
    state.history = data.logs || [];
    state.totalSavings = data.totalSavings || 0;
    renderHistory();
    return;
  }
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
  // 띄어 쓰거나 수량을 붙여 적어도 알아들은 그대로(쉼표로 정리해) 보낸다.
  const ingredientsText = readIngredients().join(", ");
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
    rememberLastResult(data);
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
  state.adminBreaches = [];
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
 * 로그인 화면 주소. 로그인·가입을 마치면 지금 보던 홈으로 돌아오도록 next를 붙인다.
 */
function authPageHref(kind) {
  return `./me.html?next=${encodeURIComponent("./")}#${kind}`;
}

/**
 * 오른쪽 위 계정 버튼과 아래 "계정" 칸을 같은 로그인 상태로 함께 그린다.
 * - 로그아웃 상태: 둘 다 같은 로그인 화면(돌아오기 포함)으로 이어진다.
 * - 로그인 상태: 위 버튼은 이름을 보여 주고 내 정보로, 아래 칸은 계정과 로그아웃을 보여 준다.
 */
function renderAuth() {
  authEntry.classList.toggle("hidden", state.authenticated);
  sessionPanel.classList.toggle("hidden", !state.authenticated);
  if (guestModeBadge) {
    guestModeBadge.hidden = state.authenticated;
  }
  if (pantryGuestNote) {
    pantryGuestNote.hidden = state.authenticated;
  }
  authEntry.querySelectorAll("[data-auth-link]").forEach((link) => {
    link.href = authPageHref(link.dataset.authLink);
  });
  if (state.authenticated && state.user) {
    accountButton.textContent = state.user.displayName || "내 정보";
    accountButton.href = "./me.html";
    accountButton.setAttribute("aria-label", `내 정보: ${state.user.email}`);
  } else {
    accountButton.textContent = "로그인";
    accountButton.href = authPageHref("login");
    accountButton.removeAttribute("aria-label");
  }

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
  renderExpiringHint();

  if (!state.pantry.length) {
    pantryList.innerHTML = '<span class="empty-state">아직 저장된 재료가 없습니다.</span>';
    return;
  }

  // 소비 기한이 가까운 재료가 위로 온다. 임박·지난 재료에는 표시를 붙인다.
  for (const item of sortPantryByDue(state.pantry)) {
    const row = document.createElement("div");
    row.className = "data-row";
    const expiresLabel = formatDate(item.expiresAt);
    const meta = [item.quantity, expiresLabel ? `소비 기한 ${expiresLabel}` : ""]
      .filter(Boolean)
      .join(" · ");
    const due = item.days !== null && item.days <= EXPIRING_SOON_DAYS
      ? `<span class="tag due ${item.days < 0 ? "is-past" : ""}">${dueLabel(item.days)}</span>`
      : "";
    row.innerHTML = `
      <div>
        <strong>${renderIngredientLink(item.name)} ${due}</strong>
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
    historyList.innerHTML = `
      <div class="history-guest-prompt">
        <span class="empty-state">로그인하면 선택한 메뉴와 누적 절약 금액이 기록됩니다.</span>
        <button type="button" id="historyLoginButton" class="secondary-button compact-button" data-open-auth-modal="login">로그인하고 기록 보기</button>
      </div>
    `;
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
