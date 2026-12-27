import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { securityHeaders, serializeCookie } from "../lib/http.js";
import { isAllowedWebhookUrl, sendPasswordResetEmail } from "../lib/mailer.js";
import { sanitizeErrorMessage } from "../lib/shared.js";

// 2026-12 보안 점검에서 고친 것들의 회귀 검사.

test("Vercel static pages get the same security headers as API responses", async () => {
  // Vercel은 public/ 파일을 서버를 거치지 않고 내보내므로, vercel.json headers가 없으면 HTML에 CSP·클릭재킹 방어가 빠진다.
  const config = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8"));
  const rule = (config.headers || []).find((entry) => entry.source === "/(.*)");
  assert.ok(rule, "vercel.json must apply headers to every path");
  const configured = Object.fromEntries(rule.headers.map(({ key, value }) => [key, value]));
  const expected = securityHeaders();
  for (const [key, value] of Object.entries(expected)) {
    if (key === "Strict-Transport-Security") continue;
    assert.equal(configured[key], value, `${key} must match lib/http.js securityHeaders()`);
  }
  assert.match(configured["Strict-Transport-Security"] || "", /^max-age=\d+;\s*includeSubDomains$/);
});

test("same-site HTTPS deployments use SameSite=Lax; only a cross-site frontend gets SameSite=None", () => {
  const httpsRequest = { headers: { "x-forwarded-proto": "https" } };
  const previous = process.env.FRONTEND_ORIGIN;
  try {
    delete process.env.FRONTEND_ORIGIN;
    const sameSite = serializeCookie("fi_session", "token", httpsRequest, { maxAgeSeconds: 60 });
    assert.match(sameSite, /SameSite=Lax/);
    assert.match(sameSite, /;\s*Secure(?:;|$)/);
    assert.match(sameSite, /HttpOnly/);

    process.env.FRONTEND_ORIGIN = "https://frontend.example";
    const crossSite = serializeCookie("fi_session", "token", httpsRequest, { maxAgeSeconds: 60 });
    assert.match(crossSite, /SameSite=None/);
    assert.match(crossSite, /;\s*Secure(?:;|$)/);
  } finally {
    if (previous === undefined) delete process.env.FRONTEND_ORIGIN;
    else process.env.FRONTEND_ORIGIN = previous;
  }
});

test("sanitizeErrorMessage strips URL query strings and masks API secrets", () => {
  const secret = "MY_SUPER_SECRET_API_KEY_12345";
  const encodedSecret = encodeURIComponent("key+with/chars=999");
  const raw = new Error(
    `Fetch failed for https://api.example.com/data?p_cert_key=${secret}&token=abc with key+with/chars=999 and ${encodedSecret}`
  );
  const sanitized = sanitizeErrorMessage(raw, [secret, "key+with/chars=999"]);
  assert.equal(sanitized.includes(secret), false);
  assert.equal(sanitized.includes("token=abc"), false);
  assert.equal(sanitized.includes("key+with/chars=999"), false);
  assert.equal(sanitized.includes(encodedSecret), false);
  assert.match(sanitized, /\[REDACTED\]/);
});

test("mailer blocks SSRF targets and non-HTTPS webhook URLs in production", async () => {
  const prodEnv = { NODE_ENV: "production" };
  for (const blocked of [
    "http://169.254.169.254/latest/meta-data/",
    "https://169.254.169.254/latest/meta-data/",
    "http://127.0.0.1:8080/hook",
    "https://127.0.0.1/hook",
    "https://localhost/hook",
    "https://10.0.0.5/hook",
    "https://192.168.1.10/hook",
    "https://172.16.0.2/hook",
    "https://[::1]/hook",
    "http://mail.example.com/hook",
    "https://user:pass@mail.example.com/hook",
    "file:///etc/passwd"
  ]) {
    assert.equal(isAllowedWebhookUrl(blocked, prodEnv), false, `must reject in prod: ${blocked}`);
  }

  assert.equal(isAllowedWebhookUrl("https://mail.example.com/hook", prodEnv), true);
  assert.equal(isAllowedWebhookUrl("http://127.0.0.1:8080/hook", { NODE_ENV: "test" }), true);

  let fetchCalled = false;
  const result = await sendPasswordResetEmail(
    { to: "user@example.com", displayName: "테스터", resetUrl: "https://app.example.com/me.html?resetToken=abc" },
    {
      env: { NODE_ENV: "production", EMAIL_WEBHOOK_URL: "http://169.254.169.254/latest/meta-data/" },
      fetchImpl: async () => {
        fetchCalled = true;
        return new Response("ok", { status: 200 });
      }
    }
  );
  assert.equal(fetchCalled, false, "SSRF webhook target must never be fetched");
  assert.equal(result.delivered, false);
  assert.equal(result.error, "invalid_webhook_url");
});

test("Docker, Dependabot, and GitHub Actions enforce least privilege and lockfile integrity", async () => {
  const dockerfile = await readFile(new URL("../Dockerfile", import.meta.url), "utf8");
  const dockerignore = await readFile(new URL("../.dockerignore", import.meta.url), "utf8");
  const dependabot = await readFile(new URL("../.github/dependabot.yml", import.meta.url), "utf8");
  const syncWorkflow = await readFile(new URL("../.github/workflows/sync-public-data.yml", import.meta.url), "utf8");
  const ciWorkflow = await readFile(new URL("../.github/workflows/ci-security.yml", import.meta.url), "utf8");

  assert.match(dockerfile, /^USER node$/m, "Dockerfile must run as non-root USER node");
  assert.match(dockerignore, /^\.env$/m);
  assert.match(dockerignore, /^data$/m);
  assert.match(dependabot, /package-ecosystem:\s*"npm"/);
  assert.match(dependabot, /package-ecosystem:\s*"github-actions"/);

  for (const [name, workflow] of [
    ["sync-public-data.yml", syncWorkflow],
    ["ci-security.yml", ciWorkflow]
  ]) {
    assert.match(workflow, /permissions:\s*\r?\n\s+contents:\s*read/, `${name} must declare minimal contents: read permission`);
    assert.match(workflow, /timeout-minutes:\s*\d+/, `${name} must set job timeout-minutes`);
    assert.match(workflow, /\bnpm ci\b/, `${name} must use npm ci`);
    assert.doesNotMatch(workflow, /npm ci\s*\|\|\s*npm install/, `${name} must not fall back to unpinned npm install`);
  }
  assert.doesNotMatch(ciWorkflow, /secrets\./, "PR security CI workflow must not reference repository secrets");
});
