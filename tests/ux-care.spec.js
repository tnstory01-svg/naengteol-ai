import { test, expect } from "./support/isolated-server.js";

// DESIGN.md "사용자를 배려하는 4원칙(긍정적 요소)"의 회귀 검사.
// Care about Users · Look ahead · Common sense · Adapt to the context

// 브라우저 기준(로컬 시간) 날짜를 YYYY-MM-DD로 만든다.
function localDate(page, offsetDays) {
  return page.evaluate((offset) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return date.toLocaleDateString("sv-SE");
  }, offsetDays);
}

test("care: found menus and the chosen one are still there after visiting another screen", async ({ page }) => {
  await page.goto("/");
  await page.locator("#ingredientsText").fill("계란, 김치, 밥");
  await page.locator("#recommendForm button[type=submit]").click();
  const card = page.locator("#recipes .recipe-card").first();
  await card.locator(".choose-recipe").click();
  await expect(page.locator("#authModal")).toBeVisible();
  await page.locator("#authModalGuestContinue").click();
  await expect(card.locator(".selection-status")).toContainText("선택 완료");
  const chosen = await card.locator("h3").innerText();

  await page.goto("/ingredients.html");
  await page.goto("/");
  const restored = page.locator("#recipes .recipe-card").first();
  await expect(page.locator("#recipes .recipe-card")).toHaveCount(3);
  await expect(restored.locator("h3")).toHaveText(chosen);
  await expect(restored.locator(".choose-recipe")).toBeDisabled();
  await expect(restored.locator(".recipe-details")).toHaveAttribute("open", "");
  await expect(page.locator("#message")).toContainText("아까 찾아 둔 메뉴");
});

test("care: the support conversation continues on another screen and an unsaved memo is kept", async ({ page }) => {
  await page.goto("/tools.html#chatbot");
  await page.locator("#chatInput").fill("로그인은 어떻게 해?");
  await page.locator("#chatForm button[type=submit]").click();
  await expect(page.locator("#chatMessages .chat-message.bot").last()).not.toContainText("답변을 찾고 있습니다");

  await page.goto("/");
  await page.locator("#supportWidgetToggle").click();
  await expect(page.locator("#supportWidgetMessages")).toContainText("로그인은 어떻게 해?");

  await page.goto("/tools.html#notes");
  await page.locator("#noteBody").fill("쓰다 만 장보기 메모");
  await page.reload();
  await expect(page.locator("#noteBody")).toHaveValue("쓰다 만 장보기 메모");
  await expect(page.locator("#noteFormTitle")).toContainText("이어서");
});

test("care: the greeting follows the meal time", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 13, 19, 0, 0));
  await page.goto("/");
  await expect(page.locator(".hero h1")).toContainText("오늘 저녁");
});

test("look ahead: soon-expiring items are raised first and a shelf life is offered when none was given", async ({ page }) => {
  await page.goto("/");
  await page.locator("#pantryName").fill("두부");
  await page.locator("#pantryExpiresAt").fill(await localDate(page, 1));
  await page.locator("#pantryForm button[type=submit]").click();
  await expect(page.locator("#authModal")).toBeVisible();
  await page.locator("#authModalGuestContinue").click();
  await expect(page.locator("#pantryList .tag.due")).toHaveText("내일까지");
  await expect(page.locator("#expiringHint")).toContainText("두부(내일까지)");
  await page.locator("#expiringHint [data-add-expiring]").click();
  await expect(page.locator("#ingredientsText")).toHaveValue("두부");
  await expect(page.locator("#expiringHint")).toContainText("담겨 있어요");

  // 기한 없이 저장하면 공공 소비기한 정보로 권장 기한을 한 번에 넣게 제안한다(같은 세션 두 번째 저장은 모달을 다시 띄우지 않음).
  await page.locator("#pantryName").fill("계란");
  await page.locator("#pantryForm button[type=submit]").click();
  await expect(page.locator("#authModal")).toBeHidden();
  const offer = page.locator("#pantryStatus .undo-button");
  await expect(offer).toHaveText("넣기");
  await offer.click();
  await expect(page.locator("#pantryStatus")).toContainText("소비 기한을");
  await expect(page.locator("#pantryList")).toContainText("계란");
  await expect(page.locator("#pantryList .data-row", { hasText: "계란" })).toContainText("소비 기한");
});

