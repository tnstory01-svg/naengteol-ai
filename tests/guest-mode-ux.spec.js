import { test, expect } from "./support/isolated-server.js";

// 게스트 우선 둘러보기 + 필요 시 현재 화면 위에 뜨는 로그인 모달 UX 회귀 검사.

test("guest browsing works across home, guide, and tools without forcing login", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/");
  await expect(page.locator("#guestModeBadge")).toBeVisible();
  await expect(page.locator("#guestModeBadge")).toHaveText("게스트");
  await expect(page.locator("#accountButton")).toHaveText("로그인");
  await expect(page.locator("#authModal")).toBeHidden();

  await page.locator("#demoButton").click();
  await page.locator("#recommendForm button[type=submit]").click();
  await expect(page.locator("#recipes .recipe-card")).toHaveCount(3);
  await expect(page.locator("#authModal")).toBeHidden();

  await page.goto("/ingredients.html");
  await expect(page.locator("#guestModeBadge")).toBeVisible();
  await expect(page.locator("#accountButton")).toHaveText("로그인");
  await expect(page.locator("#authModal")).toBeHidden();

  await page.goto("/ingredient.html?id=egg");
  await expect(page.locator("#guestModeBadge")).toBeVisible();
  await expect(page.locator("#accountButton")).toHaveText("로그인");
  await expect(page.locator("#authModal")).toBeHidden();

  await page.goto("/tools.html");
  await expect(page.locator("#guestModeBadge")).toBeVisible();
  await expect(page.locator("#accountButton")).toHaveText("로그인");
  await expect(page.locator("#authModal")).toBeHidden();

  expect(errors).toEqual([]);
});

test("pantry save triggers login modal; cancel keeps form intact and modal sign-up auto-completes save", async ({ page }, testInfo) => {
  const email = `pantry-modal-${testInfo.project.name}-${Date.now()}@example.com`;
  const password = "ModalGuest!234";

  await page.goto("/");
  await page.locator("#pantryName").fill("연두부");
  await page.locator("#pantryQuantity").fill("1모");
  await page.locator("#pantryForm button[type=submit]").click();

  await expect(page.locator("#authModal")).toBeVisible();
  await expect(page.locator("#authModalTitle")).toContainText("저장할까요");
  await expect(page.locator("#authModalGuestContinue")).toBeVisible();

  // 닫기(×)로 취소하면 저장되지 않고 입력값은 그대로 유지된다.
  await page.locator("#authModal [data-auth-modal-close]").click();
  await expect(page.locator("#authModal")).toBeHidden();
  await expect(page.locator("#pantryName")).toHaveValue("연두부");
  await expect(page.locator("#pantryList")).not.toContainText("연두부");

  // 다시 저장을 눌러 모달에서 회원가입을 완료하면 페이지 이동 없이 재료가 자동 저장된다.
  await page.locator("#pantryForm button[type=submit]").click();
  await expect(page.locator("#authModal")).toBeVisible();
  await page.locator("#authModalShowRegister").click();
  await page.locator("#authModalRegisterEmail").fill(email);
  await page.locator("#authModalRegisterDisplayName").fill("모달 가입");
  await page.locator("#authModalRegisterPassword").fill(password);
  await page.locator("#authModalAgeConsent").check();
  await page.locator("#authModalPrivacyConsent").check();
  await page.locator("#authModalRegisterForm button[type=submit]").click();

  await expect(page.locator("#authModal")).toBeHidden();
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
  await expect(page.locator("#guestModeBadge")).toBeHidden();
  await expect(page.locator("#accountButton")).toHaveText("모달 가입");
  await expect(page.locator("#pantryList")).toContainText("연두부");
});

