import { test as base, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// DESIGN.md "사용자를 번거롭게 하지 않는 5원칙"의 회귀 검사.
// No Memorizing · No Change · No Misguidance · No Useless Info · No Forced Choice
// 테스트마다 임시 로컬 DB를 쓰는 서버를 따로 띄운다(개발자의 app.db.json을 건드리지 않음).
const root = fileURLToPath(new URL("..", import.meta.url));

const test = base.extend({
  baseURL: async ({}, use) => {
    const directory = await mkdtemp(path.join(tmpdir(), "naengteol-ux-"));
    const entry = `import http from "node:http";
      import { handleRequest } from "./server.js";
      const server = http.createServer(handleRequest);
      server.listen(0, "127.0.0.1", () => process.send({ port: server.address().port }));`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", entry], {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VERCEL: "",
        FRONTEND_ORIGIN: "",
        DATABASE_MODE: "local",
        SUPABASE_DB_ENABLED: "false",
        SUPABASE_URL: "",
        SUPABASE_SERVICE_ROLE_KEY: "",
        GROQ_API_KEY: "",
        GROQ_MODEL: "",
        GEMINI_API_KEY: "",
        ADMIN_EMAIL: "",
        ADMIN_PASSWORD: "",
        SESSION_COOKIE_SECURE: "false",
        LOCAL_DB_PATH: path.join(directory, "app.db.json")
      },
      stdio: ["ignore", "ignore", "pipe", "ipc"]
    });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.stderr.resume();
    try {
      const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("ux server startup timed out")), 5000);
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
        child.once("exit", () => { clearTimeout(timer); reject(new Error("ux server exited before listening")); });
        child.once("message", (message) => {
          clearTimeout(timer);
          if (Number.isInteger(message.port) && message.port > 0 && message.port < 65536) resolve(message.port);
          else reject(new Error("ux server reported an invalid port"));
        });
      });
      await use(`http://127.0.0.1:${port}`);
    } finally {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
      if (child.pid) await exited;
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test("home: one tap picks or drops an ingredient, keeps the user's conditions, and goes straight to menus", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");

  // No Useless Info: 서버·DB·AI 상태 배지가 없고, 결과 전에는 예시 숫자(리포트)를 보여 주지 않는다.
  await expect(page.locator(".status-pill")).toHaveCount(0);
  await expect(page.locator("#serviceNotice")).toBeHidden();
  await expect(page.locator("#reportPanel")).toBeHidden();
  // AI가 꺼진 서버에서는 결과에 반영되지 않는 조건 칸을 보여 주지 않는다.
  await expect(page.locator("#goal")).toBeHidden();
  await expect(page.locator("#priorityNotes")).toBeHidden();

  await page.locator("#maxCookTimeMinutes").selectOption("45");
  await page.locator('[data-major-id="quick-protein"]').click();
  await page.locator('[data-medium-id="egg-tofu"]').click();
  const egg = page.locator('#smallCategories [data-ingredient-name="계란"]');

  // No Forced Choice: 칩 한 번 = 담기. 담은 재료는 1단계 안에 바로 보인다(No Memorizing).
  await egg.click();
  await expect(egg).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#pickedList")).toContainText("계란");
  await expect(page.locator("#ingredientsText")).toHaveValue("계란");
  // No Change: 재료를 담아도 사용자가 고른 조리 시간은 그대로다.
  await expect(page.locator("#maxCookTimeMinutes")).toHaveValue("45");
  // No Misguidance: 고르기만 해서는 3단계에 "눌러도 실패하는" 카드가 생기지 않는다.
  await expect(page.locator("#recipes article")).toHaveCount(0);

  // 다시 누르면 빠지고, 담은 재료가 없으면 메뉴 찾기 버튼이 잠긴다.
  await egg.click();
  await expect(egg).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#ingredientsText")).toHaveValue("");
  await expect(page.locator("#requestCategoryButton")).toBeDisabled();

  // 2단계를 거치지 않고 1단계에서 바로 메뉴를 찾는다.
  await egg.click();
  await page.locator("#requestCategoryButton").click();
  await expect(page.locator("#recipes .choose-recipe").first()).toBeVisible();
  await expect(page.locator("#reportPanel")).toBeVisible();
  await expect(page.locator("#message")).not.toContainText(/fallback|Groq|데모|DB/i);

  // 카드는 고르는 데 필요한 것만 먼저 보이고, 조리 순서는 펼칠 때만 보인다.
  const card = page.locator("#recipes .recipe-card").first();
  await expect(card.locator(".steps")).toBeHidden();
  await card.locator(".recipe-details > summary").click();
  await expect(card.locator(".steps")).toBeVisible();
  expect(errors).toEqual([]);
});