test("look ahead: missing ingredients go to the shopping list in one tap", async ({ page }) => {
  await page.goto("/");
  await page.locator("#ingredientsText").fill("계란, 김치, 밥");
  await page.locator("#recommendForm button[type=submit]").click();
  const card = page.locator("#recipes .recipe-card", { has: page.locator(".add-missing") }).first();
  await card.locator(".add-missing").click();
  await expect(card.locator(".selection-status")).toContainText("장바구니에 담았어요");
  await card.locator(".selection-status a", { hasText: "장바구니 보기" }).click();
  await expect(page.locator("#shopping")).toBeVisible();
  await expect(page.locator("#shoppingEmpty")).toBeHidden();
  await expect(page.locator("#shoppingList li").first()).toBeVisible();
});

test("common sense: an expired item is flagged and never auto-picked; a taken email switches to login", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.locator("#pantryName").fill("우유");
  await page.locator("#pantryExpiresAt").fill(await localDate(page, -1));
  await page.locator("#pantryForm button[type=submit]").click();
  await expect(page.locator("#authModal")).toBeVisible();
  await page.locator("#authModalGuestContinue").click();
  await expect(page.locator("#pantryStatus")).toContainText("이미 지났어요");
  await expect(page.locator("#pantryList .tag.due")).toHaveText("기한 지남");
  await page.reload();
  await expect(page.locator("#pantryList")).toContainText("우유");
  await expect(page.locator("#ingredientsText")).toHaveValue("");

  const email = `care-${testInfo.project.name}-${Date.now()}@example.com`;
  await page.goto("/me.html#register");
  await page.locator("#registerEmail").fill(email);
  await page.locator("#registerDisplayName").fill("상식 검증");
  await page.locator("#registerPassword").fill("BrowserContract!234");
  await page.locator("#registerAgeConsent").check();
  await page.locator("#registerPrivacyConsent").check();
  await page.locator("#registerForm button[type=submit]").click();
  await expect(page.locator("#sessionEmail")).toHaveText(email);
  await page.locator("#logoutButton").click();
  await page.locator("#showRegister").click();
  await page.locator("#registerEmail").fill(email);
  await page.locator("#registerDisplayName").fill("상식 검증");
  await page.locator("#registerPassword").fill("BrowserContract!234");
  await page.locator("#registerAgeConsent").check();
  await page.locator("#registerPrivacyConsent").check();
  await page.locator("#registerForm button[type=submit]").click();
  await expect(page.locator("#loginForm")).toBeVisible();
  await expect(page.locator("#loginEmail")).toHaveValue(email);
  await expect(page.locator("#loginPassword")).toBeFocused();
  await expect(page.locator("#hubStatus")).toContainText("이미 가입된 이메일");
});

test("adapt: space-separated input with quantities is understood and Ctrl+Enter searches", async ({ page }) => {
  await page.goto("/");
  await page.locator("#ingredientsText").fill("계란 2개 김치 냉동 만두");
  await expect(page.locator("#pickedList .picked-chip")).toHaveText([/계란/, /김치/, /냉동 만두/]);
  const sent = page.waitForRequest((request) => request.url().endsWith("/api/recommend") && request.method() === "POST");
  await page.locator("#ingredientsText").press("Control+Enter");
  expect((await sent).postDataJSON().ingredientsText).toBe("계란, 김치, 냉동 만두");
  await expect(page.locator("#recipes .recipe-card").first()).toBeVisible();
});

