import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { createHash, createHmac } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { verifyOAuthPayload } from "../lib/oauth.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const appPort = 3233;
const appOrigin = `http://127.0.0.1:${appPort}`;

let mockOAuthServer;
let mockOAuthOrigin;
let appServer;
let databaseDirectory;

// Mock OAuth 2.0 서버가 인가 코드별로 발급한 PKCE challenge 및 프로필을 저장
const issuedCodes = new Map();
let activeMockProfile = {
  google: { sub: "google-uid-1", email: "social-google@example.com", email_verified: true, name: "구글 유저" },
  kakao: { id: 90001, kakao_account: { email: "social-kakao@example.com", is_email_valid: true, is_email_verified: true, profile: { nickname: "카카오 유저" } } },
  naver: { resultcode: "00", response: { id: "naver-uid-1", email: "social-naver@example.com", nickname: "네이버 유저" } }
};

function mergeCookieJar(jar, setCookieHeaders) {
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : setCookieHeaders ? [setCookieHeaders] : [];
  for (const header of list) {
    const first = String(header).split(";")[0];
    const eq = first.indexOf("=");
    if (eq === -1) continue;
    const name = first.slice(0, eq).trim();
    const val = first.slice(eq + 1).trim();
    if (!val || /Max-Age=0/i.test(header)) {
      jar.delete(name);
    } else {
      jar.set(name, val);
    }
  }
}

function cookieHeader(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function getSetCookies(response) {
  if (typeof response.headers.getSetCookie === "function") {
    return response.headers.getSetCookie();
  }
  const single = response.headers.get("set-cookie");
  return single ? [single] : [];
}

async function appFetch(pathname, { method = "GET", jar, headers = {}, body, redirect = "manual" } = {}) {
  const reqHeaders = { ...headers };
  if (jar && jar.size > 0 && !reqHeaders.cookie) {
    reqHeaders.cookie = cookieHeader(jar);
  }
  if (body !== undefined && !reqHeaders["content-type"]) {
    reqHeaders["content-type"] = "application/json";
  }
  const response = await fetch(`${appOrigin}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    redirect
  });
  if (jar) {
    mergeCookieJar(jar, getSetCookies(response));
  }
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { response, body: json };
}

async function startMockOAuthServer() {
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url || "/", `http://${request.headers.host}`);
    const matchAuth = url.pathname.match(/^\/(google|kakao|naver)\/authorize$/);
    if (matchAuth && request.method === "GET") {
      const provider = matchAuth[1];
      const state = url.searchParams.get("state") || "";
      const redirectUri = url.searchParams.get("redirect_uri") || "";
      const codeChallenge = url.searchParams.get("code_challenge") || "";
      const codeChallengeMethod = url.searchParams.get("code_challenge_method") || "";
      const code = `code-${provider}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      issuedCodes.set(code, { provider, state, redirectUri, codeChallenge, codeChallengeMethod });
      const callback = new URL(redirectUri);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", state);
      response.writeHead(302, { Location: callback.toString() });
      response.end();
      return;
    }

    const matchToken = url.pathname.match(/^\/(google|kakao|naver)\/token$/);
    if (matchToken && request.method === "POST") {
      const provider = matchToken[1];
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      const code = params.get("code") || "";
      const verifier = params.get("code_verifier") || "";
      const record = issuedCodes.get(code);
      if (!record || record.provider !== provider) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      if (record.codeChallenge) {
        const computed = createHash("sha256").update(verifier, "ascii").digest("base64url");
        if (computed !== record.codeChallenge || record.codeChallengeMethod !== "S256") {
          response.writeHead(400, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "invalid_pkce" }));
          return;
        }
      }
      issuedCodes.delete(code);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        access_token: `secret-access-token-${provider}-${Date.now()}`,
        refresh_token: `secret-refresh-token-${provider}-${Date.now()}`,
        token_type: "Bearer"
      }));
      return;
    }

    const matchUser = url.pathname.match(/^\/(google|kakao|naver)\/userinfo$/);
    if (matchUser && request.method === "GET") {
      const provider = matchUser[1];
      const auth = String(request.headers.authorization || "");
      if (!auth.startsWith(`Bearer secret-access-token-${provider}-`)) {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(activeMockProfile[provider]));
      return;
    }

    response.writeHead(404);
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

async function runOAuthFlow({ provider, jar, next = "/", mode = "login", ip = "198.51.100.50" }) {
  const query = new URLSearchParams({ next });
  if (mode === "link") query.set("mode", "link");
  const start = await appFetch(`/api/auth/oauth/${provider}/start?${query.toString()}`, {
    jar,
    headers: { "x-forwarded-for": ip }
  });
  assert.equal(start.response.status, 302);
  const authLocation = start.response.headers.get("location");
  assert.ok(authLocation?.startsWith(`${mockOAuthOrigin}/${provider}/authorize`));

  const mockRes = await fetch(authLocation, { redirect: "manual" });
  assert.equal(mockRes.status, 302);
  const callbackUrl = new URL(mockRes.headers.get("location"));

  return appFetch(`${callbackUrl.pathname}${callbackUrl.search}`, {
    jar,
    headers: { "x-forwarded-for": ip }
  });
}

async function waitForApp() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const res = await fetch(`${appOrigin}/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("OAuth test server did not become ready");
}

before(async () => {
  const mock = await startMockOAuthServer();
  mockOAuthServer = mock.server;
  mockOAuthOrigin = mock.origin;
  databaseDirectory = await mkdtemp(path.join(tmpdir(), "naengteol-oauth-"));
  appServer = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: "test",
      VERCEL: "",
      HOST: "127.0.0.1",
      PORT: String(appPort),
      DATABASE_MODE: "local",
      LOCAL_DB_PATH: path.join(databaseDirectory, "app.db.json"),
      FRONTEND_ORIGIN: "",
      SESSION_COOKIE_SECURE: "false",
      SUPABASE_DB_ENABLED: "false",
      GROQ_API_KEY: "",
      APP_BASE_URL: appOrigin,
      OAUTH_STATE_SECRET: "test-oauth-state-secret-32-bytes-minimum!!",
      GOOGLE_CLIENT_ID: "google-test-id",
      GOOGLE_CLIENT_SECRET: "google-test-secret",
      GOOGLE_OAUTH_AUTH_URL: `${mockOAuthOrigin}/google/authorize`,
      GOOGLE_OAUTH_TOKEN_URL: `${mockOAuthOrigin}/google/token`,
      GOOGLE_OAUTH_USERINFO_URL: `${mockOAuthOrigin}/google/userinfo`,
      KAKAO_CLIENT_ID: "kakao-test-id",
      KAKAO_CLIENT_SECRET: "kakao-test-secret",
      KAKAO_OAUTH_AUTH_URL: `${mockOAuthOrigin}/kakao/authorize`,
      KAKAO_OAUTH_TOKEN_URL: `${mockOAuthOrigin}/kakao/token`,
      KAKAO_OAUTH_USERINFO_URL: `${mockOAuthOrigin}/kakao/userinfo`,
      NAVER_CLIENT_ID: "naver-test-id",
      NAVER_CLIENT_SECRET: "naver-test-secret",
      NAVER_OAUTH_AUTH_URL: `${mockOAuthOrigin}/naver/authorize`,
      NAVER_OAUTH_TOKEN_URL: `${mockOAuthOrigin}/naver/token`,
      NAVER_OAUTH_USERINFO_URL: `${mockOAuthOrigin}/naver/userinfo`
    },
    stdio: ["ignore", "ignore", "inherit"]
  });
  await waitForApp();
});

