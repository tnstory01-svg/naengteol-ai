import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getRequestOrigin, resolveTrustedAppOrigin } from "../lib/http.js";

const rootDir = fileURLToPath(new URL("..", import.meta.url));

class CookieJar {
  constructor() {
    this.map = new Map();
  }
  update(headers) {
    const setCookies = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const [pair, ...attrs] = raw.split(";").map((s) => s.trim());
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const isZero = attrs.some((a) => /^max-age=0$/i.test(a));
      if (!value || isZero) {
        this.map.delete(name);
      } else {
        this.map.set(name, value);
      }
    }
  }
  header() {
    return [...this.map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

async function waitForHealth(origin, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${origin}/health`);
      if (res.ok) return res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${origin}/health`);
}

describe("password reset request, email webhook delivery, token hashing, and session revocation", () => {
  let tempDir;
  let dbPath;
  let webhookServer;
  let webhookOrigin;
  let appProc;
  let appOrigin;
  const receivedEmails = [];
  const WEBHOOK_SECRET = "test-mail-webhook-secret-987654";

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "naengteol-pwdreset-"));
    dbPath = path.join(tempDir, "app.db.json");

    webhookServer = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        receivedEmails.push({
          auth: req.headers.authorization || "",
          body
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    webhookServer.listen(0, "127.0.0.1");
    await once(webhookServer, "listening");
    webhookOrigin = `http://127.0.0.1:${webhookServer.address().port}`;

    const port = 37000 + Math.floor(Math.random() * 2000);
    appOrigin = `http://127.0.0.1:${port}`;

    appProc = spawn(process.execPath, [path.join(rootDir, "server.js")], {
      cwd: rootDir,
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        DATABASE_MODE: "local",
        LOCAL_DB_PATH: dbPath,
        SESSION_TTL_DAYS: "",
        APP_BASE_URL: appOrigin,
        EMAIL_WEBHOOK_URL: `${webhookOrigin}/send`,
        EMAIL_WEBHOOK_SECRET: WEBHOOK_SECRET,
        RESEND_API_KEY: ""
      },
      stdio: ["ignore", "pipe", "pipe"]
    });

    await waitForHealth(appOrigin);
  });

  after(async () => {
    if (appProc && !appProc.killed) {
      appProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 200));
    }
    if (webhookServer) {
      webhookServer.closeAllConnections();
      await new Promise((r) => webhookServer.close(r));
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("health exposes emailConfigured and unknown email returns anti-enumeration 200 without sending mail", async () => {
    const health = await (await fetch(`${appOrigin}/health`)).json();
    assert.equal(health.emailConfigured, true);

    const beforeCount = receivedEmails.length;
    const res = await fetch(`${appOrigin}/api/auth/password-reset/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appOrigin },
      body: JSON.stringify({ email: "nonexistent-user@example.com" })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.emailConfigured, true);
    assert.equal(receivedEmails.length, beforeCount, "must not send email for unregistered address");
  });

  test("registered user receives reset email, DB stores only hash, confirm resets password, revokes prior sessions, and blocks reuse", async () => {
    const email = "reset-flow@example.com";
    const oldPassword = "OldPassword123";
    const newPassword = "NewPassword456";
    const jar = new CookieJar();

    // 1. 회원가입 (활성 세션 발급)
    const regRes = await fetch(`${appOrigin}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appOrigin },
      body: JSON.stringify({
        email,
        displayName: "재설정 사용자",
        password: oldPassword,
        ageConfirmed: true,
        privacyConsent: true
      })
    });
    assert.equal(regRes.status, 201);
    jar.update(regRes.headers);

    const sessionBefore = await (await fetch(`${appOrigin}/api/auth/session`, {
      headers: { Cookie: jar.header() }
    })).json();
    assert.equal(sessionBefore.authenticated, true);

    // 2. 비밀번호 찾기 요청 -> 웹훅으로 재설정 링크 발송
    const reqRes = await fetch(`${appOrigin}/api/auth/password-reset/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appOrigin },
      body: JSON.stringify({ email })
    });
    assert.equal(reqRes.status, 200);
    assert.equal(receivedEmails.length, 1);

    const delivered = receivedEmails[0];
    assert.equal(delivered.auth, `Bearer ${WEBHOOK_SECRET}`);
    assert.equal(delivered.body.to, email);
    assert.match(delivered.body.subject, /비밀번호 재설정/);
    assert.ok(delivered.body.resetUrl.startsWith(`${appOrigin}/me.html?resetToken=`));
    assert.ok(delivered.body.resetUrl.endsWith("#reset-password"));

    const resetUrlObj = new URL(delivered.body.resetUrl);
    const rawToken = resetUrlObj.searchParams.get("resetToken");
    assert.ok(rawToken && rawToken.length >= 32);

    // 3. DB 파일에 원문 토큰이 아닌 해시만 저장되었는지 확인
    const rawDbText = await readFile(dbPath, "utf8");
    assert.ok(!rawDbText.includes(rawToken), "raw reset token must never be persisted in DB");

    // 4. 비밀번호 재설정 확정
    const confirmRes = await fetch(`${appOrigin}/api/auth/password-reset/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appOrigin },
      body: JSON.stringify({ token: rawToken, newPassword })
    });
    assert.equal(confirmRes.status, 200);
    const confirmData = await confirmRes.json();
    assert.equal(confirmData.ok, true);

    // 5. 기존 세션은 즉시 무효화되어 있어야 함
    const sessionAfter = await (await fetch(`${appOrigin}/api/auth/session`, {
      headers: { Cookie: jar.header() }
    })).json();
    assert.equal(sessionAfter.authenticated, false);

    // 6. 같은 토큰 재사용 차단 (1회용)
    const reuseRes = await fetch(`${appOrigin}/api/auth/password-reset/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appOrigin },
      body: JSON.stringify({ token: rawToken, newPassword: "AnotherPass789" })
    });
    assert.equal(reuseRes.status, 400);

    // 7. 이전 비밀번호 로그인 거부, 새 비밀번호 로그인 성공
    const oldLoginRes = await fetch(`${appOrigin}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appOrigin },
      body: JSON.stringify({ email, password: oldPassword })
    });
    assert.equal(oldLoginRes.status, 401);

    const newLoginRes = await fetch(`${appOrigin}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appOrigin },
      body: JSON.stringify({ email, password: newPassword })
    });
    assert.equal(newLoginRes.status, 200);
    const newLoginData = await newLoginRes.json();
    assert.equal(newLoginData.authenticated, true);
    assert.equal(newLoginData.keepLoggedIn, true);
    assert.equal(newLoginData.user.email, email);
    const persistentSetCookie = (newLoginRes.headers.getSetCookie?.() || []).find((c) => c.startsWith("fi_session=")) || "";
    assert.match(persistentSetCookie, /Max-Age=2592000/i, "default persistent login sets 30-day Max-Age");

    // 8. 로그인 상태 유지 해제(keepLoggedIn: false) 시 Max-Age 없는 브라우저 세션 쿠키 발급 및 인증 유지
    const tempLoginRes = await fetch(`${appOrigin}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appOrigin },
      body: JSON.stringify({ email, password: newPassword, keepLoggedIn: false })
    });
    assert.equal(tempLoginRes.status, 200);
    const tempLoginData = await tempLoginRes.json();
    assert.equal(tempLoginData.authenticated, true);
    assert.equal(tempLoginData.keepLoggedIn, false);
    const tempSetCookie = (tempLoginRes.headers.getSetCookie?.() || []).find((c) => c.startsWith("fi_session=")) || "";
    assert.ok(tempSetCookie.startsWith("fi_session="));
    assert.doesNotMatch(tempSetCookie, /Max-Age=/i, "session-only login must omit Max-Age");

    const tempJar = new CookieJar();
    tempJar.update(tempLoginRes.headers);
    const tempSession = await (await fetch(`${appOrigin}/api/auth/session`, {
      headers: { Cookie: tempJar.header() }
    })).json();
    assert.equal(tempSession.authenticated, true);
    assert.equal(tempSession.user.email, email);

    // 9. 비밀번호 변경(POST /api/auth/password) 시 다른 기기 세션은 무효화되고 현재 세션만 유지된다.
    const primaryJar = new CookieJar();
    primaryJar.update(newLoginRes.headers);
    const primaryCsrf = newLoginData.csrfToken;
    const changePwRes = await fetch(`${appOrigin}/api/auth/password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: appOrigin,
        Cookie: primaryJar.header(),
        "x-csrf-token": primaryCsrf
      },
      body: JSON.stringify({ currentPassword: newPassword, newPassword: "RotatedPass789" })
    });
    assert.equal(changePwRes.status, 200);

    const primaryAfter = await (await fetch(`${appOrigin}/api/auth/session`, {
      headers: { Cookie: primaryJar.header() }
    })).json();
    assert.equal(primaryAfter.authenticated, true, "caller session remains active after password change");

    const otherAfter = await (await fetch(`${appOrigin}/api/auth/session`, {
      headers: { Cookie: tempJar.header() }
    })).json();
    assert.equal(otherAfter.authenticated, false, "other device session must be revoked on password change");
  });

  test("getRequestOrigin and resolveTrustedAppOrigin block Host header poisoning in production", () => {
    assert.equal(getRequestOrigin({ headers: { host: "evil.com@good.com" } }), "");
    assert.equal(getRequestOrigin({ headers: { host: "good.com/path" } }), "");
    assert.equal(getRequestOrigin({ headers: { host: "127.0.0.1:3000" } }), "http://127.0.0.1:3000");

    // 프로덕션에서 신뢰 환경변수 없이 들어온 임의 Host 헤더는 거부(빈 문자열)
    assert.equal(
      resolveTrustedAppOrigin({ headers: { host: "evil.attacker.com" } }, { NODE_ENV: "production" }),
      ""
    );
    // APP_BASE_URL 또는 Vercel 플랫폼 환경변수가 있으면 Host 헤더를 무시하고 신뢰 출처만 사용
    assert.equal(
      resolveTrustedAppOrigin(
        { headers: { host: "evil.attacker.com" } },
        { NODE_ENV: "production", APP_BASE_URL: "https://naengteol.example.com/sub" }
      ),
      "https://naengteol.example.com"
    );
    assert.equal(
      resolveTrustedAppOrigin(
        { headers: { host: "evil.attacker.com" } },
        { NODE_ENV: "production", VERCEL: "1", VERCEL_PROJECT_PRODUCTION_URL: "naengteol-ai.vercel.app" }
      ),
      "https://naengteol-ai.vercel.app"
    );
  });
});
