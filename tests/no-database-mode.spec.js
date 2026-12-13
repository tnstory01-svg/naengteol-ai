import { test as base, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// 운영 배포와 같은 "DB 없음" 모드(DATABASE_MODE=none) 화면 검사. Gemini 키 없이 키워드 답변으로 확인한다.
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

test("home recommends without login or storage panels and shows no errors", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  for (const selector of [".auth-panel", ".pantry-panel", ".history-panel"]) await expect(page.locator(selector)).toBeHidden();
  // 정상 동작 중에는 서버·DB 상태를 사용자에게 보여 주지 않는다.
  await expect(page.locator("#serviceNotice")).toBeHidden();

  await page.locator("#demoButton").click();
  await page.locator("#recommendForm button[type=submit]").click();
  await expect(page.locator("#recipes article")).toHaveCount(3);
  await page.locator("#recipes .choose-recipe").first().click();
  await expect(page.locator("#recipes .selection-status").first()).toContainText("선택");
  await expect(page.locator("#recipes .choose-recipe").first()).toHaveText("선택 완료");
  await expect(page.locator("#message")).not.toHaveClass(/error/);
  expect(errors).toEqual([]);
});

test("me page explains that login is off, and the chatbot still answers", async ({ page }) => {
  await page.goto("/me.html");
  await expect(page.locator("#storageDisabledNotice")).toBeVisible();
  await expect(page.locator("#authPanel")).toBeHidden();
  await expect(page.locator("#hubStatus")).toHaveText("");

  await page.goto("/tools.html#chatbot");
  await page.locator("#chatInput").fill("로그인 어떻게 해?");
  await page.locator("#chatForm button[type=submit]").click();
  await expect(page.locator("#chatMessages .chat-message.bot").last()).toContainText("꺼져 있습니다");
});