test("selecting a guest recommendation and logging into an existing account via modal saves directly to history", async ({ page }, testInfo) => {
  const email = `adopt-modal-${testInfo.project.name}-${Date.now()}@example.com`;
  const password = "ModalGuest!234";

  // 기존 계정 준비 후 로그아웃
  await page.goto("/me.html#register");
  await page.locator("#registerEmail").fill(email);
  await page.locator("#registerDisplayName").fill("기존 회원");
  await page.locator("#registerPassword").fill(password);
  await page.locator("#registerAgeConsent").check();
  await page.locator("#registerPrivacyConsent").check();
  await page.locator("#registerForm button[type=submit]").click();
  await expect(page.locator("#sessionEmail")).toHaveText(email);
  await page.locator("#logoutButton").click();
  await expect(page.locator("#loginForm")).toBeVisible();

  // 게스트로 홈 진입 후 추천 생성
  await page.goto("/");
  await expect(page.locator("#guestModeBadge")).toBeVisible();
  await page.locator("#ingredientsText").fill("계란, 김치, 밥");
  await page.locator("#recommendForm button[type=submit]").click();
  const firstCard = page.locator("#recipes .recipe-card").first();
  await expect(firstCard.locator(".choose-recipe")).toBeVisible();
  const recipeTitle = await firstCard.locator("h3").innerText();

  // '이 요리 할래요' 클릭 → 모달에서 기존 계정 로그인
  await firstCard.locator(".choose-recipe").click();
  await expect(page.locator("#authModal")).toBeVisible();
  await expect(page.locator("#authModalTitle")).toContainText("기록할까요");
  await page.locator("#authModalLoginEmail").fill(email);
  await page.locator("#authModalLoginPassword").fill(password);
  await page.locator("#authModalLoginForm button[type=submit]").click();

  await expect(page.locator("#authModal")).toBeHidden();
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
  await expect(page.locator("#recipes .recipe-card")).toHaveCount(3);
  await expect(firstCard.locator(".choose-recipe")).toHaveText("선택 완료");
  await expect(firstCard.locator(".selection-status")).toContainText("선택 완료");
  await expect(page.locator("#accountButton")).toHaveText("기존 회원");
  await expect(page.locator("#historyList")).toContainText(recipeTitle);
});

test("choosing guest continue once suppresses repeat modal prompts for the rest of the session", async ({ page }) => {
  await page.goto("/");
  await page.locator("#ingredientsText").fill("계란, 김치, 밥");
  await page.locator("#recommendForm button[type=submit]").click();

  await page.locator("#recipes .choose-recipe").first().click();
  await expect(page.locator("#authModal")).toBeVisible();
  await page.locator("#authModalGuestContinue").click();
  await expect(page.locator("#authModal")).toBeHidden();
  await expect(page.locator("#recipes .selection-status").first()).toContainText("선택 완료");

  // 같은 세션에서 이어지는 재료 저장은 모달을 다시 띄우지 않고 바로 저장된다.
  await page.locator("#pantryName").fill("대파");
  await page.locator("#pantryForm button[type=submit]").click();
  await expect(page.locator("#authModal")).toBeHidden();
  await expect(page.locator("#pantryList")).toContainText("대파");
});

test("history CTA opens login modal without guest-continue button and allows dismissing back to guest", async ({ page }) => {
  await page.goto("/");
  const historyBtn = page.locator("#historyLoginButton");
  await expect(historyBtn).toBeVisible();
  await historyBtn.click();

  await expect(page.locator("#authModal")).toBeVisible();
  await expect(page.locator("#authModalGuestContinue")).toBeHidden();
  await expect(page.locator("#authModalDismissGuest")).toBeVisible();

  await page.locator("#authModalDismissGuest").click();
  await expect(page.locator("#authModal")).toBeHidden();
  await expect(page.locator("#guestModeBadge")).toBeVisible();
});

