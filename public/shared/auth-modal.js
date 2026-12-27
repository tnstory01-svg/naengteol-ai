/**
 * 게스트 우선 둘러보기 + 필요 시 현재 화면 위에 뜨는 로그인·회원가입 모달(<dialog>) 및 보조 페이지 게스트 바 모듈.
 *
 * [설계 원칙]
 * - 페이지 이동 없이 현재 화면(담은 재료·추천 결과·도감·생활도구 입력값)을 유지한 채 로그인/회원가입을 완료한다.
 * - 서버 DB 연결 모드와 브라우저 로컬 모드(storageDisabled) 모두 동일하게 지원한다.
 * - 사용자가 "게스트로 임시 저장하고 계속하기"를 선택하면 현재 탭(sessionStorage)에 기억해
 *   같은 세션 동안 로그인 모달로 반복 방해하지 않는다(DESIGN.md 5원칙: No Useless Info · No Forced Choice).
 * - CSP(style-src 'self', script-src 'self') 준수를 위해 인라인 스타일·스크립트를 일절 쓰지 않는다.
 */

import { createApiClient, formatApiError, resolveApiUrl } from "./api-client.js";
import {
  attachPasswordRuleFeedback,
  clearFormErrors,
  formatMissingPasswordMessage,
  validateEmailValue,
  validateFirstInvalidField
} from "./form-validation.js";
import { getLocalSession, loginLocalAccount, registerLocalAccount } from "./local-account.js";
import {
  escapeHtml,
  formPayload,
  freshKey,
  readSessionJson,
  setFormLoading,
  setStatusMessage,
  writeSessionJson
} from "./ui-utils.js";

export const GUEST_CONTINUE_KEY = "naengteol:guest-continue";

export function hasGuestContinue() {
  return readSessionJson(GUEST_CONTINUE_KEY, false) === true;
}

export function markGuestContinue() {
  writeSessionJson(GUEST_CONTINUE_KEY, true);
}

export function clearGuestContinue() {
  try {
    globalThis.sessionStorage?.removeItem(GUEST_CONTINUE_KEY);
  } catch {
    // 저장소 접근이 제한된 환경에서도 화면 동작은 유지한다.
  }
}

/**
 * 새 탭 열기(Ctrl/Cmd/Shift/가운데 클릭 등)를 방해하지 않기 위해 일반 좌클릭인지 확인한다.
 */
