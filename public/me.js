/**
 * 내 정보(/me.html) 화면 모듈.
 * 로그인·회원가입, 게스트 데이터 병합(renderMerge), 저장 재료 및 메뉴 선택 기록 조회를 담당한다.
 */

import { createApiClient, formatApiError, resolveApiUrl } from "./shared/api-client.js";
import { renderSocialProviderButtons } from "./shared/auth-modal.js";
import {
  attachPasswordRuleFeedback,
  clearFormErrors,
  formatMissingPasswordMessage,
  validateEmailValue,
  validateFirstInvalidField
} from "./shared/form-validation.js";
import {
  clearAllLocalData,
  exportLocalAccountData,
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
  escapeHtml,
  formatDateTime,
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
  socialProviders: [],
  pendingOAuth: null,
  resetToken: null,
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
const forgotPasswordForm = $("#forgotPasswordForm");
const resetPasswordForm = $("#resetPasswordForm");
const socialAuthSection = $("#socialAuthSection");
const socialAuthList = $("#socialAuthList");
const oauthConsentPanel = $("#oauthConsentPanel");
const oauthConsentForm = $("#oauthConsentForm");
const oauthConsentIntro = $("#oauthConsentIntro");
const oauthConsentEmail = $("#oauthConsentEmail");
const oauthConsentDisplayName = $("#oauthConsentDisplayName");
const linkedAccountsSection = $("#linkedAccountsSection");
const linkedProvidersList = $("#linkedProvidersList");
const passwordManageSection = $("#passwordManageSection");
const passwordManageForm = $("#passwordManageForm");
const deleteAccountForm = $("#deleteAccountForm");
const deleteAccountSection = $("#deleteAccountSection");
const deletePasswordGroup = $("#deletePasswordGroup");
const deleteEmailGroup = $("#deleteEmailGroup");
const breachNoticeBanner = $("#breachNoticeBanner");
const hubStatus = $("#hubStatus");
const registerPasswordFeedback = attachPasswordRuleFeedback($("#registerPassword"), $("#registerPasswordRules"));
const newPasswordFeedback = attachPasswordRuleFeedback($("#newPasswordInput"), $("#newPasswordRules"));
const resetPasswordFeedback = attachPasswordRuleFeedback($("#resetNewPassword"), $("#resetNewPasswordRules"));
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
  $("#showForgotPassword")?.addEventListener("click", () => {
    const emailInput = $("#forgotPasswordEmail");
    const loginEmailValue = String($("#loginEmail")?.value || "").trim();
    if (emailInput && !emailInput.value && loginEmailValue) {
      emailInput.value = loginEmailValue;
    }
    showForm("forgot");
    emailInput?.focus();
  });
  $("#backToLoginFromForgot")?.addEventListener("click", () => {
    showForm("login");
    $("#loginEmail").focus();
  });
  $("#backToLoginFromReset")?.addEventListener("click", () => {
    state.resetToken = null;
    showForm("login");
    $("#loginEmail").focus();
  });
  loginForm.addEventListener("submit", (event) => submitLogin(event));
  registerForm.addEventListener("submit", (event) => submitRegister(event));
  forgotPasswordForm?.addEventListener("submit", (event) => submitForgotPassword(event));
  resetPasswordForm?.addEventListener("submit", (event) => submitResetPassword(event));
  $("#logoutButton").addEventListener("click", logout);
  $("#exportDataButton")?.addEventListener("click", exportMyData);
  $("#retryMergeButton").addEventListener("click", retryMerge);
  $("#importGuestButton").addEventListener("click", retryMerge);
  $("#clearLocalDataButton")?.addEventListener("click", clearLocalDeviceData);
  oauthConsentForm?.addEventListener("submit", (event) => submitOAuthConsent(event));
  $("#oauthCancelButton")?.addEventListener("click", cancelOAuthConsent);
  linkedProvidersList?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-unlink-provider]");
    if (button) {
      unlinkOAuthProvider(button.dataset.unlinkProvider);
    }
  });
  passwordManageForm?.addEventListener("submit", (event) => submitPasswordUpdate(event));
  deleteAccountForm?.addEventListener("submit", (event) => submitDeleteAccount(event));
}