test("secondary page header login modal authenticates in place and preserves unsaved draft", async ({ page }, testInfo) => {
  const email = `tools-modal-${testInfo.project.name}-${Date.now()}@example.com`;
  const password = "ModalGuest!234";

  await page.goto("/tools.html#notes");
  await page.locator("#noteBody").fill("로그인 전 작성 중 메모");
  await expect(page.locator("#guestModeBadge")).toBeVisible();

  await page.locator("#accountButton").click();
  await expect(page.locator("#authModal")).toBeVisible();
  await page.locator("#authModalShowRegister").click();
  await page.locator("#authModalRegisterEmail").fill(email);
  await page.locator("#authModalRegisterDisplayName").fill("도구 사용자");
  await page.locator("#authModalRegisterPassword").fill(password);
  await page.locator("#authModalAgeConsent").check();
  await page.locator("#authModalPrivacyConsent").check();
  await page.locator("#authModalRegisterForm button[type=submit]").click();

  await expect(page.locator("#authModal")).toBeHidden();
  await expect(page).toHaveURL(/\/tools\.html#notes$/);
  await expect(page.locator("#noteBody")).toHaveValue("로그인 전 작성 중 메모");
  await expect(page.locator("#guestModeBadge")).toBeHidden();
  await expect(page.locator("#accountButton")).toHaveText("도구 사용자");
});

test("modal stays within 360px mobile viewport with 44px touch targets and switches to login on duplicate email", async ({ page }, testInfo) => {
  const email = `dup-modal-${testInfo.project.name}-${Date.now()}@example.com`;
  const password = "ModalGuest!234";

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");

  // 첫 가입
  await page.locator("#accountButton").click();
  await expect(page.locator("#authModal")).toBeVisible();

  const layout = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth,
    modalRect: document.querySelector("#authModal").getBoundingClientRect()
  }));
  expect(layout.content).toBeLessThanOrEqual(layout.viewport);
  expect(layout.modalRect.right).toBeLessThanOrEqual(layout.viewport + 1);

  for (const selector of ["#authModal [data-auth-modal-close]", "#authModalLoginForm button[type=submit]"]) {
    const box = await page.locator(selector).boundingBox();
    expect(box.height, `${selector} height`).toBeGreaterThanOrEqual(44);
  }

  await page.locator("#authModalShowRegister").click();
  await page.locator("#authModalRegisterEmail").fill(email);
  await page.locator("#authModalRegisterDisplayName").fill("중복 검증");
  await page.locator("#authModalRegisterPassword").fill(password);
  await page.locator("#authModalAgeConsent").check();
  await page.locator("#authModalPrivacyConsent").check();
  await page.locator("#authModalRegisterForm button[type=submit]").click();
  await expect(page.locator("#authModal")).toBeHidden();

  await page.locator("#logoutButton").click();
  await page.locator("#accountButton").click();
  await page.locator("#authModalShowRegister").click();
  await page.locator("#authModalRegisterEmail").fill(email);
  await page.locator("#authModalRegisterDisplayName").fill("중복 검증");
  await page.locator("#authModalRegisterPassword").fill(password);
  await page.locator("#authModalAgeConsent").check();
  await page.locator("#authModalPrivacyConsent").check();
  await page.locator("#authModalRegisterForm button[type=submit]").click();

  await expect(page.locator("#authModalLoginForm")).toBeVisible();
  await expect(page.locator("#authModalLoginEmail")).toHaveValue(email);
  await expect(page.locator("#authModalLoginPassword")).toBeFocused();
  await expect(page.locator("#authModalStatus")).toContainText("이미 가입된 이메일");
});

