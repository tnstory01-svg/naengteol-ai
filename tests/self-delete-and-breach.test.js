import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { assertCsrf, getClientIp } from "../lib/http.js";
import { computeBreachDeadline, isAuthorityReportRequired } from "../lib/breach.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 3229;
const origin = `http://127.0.0.1:${port}`;
let server;
let databaseDirectory;

async function request(pathname, options = {}) {
  const response = await fetch(`${origin}${pathname}`, {
    ...options,
    headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...options.headers }
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { response, body };
}

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      if ((await request("/health")).response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("server.js did not become ready");
}

function sessionCookieFrom(response) {
  const token = /(?:^|,\s*)fi_session=([^;,]+)/.exec(response.headers.get("set-cookie") || "")?.[1];
  return token ? `fi_session=${token}` : "";
}

before(async () => {
  databaseDirectory = await mkdtemp(path.join(tmpdir(), "naengteol-delete-breach-"));
  server = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      LOCAL_DB_PATH: path.join(databaseDirectory, "app.db.json"),
      GROQ_API_KEY: "",
      SUPABASE_DB_ENABLED: "false",
      ADMIN_EMAIL: "admin@example.com",
      ADMIN_PASSWORD: "AdminStrong!234",
      ADMIN_DISPLAY_NAME: "보안 관리자"
    },
    stdio: ["ignore", "ignore", "inherit"]
  });
  await waitForServer();
});

after(async () => {
  if (server) server.kill();
  if (databaseDirectory) await rm(databaseDirectory, { recursive: true, force: true });
});