const OAUTH_ERROR_MESSAGES = Object.freeze({
  provider_unavailable: "선택한 간편로그인 제공자가 아직 설정되지 않았습니다.",
  login_required: "간편로그인 계정을 연동하려면 먼저 로그인해 주세요.",
  cancelled: "간편로그인이 취소되었습니다. 게스트로 계속 둘러보거나 다시 시도할 수 있어요.",
  invalid_state: "간편로그인 보안 확인이 만료되었습니다. 다시 시도해 주세요.",
  exchange_failed: "간편로그인 인증에 실패했습니다. 잠시 후 다시 시도해 주세요.",
  already_linked: "이미 다른 계정에 연동된 간편로그인입니다.",
  account_missing: "연동된 계정을 찾을 수 없습니다.",
  suspended: "비활성화된 계정입니다. 관리자에게 문의해 주세요."
});

const PROVIDER_LABELS = Object.freeze({
  google: "Google",
  kakao: "카카오",
  naver: "네이버"
});

function consumeOAuthQueryFeedback() {
  const params = new URLSearchParams(window.location.search);
  const errorCode = params.get("oauthError");
  const noticeCode = params.get("oauthNotice");
  const provider = params.get("provider");
  const email = params.get("email");
  const resetToken = String(params.get("resetToken") || "").trim();
  const isConsent = params.get("oauth") === "consent";

  if (resetToken) {
    state.resetToken = resetToken;
  }

  if (errorCode === "email_exists") {
    const label = PROVIDER_LABELS[provider] || "간편로그인";
    setStatus(`이미 가입된 이메일이에요. 기존 계정으로 로그인한 뒤 내 정보에서 ${label} 연동을 진행해 주세요.`, false);
    if (email && $("#loginEmail")) {
      $("#loginEmail").value = email;
    }
  } else if (errorCode && OAUTH_ERROR_MESSAGES[errorCode]) {
    setStatus(OAUTH_ERROR_MESSAGES[errorCode], errorCode !== "cancelled");
  } else if (noticeCode === "linked") {
    const label = PROVIDER_LABELS[provider] || "간편로그인";
    setStatus(`${label} 계정이 연동되었습니다.`, false);
  }

  if (errorCode || noticeCode || provider || email || resetToken) {
    params.delete("oauthError");
    params.delete("oauthNotice");
    params.delete("provider");
    params.delete("email");
    params.delete("resetToken");
    const nextSearch = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`);
  }
  return { isConsent, hasResetToken: Boolean(resetToken) };
}

function renderSocialEntry() {
  const isResetOrForgot =
    !forgotPasswordForm?.classList.contains("hidden") ||
    !resetPasswordForm?.classList.contains("hidden");
  const shouldShow = !state.authenticated && !state.pendingOAuth && !isResetOrForgot;
  renderSocialProviderButtons(
    socialAuthList,
    socialAuthSection,
    state.socialProviders,
    {
      nextPath: returnUrl ? new URL(returnUrl).pathname + new URL(returnUrl).search : "/",
      visible: shouldShow,
      showUnconfigured: true,
      localMode: state.localMode,
      onUnconfiguredClick: (_id, meta) => {
        setStatus(
          state.localMode
            ? `${meta.name} 간편로그인은 서버 저장이 연결된 환경에서만 이용할 수 있어요. 아래 이메일 로그인이나 게스트 둘러보기를 이용해 주세요.`
            : `${meta.name} 간편로그인 연동 키가 아직 설정되지 않았어요. 아래 이메일 로그인이나 게스트 둘러보기를 이용해 주세요.`,
          false
        );
        const focusInput = !registerForm.classList.contains("hidden") ? $("#registerEmail") : $("#loginEmail");
        focusInput?.focus();
      }
    }
  );
}

/**
 * 초기 진입 시 해시(#login/#register/#forgot-password/#reset-password), 서버 storageMode, 기존 로그인 세션을 확인한다.
 * 서버 저장이 꺼져 있거나 연결할 수 없으면 로그인 화면을 숨기지 않고 이 브라우저 로컬 연결 모드로 동작한다.
 */
async function hydrate() {
  const { isConsent, hasResetToken } = consumeOAuthQueryFeedback();
  const hash = window.location.hash.replace(/^#/, "");
  if (!state.authenticated && !isConsent) {
    if (hasResetToken) {
      showForm("reset");
    } else if (hash === "forgot-password") {
      showForm("forgot");
    } else {
      showForm(hash === "register" ? "register" : "login");
    }
  }
  await hydrateSecurityNotices({ container: breachNoticeBanner, apiFetch });
  if (await detectLocalMode()) {
    state.localMode = true;
    state.socialProviders = [];
    showLocalModeNotice();
    syncForgotPasswordMode();
    applySession(getLocalSession());
    renderSocialEntry();
    if (state.authenticated) {
      await loadAccountData();
    }
    return;
  }
  syncForgotPasswordMode();
  try {
    const [session, providersRes] = await Promise.all([
      apiFetch("/api/auth/session"),
      apiFetch("/api/auth/providers").catch(() => ({ providers: [] }))
    ]);
    state.socialProviders = Array.isArray(providersRes?.providers) ? providersRes.providers : [];
    if (hasResetToken) {
      // 비밀번호 재설정 링크로 진입하면 기존 로그인 여부와 무관하게 재설정 폼을 우선 표시한다.
      if (session?.authenticated) {
        applySession(session);
        $("#sessionSummary").classList.add("hidden");
      }
      showForm("reset");
      renderSocialEntry();
      return;
    }
    applySession(session);
    if (state.authenticated) {
      renderSocialEntry();
      await loadAccountData();
      return;
    }
    if (isConsent || hash === "oauth-consent") {
      const pending = await apiFetch("/api/auth/oauth/pending").catch(() => ({ pending: false }));
      if (pending?.pending) {
        showOAuthConsent(pending);
        await ensureGuestSession().catch(() => {});
        return;
      }
      setStatus("간편로그인 인증 시간이 만료되었습니다. 다시 시도해 주세요.", true);
      showForm("login");
    } else if (hash === "register") {
      await ensureGuestSession();
    }
    renderSocialEntry();
  } catch (error) {
    setStatus(formatApiError(error), true);
  }
}

function syncForgotPasswordMode() {
  const localNotice = $("#forgotPasswordLocalNotice");
  const submitBtn = $("#forgotPasswordSubmit");
  if (localNotice) {
    localNotice.classList.toggle("hidden", !state.localMode);
  }
  if (submitBtn) {
    submitBtn.disabled = state.localMode;
  }
}

function showOAuthConsent(pending) {
  state.pendingOAuth = pending;
  loginForm.classList.add("hidden");
  registerForm.classList.add("hidden");
  renderSocialEntry();
  oauthConsentPanel?.classList.remove("hidden");
  if (oauthConsentIntro) {
    const label = pending.providerLabel || PROVIDER_LABELS[pending.provider] || "간편로그인";
    oauthConsentIntro.textContent = `${label} 계정으로 처음 로그인하셨어요. 아래 필수 확인과 동의 후 계정이 생성되며, 동의하지 않으면 어떤 개인정보도 저장되지 않습니다.`;
  }
  if (oauthConsentEmail) {
    oauthConsentEmail.value = pending.email || "";
    oauthConsentEmail.readOnly = Boolean(pending.email);
  }
  if (oauthConsentDisplayName) {
    oauthConsentDisplayName.value = pending.displayName || "";
  }
}

async function submitOAuthConsent(event) {
  event.preventDefault();
  if (!state.pendingOAuth || !oauthConsentForm) {
    return;
  }
  setStatus("");
  const validation = validateFirstInvalidField(oauthConsentForm, [
    {
      input: oauthConsentEmail,
      validate: (el) => {
        const value = String(el.value || "").trim();
        if (!value) {
          return "이메일을 입력해 주세요.";
        }
        return validateEmailValue(value) ? true : "올바른 이메일 주소를 입력해 주세요.";
      }
    },
    {
      input: oauthConsentDisplayName,
      validate: (el) => (String(el.value || "").trim() ? true : "이름을 입력해 주세요.")
    },
    {
      input: $("#oauthAgeConsent"),
      validate: (el) => (el.checked ? true : "만 14세 이상 필수 확인에 체크해 주세요.")
    },
    {
      input: $("#oauthPrivacyConsent"),
      validate: (el) => (el.checked ? true : "개인정보 수집·이용 필수 동의에 체크해 주세요.")
    }
  ]);
  if (!validation.valid) {
    return;
  }
  if (!state.guestCsrfToken) {
    try {
      await ensureGuestSession();
    } catch {
      // 게스트 세션이 없는 환경에서도 가입 완료 진행
    }
  }
  const payload = formPayload(oauthConsentForm);
  payload.ageConfirmed = true;
  payload.privacyConsent = true;
  if (state.guestCsrfToken) {
    payload.guestMergeIdempotencyKey = freshKey();
  }
  setFormLoading(oauthConsentForm, true, "가입 중");
  setStatus("");
  try {
    const data = await apiFetch("/api/auth/oauth/complete-signup", {
      method: "POST",
      body: JSON.stringify(payload),
      csrfToken: state.guestCsrfToken || null
    });
    state.pendingOAuth = null;
    oauthConsentPanel?.classList.add("hidden");
    oauthConsentForm.reset();
    applySession(data);
    renderSocialEntry();
    setStatus("간편로그인 회원가입이 완료되었습니다.");
    const nextTarget = safeReturnUrl(data.next) || returnUrl;
    const mergeDone = !data.merge || ["completed", "succeeded"].includes(String(data.merge.status).toLowerCase());
    if (nextTarget && mergeDone) {
      window.location.assign(nextTarget);
      return;
    }
    if (data.merge) {
      state.mergeKey = payload.guestMergeIdempotencyKey || null;
      renderMerge(data.merge);
    }
    await loadAccountData();
  } catch (error) {
    setStatus(formatApiError(error), true);
  } finally {
    setFormLoading(oauthConsentForm, false, "가입 중");
  }
}

async function cancelOAuthConsent() {
  try {
    await apiFetch("/api/auth/oauth/cancel-pending", { method: "POST", body: "{}", csrfToken: null });
  } catch {
    // 쿠키 정리 실패 시에도 화면 상태 초기화
  }
  state.pendingOAuth = null;
  oauthConsentPanel?.classList.add("hidden");
  clearFormErrors(oauthConsentForm);
  oauthConsentForm?.reset();
  const params = new URLSearchParams(window.location.search);
  params.delete("oauth");
  const nextSearch = params.toString();
  window.history.replaceState(null, "", `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}#login`);
  showForm("login");
  renderSocialEntry();
  setStatus("간편로그인 가입이 취소되었습니다. 저장된 개인정보가 없습니다.");
}