test("social login appears first above email login in Google/Naver/Kakao order for both unconfigured and configured states", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });

  // 1. 키 미설정 상태에서도 간편로그인 영역이 이메일 로그인 폼 위에 Google·네이버·카카오 순으로 표시된다.
  await page.goto("/");
  await page.locator("#accountButton").click();
  await expect(page.locator("#authModal")).toBeVisible();
  await expect(page.locator("#authModalSocialSection")).toBeVisible();
  await expect(page.locator("#authModalSocialList .social-auth-btn")).toHaveCount(3);
  const modalOrder = await page.locator("#authModalSocialList .social-auth-btn").evaluateAll((els) =>
    els.map((el) => el.dataset.socialProvider)
  );
  expect(modalOrder).toEqual(["google", "naver", "kakao"]);

  const modalSocialBox = await page.locator("#authModalSocialSection").boundingBox();
  const modalLoginBox = await page.locator("#authModalLoginForm").boundingBox();
  expect(modalSocialBox.y + modalSocialBox.height).toBeLessThanOrEqual(modalLoginBox.y + 4);

  // 미설정 버튼 클릭 시 페이지 이탈 없이 친절한 안내를 표시한다.
  await page.locator('#authModalSocialList [data-social-provider="google"]').click();
  await expect(page.locator("#authModalStatus")).toContainText("연동 키가 아직 설정되지 않았어요");
  await page.locator("#authModal [data-auth-modal-close]").click();

  // 2. Google·네이버·카카오가 설정된 응답을 시뮬레이션: 실제 OAuth 링크(<a>)로 활성화되며 44px 이상·가로 넘침 없이 노출된다.
  await page.route("**/api/auth/providers", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        providers: [
          { id: "google", label: "Google", country: "미국 등", overseasTransfer: true },
          { id: "naver", label: "네이버", country: "대한민국", overseasTransfer: false },
          { id: "kakao", label: "카카오", country: "대한민국", overseasTransfer: false }
        ],
        storageMode: "server",
        privacyPolicyVersion: "2026-12-27"
      })
    })
  );

  await page.reload();
  await page.locator("#accountButton").click();
  await expect(page.locator("#authModalSocialSection")).toBeVisible();
  await expect(page.locator("#authModalSocialList .social-auth-btn")).toHaveCount(3);
  for (const provider of ["google", "naver", "kakao"]) {
    const btn = page.locator(`#authModalSocialList [data-social-provider="${provider}"]`);
    await expect(btn).toHaveAttribute("data-social-configured", "true");
    const box = await btn.boundingBox();
    expect(box.height, `${provider} button height`).toBeGreaterThanOrEqual(44);
  }
  const layout = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth
  }));
  expect(layout.content).toBeLessThanOrEqual(layout.viewport);

  // 3. /me.html에서도 간편로그인이 이메일 로그인 폼 위에 먼저 표시된다.
  await page.goto("/me.html");
  await expect(page.locator("#socialAuthSection")).toBeVisible();
  await expect(page.locator("#socialAuthList .social-auth-btn")).toHaveCount(3);
  const meSocialBox = await page.locator("#socialAuthSection").boundingBox();
  const meLoginBox = await page.locator("#loginForm").boundingBox();
  expect(meSocialBox.y + meSocialBox.height).toBeLessThanOrEqual(meLoginBox.y + 4);
});

test("me page renders first-time OAuth consent screen and adapts self-delete form for social-only accounts", async ({ page }) => {
  await page.route("**/api/auth/oauth/pending", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        pending: true,
        provider: "kakao",
        providerLabel: "카카오",
        email: "kakao-ux@example.com",
        emailVerified: true,
        displayName: "카카오 자취생",
        needsEmail: false,
        next: "/me.html"
      })
    })
  );
  await page.route("**/api/auth/oauth/complete-signup", (route) =>
    route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        csrfToken: "mock-csrf",
        next: "/me.html",
        user: {
          id: "u-kakao-1",
          email: "kakao-ux@example.com",
          displayName: "카카오 자취생",
          role: "user",
          status: "active",
          hasPassword: false,
          linkedProviders: [{ provider: "kakao", label: "카카오", providerEmail: "kakao-ux@example.com" }],
          consent: { version: "2026-12-27", privacyConsentAt: "2026-12-27T04:00:00.000Z", ageConfirmedAt: "2026-12-27T04:00:00.000Z", signupProvider: "kakao" }
        }
      })
    })
  );
  await page.route("**/api/pantry", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }));
  await page.route("**/api/recommendations*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ logs: [], selections: [], totalSavings: 0 }) }));

  await page.goto("/me.html?oauth=consent#oauth-consent");
  await expect(page.locator("#oauthConsentPanel")).toBeVisible();
  await expect(page.locator("#oauthConsentEmail")).toHaveValue("kakao-ux@example.com");

  // 미동의 제출 시 첫 번째 미동의 필드 하나에만 빨간줄 표시
  await page.locator("#oauthConsentForm button[type=submit]").click();
  await expect(page.locator("#oauthConsentForm .is-invalid")).toHaveCount(1);
  await expect(page.locator("#oauthConsentForm [data-field-error-for=\"oauthAgeConsent\"]")).toContainText("만 14세 이상");

  // 필수 동의 체크 후 완료
  await page.locator("#oauthAgeConsent").check();
  await page.locator("#oauthPrivacyConsent").check();
  await page.locator("#oauthConsentForm button[type=submit]").click();

  await expect(page.locator("#sessionSummary")).toBeVisible();
  await expect(page.locator("#sessionEmail")).toHaveText("kakao-ux@example.com");
  await expect(page.locator("#exportDataButton")).toBeVisible();
  await expect(page.locator("#sessionConsentMeta")).toContainText("v2026-12-27");

  // 소셜 전용 계정(hasPassword: false)은 비밀번호 대신 이메일 확인 탈퇴 폼이 노출된다.
  await page.locator("#deleteAccountSection > summary").click();
  await expect(page.locator("#deletePasswordGroup")).toBeHidden();
  await expect(page.locator("#deleteEmailGroup")).toBeVisible();
  await expect(page.locator("#deleteAccountEmail")).toBeVisible();
});