test("home: typed ingredients sync to the tray, are remembered on return, and clearing can be undone", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#demoButton")).toBeVisible();
  await page.locator("#ingredientsText").fill("계란, 김치");
  await expect(page.locator("#pickedList .picked-chip")).toHaveCount(2);
  // 적어 둔 재료가 있으면 예시 버튼을 숨겨 덮어쓰지 못하게 한다.
  await expect(page.locator("#demoButton")).toBeHidden();
  await page.locator('[data-major-id="quick-protein"]').click();
  await page.locator('[data-medium-id="egg-tofu"]').click();
  await expect(page.locator('#smallCategories [data-ingredient-name="계란"]')).toHaveAttribute("aria-pressed", "true");
  await page.locator("#maxCookTimeMinutes").selectOption("10");

  // No Memorizing: 다시 열면 지난번 재료와 조리 시간이 그대로 있다.
  await page.reload();
  await expect(page.locator("#ingredientsText")).toHaveValue("계란, 김치");
  await expect(page.locator("#maxCookTimeMinutes")).toHaveValue("10");
  await expect(page.locator("#pickedSource")).toBeVisible();

  // No Misguidance: 모두 비워도 되돌릴 수 있다.
  await page.locator("#clearPickedButton").click();
  await expect(page.locator("#ingredientsText")).toHaveValue("");
  await page.locator("#pickedStatus .undo-button").click();
  await expect(page.locator("#ingredientsText")).toHaveValue("계란, 김치");
});

test("home: saved fridge items fill an empty list, are added without overwriting, and deletes can be undone", async ({ page }) => {
  await page.goto("/");
  await page.locator("#pantryName").fill("두부");
  await page.locator("#pantryForm button[type=submit]").click();
  await expect(page.locator("#pantryList")).toContainText("두부");

  // 입력란이 비어 있으면 저장해 둔 냉장고 재료로 채운다.
  await page.reload();
  await expect(page.locator("#ingredientsText")).toHaveValue("두부");

  // "저장한 재료 모두 담기"는 적어 둔 재료를 지우지 않고 더한다.
  await page.locator("#ingredientsText").fill("김치");
  await page.locator("#usePantryButton").click();
  await expect(page.locator("#ingredientsText")).toHaveValue("김치, 두부");

  await page.locator("#pantryList [data-delete-pantry]").click();
  await expect(page.locator("#pantryList")).not.toContainText("두부");
  await page.locator("#pantryStatus .undo-button").click();
  await expect(page.locator("#pantryList")).toContainText("두부");
});

test("splash plays only on the first visit to this device", async ({ page, context }) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("naengteol:splash-seen"))).toBe("1");
  // 앱을 다시 여는 것(새 탭)과 같은 상황에서는 바로 본문으로 들어간다.
  const reopened = await context.newPage();
  await reopened.goto("/");
  await expect(reopened.locator("html")).toHaveClass(/splash-skip/);
});

test("me: login and sign-up switch with one link and the cursor follows", async ({ page }) => {
  await page.goto("/me.html");
  await expect(page.locator("#loginForm")).toBeVisible();
  await page.locator("#showRegister").click();
  await expect(page.locator("#registerForm")).toBeVisible();
  await expect(page.locator("#loginForm")).toBeHidden();
  await expect(page.locator("#registerEmail")).toBeFocused();
  await page.locator("#showLogin").click();
  await expect(page.locator("#loginEmail")).toBeFocused();
});

test("tools: deleted notes can be undone and the last used tab opens next time", async ({ page }) => {
  await page.goto("/tools.html#notes");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator("#noteTitle").fill("지우면 안 되는 메모");
  await page.locator("#noteForm button[type=submit]").click();
  await page.locator("#noteList button", { hasText: "삭제" }).click();
  await expect(page.locator("#noteEmpty")).toBeVisible();
  await page.locator("#toolsStatus .undo-button").click();
  await expect(page.locator("#noteList")).toContainText("지우면 안 되는 메모");

  // No Change: 주소에 탭이 없으면 마지막으로 쓴 탭(메모)이 열린다.
  await page.goto("/tools.html");
  await expect(page.locator("#notes")).toBeVisible();
  await expect(page.locator("#shopping")).toBeHidden();
  // 일반 사용자와 상관없는 빠른 질문(관리자 기능)은 없다.
  await expect(page.locator('[data-chat-prompt*="관리자"]')).toHaveCount(0);
});

test("catalog: the search term survives a trip to a detail page and back", async ({ page }) => {
  await page.goto("/ingredients.html");
  await page.locator("#ingredientSearch").fill("달걀");
  await expect(page).toHaveURL(/[?&]q=/);
  await page.locator('.ingredient-catalog-card a[href*="ingredient.html?id="]').first().click();
  await expect(page).toHaveURL(/\/ingredient\.html\?id=/);
  await page.goBack();
  await expect(page.locator("#ingredientSearch")).toHaveValue("달걀");
  await expect(page.locator(".ingredient-catalog-card")).toHaveCount(1);
});
