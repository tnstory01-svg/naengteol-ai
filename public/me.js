/**
 * 내 정보(/me.html) 화면 모듈.
 * 로그인·회원가입, 게스트 데이터 병합(renderMerge), 저장 재료 및 메뉴 선택 기록 조회를 담당한다.
 */

import { createApiClient, formatApiError } from "./shared/api-client.js";
import {
  clearAllLocalData,
  getLocalSession,
  listLocalHistory,
  listLocalPantry,
  loginLocalAccount,
  logoutLocalAccount,
  mergeLocalGuestToUser,
  registerLocalAccount
} from "./shared/local-account.js";
import { hydrateSecurityNotices } from "./shared/security-notice.js";
import {
  formatKrw,
  formPayload,
  freshKey,
  parseHistorySnapshot,
  setFormLoading,
  setStatusMessage
} from "./shared/ui-utils.js";

const state = {
  authenticated: false,
  user: null,
  csrfToken: null,
  guestCsrfToken: null,
  localMode: false,
  lastMerge: null,
  mergeKey: null,
  // 세션 전환(로그인/로그아웃/계정 변경) 시 증가시켜, 이전 세션에서 보낸 지연 응답이 화면을 덮어쓰지 못하게 막는다.
  sessionVersion: 0
};

// 분리 출처 환경에서도 쿠키와 CSRF 토큰을 주고받을 수 있도록 baseUrl과 credentials를 명시한다.
const { apiFetch } = createApiClient({
  baseUrl: window.NAENGTEOL_API_BASE_URL,
  credentials: "include",
  getCsrfToken: () => state.csrfToken
});

const $ = (selector) => document.querySelector(selector);
const loginForm = $("#loginForm");
const registerForm = $("#registerForm");
const deleteAccountForm = $("#deleteAccountForm");
const deleteAccountSection = $("#deleteAccountSection");
const breachNoticeBanner = $("#breachNoticeBanner");
const hubStatus = $("#hubStatus");
// 홈에서 로그인하러 왔으면 로그인·가입 뒤 그 화면으로 돌려보낸다. 같은 사이트 주소만 받는다(다른 사이트로 보내기 방지).
const returnUrl = safeReturnUrl(new URLSearchParams(window.location.search).get("next"));

bind();
if (returnUrl) {
  $("#returnLink").href = returnUrl;
  $("#returnLink").hidden = false;
}
await hydrate();

/**
 * ?next= 값을 같은 사이트 안의 주소로만 바꿔 준다. 다른 사이트·내 정보 자신·잘못된 값이면 null.
 */