export function isPlainClick(event) {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export const SOCIAL_PROVIDER_ORDER = Object.freeze(["google", "naver", "kakao"]);

const SOCIAL_PROVIDER_META = Object.freeze({
  google: Object.freeze({ name: "Google", label: "Google로 계속하기", badge: "G" }),
  naver: Object.freeze({ name: "네이버", label: "네이버로 계속하기", badge: "N" }),
  kakao: Object.freeze({ name: "카카오", label: "카카오로 계속하기", badge: "K" })
});

/**
 * 간편로그인(Google·네이버·카카오) 버튼 목록을 렌더링한다.
 * - 설정된 제공자는 실제 OAuth 시작 링크(<a>)로 연결한다.
 * - showUnconfigured=true일 때는 미설정/로컬 모드 제공자도 '준비 중' 버튼(<button>)으로 노출하고,
 *   클릭 시 깨진 이동 없이 친절한 안내를 표시한다.
 */
export function renderSocialProviderButtons(
  container,
  section,
  providers,
  {
    nextPath = "./",
    mode = "login",
    visible = true,
    showUnconfigured = false,
    localMode = false,
    onUnconfiguredClick = null
  } = {}
) {
  if (!container || !section) {
    return;
  }
  container.replaceChildren();
  if (!visible) {
    section.hidden = true;
    return;
  }
  const configuredIds = new Set(
    localMode || !Array.isArray(providers)
      ? []
      : providers.map((item) => item?.id).filter((id) => Boolean(id && SOCIAL_PROVIDER_META[id]))
  );
  const providerIds = showUnconfigured
    ? SOCIAL_PROVIDER_ORDER
    : SOCIAL_PROVIDER_ORDER.filter((id) => configuredIds.has(id));
  if (!providerIds.length) {
    section.hidden = true;
    return;
  }

  const baseUrl = window.NAENGTEOL_API_BASE_URL || "";
  for (const id of providerIds) {
    const meta = SOCIAL_PROVIDER_META[id];
    const isConfigured = !localMode && configuredIds.has(id);
    if (isConfigured) {
      const link = document.createElement("a");
      link.className = `social-auth-btn social-auth-${id}`;
      link.dataset.socialProvider = id;
      link.dataset.socialConfigured = "true";
      const query = new URLSearchParams();
      if (nextPath) {
        query.set("next", nextPath);
      }
      if (mode === "link") {
        query.set("mode", "link");
      }
      const startPath = resolveApiUrl(baseUrl, `/api/auth/oauth/${encodeURIComponent(id)}/start`);
      link.href = `${startPath}?${query.toString()}`;
      link.innerHTML = `<span class="social-badge" aria-hidden="true">${escapeHtml(meta.badge)}</span><span class="social-btn-label">${escapeHtml(meta.label)}</span>`;
      container.append(link);
    } else {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `social-auth-btn social-auth-${id} is-unconfigured`;
      button.dataset.socialProvider = id;
      button.dataset.socialConfigured = "false";
      button.innerHTML = `<span class="social-badge" aria-hidden="true">${escapeHtml(meta.badge)}</span><span class="social-btn-label">${escapeHtml(meta.label)}</span><small class="social-state-tag">준비 중</small>`;
      button.addEventListener("click", () => {
        onUnconfiguredClick?.(id, meta);
      });
      container.append(button);
    }
  }
  section.hidden = false;
}

function buildModalMarkup() {
  return `
    <div class="auth-modal-card">
      <div class="auth-modal-head">
        <div>
          <p id="authModalEyebrow" class="eyebrow">게스트 모드</p>
          <h2 id="authModalTitle">로그인</h2>
        </div>
        <button type="button" class="auth-modal-close" data-auth-modal-close aria-label="닫기">×</button>
      </div>
      <p id="authModalSubtitle" class="muted-copy auth-modal-subtitle"></p>
      <p id="authModalLocalNotice" class="auth-modal-local-notice" hidden>
        지금은 서버 저장이 꺼져 있어 계정과 기록이 이 브라우저에만 저장됩니다.
      </p>
      <div id="authModalStatus" class="inline-message hidden" role="status" aria-live="polite"></div>

      <div id="authModalSocialSection" class="social-auth-section" hidden>
        <p class="social-auth-heading">간편로그인으로 빠르게 시작</p>
        <div id="authModalSocialList" class="social-auth-list"></div>
        <p class="social-auth-divider"><span>또는 이메일로 계속하기</span></p>
      </div>

      <form id="authModalLoginForm" class="hub-form" novalidate>
        <label for="authModalLoginEmail">이메일</label>
        <input id="authModalLoginEmail" name="email" type="email" autocomplete="email" required />
        <label for="authModalLoginPassword">비밀번호</label>
        <input id="authModalLoginPassword" name="password" type="password" autocomplete="current-password" required />
        <label class="consent-check keep-login-check" for="authModalKeepLoggedIn">
          <input id="authModalKeepLoggedIn" name="keepLoggedIn" type="checkbox" value="true" checked />
          <span>로그인 상태 유지 <small>(공용 기기에서는 체크를 해제하세요)</small></span>
        </label>
        <button class="primary-button" type="submit">로그인</button>
        <p class="form-switch">
          <button class="link-like-button" type="button" id="authModalShowForgot">비밀번호를 잊으셨나요?</button>
        </p>
        <p class="form-switch">
          계정이 없나요?
          <button class="link-like-button" type="button" id="authModalShowRegister">회원가입</button>
        </p>
      </form>

      <form id="authModalForgotForm" class="hub-form hidden" novalidate>
        <p class="muted-copy">가입한 이메일 주소를 입력하면 비밀번호 재설정 링크를 메일로 보내 드립니다. (30분 유효 · 1회용)</p>
        <p id="authModalForgotLocalNotice" class="muted-copy hidden">현재 서버 저장이 꺼져 있어 로컬 브라우저 모드로 동작 중입니다. 비밀번호 재설정 이메일 발송은 서버 연결 환경에서만 이용할 수 있습니다.</p>
        <label for="authModalForgotEmail">가입 이메일</label>
        <input id="authModalForgotEmail" name="email" type="email" autocomplete="email" required />
        <button class="primary-button" type="submit" id="authModalForgotSubmit">재설정 이메일 보내기</button>
        <p class="form-switch">
          <button class="link-like-button" type="button" id="authModalBackToLogin">로그인으로 돌아가기</button>
        </p>
      </form>

      <form id="authModalRegisterForm" class="hub-form hidden" novalidate>
        <label for="authModalRegisterEmail">이메일</label>
        <input id="authModalRegisterEmail" name="email" type="email" autocomplete="email" required />
        <label for="authModalRegisterDisplayName">이름</label>
        <input id="authModalRegisterDisplayName" name="displayName" type="text" autocomplete="name" required />
        <label for="authModalRegisterPassword">비밀번호</label>
        <input id="authModalRegisterPassword" name="password" type="password" autocomplete="new-password" minlength="10" required aria-describedby="authModalPasswordRules" />
        <div id="authModalPasswordRules" class="password-rules" aria-live="polite"></div>
        <fieldset class="consent-box">
          <legend>필수 확인 및 동의</legend>
          <details class="consent-details">
            <summary>개인정보 수집·이용 및 국외 처리위탁 요약 보기</summary>
            <ul>
              <li><strong>수집·이용 목적</strong>: 회원 식별·로그인 유지, 저장 재료·메뉴 선택 기록 관리, 부정 이용 방지</li>
              <li><strong>수집 항목</strong>: 이메일, 이름, 비밀번호(단방향 해시 보관), 서버 연결 시 접속 기기 정보(User-Agent)·IP 해시·세션 쿠키</li>
              <li><strong>보유·이용 기간</strong>: 회원 탈퇴 또는 삭제 요청 시까지 (세션 기본 30일·유지 해제 시 브라우저 종료까지, 게스트 30일, 미선택 추천 로그 30일)</li>
              <li><strong>국외 처리위탁·보관(서버 연결 시)</strong>: Vercel·Supabase(미국 등 클라우드) 호스팅 및 저장</li>
              <li><strong>동의 거부 권리 및 불이익</strong>: 동의를 거부할 수 있으나, 필수 항목 미동의 시 회원가입이 제한됩니다(비로그인 추천·도감·생활도구는 이용 가능).</li>
            </ul>
            <p><a class="text-link" href="./privacy.html" target="_blank" rel="noopener noreferrer">개인정보 처리방침 전문 보기</a> · <a class="text-link" href="./terms.html" target="_blank" rel="noopener noreferrer">이용약관</a></p>
          </details>
          <label class="consent-check" for="authModalAgeConsent">
            <input id="authModalAgeConsent" name="ageConfirmed" type="checkbox" value="true" required />
            <span><strong>[필수]</strong> 만 14세 이상입니다. <small>(만 14세 미만은 가입이 제한됩니다)</small></span>
          </label>
          <label class="consent-check" for="authModalPrivacyConsent">
            <input id="authModalPrivacyConsent" name="privacyConsent" type="checkbox" value="true" required />
            <span><strong>[필수]</strong> 개인정보 수집·이용 및 서버 연결 시 국외 처리위탁·보관 안내를 확인하고 동의합니다.</span>
          </label>
        </fieldset>
        <button class="primary-button" type="submit">회원가입</button>
        <p class="form-switch">
          이미 계정이 있나요?
          <button class="link-like-button" type="button" id="authModalShowLogin">로그인</button>
        </p>
      </form>

      <div class="auth-modal-footer">
        <button type="button" id="authModalGuestContinue" class="secondary-button auth-modal-guest-btn" hidden>
          게스트로 임시 저장하고 계속하기
        </button>
        <button type="button" id="authModalDismissGuest" class="plain-button" hidden>
          게스트로 계속 둘러보기
        </button>
      </div>
    </div>
  `;
}

function ensureDialogElement() {
  const existing = document.querySelector("#authModal");
  if (existing) {
    return existing;
  }
  const dialog = document.createElement("dialog");
  dialog.id = "authModal";
  dialog.className = "auth-modal";
  dialog.setAttribute("aria-labelledby", "authModalTitle");
  dialog.setAttribute("aria-describedby", "authModalSubtitle");
  dialog.innerHTML = buildModalMarkup();
  document.body.append(dialog);
  return dialog;
}

/**
 * 현재 화면 위에 뜨는 로그인·회원가입 모달 컨트롤러를 생성한다.
 */
export function createAuthModal({
  apiFetch,
  isLocalMode = () => false,
  getGuestCsrfToken = () => null,
  ensureGuestSession = async () => null,
  getSocialProviders = null,
  onAuthenticated = null
} = {}) {
  const dialog = ensureDialogElement();
  const eyebrowEl = dialog.querySelector("#authModalEyebrow");
  const titleEl = dialog.querySelector("#authModalTitle");
  const subtitleEl = dialog.querySelector("#authModalSubtitle");
  const localNoticeEl = dialog.querySelector("#authModalLocalNotice");
  const statusEl = dialog.querySelector("#authModalStatus");
  const closeButton = dialog.querySelector("[data-auth-modal-close]");
  const loginForm = dialog.querySelector("#authModalLoginForm");
  const registerForm = dialog.querySelector("#authModalRegisterForm");
  const forgotForm = dialog.querySelector("#authModalForgotForm");
  const loginEmail = dialog.querySelector("#authModalLoginEmail");
  const loginPassword = dialog.querySelector("#authModalLoginPassword");
  const keepLoggedInInput = dialog.querySelector("#authModalKeepLoggedIn");
  const forgotEmail = dialog.querySelector("#authModalForgotEmail");
  const forgotLocalNotice = dialog.querySelector("#authModalForgotLocalNotice");
  const forgotSubmit = dialog.querySelector("#authModalForgotSubmit");
  const showForgotButton = dialog.querySelector("#authModalShowForgot");
  const backToLoginButton = dialog.querySelector("#authModalBackToLogin");
  const registerEmail = dialog.querySelector("#authModalRegisterEmail");
  const registerDisplayName = dialog.querySelector("#authModalRegisterDisplayName");
  const registerPassword = dialog.querySelector("#authModalRegisterPassword");
  const registerPasswordRules = dialog.querySelector("#authModalPasswordRules");
  const ageConsent = dialog.querySelector("#authModalAgeConsent");
  const privacyConsent = dialog.querySelector("#authModalPrivacyConsent");
  const registerPasswordFeedback = attachPasswordRuleFeedback(registerPassword, registerPasswordRules);
  const showRegisterButton = dialog.querySelector("#authModalShowRegister");
  const showLoginButton = dialog.querySelector("#authModalShowLogin");
  const socialSection = dialog.querySelector("#authModalSocialSection");
  const socialList = dialog.querySelector("#authModalSocialList");
  const guestContinueButton = dialog.querySelector("#authModalGuestContinue");
  const dismissGuestButton = dialog.querySelector("#authModalDismissGuest");
  const footerEl = dialog.querySelector(".auth-modal-footer");

  let pendingResolve = null;
  let previousFocus = null;
  let usingDefaultTitle = true;
  let cachedProviders = null;

  async function resolveSocialProviders() {
    if (isLocalMode()) {
      return [];
    }
    if (typeof getSocialProviders === "function") {
      const provided = await getSocialProviders();
      return Array.isArray(provided) ? provided : [];
    }
    if (cachedProviders !== null) {
      return cachedProviders;
    }
    try {
      const data = await apiFetch("/api/auth/providers");
      cachedProviders = Array.isArray(data?.providers) ? data.providers : [];
    } catch {
      cachedProviders = [];
    }
    return cachedProviders;
  }

  function renderModalSocial(providers) {
    const isForgot = Boolean(forgotForm && !forgotForm.classList.contains("hidden"));
    const localMode = Boolean(isLocalMode());
    const currentNext = `${window.location.pathname}${window.location.search}${window.location.hash}` || "/";
    renderSocialProviderButtons(socialList, socialSection, providers, {
      nextPath: currentNext,
      visible: !isForgot,
      showUnconfigured: true,
      localMode,
      onUnconfiguredClick: (_id, meta) => {
        setStatus(
          localMode
            ? `${meta.name} 간편로그인은 서버 저장이 연결된 환경에서만 이용할 수 있어요. 아래 이메일 로그인이나 게스트 둘러보기를 이용해 주세요.`
            : `${meta.name} 간편로그인 연동 키가 아직 설정되지 않았어요. 아래 이메일 로그인이나 게스트 둘러보기를 이용해 주세요.`,
          false
        );
        const focusInput = !registerForm.classList.contains("hidden") ? registerEmail : loginEmail;
        focusInput?.focus();
      }
    });
  }

  async function syncSocialSection() {
    renderModalSocial(cachedProviders || []);
    if (isLocalMode()) {
      return;
    }
    const providers = await resolveSocialProviders();
    renderModalSocial(providers);
  }

  function setStatus(text, isError = false) {
    setStatusMessage(statusEl, text, isError, { alertOnError: true });
  }

  function showForm(kind, { focusEmail = false, clearStatus = false } = {}) {
    const isRegister = kind === "register";
    const isForgot = kind === "forgot";
    const isLogin = !isRegister && !isForgot;
    clearFormErrors(loginForm);
    clearFormErrors(registerForm);
    clearFormErrors(forgotForm);
    registerPasswordFeedback.reset();
    loginForm.classList.toggle("hidden", !isLogin);
    registerForm.classList.toggle("hidden", !isRegister);
    forgotForm?.classList.toggle("hidden", !isForgot);
    if (forgotLocalNotice) {
      forgotLocalNotice.classList.toggle("hidden", !isLocalMode());
    }
    if (forgotSubmit) {
      forgotSubmit.disabled = Boolean(isLocalMode());
    }
    if (socialSection && isForgot) {
      socialSection.hidden = true;
    } else if (!isForgot) {
      void syncSocialSection();
    }
    if (usingDefaultTitle) {
      titleEl.textContent = isRegister ? "회원가입" : isForgot ? "비밀번호 찾기" : "로그인";
    }
    if (clearStatus) {
      setStatus("");
    }
    if (focusEmail) {
      (isRegister ? registerEmail : isForgot ? forgotEmail : loginEmail)?.focus();
    }
  }

  function isOpen() {
    return dialog.open || dialog.hasAttribute("open");
  }

  function closeDialogElement() {
    if (typeof dialog.close === "function" && dialog.open) {
      dialog.close();
    } else {
      dialog.removeAttribute("open");
    }
  }

  function finish(result) {
    const resolve = pendingResolve;
    pendingResolve = null;
    const restoreTarget = previousFocus;
    previousFocus = null;
    closeDialogElement();
    if (result.outcome === "cancelled" && restoreTarget && typeof restoreTarget.focus === "function" && restoreTarget.isConnected) {
      restoreTarget.focus();
    }
    resolve?.(result);
  }

  if (dialog.dataset.authModalBound !== "true") {
    dialog.dataset.authModalBound = "true";

    showRegisterButton.addEventListener("click", () => {
      showForm("register", { focusEmail: true, clearStatus: true });
    });

    showLoginButton.addEventListener("click", () => {
      showForm("login", { focusEmail: true, clearStatus: true });
    });

    showForgotButton?.addEventListener("click", () => {
      if (forgotEmail && !forgotEmail.value && loginEmail?.value) {
        forgotEmail.value = loginEmail.value.trim();
      }
      showForm("forgot", { focusEmail: true, clearStatus: true });
    });

    backToLoginButton?.addEventListener("click", () => {
      showForm("login", { focusEmail: true, clearStatus: true });
    });

    forgotForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (isLocalMode()) {
        setStatus("로컬 브라우저 모드에서는 비밀번호 재설정 이메일을 보낼 수 없습니다.", true);
        return;
      }
      setStatus("");
      const validation = validateFirstInvalidField(forgotForm, [
        {
          input: forgotEmail,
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
      const payload = formPayload(forgotForm);
      setFormLoading(forgotForm, true, "발송 중");
      try {
        const data = await apiFetch("/api/auth/password-reset/request", {
          method: "POST",
          body: JSON.stringify({ email: payload.email }),
          csrfToken: null
        });
        setStatus(data.message || "비밀번호 재설정 안내 메일을 발송했습니다.", false);
      } catch (error) {
        setStatus(formatApiError(error), true);
      } finally {
        setFormLoading(forgotForm, false, "발송 중");
      }
    });

    closeButton.addEventListener("click", () => {
      finish({ outcome: "cancelled" });
    });

    dismissGuestButton.addEventListener("click", () => {
      finish({ outcome: "cancelled" });
    });

    guestContinueButton.addEventListener("click", () => {
      markGuestContinue();
      finish({ outcome: "guest" });
    });

    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      finish({ outcome: "cancelled" });
    });

    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) {
        finish({ outcome: "cancelled" });
      }
    });

    loginForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      setStatus("");
      const validation = validateFirstInvalidField(loginForm, [
        {
          input: loginEmail,
          validate: (el) => {
            const value = String(el.value || "").trim();
            if (!value) {
              return "이메일을 입력해 주세요.";
            }
            return validateEmailValue(value) ? true : "올바른 이메일 주소를 입력해 주세요.";
          }
        },
        {
          input: loginPassword,
          validate: (el) => (String(el.value || "") ? true : "비밀번호를 입력해 주세요.")
        }
      ]);
      if (!validation.valid) {
        return;
      }
      const payload = {
        ...formPayload(loginForm),
        keepLoggedIn: Boolean(keepLoggedInInput?.checked)
      };
      setFormLoading(loginForm, true, "로그인 중");
      setStatus("");
      try {
        const data = isLocalMode()
          ? await loginLocalAccount(payload)
          : await apiFetch("/api/auth/login", {
              method: "POST",
              body: JSON.stringify(payload),
              csrfToken: null
            });
        clearGuestContinue();
        await onAuthenticated?.(data);
        clearFormErrors(loginForm);
        loginForm.reset();
        if (keepLoggedInInput) {
          keepLoggedInInput.checked = true;
        }
        finish({ outcome: "authenticated", data });
      } catch (error) {
        setStatus(formatApiError(error), true);
      } finally {
        setFormLoading(loginForm, false, "로그인 중");
      }
    });

    registerForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      setStatus("");
      const validation = validateFirstInvalidField(registerForm, [
        {
          input: registerEmail,
          validate: (el) => {
            const value = String(el.value || "").trim();
            if (!value) {
              return "이메일을 입력해 주세요.";
            }
            return validateEmailValue(value) ? true : "올바른 이메일 주소를 입력해 주세요.";
          }
        },
        {
          input: registerDisplayName,
          validate: (el) => (String(el.value || "").trim() ? true : "이름을 입력해 주세요.")
        },
        {
          input: registerPassword,
          validate: (el) => formatMissingPasswordMessage(el.value) || true,
          onInvalid: () => registerPasswordFeedback.validateNow()
        },
        {
          input: ageConsent,
          validate: (el) => (el.checked ? true : "만 14세 이상 필수 확인에 체크해 주세요.")
        },
        {
          input: privacyConsent,
          validate: (el) => (el.checked ? true : "개인정보 수집·이용 필수 동의에 체크해 주세요.")
        }
      ]);
      if (!validation.valid) {
        return;
      }
      const payload = formPayload(registerForm);
      payload.ageConfirmed = true;
      payload.privacyConsent = true;

      setFormLoading(registerForm, true, "가입 중");
      setStatus("");
      try {
        let data;
        if (isLocalMode()) {
          data = await registerLocalAccount(payload);
        } else {
          let guestCsrf = getGuestCsrfToken?.() || null;
          if (!guestCsrf) {
            guestCsrf = (await ensureGuestSession?.()) || getGuestCsrfToken?.() || null;
          }
          payload.guestMergeIdempotencyKey = freshKey();
          data = await apiFetch("/api/auth/register", {
            method: "POST",
            body: JSON.stringify(payload),
            csrfToken: guestCsrf
          });
        }
        clearGuestContinue();
        await onAuthenticated?.(data);
        clearFormErrors(registerForm);
        registerPasswordFeedback.reset();
        registerForm.reset();
        finish({ outcome: "authenticated", data });
      } catch (error) {
        if (error?.status === 409) {
          showForm("login", { focusEmail: false, clearStatus: false });
          loginEmail.value = payload.email || "";
          loginPassword.focus();
          setStatus("이미 가입된 이메일이에요. 비밀번호를 넣고 로그인해 주세요.", false);
          return;
        }
        setStatus(formatApiError(error), true);
      } finally {
        setFormLoading(registerForm, false, "가입 중");
      }
    });
  }

  function open(options = {}) {
    if (pendingResolve) {
      const prev = pendingResolve;
      pendingResolve = null;
      prev({ outcome: "cancelled" });
    }

    const {
      mode = "login",
      eyebrow = "게스트 모드",
      title = "",
      subtitle = "계정으로 냉장고 재료와 털기 기록을 이어서 관리하세요.",
      guestActionLabel = "",
      showDismissAsGuest = true
    } = options;

    previousFocus = document.activeElement;
    usingDefaultTitle = !title;

    eyebrowEl.textContent = eyebrow;
    titleEl.textContent = title || (mode === "register" ? "회원가입" : "로그인");
    subtitleEl.textContent = subtitle;
    subtitleEl.hidden = !subtitle;
    localNoticeEl.hidden = !Boolean(isLocalMode());
    setStatus("");

    const hasGuestAction = Boolean(guestActionLabel);
    guestContinueButton.textContent = guestActionLabel || "게스트로 임시 저장하고 계속하기";
    guestContinueButton.hidden = !hasGuestAction;
    const showDismiss = !hasGuestAction && showDismissAsGuest !== false;
    dismissGuestButton.hidden = !showDismiss;
    footerEl.hidden = !hasGuestAction && !showDismiss;

    showForm(mode === "register" ? "register" : "login", { focusEmail: false, clearStatus: true });
    if (keepLoggedInInput) {
      keepLoggedInInput.checked = true;
    }
    void syncSocialSection();

    if (!isOpen()) {
      if (typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
    }

    const focusTarget = mode === "register" ? registerEmail : loginEmail;
    requestAnimationFrame(() => focusTarget?.focus());

    return new Promise((resolve) => {
      pendingResolve = resolve;
    });
  }

  function close() {
    if (isOpen() || pendingResolve) {
      finish({ outcome: "cancelled" });
    }
  }

  return {
    open,
    close,
    isOpen,
    hasGuestContinue,
    markGuestContinue,
    clearGuestContinue
  };
}

