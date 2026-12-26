// 냉털(자취생의 모든것) HTTP 서버 진입점
// - 정적 파일 서빙, 인증·게스트 세션, 팬트리/바로가기 CRUD, 메뉴 추천, 문의 챗봇, 관리자 API를 연결한다.

import http from "node:http";
import path from "node:path";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  createCsrfToken,
  createSessionToken,
  hashClientAddress,
  hashPassword,
  hashSessionToken,
  normalizeEmail,
  validateEmail,
  validatePassword,
  verifyPassword
} from "./lib/auth.js";
import { createAdminHandlers, isAdminUser, normalizeUserRole, normalizeUserStatus } from "./lib/admin.js";
import { toPublicBreachNotice } from "./lib/breach.js";
import { createChatbotHarness } from "./lib/chatbot/harness.js";
import { buildKnowledgePack } from "./lib/chatbot/knowledge.js";
import { createSupportReply } from "./lib/chatbot/support.js";
import { createDatabase } from "./lib/db-factory.js";
import {
  HttpError,
  applyCors,
  assertCsrf,
  assertSafeRequestOrigin,
  clearGuestCookie,
  clearSessionCookie,
  createRateLimiter,
  getClientIp,
  handleCorsPreflight,
  handleError,
  parseCookies,
  readJson,
  sendJson,
  serializeGuestCookie,
  serializeSessionCookie,
  serveStatic
} from "./lib/http.js";
import {
  buildIngredientCheck,
  createAiRecommendation,
  createFallbackRecommendation,
  isCompleteRecommendation,
  normalizeIngredients,
  normalizePreferences,
  normalizeRecommendation
} from "./lib/recommend.js";
import { createPublicRecipeStore } from "./lib/public-data/recipe-store.js";
import { createIngredientPriceStore } from "./lib/public-data/price-store.js";
import { createIngredientNutritionStore } from "./lib/public-data/nutrition-store.js";
import { asObject, clampInt, normalizeShortText } from "./lib/shared.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, "public");

// --- 환경 설정 및 DB·챗봇·관리자 핸들러 초기화 ---

const {
  db,
  storageDisabled: STORAGE_DISABLED,
  isDeployed: IS_DEPLOYED,
  supabaseConfigured: SUPABASE_CONFIGURED,
  legacyFlagIgnored: LEGACY_FLAG_IGNORED
} = createDatabase({ rootDir: __dirname });