test("password rules show live red missing rules and signup errors highlight only the single invalid field", async ({ page }) => {
  await page.goto("/me.html#register");

  const passwordInput = page.locator("#registerPassword");
  const missingMsg = page.locator("#registerPasswordRules .password-missing-msg");

  // 1. 실시간 비밀번호 규칙: 빠진 규칙만 빨간 글씨로 표시되고, 충족할 때마다 사라진다.
  await passwordInput.fill("abc");
  await expect(missingMsg).toBeVisible();
  await expect(missingMsg).toHaveText("빠진 규칙: 10자 이상, 숫자 포함");
  await expect(passwordInput).toHaveClass(/is-invalid/);

  await passwordInput.fill("abcdefghij");
  await expect(missingMsg).toHaveText("빠진 규칙: 숫자 포함");

  await passwordInput.fill("abcdefghij1");
  await expect(missingMsg).toBeHidden();
  await expect(passwordInput).not.toHaveClass(/is-invalid/);
  await expect(page.locator("#registerPasswordRules .password-rule-list li.is-met")).toHaveCount(3);

  // 2. 가입 에러는 위에서부터 안 된 부분 하나에만 빨간줄(.is-invalid)이 뜬다.
  await passwordInput.fill("abc");
  await page.locator("#registerForm button[type=submit]").click();
  await expect(page.locator("#registerForm .is-invalid")).toHaveCount(1);
  await expect(page.locator("#registerEmail")).toHaveClass(/is-invalid/);
  await expect(page.locator("#registerEmail")).toBeFocused();
  await expect(page.locator("#registerDisplayName")).not.toHaveClass(/is-invalid/);
  await expect(passwordInput).not.toHaveClass(/is-invalid/);

  // 이메일을 입력하면 빨간줄이 즉시 사라지고, 다시 제출 시 이름 칸 하나에만 빨간줄이 뜬다.
  await page.locator("#registerEmail").fill("stage2-check@example.com");
  await expect(page.locator("#registerEmail")).not.toHaveClass(/is-invalid/);

  await page.locator("#registerForm button[type=submit]").click();
  await expect(page.locator("#registerForm .is-invalid")).toHaveCount(1);
  await expect(page.locator("#registerDisplayName")).toHaveClass(/is-invalid/);
  await expect(page.locator("#registerDisplayName")).toBeFocused();

  // 이름을 채우고 비밀번호가 규칙 미달인 상태로 제출하면 비밀번호 칸 하나에만 빨간줄+빠진 규칙이 뜬다.
  await page.locator("#registerDisplayName").fill("규칙 테스트");
  await page.locator("#registerForm button[type=submit]").click();
  await expect(page.locator("#registerForm .is-invalid")).toHaveCount(1);
  await expect(passwordInput).toHaveClass(/is-invalid/);
  await expect(missingMsg).toHaveText("빠진 규칙: 10자 이상, 숫자 포함");

  // 비밀번호를 충족하고 제출하면 만 14세 이상 동의 하나에만 빨간줄이 뜬다.
  await passwordInput.fill("ValidPass123");
  await page.locator("#registerForm button[type=submit]").click();
  await expect(page.locator("#registerForm .is-invalid")).toHaveCount(1);
  await expect(page.locator("label[for=\"registerAgeConsent\"]")).toHaveClass(/is-invalid/);
  await expect(page.locator("label[for=\"registerPrivacyConsent\"]")).not.toHaveClass(/is-invalid/);

  // 만 14세 이상 체크 후 제출하면 개인정보 동의 하나에만 빨간줄이 뜬다.
  await page.locator("#registerAgeConsent").check();
  await page.locator("#registerForm button[type=submit]").click();
  await expect(page.locator("#registerForm .is-invalid")).toHaveCount(1);
  await expect(page.locator("label[for=\"registerPrivacyConsent\"]")).toHaveClass(/is-invalid/);

  // 3. 홈 로그인 모달에서도 동일하게 실시간 비밀번호 규칙과 단일 필드 빨간줄이 동작한다.
  await page.goto("/");
  await page.locator("#accountButton").click();
  await page.locator("#authModalShowRegister").click();
  await page.locator("#authModalRegisterPassword").fill("12345");
  await expect(page.locator("#authModalPasswordRules .password-missing-msg")).toHaveText("빠진 규칙: 10자 이상, 영문자 포함");
  await page.locator("#authModalRegisterForm button[type=submit]").click();
  await expect(page.locator("#authModalRegisterForm .is-invalid")).toHaveCount(1);
  await expect(page.locator("#authModalRegisterEmail")).toHaveClass(/is-invalid/);
});