describe("self-service account deletion, 72h breach response, and security hardening", () => {
  test("self-service account deletion requires session, CSRF, confirmation, and password, and erases all user data", async () => {
    const email = "self-delete@example.com";
    const password = "DeleteMe!2345";
    const ip = "198.51.100.11";

    const reg = await request("/api/auth/register", {
      method: "POST",
      headers: { "x-forwarded-for": ip },
      body: JSON.stringify({
        email,
        displayName: "탈퇴 유저",
        password,
        ageConfirmed: true,
        privacyConsent: true
      })
    });
    assert.equal(reg.response.status, 201);
    const cookie = sessionCookieFrom(reg.response);
    const csrf = reg.body.csrfToken;
    const headers = { cookie, "x-csrf-token": csrf, "x-forwarded-for": ip };

    // 사용자 데이터 생성(재료·바로가기·추천·메뉴 선택)
    await request("/api/pantry", { method: "POST", headers, body: JSON.stringify({ name: "두부", quantity: "1모" }) });
    await request("/api/shortcuts", { method: "POST", headers, body: JSON.stringify({ shortcutId: "s1", shortcutSnapshot: { label: "두부" } }) });
    const rec = await request("/api/recommend", { method: "POST", headers, body: JSON.stringify({ ingredients: ["두부", "김치"] }) });
    await request("/api/menu-selections", {
      method: "POST",
      headers,
      body: JSON.stringify({ recommendationId: rec.body.recommendationId, recipeId: rec.body.recipes[0].id, idempotencyKey: "del-sel-1" })
    });

    // 미인증 / CSRF 누락 / 확인 미체크 / 오비밀번호 모두 차단
    assert.equal((await request("/api/auth/account/delete", { method: "POST", body: JSON.stringify({ password, confirmDelete: true }) })).response.status, 401);
    assert.equal((await request("/api/auth/account/delete", { method: "POST", headers: { cookie, "x-forwarded-for": ip }, body: JSON.stringify({ password, confirmDelete: true }) })).response.status, 403);
    assert.equal((await request("/api/auth/account/delete", { method: "POST", headers, body: JSON.stringify({ password, confirmDelete: false }) })).response.status, 400);
    assert.equal((await request("/api/auth/account/delete", { method: "POST", headers, body: JSON.stringify({ password: "WrongPassword99", confirmDelete: true }) })).response.status, 401);

    // 정상 탈퇴
    const deleted = await request("/api/auth/account/delete", {
      method: "POST",
      headers,
      body: JSON.stringify({ password, confirmDelete: true })
    });
    assert.equal(deleted.response.status, 200);
    assert.equal(deleted.body.deleted, true);
    assert.match(deleted.response.headers.get("set-cookie") || "", /fi_session=;/);

    // 세션 무효화 및 재로그인 불가 확인
    assert.deepEqual((await request("/api/auth/session", { headers: { cookie } })).body, { authenticated: false });
    assert.equal(
      (await request("/api/auth/login", { method: "POST", headers: { "x-forwarded-for": ip }, body: JSON.stringify({ email, password }) })).response.status,
      401
    );

    // DB 파일에서 해당 사용자 및 소유 데이터 전부 파기 확인
    const persisted = JSON.parse(await readFile(path.join(databaseDirectory, "app.db.json"), "utf8"));
    const userId = reg.body.user.id;
    assert.equal(persisted.users.some((u) => u.id === userId), false);
    assert.equal(persisted.sessions.some((s) => s.userId === userId), false);
    assert.equal(persisted.pantryItems.some((p) => p.userId === userId), false);
    assert.equal(persisted.userShortcuts.some((s) => s.userId === userId), false);
    assert.equal(persisted.menuSelections.some((m) => m.userId === userId), false);
    assert.equal(persisted.recommendationLogs.some((r) => r.userId === userId), false);
  });

  test("last active admin cannot self-delete, protecting admin access", async () => {
    const ip = "198.51.100.12";
    const admin = await request("/api/auth/login", {
      method: "POST",
      headers: { "x-forwarded-for": ip },
      body: JSON.stringify({ email: "admin@example.com", password: "AdminStrong!234" })
    });
    assert.equal(admin.response.status, 200);
    const cookie = sessionCookieFrom(admin.response);
    const blocked = await request("/api/auth/account/delete", {
      method: "POST",
      headers: { cookie, "x-csrf-token": admin.body.csrfToken, "x-forwarded-for": ip },
      body: JSON.stringify({ password: "AdminStrong!234", confirmDelete: true })
    });
    assert.equal(blocked.response.status, 400);
    assert.match(blocked.body.error, /마지막 활성 관리자/);
  });

  test("72-hour breach workflow creates deadline, publishes sanitized notice, records milestones, and revokes other sessions", async () => {
    const adminIp = "198.51.100.21";
    const userIp = "198.51.100.22";

    // 일반 사용자는 관리자 유출 API 접근 불가
    const normalReg = await request("/api/auth/register", {
      method: "POST",
      headers: { "x-forwarded-for": userIp },
      body: JSON.stringify({
        email: "normal-breach-check@example.com",
        displayName: "일반 유저",
        password: "NormalUser!234",
        ageConfirmed: true,
        privacyConsent: true
      })
    });
    const normalCookie = sessionCookieFrom(normalReg.response);
    assert.equal((await request("/api/admin/breaches", { headers: { cookie: normalCookie } })).response.status, 403);

    // 평상시 공개 공지는 빈 배열
    const initialPublic = await request("/api/notices/security");
    assert.equal(initialPublic.response.status, 200);
    assert.deepEqual(initialPublic.body.notices, []);

    // 관리자 로그인
    const adminLogin = await request("/api/auth/login", {
      method: "POST",
      headers: { "x-forwarded-for": adminIp },
      body: JSON.stringify({ email: "admin@example.com", password: "AdminStrong!234" })
    });
    const adminCookie = sessionCookieFrom(adminLogin.response);
    const adminHeaders = { cookie: adminCookie, "x-csrf-token": adminLogin.body.csrfToken, "x-forwarded-for": adminIp };

    // 유출 사고 등록 (외부 불법접근 + 사이트 공지 게시)
    const detectedAt = new Date().toISOString();
    const created = await request("/api/admin/breaches", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        title: "외부 비정상 접근 의심 점검",
        detectedAt,
        leakedItems: "이메일 주소, 표시 이름",
        occurredAt: "2026-12-26 15:00 KST",
        summary: "비정상 API 호출 시도를 감지해 즉시 차단했습니다.",
        involvesSensitiveOrExternalAttack: true,
        publishNotice: true
      })
    });
    assert.equal(created.response.status, 201);
    const incident = created.body.incident;
    assert.equal(incident.authorityReportRequired, true);
    assert.equal(
      new Date(incident.deadlineAt).getTime() - new Date(incident.detectedAt).getTime(),
      72 * 60 * 60 * 1000
    );
    assert.match(incident.userNoticeTemplate, /개인정보 보호법.*제34조/);
    assert.match(incident.authorityReportDraft, /privacy\.go\.kr/);

    // 공개 공지 API에 정제된 공지만 노출(내부 createdByUserId 미노출)
    const published = await request("/api/notices/security");
    assert.equal(published.response.status, 200);
    assert.equal(published.body.notices.length, 1);
    assert.equal(published.body.notices[0].title, "외부 비정상 접근 의심 점검");
    assert.equal(Object.hasOwn(published.body.notices[0], "createdByUserId"), false);

    // 다른 활성 세션 일괄 폐기 -> 일반 사용자 세션 만료, 현재 관리자 세션 유지
    const revoked = await request(`/api/admin/breaches/${incident.id}/revoke-sessions`, {
      method: "POST",
      headers: adminHeaders,
      body: "{}"
    });
    assert.equal(revoked.response.status, 200);
    assert.ok(revoked.body.revokedCount >= 1);
    assert.deepEqual((await request("/api/auth/session", { headers: { cookie: normalCookie } })).body, { authenticated: false });
    assert.equal((await request("/api/auth/session", { headers: { cookie: adminCookie } })).body.authenticated, true);

    // 당국 신고 완료 기록 및 조치 완료 시 공개 공지 해제
    const reported = await request(`/api/admin/breaches/${incident.id}`, {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ markAuthorityReported: true })
    });
    assert.equal(reported.response.status, 200);
    assert.ok(reported.body.incident.reportedToAuthorityAt);

    const resolved = await request(`/api/admin/breaches/${incident.id}`, {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ status: "resolved", publishNotice: false })
    });
    assert.equal(resolved.response.status, 200);
    assert.deepEqual((await request("/api/notices/security")).body.notices, []);
  });

  test("security hardening: constant-time CSRF, Vercel IP spoofing guard, breach helpers, and per-email login rate limit", async () => {
    // 1. Constant-time CSRF 검증
    assert.throws(
      () => assertCsrf({ headers: { "x-csrf-token": "short" } }, { csrfToken: "much-longer-expected-token" }),
      (error) => error.statusCode === 403
    );
    assert.doesNotThrow(() =>
      assertCsrf({ headers: { "x-csrf-token": "exact-valid-token" } }, { csrfToken: "exact-valid-token" })
    );

    // 2. Vercel 환경에서 x-vercel-forwarded-for 우선 신뢰(x-forwarded-for 스푸핑 방지)
    const prevVercel = process.env.VERCEL;
    try {
      process.env.VERCEL = "1";
      const ip = getClientIp({
        headers: {
          "x-forwarded-for": "1.2.3.4",
          "x-vercel-forwarded-for": "203.0.113.99"
        }
      });
      assert.equal(ip, "203.0.113.99");
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }

    // 3. 72시간 마감·당국 신고 의무 판정 단위 확인
    assert.equal(isAuthorityReportRequired({ affectedUserCount: 999, involvesSensitiveOrExternalAttack: false }), false);
    assert.equal(isAuthorityReportRequired({ affectedUserCount: 1000, involvesSensitiveOrExternalAttack: false }), true);
    assert.equal(isAuthorityReportRequired({ affectedUserCount: 1, involvesSensitiveOrExternalAttack: true }), true);
    const deadline = computeBreachDeadline("2026-12-26T00:00:00.000Z", Date.parse("2026-12-27T00:00:00.000Z"));
    assert.equal(deadline.remainingHours, 48);
    assert.equal(deadline.overdue, false);

    // 4. 분산 IP 로그인 무차별 대입(동일 이메일 기준 11번째 요청 429 차단)
    const targetEmail = "bruteforce-target@example.com";
    for (let index = 0; index < 10; index += 1) {
      const attempt = await request("/api/auth/login", {
        method: "POST",
        headers: { "x-forwarded-for": `198.51.100.${100 + index}` },
        body: JSON.stringify({ email: targetEmail, password: "WrongPassword!123" })
      });
      assert.equal(attempt.response.status, 401);
    }
    const throttled = await request("/api/auth/login", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.199" },
      body: JSON.stringify({ email: targetEmail, password: "WrongPassword!123" })
    });
    assert.equal(throttled.response.status, 429);
  });

  test("IDOR/BOLA and Admin RBAC: cross-user pantry/shortcut mutations are blocked (404) and non-admins get 403 on admin APIs", async () => {
    const regA = await request("/api/auth/register", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.210" },
      body: JSON.stringify({
        email: "idor-owner-a@example.com",
        displayName: "소유자A",
        password: "OwnerAPassword123",
        ageConfirmed: true,
        privacyConsent: true
      })
    });
    assert.equal(regA.response.status, 201);
    const cookieA = sessionCookieFrom(regA.response);
    const csrfA = regA.body.csrfToken;
    const userAId = regA.body.user.id;

    const regB = await request("/api/auth/register", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.211" },
      body: JSON.stringify({
        email: "idor-attacker-b@example.com",
        displayName: "타인B",
        password: "OtherBPassword123",
        ageConfirmed: true,
        privacyConsent: true
      })
    });
    assert.equal(regB.response.status, 201);
    const cookieB = sessionCookieFrom(regB.response);
    const csrfB = regB.body.csrfToken;

    // A가 재료와 바로가기를 생성
    const createdPantry = await request("/api/pantry", {
      method: "POST",
      headers: { cookie: cookieA, "x-csrf-token": csrfA, "x-forwarded-for": "198.51.100.210" },
      body: JSON.stringify({ name: "A의 연두부", quantity: "1모" })
    });
    assert.equal(createdPantry.response.status, 201);
    const pantryIdA = createdPantry.body.item.id;

    const createdShortcut = await request("/api/shortcuts", {
      method: "POST",
      headers: { cookie: cookieA, "x-csrf-token": csrfA, "x-forwarded-for": "198.51.100.210" },
      body: JSON.stringify({ shortcutId: "sc-owner-a-1", shortcutSnapshot: { label: "A 바로가기" } })
    });
    assert.equal(createdShortcut.response.status, 201);

    // B가 A의 리소스 ID로 조회/수정/삭제 시도 -> 모두 차단되어야 함
    const bList = await request("/api/pantry", {
      headers: { cookie: cookieB, "x-forwarded-for": "198.51.100.211" }
    });
    assert.equal(bList.response.status, 200);
    assert.equal(bList.body.items.length, 0);

    const bPatch = await request(`/api/pantry/${encodeURIComponent(pantryIdA)}`, {
      method: "PATCH",
      headers: { cookie: cookieB, "x-csrf-token": csrfB, "x-forwarded-for": "198.51.100.211" },
      body: JSON.stringify({ name: "변조된 이름" })
    });
    assert.equal(bPatch.response.status, 404);

    const bDeletePantry = await request(`/api/pantry/${encodeURIComponent(pantryIdA)}`, {
      method: "DELETE",
      headers: { cookie: cookieB, "x-csrf-token": csrfB, "x-forwarded-for": "198.51.100.211" }
    });
    assert.equal(bDeletePantry.response.status, 404);

    const bDeleteShortcut = await request("/api/shortcuts/sc-owner-a-1", {
      method: "DELETE",
      headers: { cookie: cookieB, "x-csrf-token": csrfB, "x-forwarded-for": "198.51.100.211" }
    });
    assert.equal(bDeleteShortcut.response.status, 404);

    // A의 데이터는 손상 없이 유지되어야 함
    const aListAfter = await request("/api/pantry", {
      headers: { cookie: cookieA, "x-forwarded-for": "198.51.100.210" }
    });
    assert.equal(aListAfter.body.items.length, 1);
    assert.equal(aListAfter.body.items[0].name, "A의 연두부");

    // 일반 사용자 B의 관리자 API 접근은 모두 403 차단
    const adminOverview = await request("/api/admin/overview", {
      headers: { cookie: cookieB, "x-forwarded-for": "198.51.100.211" }
    });
    assert.equal(adminOverview.response.status, 403);

    const adminPatchUser = await request(`/api/admin/users/${encodeURIComponent(userAId)}`, {
      method: "PATCH",
      headers: { cookie: cookieB, "x-csrf-token": csrfB, "x-forwarded-for": "198.51.100.211" },
      body: JSON.stringify({ role: "admin" })
    });
    assert.equal(adminPatchUser.response.status, 403);

    const adminCreateBreach = await request("/api/admin/breaches", {
      method: "POST",
      headers: { cookie: cookieB, "x-csrf-token": csrfB, "x-forwarded-for": "198.51.100.211" },
      body: JSON.stringify({ title: "무단 등록", leakedItems: "테스트", summary: "차단 대상" })
    });
    assert.equal(adminCreateBreach.response.status, 403);
  });
});