if (LEGACY_FLAG_IGNORED) {
  console.warn(
    JSON.stringify({
      event: "legacy_supabase_flag_ignored",
      message: "Deployed runtime defaults to DATABASE_MODE=none; set DATABASE_MODE=supabase explicitly to enable Supabase."
    })
  );
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const SESSION_COOKIE_NAME = "fi_session";
const SESSION_TTL_DAYS = clampInt(process.env.SESSION_TTL_DAYS, 1, 30, 7);
const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
const GUEST_COOKIE_NAME = "fi_guest";
const GUEST_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ADMIN_OVERVIEW_CACHE_TTL_MS = clampInt(process.env.ADMIN_OVERVIEW_CACHE_TTL_SECONDS, 10, 30, 10) * 1000;
const SESSION_CLEANUP_INTERVAL_MS = 10 * 60 * 1000;

const requestContextCache = new WeakMap();
let lastSessionCleanupAt = 0;
// 없는 이메일로 로그인할 때 비교에 쓰는 가짜 비밀번호 해시(처음 필요할 때 한 번만 만든다).
let dummyPasswordHashPromise = null;
let sessionCleanupInFlight = null;

const LEGACY_REDIRECTS = new Map([
  ["/index.html", "/"],
  ["/shopping.html", "/tools.html#shopping"],
  ["/notes.html", "/tools.html#notes"],
  ["/places.html", "/tools.html"],
  ["/tips.html", "/tools.html#tips"],
  ["/chatbot.html", "/tools.html#chatbot"],
  ["/login.html", "/me.html#login"],
  ["/register.html", "/me.html#register"]
]);

// DB 없이도 처리하는 API (공공 레시피·식재료 시세·영양·소비기한 조회 및 공개 보안 공지 포함)
const STATELESS_API_ROUTES = new Set([
  "POST /api/recommend",
  "POST /api/support/chat",
  "GET /api/public-data/recipes",
  "GET /api/public-data/prices",
  "GET /api/public-data/nutrition",
  "GET /api/notices/security"
]);

// 문의 챗봇: Gemini 하네스 + 앱 지식 묶음(서버 시작 시 한 번 생성)
const chatbot = createChatbotHarness({ knowledge: buildKnowledgePack({ publicDir: PUBLIC_DIR }) });
// 식약처 공공 레시피 메모리 TTL 캐시 스토어(1시간 TTL로 Supabase 무료 Egress 한도 보호)
const recipeStore = createPublicRecipeStore({
  db,
  storageDisabled: STORAGE_DISABLED
});
// 식재료 소매 시세 메모리 TTL 캐시 스토어(1시간 TTL로 Supabase 무료 Egress 한도 보호)
const priceStore = createIngredientPriceStore({
  db,
  storageDisabled: STORAGE_DISABLED
});
// 식약처 영양·소비기한 메모리 TTL 캐시 스토어(1시간 TTL로 Supabase 무료 Egress 한도 보호)
const nutritionStore = createIngredientNutritionStore({
  db,
  storageDisabled: STORAGE_DISABLED
});
const rateLimiter = createRateLimiter();
const adminHandlers = createAdminHandlers({
  db,
  requireAdmin,
  cacheTtlMs: ADMIN_OVERVIEW_CACHE_TTL_MS
});

let appReady;

// --- 요청 라우터 ---

export async function handleRequest(request, response) {
  const requestId = randomUUID();
  let requestPath = "/";
  let dbUnavailable = false;
  try {
    const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
    requestPath = url.pathname;

    if (url.pathname === "/health") {
      applyCors(request, response);
    }

    if (url.pathname.startsWith("/api/")) {
      applyCors(request, response);
      if (request.method === "OPTIONS") {
        handleCorsPreflight(request, response);
        return;
      }

      assertSafeRequestOrigin(request);
      const route = `${request.method} ${url.pathname}`;
      const isStatelessRoute = STATELESS_API_ROUTES.has(route);
      try {
        await ensureAppReady();
      } catch (error) {
        if (isStatelessRoute && isDatabaseOutageError(error)) {
          dbUnavailable = true;
        } else {
          throw error;
        }
      }

      // IP 차단 목록은 DB에 있으므로 DB를 쓰지 않는 모드에서는 확인하지 않는다(요청 제한은 계속 적용).
      // DB가 설정됐으나 일시 연결 불가인 경우에도 무상태 추천·챗봇·공공데이터 조회는 계속 응답한다.
      const isCronCleanup =
        request.method === "POST" &&
        url.pathname === "/api/internal/cleanup-sessions" &&
        hasValidCronSecret(request);
      let ipBlock = null;
      if (!STORAGE_DISABLED && !isCronCleanup && !dbUnavailable) {
        try {
          ipBlock = await resolveIpBlock(request);
        } catch (error) {
          if (isStatelessRoute && isDatabaseOutageError(error)) {
            dbUnavailable = true;
          } else {
            throw error;
          }
        }
      }
      if (ipBlock) {
        const auth = await resolveSession(request);
        if (!auth || !isAdminUser(auth.user)) {
          sendJson(response, 403, {
            error: "This IP address is blocked.",
            blockId: ipBlock.id
          });
          return;
        }
      }
    }

    if (url.pathname.startsWith("/api/auth/") && request.method !== "GET") {
      if (!rateLimiter.enforce(request, response, "auth", 10, 60_000)) {
        return;
      }
    }

    if (url.pathname.startsWith("/api/")) {
      if (!rateLimiter.enforce(request, response, "api", 120, 60_000)) {
        return;
      }
    }

    // 챗봇은 외부 AI 비용이 드니 일반 API보다 엄격하게 제한한다(IP당 분당 20회).
    if (url.pathname === "/api/support/chat" && request.method === "POST") {
      if (!rateLimiter.enforce(request, response, "chat", 20, 60_000)) {
        return;
      }
    }

    if (request.method === "GET" && url.pathname === "/health") {
      await ensureAppReady();
      const healthResult = db.provider === "supabase" ? await db.checkHealth() : null;
      const groqConfigured = Boolean(process.env.GROQ_API_KEY && process.env.GROQ_MODEL);
      sendJson(response, 200, {
        ok: true,
        aiConfigured: groqConfigured,
        aiProvider: groqConfigured ? "groq" : "fallback",
        groqConfigured,
        openaiConfigured: false,
        supabaseConfigured: SUPABASE_CONFIGURED,
        supabaseDatabaseConfigured: db.provider === "supabase",
        localDbConfigured: db.provider === "local",
        databaseProvider: db.provider || "local",
        ...(db.provider === "supabase" ? { schemaVersion: healthResult?.schemaVersion || null } : {}),
        // 화면이 이 값을 보고 로그인·저장 UI를 숨긴다.
        storageMode: STORAGE_DISABLED ? "none" : "server",
        authConfigured: !STORAGE_DISABLED,
        chatbotProvider: chatbot.provider,
        chatbotModel: chatbot.configured ? chatbot.model : null
      });
      return;
    }

    // DB를 쓰지 않는 모드:
    //   - 세션 확인·게스트 시작은 "저장 안 함"으로 정상 응답한다(캐시된 예전 화면이 오류를 띄우지 않게).
    //   - 추천·챗봇(STATELESS_API_ROUTES)만 계속 처리한다.
    //   - 나머지 API는 세션 검사(401)보다 먼저 503 DATABASE_DISABLED로 끝내서, "로그인하세요"처럼
    //     해도 안 되는 안내가 나가지 않게 한다.
    if (STORAGE_DISABLED && url.pathname.startsWith("/api/")) {
      const route = `${request.method} ${url.pathname}`;
      if (route === "GET /api/auth/session") {
        sendJson(response, 200, { authenticated: false, user: null, csrfToken: null, storageMode: "none" });
        return;
      }
      if (route === "POST /api/guest/session") {
        sendJson(response, 200, { guest: false, csrfToken: null, storageMode: "none" });
        return;
      }
      if (!STATELESS_API_ROUTES.has(route)) {
        const error = new Error("Database is disabled in this deployment.");
        error.code = "DATABASE_DISABLED";
        throw error;
      }
    }

    // 게스트·인증·병합 라우트
    if (request.method === "POST" && url.pathname === "/api/guest/session") {
      await handleGuestSession(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/auth/register") {
      await handleRegister(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/auth/login") {
      await handleLogin(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/auth/logout") {
      await handleLogout(request, response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/auth/session") {
      await handleSession(request, response);
      return;
    }
    if (
      (request.method === "POST" && url.pathname === "/api/auth/account/delete") ||
      (request.method === "DELETE" && url.pathname === "/api/auth/account")
    ) {
      await handleDeleteAccount(request, response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/notices/security") {
      await handlePublicSecurityNotices(request, response, { dbUnavailable });
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/guest/merge") {
      await handleGuestMerge(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/internal/cleanup-sessions") {
      await handleInternalCleanupSessions(request, response);
      return;
    }

    // 추천·메뉴 선택·문의 챗봇·공공 레시피·식재료 시세·영양·소비기한 조회 라우트
    if (request.method === "GET" && url.pathname === "/api/public-data/recipes") {
      await handlePublicRecipes(request, response, url);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/public-data/prices") {
      await handlePublicPrices(request, response, url);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/public-data/nutrition") {
      await handlePublicNutrition(request, response, url);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/menu-selections") {
      await handleMenuSelection(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/support/chat") {
      await handleSupportChat(request, response, { dbUnavailable });
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/recommendations") {
      await handleRecommendationHistory(request, response, url);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/recommend") {
      await handleRecommend(request, response, { dbUnavailable });
      return;
    }

    // 관리자 라우트
    if (request.method === "GET" && url.pathname === "/api/admin/overview") {
      await adminHandlers.handleAdminOverview(request, response, url);
      return;
    }
    const adminUserMatch = url.pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
    if (adminUserMatch && request.method === "PATCH") {
      await adminHandlers.handleAdminUserUpdate(request, response, decodeRouteParam(adminUserMatch[1]));
      return;
    }
    const adminUserIpMatch = url.pathname.match(/^\/api\/admin\/users\/([^/]+)\/block-ip$/);
    if (adminUserIpMatch && request.method === "POST") {
      await adminHandlers.handleAdminUserIpBlock(request, response, decodeRouteParam(adminUserIpMatch[1]));
      return;
    }
    const adminIpBlockMatch = url.pathname.match(/^\/api\/admin\/ip-blocks\/([^/]+)$/);
    if (adminIpBlockMatch && request.method === "DELETE") {
      await adminHandlers.handleAdminIpUnblock(request, response, decodeRouteParam(adminIpBlockMatch[1]));
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/admin/breaches") {
      await adminHandlers.handleAdminBreachList(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/admin/breaches") {
      await adminHandlers.handleAdminBreachCreate(request, response);
      return;
    }
    const adminBreachRevokeMatch = url.pathname.match(/^\/api\/admin\/breaches\/([^/]+)\/revoke-sessions$/);
    if (adminBreachRevokeMatch && request.method === "POST") {
      await adminHandlers.handleAdminBreachRevokeSessions(request, response, decodeRouteParam(adminBreachRevokeMatch[1]));
      return;
    }
    const adminBreachMatch = url.pathname.match(/^\/api\/admin\/breaches\/([^/]+)$/);
    if (adminBreachMatch && request.method === "PATCH") {
      await adminHandlers.handleAdminBreachUpdate(request, response, decodeRouteParam(adminBreachMatch[1]));
      return;
    }

    // 팬트리·바로가기 CRUD 라우트
    if (request.method === "GET" && url.pathname === "/api/pantry") {
      await handlePantryList(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/pantry") {
      await handlePantryCreate(request, response);
      return;
    }
    const pantryItemMatch = url.pathname.match(/^\/api\/pantry\/([^/]+)$/);
    if (pantryItemMatch && request.method === "PATCH") {
      await handlePantryUpdate(request, response, decodeRouteParam(pantryItemMatch[1]));
      return;
    }
    if (pantryItemMatch && request.method === "DELETE") {
      await handlePantryDelete(request, response, decodeRouteParam(pantryItemMatch[1]));
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/shortcuts") {
      await handleShortcutList(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/shortcuts") {
      await handleShortcutCreate(request, response);
      return;
    }
    const shortcutMatch = url.pathname.match(/^\/api\/shortcuts\/([^/]+)$/);
    if (shortcutMatch && request.method === "DELETE") {
      await handleShortcutDelete(request, response, decodeRouteParam(shortcutMatch[1]));
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      sendJson(response, 404, { error: "Not found" });
      return;
    }

    if (["GET", "HEAD"].includes(request.method || "")) {
      serveStatic(url, response, {
        publicDir: PUBLIC_DIR,
        legacyRedirects: LEGACY_REDIRECTS,
        method: request.method
      });
      return;
    }

    sendJson(response, 405, { error: "Method not allowed" });
  } catch (error) {
    handleError(response, error, { requestId, path: requestPath }, { isDeployed: IS_DEPLOYED });
  }
}

const server = http.createServer(handleRequest);

if (isMainModule()) {
  server.listen(PORT, HOST, () => {
    const displayHost = HOST === "0.0.0.0" ? "localhost" : HOST;
    console.log(`자취생의 모든것 running at http://${displayHost}:${PORT}`);
  });
}

// --- 서버 초기화 및 공통 가드 ---

async function initializeApp() {
  // DB를 쓰지 않는 모드는 준비할 것이 없다(관리자 계정도 만들지 않는다).
  if (STORAGE_DISABLED) {
    return;
  }
  if (IS_DEPLOYED && db.provider !== "supabase") {
    throw new HttpError(503, "서버 데이터베이스 설정이 필요합니다. 잠시 후 다시 이용해 주세요.", {
      code: "DATABASE_CONFIGURATION_REQUIRED",
      retryable: false
    });
  }
  await db.init();
  await ensureAdminAccount();
}

async function ensureAppReady() {
  if (!appReady) {
    appReady = initializeApp().catch((error) => {
      appReady = null;
      if (
        error instanceof HttpError ||
        error.code === "DATABASE_UNAVAILABLE" ||
        error.code === "DATABASE_SCHEMA_OUTDATED"
      ) {
        throw error;
      }
      throw new HttpError(503, "서버 데이터베이스를 준비하지 못했습니다. 잠시 후 다시 시도해 주세요.", {
        code: "DATABASE_INITIALIZATION_FAILED",
        retryable: true
      });
    });
  }
  await appReady;
}

function isMainModule() {
  return Boolean(process.argv[1] && path.resolve(process.argv[1]) === __filename);
}

function decodeRouteParam(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, "잘못된 요청 경로입니다.");
  }
}

// --- 게스트 및 계정 인증 핸들러 ---

function hasValidCronSecret(request) {
  const secret = String(process.env.CRON_SECRET || "").trim();
  if (!secret) {
    return false;
  }
  const match = /^Bearer\s+(.+)$/i.exec(String(request.headers.authorization || ""));
  if (!match) {
    return false;
  }
  const expected = Buffer.from(secret, "utf8");
  const provided = Buffer.from(match[1].trim(), "utf8");
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

function scheduleExpiredSessionCleanup() {
  if (STORAGE_DISABLED) {
    return;
  }
  const now = Date.now();
  if (sessionCleanupInFlight || now - lastSessionCleanupAt < SESSION_CLEANUP_INTERVAL_MS) {
    return;
  }
  lastSessionCleanupAt = now;
  sessionCleanupInFlight = Promise.resolve()
    .then(() => db.cleanupExpiredSessions(500, new Date(now).toISOString()))
    .catch(() => {})
    .finally(() => {
      sessionCleanupInFlight = null;
    });
}

async function handleInternalCleanupSessions(request, response) {
  if (!hasValidCronSecret(request)) {
    await requireAdmin(request, { requireCsrf: true });
  }
  const result = await db.cleanupExpiredSessions();
  // Supabase 무료 500MB 용량 보호: 보존 기간(EXPOSURE_RETENTION_DAYS, 7~365일, 기본 30일)이 지난 미선택 추천 노출 로그를 함께 정리한다.
  const retentionDays = clampInt(process.env.EXPOSURE_RETENTION_DAYS, 7, 365, 30);
  const cleanedUnselectedExposures =
    typeof db.cleanupOldUnselectedExposures === "function"
      ? await db.cleanupOldUnselectedExposures(retentionDays)
      : 0;
  sendJson(response, 200, { ok: true, ...result, cleanedUnselectedExposures });
}

async function handleGuestSession(request, response) {
  const existing = await resolveGuestSession(request);
  if (existing) {
    sendJson(response, 200, { csrfToken: existing.csrfToken, expiresAt: existing.expiresAt });
    scheduleExpiredSessionCleanup();
    return;
  }
  const token = createSessionToken();
  const now = new Date();
  const record = {
    id: randomUUID(),
    tokenHash: hashSessionToken(token),
    csrfToken: createCsrfToken(),
    createdAt: now.toISOString(),
    lastSeenAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + GUEST_TTL_MS).toISOString(),
    revokedAt: null
  };
  const guest = await db.createGuestSession(record);
  requestContextCache.delete(request);
  sendJson(
    response,
    200,
    { csrfToken: guest.csrfToken, expiresAt: guest.expiresAt },
    { "Set-Cookie": serializeGuestCookie(token, request, { cookieName: GUEST_COOKIE_NAME, ttlMs: GUEST_TTL_MS }) }
  );
  scheduleExpiredSessionCleanup();
}

function extractRequestTokens(request) {
  const cookies = parseCookies(request.headers.cookie || "");
  const rawSessionToken = cookies[SESSION_COOKIE_NAME];
  const rawGuestToken = cookies[GUEST_COOKIE_NAME];
  return {
    sessionTokenHash: rawSessionToken && rawSessionToken.length >= 30 ? hashSessionToken(rawSessionToken) : null,
    guestTokenHash: rawGuestToken && rawGuestToken.length >= 30 ? hashSessionToken(rawGuestToken) : null,
    ipHash: hashClientAddress(getClientIp(request))
  };
}

/**
 * 한 HTTP 요청 내에서 IP 차단·사용자 세션·게스트 세션을 1회만 조회하도록 WeakMap에 메모이제이션한다.
 */
async function getRequestContext(request) {
  if (STORAGE_DISABLED) {
    return { ipBlock: null, auth: null, guest: null };
  }
  let pending = requestContextCache.get(request);
  if (!pending) {
    const { sessionTokenHash, guestTokenHash, ipHash } = extractRequestTokens(request);
    pending = db.resolveRequestContext({
      sessionTokenHash,
      guestTokenHash,
      ipHash,
      nowIso: new Date().toISOString()
    });
    requestContextCache.set(request, pending);
  }
  return pending;
}

async function resolveGuestSession(request) {
  const context = await getRequestContext(request);
  return context.guest || null;
}

function assertGuestCsrf(request, guest) {
  assertCsrf(request, guest, "게스트 보안 토큰이 만료되었거나 올바르지 않습니다.");
}

async function requireRequestOwner(request, { requireCsrf = true } = {}) {
  const auth = await resolveSession(request);
  if (auth) {
    if (requireCsrf) {
      assertCsrf(request, auth.session);
    }
    return { auth, guest: null, userId: auth.user.id, guestSessionId: null };
  }
  const guest = await resolveGuestSession(request);
  if (!guest) {
    throw new HttpError(401, "게스트 세션을 먼저 시작해 주세요.");
  }
  if (requireCsrf) {
    assertGuestCsrf(request, guest);
  }
  return { auth: null, guest, userId: null, guestSessionId: guest.id };
}

async function handleGuestMerge(request, response) {
  const auth = await requireSession(request, { requireCsrf: true });
  const guest = await resolveGuestSession(request);
  if (!guest) {
    throw new HttpError(404, "병합할 게스트 데이터가 없습니다.");
  }
  const payload = asObject(await readJson(request, 8_000));
  const idempotencyKey = normalizeShortText(payload.idempotencyKey, 160);
  if (!idempotencyKey) {
    throw new HttpError(400, "병합 요청 키가 필요합니다.");
  }
  const merge = await db.mergeGuestIntoAccount({
    guestSessionId: guest.id,
    userId: auth.user.id,
    idempotencyKey
  });
  const complete = Boolean(merge?.completed ?? ["completed", "succeeded"].includes(merge?.status));
  if (complete) {
    requestContextCache.delete(request);
  }
  sendJson(
    response,
    200,
    { merge },
    complete ? { "Set-Cookie": clearGuestCookie(request, { cookieName: GUEST_COOKIE_NAME }) } : {}
  );
}

function duplicateSelectionError(selection) {
  return new HttpError(409, "이미 선택한 추천입니다.", { selection });
}

async function handleMenuSelection(request, response) {
  const owner = await requireRequestOwner(request);
  const payload = asObject(await readJson(request, 12_000));
  const recommendationId = normalizeShortText(payload.recommendationId, 100);
  const recipeId = normalizeShortText(payload.recipeId, 160);
  const idempotencyKey = normalizeShortText(payload.idempotencyKey, 160);
  if (!recommendationId || !recipeId || !idempotencyKey) {
    throw new HttpError(400, "추천, 레시피, 요청 키가 모두 필요합니다.");
  }

  const replay = await db.findMenuSelection({ userId: owner.userId, guestSessionId: owner.guestSessionId, idempotencyKey });
  if (replay) {
    sendJson(response, 200, {
      selectionId: replay.id,
      selection: { ...replay, outcome: "replayed" },
      recipeSnapshot: replay.recipeSnapshot || replay.snapshot
    });
    return;
  }

  const prior = await db.findMenuSelection({ userId: owner.userId, guestSessionId: owner.guestSessionId, recommendationId });
  if (prior) {
    throw duplicateSelectionError(prior);
  }

  const exposure = await db.getRecommendationExposure({ recommendationId, userId: owner.userId, guestSessionId: owner.guestSessionId });
  const snapshot = exposure?.snapshot || exposure?.recommendation;
  const recipe = (snapshot?.recipes || []).find((item) => item.id === recipeId || item.recipeId === recipeId);
  if (!recipe) {
    throw new HttpError(404, "선택할 수 있는 추천 메뉴를 찾지 못했습니다.");
  }

  try {
    const selection = await db.recordMenuSelection({
      userId: owner.userId,
      guestSessionId: owner.guestSessionId,
      recommendationId,
      recipeId,
      idempotencyKey,
      recipeSnapshot: recipe,
      snapshot: recipe,
      realizedSavings: recipe.estimatedSavings
    });
    if (selection.outcome === "conflict") {
      throw duplicateSelectionError(selection);
    }
    sendJson(response, selection.outcome === "replayed" ? 200 : 201, {
      selectionId: selection.id,
      selection,
      recipeSnapshot: selection.recipeSnapshot || selection.snapshot || recipe
    });
  } catch (error) {
    if (error.code === "DUPLICATE_SELECTION") {
      throw duplicateSelectionError(error.selection);
    }
    throw error;
  }
}

async function handleRegister(request, response) {
  const payload = asObject(await readJson(request, 16_000));
  const guest = await resolveGuestSession(request);
  if (guest) {
    assertGuestCsrf(request, guest);
  }
  const guestMergeIdempotencyKey = guest ? normalizeShortText(payload.guestMergeIdempotencyKey, 160) : null;
  if (guest && !guestMergeIdempotencyKey) {
    throw new HttpError(400, "게스트 병합 요청 키가 필요합니다.");
  }

  if (payload.ageConfirmed !== true || payload.privacyConsent !== true) {
    throw new HttpError(400, "만 14세 이상 확인과 개인정보 수집·이용 필수 동의가 필요합니다.");
  }

  const email = normalizeEmail(payload.email);
  const displayName = normalizeDisplayName(payload.displayName, email);
  const password = String(payload.password || "");

  if (!validateEmail(email)) {
    throw new HttpError(400, "올바른 이메일 주소를 입력해 주세요.");
  }

  const passwordFailures = validatePassword(password);
  if (passwordFailures.length) {
    throw new HttpError(400, "비밀번호 보안 기준을 확인해 주세요.", passwordFailures);
  }

  const passwordHash = await hashPassword(password);
  const now = new Date().toISOString();
  const record = {
    id: randomUUID(),
    email,
    displayName,
    passwordHash,
    role: "user",
    status: "active",
    permissions: {},
    createdAt: now,
    updatedAt: now
  };
  if (await db.findUserByEmail(email)) {
    throw new HttpError(409, "이미 가입된 이메일입니다.");
  }
  let user;
  try {
    user = publicUser(await db.insertUser(record));
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new HttpError(409, "이미 가입된 이메일입니다.");
    }
    throw error;
  }

  const session = await createUserSession(user, request);
  let merge = null;
  if (guest) {
    merge = await db.mergeGuestIntoAccount({
      guestSessionId: guest.id,
      userId: user.id,
      idempotencyKey: guestMergeIdempotencyKey
    });
  }
  const mergeComplete = !guest || Boolean(merge?.completed ?? ["completed", "succeeded"].includes(merge?.status));
  const cookies = [
    session.cookie,
    ...(guest && mergeComplete ? [clearGuestCookie(request, { cookieName: GUEST_COOKIE_NAME })] : [])
  ];
  sendJson(response, 201, { authenticated: true, user, csrfToken: session.csrfToken, merge }, { "Set-Cookie": cookies });
}

async function handleLogin(request, response) {
  const payload = asObject(await readJson(request, 16_000));
  const email = normalizeEmail(payload.email);
  const password = String(payload.password || "");

  if (!validateEmail(email) || !password) {
    throw new HttpError(401, "이메일 또는 비밀번호가 올바르지 않습니다.");
  }

  if (!rateLimiter.enforceKey(`auth-email:${hashClientAddress(email)}`, response, 10, 60_000)) {
    return;
  }

  const userRecord = await db.findUserByEmail(email);
  // 계정이 없어도 같은 scrypt 검증을 거쳐 응답 시간이 같게 한다(시간 차로 가입 여부를 알아내지 못하게).
  dummyPasswordHashPromise ||= hashPassword(createSessionToken());
  const storedHash = userRecord?.passwordHash || (await dummyPasswordHashPromise);
  const validPassword = (await verifyPassword(password, storedHash)) && Boolean(userRecord);

  if (!validPassword) {
    throw new HttpError(401, "이메일 또는 비밀번호가 올바르지 않습니다.");
  }

  if (normalizeUserStatus(userRecord.status) !== "active") {
    throw new HttpError(403, "비활성화된 계정입니다. 관리자에게 문의해 주세요.");
  }

  const session = await createUserSession(userRecord, request);
  sendJson(
    response,
    200,
    {
      authenticated: true,
      user: publicUser(userRecord),
      csrfToken: session.csrfToken
    },
    { "Set-Cookie": session.cookie }
  );
}

async function handleLogout(request, response) {
  const auth = await resolveSession(request);

  if (auth) {
    assertCsrf(request, auth.session);
    await db.deleteSessionByTokenHash(auth.session.tokenHash);
    requestContextCache.delete(request);
  }

  sendJson(response, 200, { ok: true }, { "Set-Cookie": clearSessionCookie(request, { cookieName: SESSION_COOKIE_NAME }) });
}

async function handleSession(request, response) {
  const auth = await resolveSession(request);

  if (!auth) {
    sendJson(response, 200, {
      authenticated: false
    });
    return;
  }

  sendJson(response, 200, {
    authenticated: true,
    user: publicUser(auth.user),
    csrfToken: auth.session.csrfToken
  });
}

async function handleDeleteAccount(request, response) {
  const auth = await requireSession(request, { requireCsrf: true });
  if (!rateLimiter.enforceKey(`auth-email:${hashClientAddress(auth.user.email)}`, response, 10, 60_000)) {
    return;
  }
  const payload = asObject(await readJson(request, 8_000));
  if (payload.confirmDelete !== true) {
    throw new HttpError(400, "회원 탈퇴 확인 체크가 필요합니다.");
  }
  const password = String(payload.password || "");
  const userRecord = await db.findUserById(auth.user.id);
  if (!userRecord || !password || !(await verifyPassword(password, userRecord.passwordHash))) {
    throw new HttpError(401, "비밀번호가 올바르지 않습니다.");
  }

  const result = await db.deleteUserAccount(auth.user.id);
  if (result?.outcome === "last_active_admin") {
    throw new HttpError(400, "마지막 활성 관리자 계정은 스스로 탈퇴할 수 없습니다. 다른 관리자를 지정한 뒤 진행해 주세요.");
  }
  if (result?.outcome !== "deleted") {
    throw new HttpError(404, "계정을 찾을 수 없습니다.");
  }

  requestContextCache.delete(request);
  adminHandlers.clearAdminOverviewCache();
  sendJson(
    response,
    200,
    { ok: true, deleted: true },
    { "Set-Cookie": clearSessionCookie(request, { cookieName: SESSION_COOKIE_NAME }) }
  );
}

async function handlePublicSecurityNotices(_request, response, { dbUnavailable = false } = {}) {
  if (STORAGE_DISABLED || dbUnavailable || typeof db.listPublishedBreachIncidents !== "function") {
    sendJson(response, 200, { notices: [] });
    return;
  }
  try {
    const incidents = await db.listPublishedBreachIncidents();
    sendJson(response, 200, { notices: incidents.map(toPublicBreachNotice) });
  } catch (error) {
    if (isDatabaseOutageError(error)) {
      sendJson(response, 200, { notices: [] });
      return;
    }
    throw error;
  }
}

// --- 문의 챗봇 핸들러 ---

async function handleSupportChat(request, response, { dbUnavailable = false } = {}) {
  // 대화 기록(history)을 함께 받으므로 본문 한도를 12KB → 32KB로 늘렸다.
  // 기록 내용은 harness.js의 trimHistory가 개수·글자 수를 다시 제한한다.
  const payload = asObject(await readJson(request, 32_000));
  const message = normalizeShortText(payload.message, 500);

  if (!message) {
    throw new HttpError(400, "문의 내용을 입력해주세요.");
  }

  const result = await createSupportReply(
    message,
    Array.isArray(payload.history) ? payload.history : [],
    { chatbot, storageDisabled: STORAGE_DISABLED || dbUnavailable }
  );
  sendJson(response, 200, result);
}

// --- 팬트리·바로가기·추천 핸들러 ---

async function handlePantryList(request, response) {
  const owner = await requireRequestOwner(request, { requireCsrf: false });
  const items = await db.listPantryItems(owner);
  sendJson(response, 200, { items });
}

async function handlePantryCreate(request, response) {
  const owner = await requireRequestOwner(request);
  const payload = asObject(await readJson(request, 16_000));
  const itemInput = normalizePantryInput(payload, { partial: false });
  const existing = await db.listPantryItems(owner);
  if (!owner.userId && existing.length >= 100) {
    throw new HttpError(429, "게스트 재료는 최대 100개까지 저장할 수 있습니다.");
  }
  const now = new Date().toISOString();
  const id = randomUUID();
  const record = {
    id,
    stableId: normalizeShortText(payload.stableId, 100) || id,
    ownerId: owner.userId || owner.guestSessionId,
    userId: owner.userId,
    guestSessionId: owner.guestSessionId,
    ...itemInput,
    createdAt: now,
    updatedAt: now
  };
  const item = await db.insertPantryItem(record);
  // 소비기한을 직접 입력하지 않은 경우 DB의 null 저장 계약은 유지하면서 권장 소비기한·보관 팁 힌트만 함께 반환한다.
  const shelfLifeHint = !record.expiresAt ? await nutritionStore.findHint(record.name, now) : null;
  sendJson(response, 201, { item, ...(shelfLifeHint ? { shelfLifeHint } : {}) });
}

async function handlePantryUpdate(request, response, itemId) {
  const owner = await requireRequestOwner(request);
  const payload = asObject(await readJson(request, 16_000));
  const itemInput = normalizePantryInput(payload, { partial: true });
  const item = await db.updateOwnedPantryItem(owner, itemId, {
    ...itemInput,
    updatedAt: new Date().toISOString()
  });
  if (!item) {
    throw new HttpError(404, "재료를 찾을 수 없습니다.");
  }
  sendJson(response, 200, { item });
}

async function handlePantryDelete(request, response, itemId) {
  const owner = await requireRequestOwner(request);
  const deleted = await db.deleteOwnedPantryItem(owner, itemId);
  if (!deleted) {
    throw new HttpError(404, "재료를 찾을 수 없습니다.");
  }
  sendJson(response, 200, { ok: true });
}

async function handleShortcutList(request, response) {
  const owner = await requireRequestOwner(request, { requireCsrf: false });
  const shortcuts = await db.listShortcuts(owner);
  sendJson(response, 200, { shortcuts });
}

async function handleShortcutCreate(request, response) {
  const owner = await requireRequestOwner(request);
  const payload = asObject(await readJson(request, 8_000));
  const shortcutId = normalizeShortText(payload.shortcutId, 100) || randomUUID();
  const shortcutSnapshot = asObject(payload.shortcutSnapshot);
  if (!Object.keys(shortcutSnapshot).length) {
    throw new HttpError(400, "바로가기 정보가 필요합니다.");
  }
  const existing = await db.listShortcuts(owner);
  if (!owner.userId && existing.length >= 50) {
    throw new HttpError(429, "게스트 바로가기는 최대 50개까지 저장할 수 있습니다.");
  }
  const now = new Date().toISOString();
  const shortcut = await db.recordShortcut({ ...owner, shortcutId, shortcutSnapshot, createdAt: now, updatedAt: now });
  sendJson(response, 201, { shortcut });
}

async function handleShortcutDelete(request, response, shortcutId) {
  const owner = await requireRequestOwner(request);
  const deleted = await db.deleteShortcut({ ...owner, shortcutId });
  if (!deleted) {
    throw new HttpError(404, "바로가기를 찾을 수 없습니다.");
  }
  sendJson(response, 200, { ok: true });
}

async function handleRecommendationHistory(request, response, url) {
  const auth = await requireSession(request);
  const limit = clampInt(url.searchParams.get("limit"), 1, 50, 10);
  const history = await db.getRecommendationHistory(auth.user.id, limit);
  sendJson(response, 200, history);
}

/**
 * 공공 레시피(식약처 COOKRCP01) 카탈로그 검색·필터 API 핸들러.
 * - DATABASE_MODE=none 환경에서도 메모리 시드 폴백으로 정상 응답한다.
 */
async function handlePublicRecipes(_request, response, url) {
  const query = normalizeShortText(url.searchParams.get("q"), 80);
  const category = normalizeShortText(url.searchParams.get("category"), 40);
  const rawMaxCookTime = String(url.searchParams.get("maxCookTimeMinutes") || "").trim();
  const maxCookTimeMinutes = rawMaxCookTime ? clampInt(rawMaxCookTime, 1, 180, null) : null;
  const limit = clampInt(url.searchParams.get("limit"), 1, 100, 30);

  const result = await recipeStore.search({
    query,
    category,
    maxCookTimeMinutes,
    limit
  });
  sendJson(response, 200, result);
}

/**
 * KAMIS·유통 식재료 소매 시세 카탈로그 검색·필터 및 하락 알뜰 품목 요약 API 핸들러.
 * - DATABASE_MODE=none 환경에서도 메모리 시드 폴백으로 정상 응답한다.
 */
async function handlePublicPrices(_request, response, url) {
  const query = normalizeShortText(url.searchParams.get("q"), 80);
  const category = normalizeShortText(url.searchParams.get("category"), 40);
  const rawBargainsOnly = String(url.searchParams.get("bargainsOnly") || "").trim().toLowerCase();
  const bargainsOnly = rawBargainsOnly === "true" || rawBargainsOnly === "1";
  const limit = clampInt(url.searchParams.get("limit"), 1, 200, 50);

  const result = await priceStore.search({
    category,
    query,
    bargainsOnly,
    limit
  });
  sendJson(response, 200, result);
}

/**
 * 식약처 영양성분·보관방법·소비기한 카탈로그 검색·필터 및 특정 재료 소비기한 힌트 조회 API 핸들러.
 * - DATABASE_MODE=none 환경에서도 메모리 시드 폴백으로 정상 응답한다.
 */
async function handlePublicNutrition(_request, response, url) {
  const query = normalizeShortText(url.searchParams.get("q"), 80);
  const category = normalizeShortText(url.searchParams.get("category"), 40);
  const storageMethod = normalizeShortText(url.searchParams.get("storageMethod"), 30);
  const ingredient = normalizeShortText(url.searchParams.get("ingredient"), 80);
  const limit = clampInt(url.searchParams.get("limit"), 1, 200, 50);

  const result = await nutritionStore.search({
    category,
    query,
    storageMethod,
    limit
  });
  const hint = ingredient ? await nutritionStore.findHint(ingredient) : null;
  sendJson(response, 200, {
    items: result.items,
    hint,
    total: result.total,
    meta: result.meta
  });
}

async function handleRecommend(request, response, { dbUnavailable = false } = {}) {
  // DB를 쓰지 않는 모드이거나 DB 연결 장애 시에는 입력 재료만으로 무상태 추천을 제공한다.
  // 저장하는 것이 없어 CSRF 토큰도 필요 없다(출처 검사 assertSafeRequestOrigin은 그대로 적용).
  let statelessMode = STORAGE_DISABLED || dbUnavailable;
  let owner = { userId: null, guestSessionId: null };
  if (!statelessMode) {
    try {
      owner = await requireRequestOwner(request);
    } catch (error) {
      if (isDatabaseOutageError(error)) {
        statelessMode = true;
      } else {
        throw error;
      }
    }
  }
  const payload = asObject(await readJson(request));
  const ingredients = normalizeIngredients(payload.ingredients, payload.ingredientsText);
  const preferences = normalizePreferences(payload.preferences);
  let pantryItems = [];
  if (!statelessMode) {
    try {
      pantryItems = await db.listPantryItems(owner);
    } catch (error) {
      if (isDatabaseOutageError(error)) {
        statelessMode = true;
      } else {
        throw error;
      }
    }
  }
  const ingredientCheck = buildIngredientCheck({ inputIngredients: ingredients, pantryItems });
  const recommendationIngredients = ingredientCheck.recommendationIngredients;
  if (recommendationIngredients.length === 0) {
    throw new HttpError(400, "재료를 한 가지 이상 입력해 주세요.");
  }

  let source = "fallback";
  let recommendation = null;
  let warning = null;
  try {
    recommendation = await createAiRecommendation({
      ingredients: recommendationIngredients,
      preferences,
      anonymousId: owner.userId ? `user-${owner.userId}` : owner.guestSessionId ? `guest-${owner.guestSessionId}` : "anonymous",
      ingredientCheck
    });
    if (recommendation && isCompleteRecommendation(recommendation)) {
      source = "groq";
    } else if (recommendation) {
      warning = "AI 추천 형식이 완전하지 않아 검토된 기본 레시피를 사용했습니다.";
      recommendation = null;
    }
  } catch (error) {
    warning = error.message;
    console.warn("Groq recommendation failed. Using fallback.", error.message);
  }
  // 메모리 TTL 캐시에서 공공 레시피·식재료 시세·영양·소비기한 목록을 병렬 조회해 폴백·원가 계산·우선 소진 재료 랭킹에 함께 공급한다.
  const [publicRecipes, ingredientPrices, ingredientNutrition] = await Promise.all([
    recipeStore.list(),
    priceStore.list(),
    nutritionStore.list()
  ]);
  if (!recommendation) {
    recommendation = createFallbackRecommendation(recommendationIngredients, preferences, ingredientCheck, {
      publicRecipes,
      ingredientPrices,
      ingredientNutrition
    });
  }
  const recommendationId = randomUUID();
  const normalizedBase = normalizeRecommendation(
    recommendation,
    recommendationIngredients,
    ingredientCheck,
    preferences,
    source,
    { publicRecipes, ingredientPrices, ingredientNutrition }
  );
  const normalized = {
    ...normalizedBase,
    recipes: normalizedBase.recipes.map((recipe) => ({ ...recipe, id: randomUUID() })),
    ingredientCheck
  };
  // DB를 쓰지 않는 모드이거나 DB 연결 장애 시에는 추천 기록을 남기지 않는다(logging.stored=false).
  let exposure = null;
  if (!statelessMode) {
    try {
      exposure = await db.recordRecommendationExposure({
        userId: owner.userId,
        guestSessionId: owner.guestSessionId,
        recommendationId,
        inputIngredients: recommendationIngredients,
        preferences,
        snapshot: normalized,
        recommendation: normalized,
        source,
        createdAt: new Date().toISOString()
      });
    } catch (error) {
      if (!isDatabaseOutageError(error)) {
        throw error;
      }
    }
  }
  sendJson(response, 200, {
    recommendationId,
    ...normalized,
    meta: { source, warning, ingredientCheck, logging: { stored: Boolean(exposure) } }
  });
}

// --- 세션·관리자 부트스트랩 및 입력 검증 헬퍼 ---

async function ensureAdminAccount() {
  const email = normalizeEmail(process.env.ADMIN_EMAIL);
  const password = String(process.env.ADMIN_PASSWORD || "");

  if (!email && !password) {
    return;
  }

  if (!validateEmail(email)) {
    throw new HttpError(503, "관리자 초기 계정 설정을 확인해 주세요.", {
      code: "ADMIN_CONFIGURATION_INVALID",
      fields: ["ADMIN_EMAIL"],
      retryable: false
    });
  }

  const passwordFailures = validatePassword(password);
  if (passwordFailures.length) {
    throw new HttpError(503, "관리자 초기 계정 설정을 확인해 주세요.", {
      code: "ADMIN_CONFIGURATION_INVALID",
      fields: ["ADMIN_PASSWORD"],
      retryable: false
    });
  }

  const displayName = normalizeDisplayName(process.env.ADMIN_DISPLAY_NAME || "Admin", email);
  const passwordHash = await hashPassword(password);
  const now = new Date().toISOString();
  const record = {
    id: randomUUID(),
    email,
    displayName,
    passwordHash,
    role: "admin",
    status: "active",
    permissions: {},
    createdAt: now,
    updatedAt: now
  };

  await db.ensureAdminUser(record);
}

async function createUserSession(user, request) {
  const token = createSessionToken();
  const tokenHash = hashSessionToken(token);
  const csrfToken = createCsrfToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();

  const record = {
    id: randomUUID(),
    userId: user.id,
    tokenHash,
    csrfToken,
    createdAt: now.toISOString(),
    lastSeenAt: now.toISOString(),
    expiresAt,
    userAgent: String(request.headers["user-agent"] || "").slice(0, 240),
    ipHash: hashClientAddress(getClientIp(request))
  };

  await db.createSession(record);
  requestContextCache.delete(request);

  return {
    csrfToken,
    cookie: serializeSessionCookie(token, request, { cookieName: SESSION_COOKIE_NAME, ttlMs: SESSION_TTL_MS })
  };
}

async function resolveSession(request) {
  const context = await getRequestContext(request);
  return context.auth || null;
}

async function requireSession(request, options = {}) {
  const auth = await resolveSession(request);
  if (!auth) {
    throw new HttpError(401, "로그인이 필요합니다.");
  }

  if (options.requireCsrf) {
    assertCsrf(request, auth.session);
  }

  return auth;
}

async function requireAdmin(request, options = {}) {
  const auth = await requireSession(request, options);
  if (!isAdminUser(auth.user)) {
    throw new HttpError(403, "Admin account required.");
  }

  return auth;
}

async function resolveIpBlock(request) {
  const context = await getRequestContext(request);
  return context.ipBlock || null;
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: normalizeUserRole(user.role),
    status: normalizeUserStatus(user.status),
    createdAt: user.createdAt
  };
}

function isDatabaseOutageError(error) {
  const code = error?.code || error?.details?.code;
  return (
    code === "DATABASE_UNAVAILABLE" ||
    code === "DATABASE_SCHEMA_OUTDATED" ||
    code === "DATABASE_INITIALIZATION_FAILED"
  );
}

function isUniqueConstraintError(error) {
  return error?.databaseCode === "23505" || /23505|duplicate|unique/i.test(String(error?.message || ""));
}

function normalizeDisplayName(value, email) {
  const fallback = email.includes("@") ? email.split("@")[0] : "사용자";
  return normalizeShortText(value, 80) || fallback;
}

function normalizePantryInput(payload, options = {}) {
  const source = asObject(payload);
  const input = {};

  if (!options.partial || Object.hasOwn(source, "name")) {
    const name = normalizeShortText(source.name, 80);
    if (!name) {
      throw new HttpError(400, "재료 이름을 입력해 주세요.");
    }
    input.name = name;
  }

  if (!options.partial || Object.hasOwn(source, "quantity")) {
    input.quantity = normalizeShortText(source.quantity, 40);
  }

  if (!options.partial || Object.hasOwn(source, "expiresAt")) {
    input.expiresAt = normalizeDate(source.expiresAt);
  }

  if (options.partial && Object.keys(input).length === 0) {
    throw new HttpError(400, "변경할 값이 없습니다.");
  }

  return input;
}

function normalizeDate(value) {
  const text = String(value || "").trim();
  if (!text) {
    return null;
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new HttpError(400, "날짜는 YYYY-MM-DD 형식이어야 합니다.");
  }

  const date = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw new HttpError(400, "올바른 날짜를 입력해 주세요.");
  }

  return text;
}
