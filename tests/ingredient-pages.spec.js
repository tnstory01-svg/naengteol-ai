import { test as base, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flattenCatalog } from "../public/food-catalog.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const catalog = flattenCatalog();

// Every browser test owns a temporary local DB and never reads the developer's app.db.json.
const test = base.extend({
  baseURL: async ({}, use) => {
    const directory = await mkdtemp(path.join(tmpdir(), "naengteol-ingredient-pages-"));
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
        SUPABASE_DB_ENABLED: "false",
        SUPABASE_URL: "",
        SUPABASE_SERVICE_ROLE_KEY: "",
        GROQ_API_KEY: "",
        GROQ_MODEL: "",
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
        const timer = setTimeout(() => reject(new Error("ingredient pages server startup timed out")), 5000);
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
        child.once("exit", () => { clearTimeout(timer); reject(new Error("ingredient pages server exited before listening")); });
        child.once("message", (message) => {
          clearTimeout(timer);
          if (Number.isInteger(message.port) && message.port > 0 && message.port < 65536) resolve(message.port);
          else reject(new Error("ingredient pages server reported an invalid port"));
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

test("all 48 ingredient detail pages render three recipes without browser errors", async ({ page }) => {
  const errors = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));

  for (const item of catalog) {
    await page.goto(`/ingredient.html?id=${encodeURIComponent(item.id)}`);
    await expect(page.locator("#ingredientPageTitle")).toHaveText(item.name);
    await expect(page.locator(".ingredient-recipe-card")).toHaveCount(3);
    await expect(page.locator(".ingredient-recipe-card h3")).toHaveCount(3);
    await expect(page.locator(".ingredient-recipe-card .steps")).toHaveCount(3);
  }

  expect(errors, errors.join("\n")).toEqual([]);
});

test("ingredient list supports aliases, recipe search, empty results, and safe unknown IDs", async ({ page }) => {
  await page.goto("/ingredients.html");
  // 검색어가 없으면 카드 대신 톱다운 트리를 보여 준다.
  await expect(page.locator("#catalogTree")).toBeVisible();
  await expect(page.locator(".ingredient-catalog-card")).toHaveCount(0);

  await page.locator("#ingredientSearch").fill("달걀");
  await expect(page.locator("#catalogTree")).toBeHidden();
  await expect(page.locator(".ingredient-catalog-card")).toHaveCount(1);
  await expect(page.locator(".ingredient-catalog-card")).toContainText("계란");

  await page.locator("#ingredientSearch").fill("김치볶음우동");
  await expect(page.locator(".ingredient-catalog-card")).toHaveCount(1);
  await expect(page.locator(".ingredient-catalog-card")).toContainText("냉동우동");

  await page.locator("#ingredientSearch").fill("이재료는-존재하지-않음");
  await expect(page.locator(".ingredient-catalog-card")).toHaveCount(0);
  await expect(page.locator("#catalogEmpty")).toBeVisible();

  const payload = "<script>window.__ingredientXss=1</script>";
  await page.goto(`/ingredient.html?id=${encodeURIComponent(payload)}`);
  await expect(page.locator("#ingredientPageTitle")).toHaveText("재료를 찾을 수 없습니다");
  await expect(page.locator(".missing-ingredient-card")).toContainText("재료 도감으로 돌아가기");
  expect(await page.evaluate(() => window.__ingredientXss)).toBeUndefined();
  expect(await page.locator("body").innerText()).not.toContain(payload);
});

test("main category, pantry, and detail navigation remain connected", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#categoryTitle")).toBeVisible();
  await expect(page.locator("#pantryTitle")).toBeVisible();
  // 상단 메뉴에도 재료 도감 링크가 생겼으므로(모든 화면 메뉴 통일) 본문 링크와 메뉴 링크를 각각 확인한다.
  await expect(page.locator('.app-nav a[href="./ingredients.html"]')).toBeVisible();
  await expect(page.locator('main a[href="./ingredients.html"]')).toBeVisible();
  await page.locator('main a[href="./ingredients.html"]').click();
  await expect(page).toHaveURL(/\/ingredients\.html$/);
  await page.locator("#ingredientSearch").fill("계란");
  await page.locator('.ingredient-catalog-card a[href*="ingredient.html?id="]').first().click();
  await expect(page).toHaveURL(/\/ingredient\.html\?id=/);
  await expect(page.locator(".detail-back-row a[href=\"./ingredients.html\"]")).toBeVisible();
  await expect(page.locator('a[href="./"]').first()).toBeVisible();
  await expect(page.locator('a[href="./me.html"]').first()).toBeVisible();
});

test("catalog tree drills cuisine → category → ingredient → menu and back from detail", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/ingredients.html");

  const cuisines = page.locator("#cuisineList .category-button");
  await expect(cuisines).toHaveCount(5);
  await expect(cuisines).toHaveText([/한식/, /중식/, /일식/, /양식/, /기타/]);
  await expect(page.locator("#majorLevel")).toBeHidden();

  await page.locator("[data-cuisine-id=chinese]").click();
  await expect(page).toHaveURL(/\?cuisine=chinese$/);
  await expect(page.locator("#majorLevel")).toBeVisible();
  await page.locator("[data-major-id=retort]").click();
  await expect(page.locator("#itemLevel")).toBeVisible();
  // 중식 메뉴가 없는 재료(예: 참치캔)는 이 가지에 나오지 않는다.
  await expect(page.locator("#itemList [data-item-id=tuna-can]")).toHaveCount(0);
  await page.locator("[data-item-id=retort-jjajang]").click();
  await expect(page).toHaveURL(/\?cuisine=chinese&major=retort&item=retort-jjajang$/);
  await expect(page.locator("#menuList .catalog-menu-card")).toHaveCount(3);
  await expect(page.locator("#catalogPath")).toContainText("중식");
  await expect(page.locator("#catalogPath")).toContainText("레토르트 짜장");

  await page.locator("#menuList a", { hasText: "조리법 보기" }).first().click();
  await expect(page).toHaveURL(/ingredient\.html\?id=retort-jjajang&cuisine=chinese#recipe-retort-jjajang-1$/);
  await expect(page.locator("#recipe-retort-jjajang-1")).toHaveClass(/is-target/);
  await expect(page.locator("#recipe-retort-jjajang-1 .recipe-meta")).toContainText("중식");
  await page.locator(".detail-back-row a").click();
  await expect(page).toHaveURL(/\?cuisine=chinese&major=retort&item=retort-jjajang$/);
  await expect(page.locator("[data-item-id=retort-jjajang]")).toHaveAttribute("aria-pressed", "true");

  // 경로를 누르면 위 단계로 돌아간다.
  await page.locator("#catalogPath [data-drill=cuisine]").click();
  await expect(page.locator("#itemLevel")).toBeHidden();
  await expect(page).toHaveURL(/\?cuisine=chinese$/);
  await page.locator("#catalogPath [data-drill=root]").click();
  await expect(page.locator("#majorLevel")).toBeHidden();

  // 맞지 않는 주소(중식에 없는 재료)는 맞는 단계까지만 연다.
  await page.goto("/ingredients.html?cuisine=chinese&major=retort&item=tuna-can");
  await expect(page.locator("#itemLevel")).toBeVisible();
  await expect(page.locator("#menuLevel")).toBeHidden();
  expect(errors).toEqual([]);
});

test("ingredient list and detail stay within 360/390 mobile viewport", async ({ page }, testInfo) => {
  await page.goto("/ingredients.html?cuisine=korean&major=staple&item=bag-ramen");
  await expect(page.locator("#menuList .catalog-menu-card").first()).toBeVisible();
  const listLayout = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
  expect(listLayout.content, "ingredient list overflows horizontally").toBeLessThanOrEqual(listLayout.viewport);
  await page.screenshot({ path: testInfo.outputPath(`ingredients-list-${testInfo.project.name}.png`), fullPage: true, scale: "css" });

  await page.goto(`/ingredient.html?id=${encodeURIComponent(catalog[47].id)}`);
  await expect(page.locator(".ingredient-recipe-card")).toHaveCount(3);
  const detailLayout = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
  expect(detailLayout.content, "ingredient detail overflows horizontally").toBeLessThanOrEqual(detailLayout.viewport);
  await page.screenshot({ path: testInfo.outputPath(`ingredient-detail-${testInfo.project.name}.png`), fullPage: true, scale: "css" });
});