function renderAccountSecurityControls() {
  const user = state.user;
  const isServerAuth = state.authenticated && !state.localMode && Boolean(user);

  const consentMeta = $("#sessionConsentMeta");
  if (consentMeta) {
    const consent = user?.consent;
    if (state.authenticated && consent?.privacyConsentAt) {
      const versionLabel = consent.version ? `v${consent.version}` : "";
      consentMeta.textContent = `개인정보 동의 기록${versionLabel ? ` (${versionLabel})` : ""} · ${formatDateTime(consent.privacyConsentAt)}`;
      consentMeta.hidden = false;
    } else {
      consentMeta.hidden = true;
    }
  }

  // 간편로그인 연동 관리(서버 모드 + 설정된 제공자가 1개 이상일 때)
  if (linkedAccountsSection && linkedProvidersList) {
    if (!isServerAuth || !state.socialProviders.length) {
      linkedAccountsSection.classList.add("hidden");
      linkedProvidersList.replaceChildren();
    } else {
      linkedAccountsSection.classList.remove("hidden");
      linkedProvidersList.replaceChildren();
      const linkedMap = new Map((user.linkedProviders || []).map((entry) => [entry.provider, entry]));
      const baseUrl = window.NAENGTEOL_API_BASE_URL || "";
      const canUnlink = Boolean(user.hasPassword) || linkedMap.size > 1;
      for (const provider of state.socialProviders) {
        const linked = linkedMap.get(provider.id);
        const row = document.createElement("div");
        row.className = "data-row linked-provider-row";
        const label = PROVIDER_LABELS[provider.id] || provider.label || provider.id;
        if (linked) {
          const meta = linked.providerEmail ? `연동됨 · ${linked.providerEmail}` : "연동됨";
          row.innerHTML = `
            <div>
              <strong>${escapeHtml(label)}</strong>
              <span>${escapeHtml(meta)}</span>
            </div>
            <button type="button" class="text-button" data-unlink-provider="${escapeHtml(provider.id)}" ${canUnlink ? "" : "disabled title=\"마지막 로그인 수단은 해제할 수 없습니다\""}>연동 해제</button>
          `;
        } else {
          const linkHref = `${resolveApiUrl(baseUrl, `/api/auth/oauth/${encodeURIComponent(provider.id)}/start`)}?mode=link&next=${encodeURIComponent("/me.html")}`;
          row.innerHTML = `
            <div>
              <strong>${escapeHtml(label)}</strong>
              <span>연동 안 됨</span>
            </div>
            <a class="secondary-button compact-button link-button" href="${escapeHtml(linkHref)}">연동하기</a>
          `;
        }
        linkedProvidersList.append(row);
      }
    }
  }

  // 비밀번호 설정·변경(서버 모드)
  if (passwordManageSection) {
    passwordManageSection.classList.toggle("hidden", !isServerAuth);
    if (isServerAuth) {
      const hasPassword = Boolean(user.hasPassword);
      $("#passwordManageSummary").textContent = hasPassword ? "비밀번호 변경" : "비밀번호 설정 (이메일 로그인 추가)";
      $("#currentPasswordGroup")?.classList.toggle("hidden", !hasPassword);
      const currentInput = $("#currentPasswordInput");
      if (currentInput) {
        currentInput.required = hasPassword;
      }
    }
  }

  // 셀프 탈퇴 폼: 비밀번호 계정은 비밀번호 입력, 소셜 전용 계정은 이메일 재입력 확인
  if (deleteAccountSection) {
    deleteAccountSection.classList.toggle("hidden", !isServerAuth);
    if (isServerAuth) {
      const hasPassword = Boolean(user.hasPassword);
      deletePasswordGroup?.classList.toggle("hidden", !hasPassword);
      deleteEmailGroup?.classList.toggle("hidden", hasPassword);
      const pwInput = $("#deleteAccountPassword");
      const emailInput = $("#deleteAccountEmail");
      if (pwInput) {
        pwInput.required = hasPassword;
      }
      if (emailInput) {
        emailInput.required = !hasPassword;
        emailInput.placeholder = user.email || "";
      }
    }
  }
}

