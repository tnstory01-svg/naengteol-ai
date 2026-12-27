import { test, expect } from "@playwright/test";

// 2026-07 개편 때 사라졌다가 복구한 생활도구 기능과, 메인 화면 기록 렌더링 오류의 회귀 검사.

test("legacy tool URLs open the matching restored tab", async ({ page }) => {
  for (const [path, tab] of [["/tips.html", "tips"], ["/chatbot.html", "chatbot"], ["/shopping.html", "shopping"], ["/notes.html", "notes"]]) {
    await page.goto(path);
    await expect(page).toHaveURL(new RegExp(`/tools\\.html#${tab}$`));
    await expect(page.locator(`#${tab}`)).toBeVisible();
    await expect(page.locator(`[data-tool-tab=${tab}]`)).toHaveAttribute("aria-selected", "true");
  }
});

test("removed places page falls back to the default tools tab", async ({ page }) => {
  await page.goto("/places.html");
  await expect(page).toHaveURL(/\/tools\.html$/);
  await expect(page.locator("#shopping")).toBeVisible();
  await expect(page.locator("[data-tool-tab=places]")).toHaveCount(0);
});

test("cooking tips and chatbot work inside tools", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/tools.html#tips");
  await page.locator("#tipSearch").fill("해동");
  await expect(page.locator("[data-tip-card]:visible").first()).toBeVisible();
  await expect(page.locator("#tipCount")).not.toHaveText("0개");
  await page.locator("#tipSearch").fill("");
  await page.locator("[data-tip-filter=safety]").click();
  for (const category of await page.locator("[data-tip-card]:visible").evaluateAll((cards) => cards.map((card) => card.dataset.tipCategory))) {
    expect(category.split(/\s+/)).toContain("safety");
  }

  await page.locator("[data-tool-tab=chatbot]").click();
  await page.locator("#chatInput").fill("로그인은 어떻게 해?");
  await page.locator("#chatForm button[type=submit]").click();
  // 앱 안내가 웹 검색보다 먼저 나와야 한다.
  await expect(page.locator("#chatMessages .chat-message.bot").last()).toContainText("내 정보");
  await page.locator("#chatMessages .chat-suggestions button").last().click();
  await expect(page.locator("#chatMessages .chat-message.user")).toHaveCount(2);

  expect(errors).toEqual([]);
});

test("shopping checklist feeds the basket and notes", async ({ page }) => {
  await page.goto("/tools.html#shopping");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator("[data-shopping-item]").first().check();
  await expect(page.locator("#basketCount")).toHaveText("1개");
  await page.locator("#addBasketNoteButton").click();
  await page.locator("[data-tool-tab=notes]").click();
  await expect(page.locator("#noteList")).toContainText("자취 장바구니");

  // 메모를 눌러 수정한다.
  await page.locator("#noteList .note-select").first().click();
  await expect(page.locator("#noteTitle")).toHaveValue("자취 장바구니");
  await page.locator("#noteTitle").fill("이번 주 살 것");
  await page.locator("#noteForm button[type=submit]").click();
  await expect(page.locator("#noteList")).toContainText("이번 주 살 것");
  await expect(page.locator("#noteList li")).toHaveCount(1);
});

test("pre-2026-07 notes and checklist are migrated", async ({ page }) => {
  await page.goto("/tools.html");
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("fridge_ingredients_notes", JSON.stringify([{ id: "old-1", title: "예전 메모", body: "옮겨져야 함", pinned: true, createdAt: "2026-05-01T00:00:00.000Z", updatedAt: "2026-05-01T00:00:00.000Z" }]));
    localStorage.setItem("fridge_ingredients_basket", JSON.stringify(["food-rice"]));
  });
  await page.reload();
  await expect(page.locator("#basketCount")).toHaveText("1개");
  await page.locator("[data-tool-tab=notes]").click();
  await expect(page.locator("#noteList")).toContainText("★ 예전 메모");
  expect(await page.evaluate(() => localStorage.getItem("fridge_ingredients_notes"))).toBeNull();
});

test("logged-in home renders menu-selection history without errors", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/");
  await page.locator("#demoButton").click();
  await page.locator("#recommendForm button[type=submit]").click();
  await page.locator("#recipes button", { hasText: "할래요" }).first().click();
  await expect(page.locator("#authModal")).toBeVisible();
  await page.locator("#authModalGuestContinue").click();
  await expect(page.locator("#message")).toContainText("저장");

  await page.goto("/me.html#register");
  await page.locator("#registerEmail").fill(`history-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`);
  await page.locator("#registerDisplayName").fill("기록 확인");
  await page.locator("#registerPassword").fill("abcd123456");
  await page.locator("#registerAgeConsent").check();
  await page.locator("#registerPrivacyConsent").check();
  await page.locator("#registerForm button[type=submit]").click();
  await expect(page.locator("#sessionSummary")).toBeVisible();
  await expect(page.locator("#mergeSteps")).toContainText("선택한 메뉴 기록");

  await page.goto("/");
  await expect(page.locator("#historyList .history-row")).toHaveCount(1);
  await expect(page.locator("#historyList")).not.toContainText("undefined");
  expect(errors).toEqual([]);
});
