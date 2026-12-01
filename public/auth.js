/**
 * 구형 정적 인증 페이지(login.html, register.html)용 인증 스크립트.
 * 단독/정적 호스팅 환경에서도 동작하도록 PWA 분리 출처 계약(window.NAENGTEOL_API_BASE_URL + credentials: "include")과
 * DB 비활성 모드(/health storageMode === "none") 안내, 회원가입 게스트 병합(CSRF + guestMergeIdempotencyKey)을 지원한다.
 */

import { createApiClient, formatApiError } from "./shared/api-client.js";
import { formPayload, freshKey, setFormLoading, setStatusMessage } from "./shared/ui-utils.js";

const authForm = document.querySelector("#authPageForm");
const authMessage = document.querySelector("#authPageMessage");
const sessionPanel = document.querySelector("#authPageSession");
const sessionEmail = document.querySelector("#authPageEmail");
const sessionName = document.querySelector("#authPageName");
const logoutButton = document.querySelector("#authPageLogout");

const state = {
  authenticated: false,
  user: null,
  csrfToken: null,
  guestCsrfToken: null,
  storageDisabled: false
};

// PWA 계약(tests/pwa-contract.test.js)에 따라 런타임 API 베이스 URL과 쿠키 포함 옵션을 명시한다.
const { apiFetch } = createApiClient({
  baseUrl: window.NAENGTEOL_API_BASE_URL,
  credentials: "include",
  getCsrfToken: () => state.csrfToken
});

await initAuthPage();

/**
 * 서버 저장 모드 확인 후 세션을 복원하고 페이지 이벤트를 연결한다.
 */
async function initAuthPage() {
  state.storageDisabled = await isStorageDisabled();
  if (state.storageDisabled) {
    showStorageDisabledNotice();
    return;
  }

  await hydrateSession();
  if (!state.authenticated && isRegisterForm()) {
    try {
      await ensureGuestSession();
    } catch {
      // 초기 게스트 세션 실패 시 제출 시점에 다시 시도한다.
    }
  }
  bindAuthPage();
}

function isRegisterForm() {
  return authForm?.dataset.authEndpoint === "/api/auth/register";
}

/**
 * /health 응답으로 서버가 저장 비활성 모드(storageMode === "none")인지 확인한다.
 */
async function isStorageDisabled() {
  try {
    const data = await apiFetch("/health");
    return data.storageMode === "none";
  } catch {
    return false;
  }
}

/**
 * DB 비활성 모드에서는 로그인/회원가입 폼 대신 비저장 모드 안내를 표시한다.
 */
function showStorageDisabledNotice() {
  const authPanel = document.querySelector(".auth-page-panel");
  const sidePanel = document.querySelector(".auth-side-panel");
  authPanel?.classList.add("hidden");
  sidePanel?.classList.add("hidden");

  const layout = document.querySelector(".auth-page-layout");
  if (!layout || document.querySelector("#storageDisabledNotice")) {
    return;
  }

  const notice = document.createElement("section");
  notice.className = "panel";
  notice.id = "storageDisabledNotice";
  const title = document.createElement("h2");
  title.textContent = "로그인 없이 쓰는 버전입니다";
  const body = document.createElement("p");
  body.textContent = "지금 운영 중인 버전은 서버에 계정과 기록을 저장하지 않습니다. 냉장고 털기 추천, 재료 도감, 생활도구는 로그인 없이 모두 쓸 수 있고, 장바구니와 메모는 이 브라우저에 저장됩니다.";
  const links = document.createElement("div");
  links.className = "button-row";
  for (const [href, label, primary] of [["./", "냉장고 털기", true], ["./tools.html", "생활도구", false]]) {
    const link = document.createElement("a");
    link.href = href;
    link.className = `${primary ? "primary" : "secondary"}-button link-button`;
    link.textContent = label;
    links.append(link);
  }
  notice.append(title, body, links);
  layout.prepend(notice);
}

/**
 * 인증 폼 제출과 로그아웃 버튼 클릭 이벤트를 연결한다.
 */
function bindAuthPage() {
  if (authForm) {
    authForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      await submitAuthPageForm();
    });
  }

  if (logoutButton) {
    logoutButton.addEventListener("click", async () => {
      try {
        await apiFetch("/api/auth/logout", { method: "POST" });
        clearAuthState();
        renderSession();
        setMessage("로그아웃되었습니다.", false);
      } catch (error) {
        setMessage(formatApiError(error), true);
      }
    });
  }
}

/**
 * 정적 회원가입 페이지에서도 게스트 쿠키 보유 시 CSRF 검증과 병합을 통과하도록 토큰을 확보한다.
 */
async function ensureGuestSession() {
  const data = await apiFetch("/api/guest/session", { method: "POST", body: "{}", csrfToken: null });
  state.guestCsrfToken = data.csrfToken || null;
}

/**
 * 로그인 또는 회원가입 폼 데이터를 서버에 전송한다.
 */
async function submitAuthPageForm() {
  const endpoint = authForm.dataset.authEndpoint;
  const successMessage = authForm.dataset.authSuccess || "처리되었습니다.";
  const registerFlow = endpoint === "/api/auth/register";

  if (registerFlow && !state.guestCsrfToken) {
    try {
      await ensureGuestSession();
    } catch (error) {
      setMessage(formatApiError(error), true);
      return;
    }
  }

  // setFormLoading이 입력 필드를 비활성화하기 전에 폼 값을 먼저 추출한다.
  const payload = formPayload(authForm);
  if (registerFlow) {
    payload.guestMergeIdempotencyKey = freshKey();
  }

  setFormLoading(authForm, true);
  setMessage("", false);

  try {
    const data = await apiFetch(endpoint, {
      method: "POST",
      body: JSON.stringify(payload),
      csrfToken: registerFlow ? state.guestCsrfToken : null
    });
    applyAuthState(data);
    renderSession();
    authForm.reset();
    setMessage(successMessage, false);
  } catch (error) {
    setMessage(formatApiError(error), true);
  } finally {
    setFormLoading(authForm, false);
  }
}

/**
 * 현재 세션 상태를 서버에서 조회해 화면에 반영한다.
 */
async function hydrateSession() {
  try {
    const data = await apiFetch("/api/auth/session");
    if (data.authenticated) {
      applyAuthState(data);
    } else {
      clearAuthState();
    }
  } catch {
    clearAuthState();
  }
  renderSession();
}

function applyAuthState(data) {
  state.authenticated = Boolean(data.authenticated);
  state.user = data.user || null;
  state.csrfToken = data.csrfToken || null;
}

function clearAuthState() {
  state.authenticated = false;
  state.user = null;
  state.csrfToken = null;
}

/**
 * 우측/하단 현재 계정 세션 패널과 로그아웃 버튼 표시 상태를 갱신한다.
 */
function renderSession() {
  if (!sessionPanel || !sessionEmail || !sessionName || !logoutButton) {
    return;
  }

  sessionPanel.classList.toggle("hidden", !state.authenticated);
  logoutButton.classList.toggle("hidden", !state.authenticated);

  if (state.authenticated && state.user) {
    sessionEmail.textContent = state.user.email;
    sessionName.textContent = [state.user.displayName, state.user.role === "admin" ? "Admin" : ""]
      .filter(Boolean)
      .join(" · ");
  } else {
    sessionEmail.textContent = "-";
    sessionName.textContent = "";
  }
}

function setMessage(text, isError) {
  setStatusMessage(authMessage, text, isError);
}
