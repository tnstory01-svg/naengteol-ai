import { test as base, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// 서버 DB 미연결 모드(DATABASE_MODE=none) 화면 검사.
// 서버 DB가 없어도 로그인 화면·재료·기록 UI가 숨겨지지 않고 이 브라우저 로컬 연결로 동작해야 한다.
const root = fileURLToPath(new URL("..", import.meta.url));

const test = base.extend({
  baseURL: async ({}, use) => {
    const entry = `import http from "node:http";
      import { handleRequest } from "./server.js";
      const server = http.createServer(handleRequest);
      server.listen(0, "127.0.0.1", () => process.send({ port: server.address().port }));`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", entry], {
      cwd: root,
      env: { ...process.env, NODE_ENV: "test", VERCEL: "", DATABASE_MODE: "none", FRONTEND_ORIGIN: "", GROQ_API_KEY: "", GEMINI_API_KEY: "" },
      stdio: ["ignore", "ignore", "pipe", "ipc"]
    });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.stderr.resume();
    try {
      const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("no-database server startup timed out")), 5000);
        child.once("exit", () => { clearTimeout(timer); reject(new Error("no-database server exited before listening")); });
        child.once("message", (message) => { clearTimeout(timer); resolve(message.port); });
      });
      await use(`http://127.0.0.1:${port}`);
    } finally {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
      if (child.pid) await exited;
    }
  }
});

test("home keeps login and storage panels in browser-local mode with no errors", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.locator("#accountButton")).toHaveText("로그인");
  for (const selector of [".auth-panel", ".pantry-panel", ".history-panel", "#authLocalNotice"]) {
    await expect(page.locator(selector)).toBeVisible();
  }
  await expect(page.locator("#serviceNotice")).toBeHidden();

  await page.locator("#demoButton").click();
  await page.locator("#recommendForm button[type=submit]").click();
  await expect(page.locator("#recipes article")).toHaveCount(3);
  await page.locator("#recipes .choose-recipe").first().click();
  await expect(page.locator("#authModal")).toBeVisible();
  await expect(page.locator("#authModalLocalNotice")).toBeVisible();
  await page.locator("#authModalGuestContinue").click();
  await expect(page.locator("#authModal")).toBeHidden();
  await expect(page.locator("#recipes .selection-status").first()).toContainText("선택 완료");
  await expect(page.locator("#recipes .choose-recipe").first()).toHaveText("선택 완료");
  await expect(page.locator("#message")).not.toHaveClass(/error/);
  expect(errors).toEqual([]);
});

test("me page keeps the login screen visible in local mode, supports local sign-up/login/logout, and chatbot explains local mode", async ({ page }) => {
  const email = `local-mode-${Date.now()}@example.com`;
  const password = "LocalBrowser!234";

  await page.goto("/me.html?next=.%2F#login");
  await expect(page.locator("#localModeNotice")).toBeVisible();
  await expect(page.locator("#authPanel")).toBeVisible();
  await expect(page.locator("#loginForm")).toBeVisible();
  await expect(page.locator("#hubStatus")).toHaveText("");

  await page.locator("#showRegister").click();
  await page.locator("#registerEmail").fill(email);
  await page.locator("#registerDisplayName").fill("로컬 사용자");
  await page.locator("#registerPassword").fill(password);
  await page.locator("#registerAgeConsent").check();
  await page.locator("#registerPrivacyConsent").check();
  await page.locator("#registerForm button[type=submit]").click();

  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
  await expect(page.locator("#accountButton")).toHaveText("로컬 사용자");
  await expect(page.locator("#accountEmail")).toHaveText(email);

  await page.locator("#pantryName").fill("두부");
  await page.locator("#pantryForm button[type=submit]").click();
  await expect(page.locator("#pantryList")).toContainText("두부");

  await page.locator("#logoutButton").click();
  await expect(page.locator("#accountButton")).toHaveText("로그인");
  await expect(page.locator("#authEntry")).toBeVisible();

  await page.goto("/tools.html#chatbot");
  await page.locator("#chatInput").fill("로그인 어떻게 해?");
  await page.locator("#chatForm button[type=submit]").click();
  await expect(page.locator("#chatMessages .chat-message.bot").last()).toContainText("이 브라우저(로컬)");
});