/**
 * 보조 페이지(재료 도감·재료 상세·생활도구)의 상단 게스트/로그인 바를 초기화하고 모달을 연결한다.
 */
export async function initPageGuestBar({ containerSelector = "[data-page-auth-bar]" } = {}) {
  const container = document.querySelector(containerSelector);
  if (!container) {
    return null;
  }
  const guestBadge = container.querySelector("#guestModeBadge");
  const accountButton = container.querySelector("#accountButton");
  if (!accountButton) {
    return null;
  }

  const pageState = {
    localMode: false,
    authenticated: false,
    user: null,
    csrfToken: null,
    guestCsrfToken: null
  };

  const { apiFetch } = createApiClient({
    baseUrl: window.NAENGTEOL_API_BASE_URL,
    credentials: "include",
    getCsrfToken: () => (pageState.authenticated ? pageState.csrfToken : pageState.guestCsrfToken)
  });

  function currentFallbackLoginHref() {
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    return `./me.html?next=${encodeURIComponent(current || "./")}#login`;
  }

  function renderBar() {
    if (guestBadge) {
      guestBadge.hidden = pageState.authenticated;
    }
    if (pageState.authenticated && pageState.user) {
      accountButton.textContent = pageState.user.displayName || "내 정보";
      accountButton.href = "./me.html";
      accountButton.setAttribute("aria-label", `내 정보: ${pageState.user.email}`);
    } else {
      accountButton.textContent = "로그인";
      accountButton.href = currentFallbackLoginHref();
      accountButton.removeAttribute("aria-label");
    }
  }

  async function ensureGuestSession() {
    if (pageState.localMode) {
      return null;
    }
    try {
      const data = await apiFetch("/api/guest/session", {
        method: "POST",
        body: "{}",
        csrfToken: null
      });
      pageState.guestCsrfToken = data.csrfToken || null;
      return pageState.guestCsrfToken;
    } catch {
      return null;
    }
  }

  const authModal = createAuthModal({
    apiFetch,
    isLocalMode: () => pageState.localMode,
    getGuestCsrfToken: () => pageState.guestCsrfToken,
    ensureGuestSession,
    onAuthenticated: (data) => {
      pageState.authenticated = Boolean(data?.authenticated);
      pageState.user = data?.user || null;
      pageState.csrfToken = data?.csrfToken || null;
      renderBar();
    }
  });

  accountButton.addEventListener("click", (event) => {
    if (pageState.authenticated || !isPlainClick(event)) {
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

  renderBar();

  try {
    const health = await apiFetch("/health");
    pageState.localMode = health.storageMode === "none" || health.ok === false;
  } catch {
    pageState.localMode = true;
  }

  if (pageState.localMode) {
    const localSession = getLocalSession();
    pageState.authenticated = Boolean(localSession.authenticated);
    pageState.user = localSession.user || null;
    pageState.csrfToken = localSession.csrfToken || null;
  } else {
    try {
      const session = await apiFetch("/api/auth/session");
      pageState.authenticated = Boolean(session.authenticated);
      pageState.user = session.user || null;
      pageState.csrfToken = session.csrfToken || null;
    } catch {
      pageState.authenticated = false;
      pageState.user = null;
      pageState.csrfToken = null;
    }
  }
  renderBar();

  return { authModal, state: pageState, renderBar };
}