test("adapt: starting from the ingredient guide joins the home flow with that ingredient picked", async ({ page }) => {
  await page.goto("/ingredient.html?id=egg");
  await page.locator(".add-to-fridge").click();
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
  await expect(page.locator("#ingredientsText")).toHaveValue("계란");
  await expect(page.locator("#pickedSource")).toContainText("재료 도감에서");

  await page.goto("/ingredients.html?cuisine=korean&major=staple&item=bag-ramen");
  await page.locator("#itemSummary a", { hasText: "담고 냉장고 털기" }).click();
  await expect(page.locator("#pickedList")).toContainText("계란");
  await expect(page.locator("#pickedList")).toContainText("봉지라면");
});

test("connected login: the top-right button and the bottom account panel open the same login and come back", async ({ page }, testInfo) => {
  const email = `connected-${testInfo.project.name}-${Date.now()}@example.com`;
  const password = "BrowserContract!234";
  await page.goto("/");
  const top = page.locator("#accountButton");
  // 로그아웃 상태: 게스트 배지가 보이고, 위 버튼과 아래 계정 칸이 같은 로그인 주소를 폴백으로 가리킨다.
  await expect(page.locator("#guestModeBadge")).toBeVisible();
  await expect(top).toHaveText("로그인");
  const loginHref = await top.getAttribute("href");
  expect(loginHref).toMatch(/me\.html\?next=.+#login$/);
  await expect(page.locator('#authEntry [data-auth-link="login"]')).toHaveAttribute("href", loginHref);

  // 아래 계정 칸에서 회원가입을 누르면 홈을 벗어나지 않고 모달이 열리고, 가입 후 위 버튼에 이름이 보인다.
  await page.locator('#authEntry [data-auth-link="register"]').click();
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
  await expect(page.locator("#authModal")).toBeVisible();
  await expect(page.locator("#authModalRegisterForm")).toBeVisible();
  await page.locator("#authModalRegisterEmail").fill(email);
  await page.locator("#authModalRegisterDisplayName").fill("연결 검증");
  await page.locator("#authModalRegisterPassword").fill(password);
  await page.locator("#authModalAgeConsent").check();
  await page.locator("#authModalPrivacyConsent").check();
  await page.locator("#authModalRegisterForm button[type=submit]").click();
  await expect(page.locator("#authModal")).toBeHidden();
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
  await expect(page.locator("#guestModeBadge")).toBeHidden();
  await expect(top).toHaveText("연결 검증");
  await expect(page.locator("#accountEmail")).toHaveText(email);

  // 아래 칸에서 로그아웃하면 위 버튼도 함께 "로그인"과 게스트 배지로 돌아온다.
  await page.locator("#logoutButton").click();
  await expect(top).toHaveText("로그인");
  await expect(page.locator("#guestModeBadge")).toBeVisible();
  await expect(page.locator("#authEntry")).toBeVisible();

  // 위 버튼으로 로그인해도 페이지 이동 없이 모달에서 완료된다.
  await top.click();
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
  await expect(page.locator("#authModal")).toBeVisible();
  await expect(page.locator("#authModalLoginForm")).toBeVisible();
  await page.locator("#authModalLoginEmail").fill(email);
  await page.locator("#authModalLoginPassword").fill(password);
  await page.locator("#authModalLoginForm button[type=submit]").click();
  await expect(page.locator("#authModal")).toBeHidden();
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
  await expect(page.locator("#guestModeBadge")).toBeHidden();
  await expect(top).toHaveText("연결 검증");
  await expect(page.locator("#sessionPanel")).toBeVisible();
});

test("connected login: a next address pointing to another site is ignored", async ({ page }) => {
  await page.goto("/me.html?next=https%3A%2F%2Fexample.com%2F#login");
  await expect(page.locator("#loginForm")).toBeVisible();
  await expect(page.locator("#returnLink")).toBeHidden();
});