async function unlinkOAuthProvider(provider) {
  if (!state.authenticated || state.localMode) {
    return;
  }
  setStatus("");
  try {
    const data = await apiFetch(`/api/auth/oauth/${encodeURIComponent(provider)}`, { method: "DELETE" });
    if (state.user) {
      state.user.linkedProviders = Array.isArray(data.linkedProviders) ? data.linkedProviders : [];
    }
    renderAccountSecurityControls();
    setStatus(`${PROVIDER_LABELS[provider] || provider} 연동을 해제했습니다.`);
  } catch (error) {
    setStatus(formatApiError(error), true);
  }
}

async function submitPasswordUpdate(event) {
  event.preventDefault();
  if (!state.authenticated || state.localMode || !passwordManageForm) {
    return;
  }
  setStatus("");
  const hasPassword = Boolean(state.user?.hasPassword);
  const checks = [];
  if (hasPassword) {
    checks.push({
      input: $("#currentPasswordInput"),
      validate: (el) => (String(el.value || "") ? true : "현재 비밀번호를 입력해 주세요.")
    });
  }
  checks.push({
    input: $("#newPasswordInput"),
    validate: (el) => formatMissingPasswordMessage(el.value) || true,
    onInvalid: () => newPasswordFeedback.validateNow()
  });
  const validation = validateFirstInvalidField(passwordManageForm, checks);
  if (!validation.valid) {
    return;
  }
  const payload = formPayload(passwordManageForm);
  setFormLoading(passwordManageForm, true, "저장 중");
  setStatus("");
  try {
    const data = await apiFetch("/api/auth/password", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    if (data.user) {
      state.user = data.user;
    } else if (state.user) {
      state.user.hasPassword = true;
    }
    passwordManageForm.reset();
    newPasswordFeedback.reset();
    if (passwordManageSection) {
      passwordManageSection.open = false;
    }
    renderAccountSecurityControls();
    setStatus("비밀번호가 저장되었습니다.");
  } catch (error) {
    setStatus(formatApiError(error), true);
  } finally {
    setFormLoading(passwordManageForm, false, "저장 중");
  }
}

async function exportMyData() {
  if (!state.authenticated || !state.user) {
    return;
  }
  setStatus("");
  try {
    const payload = state.localMode
      ? exportLocalAccountData(state.user.id)
      : await apiFetch("/api/auth/account/export");
    const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "naengteol-my-data.json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus("내 계정 데이터를 JSON 파일로 내려받았습니다.");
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
  const isRegister = kind === "register";
  const isForgot = kind === "forgot";
  const isReset = kind === "reset";
  const isLogin = !isRegister && !isForgot && !isReset;
  clearFormErrors(loginForm);
  clearFormErrors(registerForm);
  clearFormErrors(forgotPasswordForm);
  clearFormErrors(resetPasswordForm);
  registerPasswordFeedback.reset();
  resetPasswordFeedback.reset();
  loginForm.classList.toggle("hidden", !isLogin);
  registerForm.classList.toggle("hidden", !isRegister);
  forgotPasswordForm?.classList.toggle("hidden", !isForgot);
  resetPasswordForm?.classList.toggle("hidden", !isReset);
  syncForgotPasswordMode();
  renderSocialEntry();
  const nextHash = isRegister
    ? "register"
    : isForgot
      ? "forgot-password"
      : isReset
        ? "reset-password"
        : "login";
  // ?next=(돌아갈 곳)는 남겨 두고 #만 바꾼다.
  window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${nextHash}`);
}

async function submitForgotPassword(event) {
  event.preventDefault();
  if (!forgotPasswordForm) {
    return;
  }
  if (state.localMode) {
    setStatus("로컬 브라우저 모드에서는 비밀번호 재설정 이메일을 보낼 수 없습니다.", true);
    return;
  }
  setStatus("");
  const validation = validateFirstInvalidField(forgotPasswordForm, [
    {
      input: $("#forgotPasswordEmail"),
      validate: (el) => {
        const value = String(el.value || "").trim();
        if (!value) {
          return "가입한 이메일 주소를 입력해 주세요.";
        }
        return validateEmailValue(value) ? true : "올바른 이메일 주소를 입력해 주세요.";
      }
    }
  ]);
  if (!validation.valid) {
    return;
  }
  const payload = formPayload(forgotPasswordForm);
  setFormLoading(forgotPasswordForm, true, "발송 중");
  try {
    const data = await apiFetch("/api/auth/password-reset/request", {
      method: "POST",
      body: JSON.stringify({ email: payload.email }),
      csrfToken: null
    });
    setStatus(data.message || "비밀번호 재설정 안내 메일을 발송했습니다.");
  } catch (error) {
    setStatus(formatApiError(error), true);
  } finally {
    setFormLoading(forgotPasswordForm, false, "발송 중");
  }
}

async function submitResetPassword(event) {
  event.preventDefault();
  if (!resetPasswordForm) {
    return;
  }
  setStatus("");
  if (!state.resetToken) {
    setStatus("비밀번호 재설정 링크가 만료되었거나 올바르지 않습니다. 비밀번호 찾기를 다시 진행해 주세요.", true);
    return;
  }
  const newPasswordInput = $("#resetNewPassword");
  const confirmPasswordInput = $("#resetConfirmPassword");
  const validation = validateFirstInvalidField(resetPasswordForm, [
    {
      input: newPasswordInput,
      validate: (el) => formatMissingPasswordMessage(el.value) || true,
      onInvalid: () => resetPasswordFeedback.validateNow()
    },
    {
      input: confirmPasswordInput,
      validate: (el) => {
        const value = String(el.value || "");
        if (!value) {
          return "새 비밀번호를 한 번 더 입력해 주세요.";
        }
        return value === String(newPasswordInput?.value || "") ? true : "새 비밀번호가 서로 일치하지 않습니다.";
      }
    }
  ]);
  if (!validation.valid) {
    return;
  }
  setFormLoading(resetPasswordForm, true, "저장 중");
  try {
    const data = await apiFetch("/api/auth/password-reset/confirm", {
      method: "POST",
      body: JSON.stringify({
        token: state.resetToken,
        newPassword: String(newPasswordInput?.value || "")
      }),
      csrfToken: null
    });
    state.resetToken = null;
    state.authenticated = false;
    state.user = null;
    state.csrfToken = null;
    resetPasswordForm.reset();
    resetPasswordFeedback.reset();
    showForm("login");
    setStatus(data.message || "비밀번호가 재설정되었습니다. 새 비밀번호로 로그인해 주세요.");
    $("#loginEmail")?.focus();
  } catch (error) {
    setStatus(formatApiError(error), true);
  } finally {
    setFormLoading(resetPasswordForm, false, "저장 중");
  }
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
  setStatus("");
  const validation = validateFirstInvalidField(loginForm, [
    {
      input: $("#loginEmail"),
      validate: (el) => {
        const value = String(el.value || "").trim();
        if (!value) {
          return "이메일을 입력해 주세요.";
        }
        return validateEmailValue(value) ? true : "올바른 이메일 주소를 입력해 주세요.";
      }
    },
    {
      input: $("#loginPassword"),
      validate: (el) => (String(el.value || "") ? true : "비밀번호를 입력해 주세요.")
    }
  ]);
  if (!validation.valid) {
    return;
  }
  const payload = {
    ...formPayload(loginForm),
    keepLoggedIn: Boolean($("#loginKeepLoggedIn")?.checked)
  };
  await submitForm(loginForm, "/api/auth/login", "로그인되었습니다.", false, payload);
}

/**
 * 회원가입 시 게스트 CSRF 토큰과 멱등성 키(guestMergeIdempotencyKey)를 함께 보내
 * 현재 브라우저의 게스트 재료·선택 기록을 새 계정에 안전하게 병합한다.
 */
async function submitRegister(event) {
  event.preventDefault();
  setStatus("");
  const validation = validateFirstInvalidField(registerForm, [
    {
      input: $("#registerEmail"),
      validate: (el) => {
        const value = String(el.value || "").trim();
        if (!value) {
          return "이메일을 입력해 주세요.";
        }
        return validateEmailValue(value) ? true : "올바른 이메일 주소를 입력해 주세요.";
      }
    },
    {
      input: $("#registerDisplayName"),
      validate: (el) => (String(el.value || "").trim() ? true : "이름을 입력해 주세요.")
    },
    {
      input: $("#registerPassword"),
      validate: (el) => formatMissingPasswordMessage(el.value) || true,
      onInvalid: () => registerPasswordFeedback.validateNow()
    },
    {
      input: $("#registerAgeConsent"),
      validate: (el) => (el.checked ? true : "만 14세 이상 필수 확인에 체크해 주세요.")
    },
    {
      input: $("#registerPrivacyConsent"),
      validate: (el) => (el.checked ? true : "개인정보 수집·이용 필수 동의에 체크해 주세요.")
    }
  ]);
  if (!validation.valid) {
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
    clearFormErrors(form);
    if (form === registerForm) {
      registerPasswordFeedback.reset();
    }
    form.reset();
    if (form === loginForm && $("#loginKeepLoggedIn")) {
      $("#loginKeepLoggedIn").checked = true;
    }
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
    renderAccountSecurityControls();
    renderSocialEntry();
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
    renderAccountSecurityControls();
    renderSocialEntry();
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
  const hasPassword = Boolean(state.user?.hasPassword);
  setStatus("");
  const validation = validateFirstInvalidField(deleteAccountForm, [
    hasPassword
      ? {
          input: $("#deleteAccountPassword"),
          validate: (el) => (String(el.value || "") ? true : "현재 비밀번호를 입력해 주세요.")
        }
      : {
          input: $("#deleteAccountEmail"),
          validate: (el) => {
            const value = String(el.value || "").trim();
            if (!value) {
              return "계정 이메일 주소를 입력해 주세요.";
            }
            return validateEmailValue(value) ? true : "올바른 이메일 주소를 입력해 주세요.";
          }
        },
    {
      input: $("#deleteAccountConfirm"),
      validate: (el) => (el.checked ? true : "영구 삭제 안내를 확인하고 체크해 주세요.")
    }
  ]);
  if (!validation.valid) {
    return;
  }
  const password = String($("#deleteAccountPassword")?.value || "");
  const confirmEmail = String($("#deleteAccountEmail")?.value || "").trim();
  setFormLoading(deleteAccountForm, true, "탈퇴 처리 중");
  setStatus("");
  try {
    await apiFetch("/api/auth/account/delete", {
      method: "POST",
      body: JSON.stringify(
        hasPassword
          ? { password, confirmDelete: true }
          : { confirmEmail, confirmDelete: true }
      )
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
    renderAccountSecurityControls();
    renderSocialEntry();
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
  if (state.authenticated) {
    loginForm.classList.add("hidden");
    registerForm.classList.add("hidden");
    oauthConsentPanel?.classList.add("hidden");
  }
  if (state.user) {
    $("#sessionName").textContent = state.user.displayName || "사용자";
    $("#sessionEmail").textContent = state.user.email || "";
  }
  renderAccountSecurityControls();
  renderSocialEntry();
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