test("forgot password modal & me page email flow and reset-password URL flow work end to end", async ({ page }) => {
  // 1. 홈 로그인 모달에서 '비밀번호를 잊으셨나요?' 진입 -> 이메일 미입력 시 단일 필드 빨간줄 -> 유효 이메일 요청
  await page.goto("/");
  await page.locator("#accountButton").click();
  await page.locator("#authModalLoginEmail").fill("forgot-ux@example.com");
  await page.locator("#authModalShowForgot").click();
  await expect(page.locator("#authModalForgotForm")).toBeVisible();
  await expect(page.locator("#authModalForgotEmail")).toHaveValue("forgot-ux@example.com");

  await page.locator("#authModalForgotEmail").fill("");
  await page.locator("#authModalForgotForm button[type=submit]").click();
  await expect(page.locator("#authModalForgotForm .is-invalid")).toHaveCount(1);
  await expect(page.locator("#authModalForgotEmail")).toHaveClass(/is-invalid/);

  await page.locator("#authModalForgotEmail").fill("forgot-ux@example.com");
  await page.locator("#authModalForgotForm button[type=submit]").click();
  await expect(page.locator("#authModalStatus")).toContainText("비밀번호 재설정");

  // 2. /me.html?resetToken=...#reset-password 진입 시 URL에서 resetToken 즉시 제거, 규칙·확인 불일치 단일 빨간줄, 완료 시 로그인 이동
  await page.route("**/api/auth/password-reset/confirm", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        message: "비밀번호가 재설정되었습니다. 새 비밀번호로 로그인해 주세요."
      })
    })
  );

  await page.goto("/me.html?resetToken=MockResetTokenValue1234567890abcd#reset-password");
  await expect(page.locator("#resetPasswordForm")).toBeVisible();
  expect(page.url()).not.toContain("resetToken=");

  await page.locator("#resetNewPassword").fill("short");
  await expect(page.locator("#resetNewPasswordRules .password-missing-msg")).toHaveText("빠진 규칙: 10자 이상, 숫자 포함");

  await page.locator("#resetNewPassword").fill("StrongReset123");
  await page.locator("#resetConfirmPassword").fill("DifferentReset123");
  await page.locator("#resetPasswordForm button[type=submit]").click();
  await expect(page.locator("#resetPasswordForm .is-invalid")).toHaveCount(1);
  await expect(page.locator("#resetConfirmPassword")).toHaveClass(/is-invalid/);

  await page.locator("#resetConfirmPassword").fill("StrongReset123");
  await page.locator("#resetPasswordForm button[type=submit]").click();
  await expect(page.locator("#loginForm")).toBeVisible();
  await expect(page.locator("#hubStatus")).toContainText("재설정되었습니다");
});

