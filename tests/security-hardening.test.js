import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { securityHeaders, serializeCookie } from "../lib/http.js";

// 2026-12 보안 점검에서 고친 것들의 회귀 검사.

test("Vercel static pages get the same security headers as API responses", async () => {
  // Vercel은 public/ 파일을 서버를 거치지 않고 내보내므로, vercel.json headers가 없으면 HTML에 CSP·클릭재킹 방어가 빠진다.
  const config = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8"));
  const rule = (config.headers || []).find((entry) => entry.source === "/(.*)");
  assert.ok(rule, "vercel.json must apply headers to every path");
  const configured = Object.fromEntries(rule.headers.map(({ key, value }) => [key, value]));
  const expected = securityHeaders();
  for (const [key, value] of Object.entries(expected)) {
    if (key === "Strict-Transport-Security") continue; // Vercel이 도메인에 HSTS를 직접 붙인다.
    assert.equal(configured[key], value, `${key} must match lib/http.js securityHeaders()`);
  }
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