function safeReturnUrl(value) {
  if (!value) {
    return null;
  }
  try {
    const url = new URL(value, window.location.href);
    if (url.origin !== window.location.origin || url.pathname === window.location.pathname) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

/**
 * 탭 전환, 로그인·회원가입 폼, 로그아웃, 게스트 데이터 가져오기 이벤트를 연결한다.
 */
function bind() {
  // 전환하면 바로 첫 칸에 입력할 수 있게 커서를 옮긴다.
  $("#showLogin").addEventListener("click", () => {
    showForm("login");
    $("#loginEmail").focus();
  });
  $("#showRegister").addEventListener("click", () => {
    showForm("register");
    $("#registerEmail").focus();
  });
  loginForm.addEventListener("submit", (event) => submitLogin(event));
  registerForm.addEventListener("submit", (event) => submitRegister(event));
  $("#logoutButton").addEventListener("click", logout);
  $("#retryMergeButton").addEventListener("click", retryMerge);
  $("#importGuestButton").addEventListener("click", retryMerge);
  $("#clearLocalDataButton")?.addEventListener("click", clearLocalDeviceData);
  deleteAccountForm?.addEventListener("submit", (event) => submitDeleteAccount(event));
}

/**
 * 초기 진입 시 해시(#login/#register), 서버 storageMode, 기존 로그인 세션을 확인한다.
 * 서버 저장이 꺼져 있거나 연결할 수 없으면 로그인 화면을 숨기지 않고 이 브라우저 로컬 연결 모드로 동작한다.
 */
async function hydrate() {
  const hash = window.location.hash.replace(/^#/, "");
  if (!state.authenticated) {
    showForm(hash === "register" ? "register" : "login");
  }
  await hydrateSecurityNotices({ container: breachNoticeBanner, apiFetch });
  if (await detectLocalMode()) {
    state.localMode = true;
    showLocalModeNotice();
    applySession(getLocalSession());
    if (state.authenticated) {
      await loadAccountData();
    }
    return;
  }
  try {
    const session = await apiFetch("/api/auth/session");
    applySession(session);
    if (state.authenticated) {
      await loadAccountData();
    } else if (hash === "register") {
      await ensureGuestSession();
    }
  } catch (error) {
    setStatus(formatApiError(error), true);
  }
}

/**
 * /health 응답으로 서버 저장 기능이 꺼져 있거나 연결 불가인지 확인한다.
 */
async function detectLocalMode() {
  try {
    const data = await apiFetch("/health");
    return data.storageMode === "none" || data.ok === false;
  } catch {
    return true;
  }
}

/**
 * 서버 저장 미연결 상태에서 로그인·회원가입 화면은 그대로 유지하고 로컬 연결 안내 배너를 표시한다.
 */
function showLocalModeNotice() {
  if ($("#localModeNotice")) {
    return;
  }
  const notice = document.createElement("section");
  notice.className = "panel";
  notice.id = "localModeNotice";
  const title = document.createElement("h2");
  title.textContent = "이 브라우저에서 로그인(로컬 연결)";
  const body = document.createElement("p");
  body.textContent = "지금은 서버 저장 기능이 꺼져 있어 계정, 저장 재료, 메뉴 선택 기록이 이 브라우저에만 저장됩니다. 서버 저장이 연결되면 자동으로 서버 계정으로 동작합니다.";
  notice.append(title, body);
  $("#authPanel").before(notice);
}

/**
 * 로그인 폼과 회원가입 폼을 전환하고 URL 해시를 동기화한다.
 */
function showForm(kind) {
  const register = kind === "register";
  loginForm.classList.toggle("hidden", register);
  registerForm.classList.toggle("hidden", !register);
  // ?next=(돌아갈 곳)는 남겨 두고 #만 바꾼다.
  window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${register ? "register" : "login"}`);
}

/**
 * 게스트 쿠키가 있을 때 회원가입 병합을 통과할 수 있도록 게스트 CSRF 토큰을 확보한다.
 */
async function ensureGuestSession() {
  const data = await apiFetch("/api/guest/session", { method: "POST", body: "{}", csrfToken: null });
  state.guestCsrfToken = data.csrfToken || null;
}

/**
 * 로그인 폼 검증 후 인증 요청을 전송한다.
 */
async function submitLogin(event) {
  event.preventDefault();
  if (!loginForm.checkValidity()) {
    loginForm.reportValidity();
    return;
  }
  await submitForm(loginForm, "/api/auth/login", "로그인되었습니다.", false);
}

/**
 * 회원가입 시 게스트 CSRF 토큰과 멱등성 키(guestMergeIdempotencyKey)를 함께 보내
 * 현재 브라우저의 게스트 재료·선택 기록을 새 계정에 안전하게 병합한다.
 */
async function submitRegister(event) {
  event.preventDefault();
  const ageChecked = Boolean($("#registerAgeConsent")?.checked);
  const privacyChecked = Boolean($("#registerPrivacyConsent")?.checked);
  if (!ageChecked || !privacyChecked) {
    setStatus("만 14세 이상 확인과 개인정보 수집·이용 필수 동의에 체크해 주세요.", true);
    registerForm.reportValidity();
    return;
  }
  if (!registerForm.checkValidity()) {
    registerForm.reportValidity();
    return;
  }
  const payload = formPayload(registerForm);
  payload.ageConfirmed = true;
  payload.privacyConsent = true;
  if (!state.localMode) {
    if (!state.guestCsrfToken) {
      try {
        await ensureGuestSession();
      } catch (error) {
        setStatus(formatApiError(error), true);
        return;
      }
    }
    payload.guestMergeIdempotencyKey = freshKey();
  }
  await submitForm(registerForm, "/api/auth/register", "회원가입되었습니다.", !state.localMode, payload);
}

/**
 * 로그인/회원가입 요청을 공통 처리한다.
 * guestMutation이 true면 게스트 CSRF 토큰을 사용하고, false면 CSRF 헤더를 생략한다.
 */
async function submitForm(form, endpoint, success, guestMutation, payload = formPayload(form)) {
  setFormLoading(form, true);
  setStatus("");
  try {
    const data = state.localMode
      ? (form === registerForm ? await registerLocalAccount(payload) : await loginLocalAccount(payload))
      : await apiFetch(endpoint, {
          method: "POST",
          body: JSON.stringify(payload),
          csrfToken: guestMutation ? state.guestCsrfToken : null
        });
    applySession(data);
    form.reset();
    setStatus(success);
    const mergeDone = !data.merge || ["completed", "succeeded"].includes(String(data.merge.status).toLowerCase());
    // 홈에서 왔고 가져오기에 남은 일이 없으면 하던 곳으로 바로 돌아간다(실패한 가져오기는 여기서 다시 시도하게 둔다).
    if (returnUrl && mergeDone) {
      window.location.assign(returnUrl);
      return;
    }
    if (data.merge) {
      state.mergeKey = payload.guestMergeIdempotencyKey || null;
      renderMerge(data.merge);
    }
    await loadAccountData();
  } catch (error) {
    // 상식: 이미 가입된 이메일로 가입하려 하면 로그인 칸으로 옮기고 이메일을 채워 둔다.
    if (form === registerForm && error?.status === 409) {
      showForm("login");
      $("#loginEmail").value = payload.email || "";
      $("#loginPassword").focus();
      setStatus("이미 가입된 이메일이에요. 비밀번호를 넣고 로그인해 주세요.");
      return;
    }
    setStatus(formatApiError(error), true);
  } finally {
    setFormLoading(form, false);
  }
}

/**
 * 로그아웃 요청 후 sessionVersion을 올려 진행 중이던 비동기 응답이 UI를 복원하지 못하게 차단한다.
 */
async function logout() {
  try {
    if (state.localMode) {
      logoutLocalAccount();
    } else {
      await apiFetch("/api/auth/logout", { method: "POST" });
    }
    state.sessionVersion += 1;
    state.authenticated = false;
    state.user = null;
    state.csrfToken = null;
    state.guestCsrfToken = null;
    state.lastMerge = null;
    state.mergeKey = null;
    $("#mergeSummary").classList.add("hidden");
    $("#mergeSteps").replaceChildren();
    $("#sessionSummary").classList.add("hidden");
    deleteAccountSection?.classList.add("hidden");
    deleteAccountForm?.reset();
    clearList("#pantryList");
    clearList("#historyList");
    setStatusMessage($("#pantryStatus"), "로그인하면 저장한 재료를 확인할 수 있습니다.", false, { alertOnError: true });
    setStatusMessage($("#historyStatus"), "‘이 요리 할래요’로 선택한 메뉴만 표시됩니다.", false, { alertOnError: true });
    showForm("login");
    setStatus("로그아웃되었습니다.");
  } catch (error) {
    setStatus(formatApiError(error), true);
  }
}

/**
 * 이 브라우저(localStorage·sessionStorage)에 저장된 앱 데이터를 모두 삭제한다.
 */
function clearLocalDeviceData() {
  clearAllLocalData();
  if (state.localMode) {
    state.sessionVersion += 1;
    state.authenticated = false;
    state.user = null;
    state.csrfToken = null;
    state.lastMerge = null;
    state.mergeKey = null;
    $("#mergeSummary").classList.add("hidden");
    $("#mergeSteps").replaceChildren();
    $("#sessionSummary").classList.add("hidden");
    deleteAccountSection?.classList.add("hidden");
    deleteAccountForm?.reset();
    clearList("#pantryList");
    clearList("#historyList");
    setStatusMessage($("#pantryStatus"), "로그인하면 저장한 재료를 확인할 수 있습니다.", false, { alertOnError: true });
    setStatusMessage($("#historyStatus"), "‘이 요리 할래요’로 선택한 메뉴만 표시됩니다.", false, { alertOnError: true });
    showForm("login");
  }
  setStatus("이 브라우저에 저장된 계정·재료·장바구니·메모 데이터를 모두 삭제했습니다.");
}

/**
 * 서버 DB 연결 상태에서 비밀번호 재확인 후 본인 계정과 서버 저장 데이터를 영구 삭제한다(개인정보 보호법 제36조).
 */
async function submitDeleteAccount(event) {
  event.preventDefault();
  if (!state.authenticated || state.localMode || !deleteAccountForm) {
    return;
  }
  const confirmed = Boolean($("#deleteAccountConfirm")?.checked);
  const password = String($("#deleteAccountPassword")?.value || "");
  if (!password || !confirmed) {
    setStatus("현재 비밀번호를 입력하고 탈퇴 확인에 체크해 주세요.", true);
    deleteAccountForm.reportValidity();
    return;
  }
  setFormLoading(deleteAccountForm, true, "탈퇴 처리 중");
  setStatus("");
  try {
    await apiFetch("/api/auth/account/delete", {
      method: "POST",
      body: JSON.stringify({ password, confirmDelete: true })
    });
    state.sessionVersion += 1;
    state.authenticated = false;
    state.user = null;
    state.csrfToken = null;
    state.guestCsrfToken = null;
    state.lastMerge = null;
    state.mergeKey = null;
    deleteAccountForm.reset();
    if (deleteAccountSection) {
      deleteAccountSection.open = false;
      deleteAccountSection.classList.add("hidden");
    }
    $("#mergeSummary").classList.add("hidden");
    $("#mergeSteps").replaceChildren();
    $("#sessionSummary").classList.add("hidden");
    clearList("#pantryList");
    clearList("#historyList");
    setStatusMessage($("#pantryStatus"), "로그인하면 저장한 재료를 확인할 수 있습니다.", false, { alertOnError: true });
    setStatusMessage($("#historyStatus"), "‘이 요리 할래요’로 선택한 메뉴만 표시됩니다.", false, { alertOnError: true });
    showForm("login");
    setStatus("회원 탈퇴가 완료되었습니다. 계정과 저장 데이터가 삭제되었습니다.");
  } catch (error) {
    setStatus(formatApiError(error), true);
  } finally {
    setFormLoading(deleteAccountForm, false, "탈퇴 처리 중");
  }
}

/**
 * 기존 계정 로그인 상태에서 게스트 데이터를 명시적으로 가져오거나 실패한 병합을 재시도한다.
 */
async function retryMerge() {
  if (!state.authenticated || $("#importGuestButton").disabled) {
    return;
  }
  const sessionVersion = state.sessionVersion;
  const buttons = [$("#retryMergeButton"), $("#importGuestButton")];
  buttons.forEach((button) => {
    button.disabled = true;
  });
  setStatus("");
  try {
    let data;
    if (state.localMode) {
      data = mergeLocalGuestToUser(state.user?.id);
    } else {
      state.mergeKey ||= freshKey();
      data = await apiFetch("/api/guest/merge", {
        method: "POST",
        body: JSON.stringify({ idempotencyKey: state.mergeKey })
      });
    }
    // 요청 완료 전 로그아웃이나 계정 전환이 발생했다면 늦게 도착한 병합 결과를 버린다.
    if (sessionVersion !== state.sessionVersion) {
      return;
    }
    renderMerge(data.merge || data);
    setStatus("게스트 데이터 가져오기 결과를 확인해 주세요.");
    await loadAccountData();
  } catch (error) {
    if (sessionVersion === state.sessionVersion) {
      setStatus(formatApiError(error), true);
    }
  } finally {
    if (sessionVersion === state.sessionVersion) {
      buttons.forEach((button) => {
        button.disabled = false;
      });
    }
  }
}

/**
 * 저장 재료와 메뉴 선택 기록을 Promise.allSettled로 독립 조회해
 * 한쪽 엔드포인트가 실패해도 나머지 패널의 데이터와 오류 안내를 각각 정상 표시한다.
 */
async function loadAccountData() {
  if (!state.authenticated) {
    return;
  }
  if (state.localMode) {
    renderPantry({ status: "fulfilled", value: listLocalPantry(state.user?.id) });
    renderHistory({ status: "fulfilled", value: listLocalHistory(state.user?.id) });
    return;
  }
  const sessionVersion = state.sessionVersion;
  const results = await Promise.allSettled([
    apiFetch("/api/pantry"),
    apiFetch("/api/recommendations")
  ]);
  if (sessionVersion !== state.sessionVersion) {
    return;
  }
  renderPantry(results[0]);
  renderHistory(results[1]);
}

/**
 * 저장 재료 조회 결과(성공 또는 부분 실패)를 목록과 상태 문구에 반영한다.
 */
function renderPantry(result) {
  const list = $("#pantryList");
  clearList("#pantryList");
  if (result.status === "rejected") {
    setStatusMessage($("#pantryStatus"), formatApiError(result.reason), true, { alertOnError: true });
    return;
  }
  const items = result.value.items || [];
  setStatusMessage(
    $("#pantryStatus"),
    items.length ? `${items.length}개 재료` : "저장한 재료가 없습니다.",
    false,
    { alertOnError: true }
  );
  items.forEach((item) => addItem(list, item.name || item.ingredient || "이름 없는 재료"));
}

/**
 * 메뉴 선택 기록 조회 결과(성공 또는 부분 실패)를 목록과 누적 절약 문구에 반영한다.
 */
function renderHistory(result) {
  const list = $("#historyList");
  clearList("#historyList");
  if (result.status === "rejected") {
    setStatusMessage($("#historyStatus"), formatApiError(result.reason), true, { alertOnError: true });
    return;
  }
  const logs = result.value.selections || result.value.logs || [];
  setStatusMessage(
    $("#historyStatus"),
    logs.length ? `${logs.length}개 선택 기록 · 절약 ${formatKrw(result.value.totalSavings)}` : "선택한 메뉴가 없습니다.",
    false,
    { alertOnError: true }
  );
  logs.forEach((entry) => {
    const { title } = parseHistorySnapshot(entry);
    addItem(list, title || "선택한 메뉴");
  });
}

// 게스트 데이터 병합 단계(서버 내부 키) → 화면에 보여줄 이름
const MERGE_STEP_LABELS = {
  pantryItems: "저장한 재료",
  pantry_items: "저장한 재료",
  userShortcuts: "바로가기",
  user_shortcuts: "바로가기",
  menuSelections: "선택한 메뉴 기록",
  menu_selections: "선택한 메뉴 기록"
};

/**
 * 게스트 데이터 병합 단계별 완료·부분 완료·실패 결과를 화면에 렌더링한다.
 */
function renderMerge(merge) {
  state.lastMerge = merge;
  const container = $("#mergeSummary");
  const list = $("#mergeSteps");
  container.classList.remove("hidden");
  list.replaceChildren();
  const steps = Array.isArray(merge.steps)
    ? merge.steps
    : Object.entries(merge.steps || {}).map(([name, status]) => ({ name, status }));
  const normalized = steps.length ? steps : [{ name: "전체 데이터", status: merge.status || "failed" }];
  normalized.forEach((step) => {
    const item = document.createElement("li");
    const status = String(step.status || "failed").toLowerCase();
    const label = status === "completed" || status === "succeeded" ? "완료" : status === "partial" ? "부분 완료" : "실패";
    // 서버 내부 키(pantryItems 등)를 사용자에게 익숙한 한글 이름으로 변환하고 모르는 키만 원문을 남긴다.
    const rawName = step.name || step.type || step.entity || step.category || "데이터";
    const name = MERGE_STEP_LABELS[rawName] || rawName;
    item.textContent = `${name}: ${label}${step.message || step.errorCode ? ` — ${step.message || step.errorCode}` : ""}`;
    list.append(item);
  });
  const complete = ["completed", "succeeded"].includes(String(merge.status).toLowerCase());
  $("#retryMergeButton").classList.toggle("hidden", complete);
  $("#importGuestButton").classList.add("hidden");
}

/**
 * 세션 응답을 반영하고 계정이 바뀌면 이전 병합 상태·UI를 초기화한다.
 */
function applySession(data) {
  state.sessionVersion += 1;
  $("#importGuestButton").disabled = false;
  $("#retryMergeButton").disabled = false;
  if (state.user?.id !== data.user?.id) {
    state.lastMerge = null;
    state.mergeKey = null;
    $("#mergeSummary").classList.add("hidden");
    $("#mergeSteps").replaceChildren();
    $("#importGuestButton").classList.remove("hidden");
  }
  state.authenticated = Boolean(data.authenticated);
  state.user = data.user || null;
  state.csrfToken = data.csrfToken || null;
  $("#sessionSummary").classList.toggle("hidden", !state.authenticated);
  deleteAccountSection?.classList.toggle("hidden", !state.authenticated || state.localMode);
  if (state.authenticated) {
    loginForm.classList.add("hidden");
    registerForm.classList.add("hidden");
  }
  if (state.user) {
    $("#sessionName").textContent = state.user.displayName || "사용자";
    $("#sessionEmail").textContent = state.user.email || "";
  }
}

function addItem(list, text) {
  const item = document.createElement("li");
  item.textContent = text;
  list.append(item);
}

function clearList(selector) {
  $(selector).replaceChildren();
}

function setStatus(text, error = false) {
  setStatusMessage(hubStatus, text, error, { alertOnError: true });
}

export { renderMerge };