test("login forms enable keepLoggedIn by default and send keepLoggedIn false when unchecked", async ({ page }, testInfo) => {
  const email = `keep-login-${testInfo.project.name}-${Date.now()}@example.com`;
  const password = "KeepLogin1234";

  // 계정 생성 후 로그아웃
  await page.goto("/me.html#register");
  await page.locator("#registerEmail").fill(email);
  await page.locator("#registerDisplayName").fill("유지 테스트");
  await page.locator("#registerPassword").fill(password);
  await page.locator("#registerAgeConsent").check();
  await page.locator("#registerPrivacyConsent").check();
  await page.locator("#registerForm button[type=submit]").click();
  await expect(page.locator("#sessionSummary")).toBeVisible();
  await expect(page.locator("#sessionEmail")).toHaveText(email);
  await page.locator("#logoutButton").click();
  await expect(page.locator("#sessionSummary")).toBeHidden();
  await expect(page.locator("#loginForm")).toBeVisible();

  // 1. /me.html 로그인 폼: 기본 체크 상태 -> 로그인 시 keepLoggedIn: true + 영구 쿠키(expires > 0)
  await expect(page.locator("#loginKeepLoggedIn")).toBeChecked();
  const [defaultLoginReq, defaultLoginRes] = await Promise.all([
    page.waitForRequest((req) => req.url().endsWith("/api/auth/login") && req.method() === "POST"),
    page.waitForResponse((res) => res.url().endsWith("/api/auth/login") && res.status() === 200),
    (async () => {
      await page.locator("#loginEmail").fill(email);
      await page.locator("#loginPassword").fill(password);
      await page.locator("#loginForm button[type=submit]").click();
    })()
  ]);
  expect(JSON.parse(defaultLoginReq.postData() || "{}").keepLoggedIn).toBe(true);
  const persistentSetCookie = (await defaultLoginRes.headerValue("set-cookie")) || "";
  expect(persistentSetCookie).toMatch(/Max-Age=\d+/i);
  await expect(page.locator("#sessionSummary")).toBeVisible();
  await expect(page.locator("#sessionEmail")).toHaveText(email);
  const persistentCookie = (await page.context().cookies()).find((c) => c.name === "fi_session");
  expect(persistentCookie?.expires).toBeGreaterThan(Date.now() / 1000 + 5 * 24 * 60 * 60);

  await page.locator("#logoutButton").click();
  await expect(page.locator("#sessionSummary")).toBeHidden();

  // 2. 홈 로그인 모달: 기본 체크 상태 확인 -> 해제 후 로그인 시 keepLoggedIn: false + 세션 쿠키(expires === -1)
  await page.goto("/");
  await page.locator("#accountButton").click();
  await expect(page.locator("#authModalKeepLoggedIn")).toBeChecked();
  await page.locator("#authModalKeepLoggedIn").uncheck();

  const [sessionOnlyReq, sessionOnlyRes] = await Promise.all([
    page.waitForRequest((req) => req.url().endsWith("/api/auth/login") && req.method() === "POST"),
    page.waitForResponse((res) => res.url().endsWith("/api/auth/login") && res.status() === 200),
    (async () => {
      await page.locator("#authModalLoginEmail").fill(email);
      await page.locator("#authModalLoginPassword").fill(password);
      await page.locator("#authModalLoginForm button[type=submit]").click();
    })()
  ]);
  expect(JSON.parse(sessionOnlyReq.postData() || "{}").keepLoggedIn).toBe(false);
  const sessionSetCookie = (await sessionOnlyRes.headerValue("set-cookie")) || "";
  expect(sessionSetCookie).not.toMatch(/Max-Age=/i);
  await expect(page.locator("#authModal")).toBeHidden();
  await expect(page.locator("#accountButton")).toHaveText("유지 테스트");
  const sessionCookie = (await page.context().cookies()).find((c) => c.name === "fi_session");
  expect(sessionCookie?.expires).toBe(-1);
});