after(async () => {
  if (appServer) appServer.kill();
  if (mockOAuthServer) {
    mockOAuthServer.closeAllConnections();
    await new Promise((resolve) => mockOAuthServer.close(resolve));
  }
  if (databaseDirectory) await rm(databaseDirectory, { recursive: true, force: true });
});

describe("OAuth 2.0 social login (Google/Kakao/Naver), consent proof, linking, export, and social-only self-delete", () => {
  test("providers endpoint and health expose only configured providers with privacy version", async () => {
    const providers = await appFetch("/api/auth/providers");
    assert.equal(providers.response.status, 200);
    assert.deepEqual(
      providers.body.providers.map((p) => p.id),
      ["google", "naver", "kakao"]
    );
    assert.equal(providers.body.privacyPolicyVersion, "2026-12-27");

    const health = await appFetch("/health");
    assert.equal(health.response.status, 200);
    assert.deepEqual(health.body.socialProviders.map((p) => p.id), ["google", "naver", "kakao"]);
  });

  test("first-time Google login gates on mandatory PIPA consent before creating DB user, merges guest data, and never stores provider tokens", async () => {
    const ip = "198.51.100.61";
    const jar = new Map();

    // 1. 게스트 데이터 생성(재료 + 메뉴 선택)
    const guest = await appFetch("/api/guest/session", { method: "POST", jar, body: {}, headers: { "x-forwarded-for": ip } });
    assert.equal(guest.response.status, 200);
    const guestCsrf = guest.body.csrfToken;
    await appFetch("/api/pantry", {
      method: "POST",
      jar,
      headers: { "x-csrf-token": guestCsrf, "x-forwarded-for": ip },
      body: { name: "애호박", quantity: "1개" }
    });
    const rec = await appFetch("/api/recommend", {
      method: "POST",
      jar,
      headers: { "x-csrf-token": guestCsrf, "x-forwarded-for": ip },
      body: { ingredients: ["계란", "김치", "밥"] }
    });
    await appFetch("/api/menu-selections", {
      method: "POST",
      jar,
      headers: { "x-csrf-token": guestCsrf, "x-forwarded-for": ip },
      body: { recommendationId: rec.body.recommendationId, recipeId: rec.body.recipes[0].id, idempotencyKey: "oauth-guest-sel-1" }
    });

    // 2. 최초 Google 로그인 → 동의 화면으로 리다이렉트 + DB에 아직 사용자 미생성
    const cb = await runOAuthFlow({ provider: "google", jar, next: "/ingredients.html", ip });
    assert.equal(cb.response.status, 302);
    assert.match(cb.response.headers.get("location") || "", /^\/me\.html\?oauth=consent&next=%2Fingredients\.html#oauth-consent$/);
    assert.ok(jar.has("fi_oauth_pending"));
    assert.equal(jar.has("fi_oauth_state"), false);

    const dbBeforeConsent = JSON.parse(await readFile(path.join(databaseDirectory, "app.db.json"), "utf8"));
    assert.equal(dbBeforeConsent.users.some((u) => u.email === "social-google@example.com"), false);

    // 3. pending 조회
    const pending = await appFetch("/api/auth/oauth/pending", { jar, headers: { "x-forwarded-for": ip } });
    assert.equal(pending.response.status, 200);
    assert.equal(pending.body.pending, true);
    assert.equal(pending.body.provider, "google");
    assert.equal(pending.body.email, "social-google@example.com");
    assert.equal(Object.hasOwn(pending.body, "providerUserId"), false);

    // 4. 필수 동의 누락 시 400 차단
    const rejected = await appFetch("/api/auth/oauth/complete-signup", {
      method: "POST",
      jar,
      headers: { "x-csrf-token": guestCsrf, "x-forwarded-for": ip },
      body: { displayName: "구글 유저", ageConfirmed: true, privacyConsent: false, guestMergeIdempotencyKey: "oauth-merge-1" }
    });
    assert.equal(rejected.response.status, 400);

    // 5. 필수 동의 완료 시 계정 생성 + 게스트 병합 + 동의 증빙 저장 + 토큰 미저장
    const completed = await appFetch("/api/auth/oauth/complete-signup", {
      method: "POST",
      jar,
      headers: { "x-csrf-token": guestCsrf, "x-forwarded-for": ip },
      body: { displayName: "구글 자취생", ageConfirmed: true, privacyConsent: true, guestMergeIdempotencyKey: "oauth-merge-1" }
    });
    assert.equal(completed.response.status, 201);
    assert.equal(completed.body.authenticated, true);
    assert.equal(completed.body.user.hasPassword, false);
    assert.equal(completed.body.user.linkedProviders.length, 1);
    assert.equal(completed.body.user.linkedProviders[0].provider, "google");
    assert.equal(completed.body.user.consent.version, "2026-12-27");
    assert.equal(completed.body.user.consent.signupProvider, "google");
    assert.ok(completed.body.user.consent.privacyConsentAt);
    assert.ok(completed.body.user.consent.ageConfirmedAt);
    assert.equal(completed.body.merge.status, "completed");
    assert.equal(jar.has("fi_oauth_pending"), false);

    // DB 원문에 외부 access_token / refresh_token이 단 한 글자도 저장되지 않아야 한다.
    const rawDb = await readFile(path.join(databaseDirectory, "app.db.json"), "utf8");
    assert.doesNotMatch(rawDb, /secret-access-token|secret-refresh-token/);

    // 6. 재로그인 시 동의 화면 없이 바로 로그인
    const returnJar = new Map();
    const reloginCb = await runOAuthFlow({ provider: "google", jar: returnJar, next: "/tools.html", ip });
    assert.equal(reloginCb.response.status, 302);
    assert.equal(reloginCb.response.headers.get("location"), "/tools.html");
    const session = await appFetch("/api/auth/session", { jar: returnJar, headers: { "x-forwarded-for": ip } });
    assert.equal(session.body.authenticated, true);
    assert.equal(session.body.user.email, "social-google@example.com");

    // 7. 마지막 로그인 수단 연동 해제 차단 (잠금 방지)
    const blockedUnlink = await appFetch("/api/auth/oauth/google", {
      method: "DELETE",
      jar: returnJar,
      headers: { "x-csrf-token": session.body.csrfToken, "x-forwarded-for": ip }
    });
    assert.equal(blockedUnlink.response.status, 400);

    // 8. 내 데이터 다운로드(JSON): 병합된 재료·선택 기록·동의 증빙 포함, 민감 해시 미포함
    const exported = await appFetch("/api/auth/account/export", { jar: returnJar, headers: { "x-forwarded-for": ip } });
    assert.equal(exported.response.status, 200);
    assert.match(exported.response.headers.get("content-disposition") || "", /naengteol-my-data\.json/);
    assert.equal(exported.body.user.email, "social-google@example.com");
    assert.equal(exported.body.pantryItems.length, 1);
    assert.equal(exported.body.pantryItems[0].name, "애호박");
    assert.equal(exported.body.menuSelections.length, 1);
    const exportedText = JSON.stringify(exported.body);
    assert.doesNotMatch(exportedText, /passwordHash|tokenHash|csrfToken|ipHash/);

    // 9. 소셜 전용 계정 셀프 탈퇴: 잘못된 이메일 401 → 정확한 이메일 200 영구 삭제
    const badDelete = await appFetch("/api/auth/account/delete", {
      method: "POST",
      jar: returnJar,
      headers: { "x-csrf-token": session.body.csrfToken, "x-forwarded-for": ip },
      body: { confirmEmail: "wrong@example.com", confirmDelete: true }
    });
    assert.equal(badDelete.response.status, 401);

    const okDelete = await appFetch("/api/auth/account/delete", {
      method: "POST",
      jar: returnJar,
      headers: { "x-csrf-token": session.body.csrfToken, "x-forwarded-for": ip },
      body: { confirmEmail: "social-google@example.com", confirmDelete: true }
    });
    assert.equal(okDelete.response.status, 200);
    assert.equal(okDelete.body.deleted, true);

    const persistedAfter = JSON.parse(await readFile(path.join(databaseDirectory, "app.db.json"), "utf8"));
    assert.equal(persistedAfter.users.some((u) => u.email === "social-google@example.com"), false);
    assert.equal(persistedAfter.oauthIdentities.some((o) => o.providerUserId === "google-uid-1"), false);
  });

  test("existing email account cannot be hijacked by unlinked social login, supports explicit linking, password setup, and safe unlinking", async () => {
    const ip = "198.51.100.62";
    const email = "social-kakao@example.com";
    const password = "ExistingPass!234";
    const jar = new Map();

    // 1. 기존 이메일 계정 생성
    const reg = await appFetch("/api/auth/register", {
      method: "POST",
      jar,
      headers: { "x-forwarded-for": ip },
      body: { email, displayName: "기존 이메일", password, ageConfirmed: true, privacyConsent: true }
    });
    assert.equal(reg.response.status, 201);
    const csrf = reg.body.csrfToken;

    // 2. 별도 브라우저에서 같은 이메일의 카카오 로그인 시도 → 자동 병합 차단(email_exists)
    const attackerJar = new Map();
    const blocked = await runOAuthFlow({ provider: "kakao", jar: attackerJar, ip: "198.51.100.63" });
    assert.equal(blocked.response.status, 302);
    assert.match(blocked.response.headers.get("location") || "", /oauthError=email_exists/);
    const attackerSession = await appFetch("/api/auth/session", { jar: attackerJar });
    assert.equal(attackerSession.body.authenticated, false);

    // 3. 로그인된 기존 사용자가 명시적으로 카카오 + 네이버 연동(mode=link)
    const linkedKakao = await runOAuthFlow({ provider: "kakao", jar, mode: "link", ip });
    assert.equal(linkedKakao.response.status, 302);
    assert.match(linkedKakao.response.headers.get("location") || "", /oauthNotice=linked&provider=kakao/);

    const linkedNaver = await runOAuthFlow({ provider: "naver", jar, mode: "link", ip });
    assert.equal(linkedNaver.response.status, 302);
    assert.match(linkedNaver.response.headers.get("location") || "", /oauthNotice=linked&provider=naver/);

    const session = await appFetch("/api/auth/session", { jar, headers: { "x-forwarded-for": ip } });
    assert.deepEqual(session.body.user.linkedProviders.map((p) => p.provider).sort(), ["kakao", "naver"]);

    // 4. 비밀번호 변경 (현재 비밀번호 검증 + 새 비밀번호 적용)
    const badPw = await appFetch("/api/auth/password", {
      method: "POST",
      jar,
      headers: { "x-csrf-token": csrf, "x-forwarded-for": ip },
      body: { currentPassword: "WrongPassword1", newPassword: "UpdatedPass!567" }
    });
    assert.equal(badPw.response.status, 401);

    const okPw = await appFetch("/api/auth/password", {
      method: "POST",
      jar,
      headers: { "x-csrf-token": csrf, "x-forwarded-for": ip },
      body: { currentPassword: password, newPassword: "UpdatedPass!567" }
    });
    assert.equal(okPw.response.status, 200);
    assert.equal(okPw.body.hasPassword, true);

    // 5. 비밀번호가 있으므로 카카오·네이버 모두 안전하게 연동 해제 가능
    const unlinkKakao = await appFetch("/api/auth/oauth/kakao", {
      method: "DELETE",
      jar,
      headers: { "x-csrf-token": csrf, "x-forwarded-for": ip }
    });
    assert.equal(unlinkKakao.response.status, 200);
    assert.deepEqual(unlinkKakao.body.linkedProviders.map((p) => p.provider), ["naver"]);
  });

  test("social-only user can set a password and then safely unlink their social provider", async () => {
    const ip = "198.51.100.64";
    activeMockProfile.naver = { resultcode: "00", response: { id: "naver-uid-pw", email: "naver-pw@example.com", nickname: "네이버 전환" } };
    const jar = new Map();

    const cb = await runOAuthFlow({ provider: "naver", jar, ip });
    assert.equal(cb.response.status, 302);
    assert.match(cb.response.headers.get("location") || "", /oauth=consent/);

    const completed = await appFetch("/api/auth/oauth/complete-signup", {
      method: "POST",
      jar,
      headers: { "x-forwarded-for": ip },
      body: { displayName: "네이버 전환", ageConfirmed: true, privacyConsent: true }
    });
    assert.equal(completed.response.status, 201);
    const csrf = completed.body.csrfToken;
    assert.equal(completed.body.user.hasPassword, false);

    // 비밀번호가 없을 때는 현재 비밀번호 없이 바로 새 비밀번호 설정 가능
    const setPw = await appFetch("/api/auth/password", {
      method: "POST",
      jar,
      headers: { "x-csrf-token": csrf, "x-forwarded-for": ip },
      body: { newPassword: "SocialToEmail!99" }
    });
    assert.equal(setPw.response.status, 200);
    assert.equal(setPw.body.hasPassword, true);

    // 이제 마지막 소셜 연동도 해제 가능
    const unlink = await appFetch("/api/auth/oauth/naver", {
      method: "DELETE",
      jar,
      headers: { "x-csrf-token": csrf, "x-forwarded-for": ip }
    });
    assert.equal(unlink.response.status, 200);
    assert.deepEqual(unlink.body.linkedProviders, []);

    // 설정한 비밀번호로 이메일 로그인 성공
    const emailLogin = await appFetch("/api/auth/login", {
      method: "POST",
      headers: { "x-forwarded-for": ip },
      body: { email: "naver-pw@example.com", password: "SocialToEmail!99" }
    });
    assert.equal(emailLogin.response.status, 200);
    assert.equal(emailLogin.body.authenticated, true);
  });

  test("OAuth callback rejects invalid or tampered state and blocks cross-site link CSRF and public client_id HMAC forgery", async () => {
    const res = await appFetch("/api/auth/oauth/google/callback?code=fake&state=tampered");
    assert.equal(res.response.status, 302);
    assert.match(res.response.headers.get("location") || "", /oauthError=invalid_state/);

    // 크로스사이트에서 mode=link 진입 시도 차단
    const crossSiteLink = await appFetch("/api/auth/oauth/google/start?mode=link", {
      headers: { "sec-fetch-site": "cross-site" }
    });
    assert.equal(crossSiteLink.response.status, 302);
    assert.match(crossSiteLink.response.headers.get("location") || "", /oauthError=invalid_state/);

    // 공개 KAKAO_CLIENT_ID만으로 유도된 키로 서명한 위조 토큰은 반드시 거부되어야 함
    const kakaoOnlyEnv = { KAKAO_CLIENT_ID: "public-kakao-client-id-123" };
    const forgedKey = createHash("sha256")
      .update(`naengteol-oauth-signing:${kakaoOnlyEnv.KAKAO_CLIENT_ID}`, "utf8")
      .digest("base64url");
    const body = Buffer.from(
      JSON.stringify({ provider: "kakao", providerUserId: "forged", exp: Math.floor(Date.now() / 1000) + 600 }),
      "utf8"
    ).toString("base64url");
    const forgedSig = createHmac("sha256", forgedKey).update(body, "utf8").digest("base64url");
    assert.equal(verifyOAuthPayload(`${body}.${forgedSig}`, { env: kakaoOnlyEnv }), null);
  });
});
