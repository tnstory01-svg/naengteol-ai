// 냉털(자취생의 모든것) HTTP 서버 진입점
// - 정적 파일 서빙, 인증·게스트 세션, 팬트리/바로가기 CRUD, 메뉴 추천, 문의 챗봇, 관리자 API를 연결한다.

import http from "node:http";
import path from "node:path";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  PRIVACY_POLICY_VERSION,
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
import {
  buildAuthorizeUrl,
  buildOAuthCallbackUrl,
  constantTimeEqualText,
  createOAuthState,
  createPkcePair,
  exchangeCodeForProfile,
  getConfiguredOAuthProviders,
  getOAuthProviderConfig,
  getOAuthProviderLabel,
  isValidOAuthProvider,
  sanitizeReturnPath,
  signOAuthPayload,
  verifyOAuthPayload
} from "./lib/oauth.js";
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
  getRequestOrigin,
  handleCorsPreflight,
  handleError,
  parseCookies,
  readJson,
  resolveTrustedAppOrigin,
  sendJson,
  sendRedirect,
  serializeCookie,
  serializeGuestCookie,
  serializeSessionCookie,
  serveStatic
} from "./lib/http.js";
import { isEmailConfigured, sendPasswordResetEmail } from "./lib/mailer.js";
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
import { asObject, clampInt, normalizeShortText, sanitizeErrorMessage, trimTrailingSlash } from "./lib/shared.js";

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
const SESSION_TTL_DAYS = clampInt(process.env.SESSION_TTL_DAYS, 1, 90, 30);
const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
const TEMP_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const GUEST_COOKIE_NAME = "fi_guest";
const GUEST_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OAUTH_STATE_COOKIE_NAME = "fi_oauth_state";
const OAUTH_PENDING_COOKIE_NAME = "fi_oauth_pending";
const OAUTH_FLOW_TTL_SECONDS = 600;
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
  "GET /api/notices/security",
  "GET /api/auth/providers"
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

    if (request.method === "GET" && /^\/api\/auth\/oauth\/[^/]+\/(?:start|callback)$/.test(url.pathname)) {
      if (!rateLimiter.enforce(request, response, "oauth-get", 20, 60_000)) {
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
        emailConfigured: isEmailConfigured(),
        socialProviders: STORAGE_DISABLED ? [] : getConfiguredOAuthProviders(),
        privacyPolicyVersion: PRIVACY_POLICY_VERSION,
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
      if (route === "GET /api/auth/providers") {
        sendJson(response, 200, { providers: [], storageMode: "none", privacyPolicyVersion: PRIVACY_POLICY_VERSION });
        return;
      }
      if (route === "GET /api/auth/oauth/pending") {
        sendJson(response, 200, { pending: false, storageMode: "none" });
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
    if (request.method === "GET" && url.pathname === "/api/auth/providers") {
      sendJson(response, 200, {
        providers: dbUnavailable ? [] : getConfiguredOAuthProviders(),
        storageMode: dbUnavailable ? "none" : "server",
        privacyPolicyVersion: PRIVACY_POLICY_VERSION
      });
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/auth/oauth/pending") {
      await handleOAuthPending(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/auth/oauth/complete-signup") {
      await handleOAuthCompleteSignup(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/auth/oauth/cancel-pending") {
      await handleOAuthCancelPending(request, response);
      return;
    }
    const oauthStartMatch = url.pathname.match(/^\/api\/auth\/oauth\/([^/]+)\/start$/);
    if (oauthStartMatch && request.method === "GET") {
      await handleOAuthStart(request, response, url, decodeRouteParam(oauthStartMatch[1]));
      return;
    }
    const oauthCallbackMatch = url.pathname.match(/^\/api\/auth\/oauth\/([^/]+)\/callback$/);
    if (oauthCallbackMatch && request.method === "GET") {
      await handleOAuthCallback(request, response, url, decodeRouteParam(oauthCallbackMatch[1]));
      return;
    }
    const oauthUnlinkMatch = url.pathname.match(/^\/api\/auth\/oauth\/([^/]+)$/);
    if (oauthUnlinkMatch && request.method === "DELETE") {
      await handleOAuthUnlink(request, response, decodeRouteParam(oauthUnlinkMatch[1]));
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
    if (request.method === "POST" && url.pathname === "/api/auth/password") {
      await handleUpdatePassword(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/auth/password-reset/request") {
      await handlePasswordResetRequest(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/auth/password-reset/confirm") {
      await handlePasswordResetConfirm(request, response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/auth/account/export") {
      await handleExportAccountData(request, response);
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

function deriveAdoptedRecommendationId(userId, sourceRecommendationId) {
  const hex = createHash("sha256")
    .update(`adopt:${userId}:${sourceRecommendationId}`)
    .digest("hex");
  const variant = ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80)
    .toString(16)
    .padStart(2, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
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

  let effectiveRecommendationId = recommendationId;
  let exposure = await db.getRecommendationExposure({ recommendationId, userId: owner.userId, guestSessionId: owner.guestSessionId });
  if (!exposure && owner.userId) {
    const guest = await resolveGuestSession(request);
    if (guest) {
      const guestExposure = await db.getRecommendationExposure({ recommendationId, userId: null, guestSessionId: guest.id });
      if (guestExposure) {
        const guestPrior = await db.findMenuSelection({ userId: null, guestSessionId: guest.id, recommendationId });
        if (guestPrior) {
          throw duplicateSelectionError(guestPrior);
        }
        const adoptedId = deriveAdoptedRecommendationId(owner.userId, recommendationId);
        const adoptedPrior = await db.findMenuSelection({ userId: owner.userId, guestSessionId: null, recommendationId: adoptedId });
        if (adoptedPrior) {
          throw duplicateSelectionError(adoptedPrior);
        }
        let adoptedExposure = await db.getRecommendationExposure({ recommendationId: adoptedId, userId: owner.userId, guestSessionId: null });
        if (!adoptedExposure) {
          const guestSnapshot = guestExposure.snapshot || guestExposure.recommendation || null;
          adoptedExposure = await db.recordRecommendationExposure({
            userId: owner.userId,
            guestSessionId: null,
            recommendationId: adoptedId,
            inputIngredients: guestExposure.inputIngredients || [],
            preferences: guestExposure.preferences || {},
            snapshot: guestSnapshot,
            recommendation: guestSnapshot,
            source: guestExposure.source || "fallback",
            createdAt: guestExposure.createdAt || new Date().toISOString()
          });
        }
        exposure = adoptedExposure || guestExposure;
        effectiveRecommendationId = adoptedId;
      }
    }
  }
  const snapshot = exposure?.snapshot || exposure?.recommendation;
  const recipe = (snapshot?.recipes || []).find((item) => item.id === recipeId || item.recipeId === recipeId);
  if (!recipe) {
    throw new HttpError(404, "선택할 수 있는 추천 메뉴를 찾지 못했습니다.");
  }

  try {
    const selection = await db.recordMenuSelection({
      userId: owner.userId,
      guestSessionId: owner.guestSessionId,
      recommendationId: effectiveRecommendationId,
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
  const consentMeta = {
    version: PRIVACY_POLICY_VERSION,
    privacyConsentAt: now,
    ageConfirmedAt: now,
    signupProvider: "email"
  };
  const record = {
    id: randomUUID(),
    email,
    displayName,
    passwordHash,
    role: "user",
    status: "active",
    permissions: { consent: consentMeta },
    privacyConsentAt: now,
    privacyConsentVersion: PRIVACY_POLICY_VERSION,
    ageConfirmedAt: now,
    signupProvider: "email",
    createdAt: now,
    updatedAt: now
  };
  if (await db.findUserByEmail(email)) {
    throw new HttpError(409, "이미 가입된 이메일입니다.");
  }
  let user;
  try {
    user = publicUser(await db.insertUser(record), []);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new HttpError(409, "이미 가입된 이메일입니다.");
    }
    throw error;
  }

  const keepLoggedIn = payload.keepLoggedIn !== false;
  const session = await createUserSession(user, request, { persistent: keepLoggedIn });
  let merge = null;
  if (guest) {
    merge = await db.mergeGuestIntoAccount({
      guestSessionId: guest.id,
      userId: user.id,
      idempotencyKey: guestMergeIdempotencyKey
    });
  }
  const mergeComplete = !guest || Boolean(merge?.completed ?? ["completed", "succeeded"].includes(merge?.status));
  if (guest && mergeComplete && typeof db.transferGuestRecommendationExposures === "function") {
    try {
      await db.transferGuestRecommendationExposures(guest.id, user.id);
    } catch {
      // 추천 노출 소유권 이전이 실패해도 가입·병합 완료 응답은 유지한다.
    }
  }
  const cookies = [
    session.cookie,
    ...(guest && mergeComplete ? [clearGuestCookie(request, { cookieName: GUEST_COOKIE_NAME })] : [])
  ];
  sendJson(
    response,
    201,
    { authenticated: true, user, csrfToken: session.csrfToken, keepLoggedIn: session.persistent, merge },
    { "Set-Cookie": cookies }
  );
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
  // 계정이 없거나 소셜 전용 계정(passwordHash=null)이어도 같은 scrypt 검증을 거쳐 응답 시간이 같게 한다.
  dummyPasswordHashPromise ||= hashPassword(createSessionToken());
  const storedHash = userRecord?.passwordHash || (await dummyPasswordHashPromise);
  const validPassword = (await verifyPassword(password, storedHash)) && Boolean(userRecord?.passwordHash);

  if (!validPassword) {
    throw new HttpError(401, "이메일 또는 비밀번호가 올바르지 않습니다.");
  }

  if (normalizeUserStatus(userRecord.status) !== "active") {
    throw new HttpError(403, "비활성화된 계정입니다. 관리자에게 문의해 주세요.");
  }

  const keepLoggedIn = payload.keepLoggedIn !== false;
  const session = await createUserSession(userRecord, request, { persistent: keepLoggedIn });
  const linkedProviders = await listSafeLinkedProviders(userRecord.id);
  sendJson(
    response,
    200,
    {
      authenticated: true,
      user: publicUser(userRecord, linkedProviders),
      csrfToken: session.csrfToken,
      keepLoggedIn: session.persistent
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

  sendJson(
    response,
    200,
    { ok: true },
    {
      "Set-Cookie": [
        clearSessionCookie(request, { cookieName: SESSION_COOKIE_NAME }),
        clearOAuthCookie(OAUTH_PENDING_COOKIE_NAME, request)
      ]
    }
  );
}

async function handleSession(request, response) {
  const auth = await resolveSession(request);

  if (!auth) {
    sendJson(response, 200, {
      authenticated: false
    });
    return;
  }

  const linkedProviders = await listSafeLinkedProviders(auth.user.id);
  sendJson(response, 200, {
    authenticated: true,
    user: publicUser(auth.user, linkedProviders),
    csrfToken: auth.session.csrfToken
  });
}

function serializeOAuthCookie(name, value, request, maxAgeSeconds = OAUTH_FLOW_TTL_SECONDS) {
  return serializeCookie(name, value, request, { maxAgeSeconds, sameSite: "Lax" });
}

function clearOAuthCookie(name, request) {
  return serializeCookie(name, "", request, { maxAgeSeconds: 0, sameSite: "Lax" });
}

async function listSafeLinkedProviders(userId) {
  if (!userId || typeof db.listOAuthIdentitiesByUserId !== "function") {
    return [];
  }
  const rows = await db.listOAuthIdentitiesByUserId(userId);
  return rows.map((row) => ({
    provider: row.provider,
    label: getOAuthProviderLabel(row.provider),
    providerEmail: row.providerEmail || null,
    createdAt: row.createdAt || null
  }));
}

async function handleOAuthStart(request, response, url, providerParam) {
  const provider = String(providerParam || "").trim().toLowerCase();
  const nextPath = sanitizeReturnPath(url.searchParams.get("next"), "/");
  const mode = url.searchParams.get("mode") === "link" ? "link" : "login";

  if (!isValidOAuthProvider(provider) || !getOAuthProviderConfig(provider)) {
    sendRedirect(response, `/me.html?oauthError=provider_unavailable#login`);
    return;
  }

  let userId = null;
  if (mode === "link") {
    const fetchSite = String(request.headers["sec-fetch-site"] || "").toLowerCase();
    if (fetchSite === "cross-site") {
      sendRedirect(response, `/me.html?oauthError=invalid_state`);
      return;
    }
    const auth = await resolveSession(request);
    if (!auth) {
      sendRedirect(response, `/me.html?oauthError=login_required#login`);
      return;
    }
    userId = auth.user.id;
  }

  const state = createOAuthState();
  const pkce = createPkcePair();
  const redirectUri = buildOAuthCallbackUrl(request, provider);
  const stateToken = signOAuthPayload(
    {
      provider,
      state,
      codeVerifier: pkce.codeVerifier,
      mode,
      userId,
      next: mode === "link" ? "/me.html" : nextPath
    },
    { ttlSeconds: OAUTH_FLOW_TTL_SECONDS }
  );

  const authorizeUrl = buildAuthorizeUrl({
    provider,
    state,
    codeChallenge: pkce.codeChallenge,
    redirectUri
  });

  sendRedirect(response, authorizeUrl, {
    "Set-Cookie": serializeOAuthCookie(OAUTH_STATE_COOKIE_NAME, stateToken, request, OAUTH_FLOW_TTL_SECONDS)
  });
}

async function handleOAuthCallback(request, response, url, providerParam) {
  const provider = String(providerParam || "").trim().toLowerCase();
  const clearStateHeader = clearOAuthCookie(OAUTH_STATE_COOKIE_NAME, request);
  const cookies = parseCookies(request.headers.cookie || "");
  const statePayload = verifyOAuthPayload(cookies[OAUTH_STATE_COOKIE_NAME]);

  if (!isValidOAuthProvider(provider) || !getOAuthProviderConfig(provider)) {
    sendRedirect(response, "/me.html?oauthError=provider_unavailable#login", { "Set-Cookie": clearStateHeader });
    return;
  }

  const providerError = String(url.searchParams.get("error") || "").trim();
  if (providerError) {
    const target = statePayload?.mode === "link"
      ? "/me.html?oauthError=cancelled"
      : "/me.html?oauthError=cancelled#login";
    sendRedirect(response, target, { "Set-Cookie": clearStateHeader });
    return;
  }

  const code = String(url.searchParams.get("code") || "").trim();
  const returnedState = String(url.searchParams.get("state") || "").trim();
  if (
    !statePayload ||
    statePayload.provider !== provider ||
    !code ||
    !constantTimeEqualText(returnedState, statePayload.state)
  ) {
    sendRedirect(response, "/me.html?oauthError=invalid_state#login", { "Set-Cookie": clearStateHeader });
    return;
  }

  const safeNext = sanitizeReturnPath(statePayload.next, "/");
  let profile;
  try {
    profile = await exchangeCodeForProfile({
      provider,
      code,
      codeVerifier: statePayload.codeVerifier,
      state: returnedState,
      redirectUri: buildOAuthCallbackUrl(request, provider)
    });
  } catch {
    sendRedirect(response, "/me.html?oauthError=exchange_failed#login", { "Set-Cookie": clearStateHeader });
    return;
  }

  if (statePayload.mode === "link") {
    const auth = await resolveSession(request);
    if (!auth || auth.user.id !== statePayload.userId) {
      sendRedirect(response, "/me.html?oauthError=login_required#login", { "Set-Cookie": clearStateHeader });
      return;
    }
    const existing = await db.findOAuthIdentity(provider, profile.providerUserId);
    if (existing && existing.userId !== auth.user.id) {
      sendRedirect(response, "/me.html?oauthError=already_linked", { "Set-Cookie": clearStateHeader });
      return;
    }
    if (!existing) {
      const now = new Date().toISOString();
      try {
        await db.insertOAuthIdentity({
          id: randomUUID(),
          userId: auth.user.id,
          provider,
          providerUserId: profile.providerUserId,
          providerEmail: profile.email || null,
          providerDisplayName: profile.displayName || null,
          createdAt: now,
          updatedAt: now
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          sendRedirect(response, "/me.html?oauthError=already_linked", { "Set-Cookie": clearStateHeader });
          return;
        }
        throw error;
      }
    }
    sendRedirect(response, `/me.html?oauthNotice=linked&provider=${encodeURIComponent(provider)}`, {
      "Set-Cookie": clearStateHeader
    });
    return;
  }

  const existingIdentity = await db.findOAuthIdentity(provider, profile.providerUserId);
  if (existingIdentity) {
    const userRecord = await db.findUserById(existingIdentity.userId);
    if (!userRecord) {
      sendRedirect(response, "/me.html?oauthError=account_missing#login", { "Set-Cookie": clearStateHeader });
      return;
    }
    if (normalizeUserStatus(userRecord.status) !== "active") {
      sendRedirect(response, "/me.html?oauthError=suspended#login", { "Set-Cookie": clearStateHeader });
      return;
    }
    const session = await createUserSession(userRecord, request);
    sendRedirect(response, safeNext, {
      "Set-Cookie": [clearStateHeader, clearOAuthCookie(OAUTH_PENDING_COOKIE_NAME, request), session.cookie]
    });
    return;
  }

  // 계정 탈취 방지: 이미 가입된 이메일과 일치하는 신규 소셜 로그인은 자동 병합하지 않고 기존 로그인 후 연동을 안내한다.
  if (profile.email && (await db.findUserByEmail(profile.email))) {
    sendRedirect(
      response,
      `/me.html?oauthError=email_exists&provider=${encodeURIComponent(provider)}&email=${encodeURIComponent(profile.email)}#login`,
      { "Set-Cookie": clearStateHeader }
    );
    return;
  }

  // 개인정보 보호법 제15조·제22조·제22조의2: 신규 간편로그인 사용자는 필수 동의 완료 전까지 DB에 계정을 생성하지 않는다.
  const pendingToken = signOAuthPayload(
    {
      provider,
      providerUserId: profile.providerUserId,
      email: profile.email || "",
      emailVerified: Boolean(profile.emailVerified),
      displayName: profile.displayName || "",
      next: safeNext
    },
    { ttlSeconds: OAUTH_FLOW_TTL_SECONDS }
  );

  const consentUrl = `/me.html?oauth=consent&next=${encodeURIComponent(safeNext)}#oauth-consent`;
  sendRedirect(response, consentUrl, {
    "Set-Cookie": [
      clearStateHeader,
      serializeOAuthCookie(OAUTH_PENDING_COOKIE_NAME, pendingToken, request, OAUTH_FLOW_TTL_SECONDS)
    ]
  });
}

async function handleOAuthPending(request, response) {
  const cookies = parseCookies(request.headers.cookie || "");
  const pending = verifyOAuthPayload(cookies[OAUTH_PENDING_COOKIE_NAME]);
  if (!pending || !isValidOAuthProvider(pending.provider) || !pending.providerUserId) {
    sendJson(response, 200, { pending: false });
    return;
  }
  sendJson(response, 200, {
    pending: true,
    provider: pending.provider,
    providerLabel: getOAuthProviderLabel(pending.provider),
    email: pending.email || "",
    emailVerified: Boolean(pending.emailVerified),
    displayName: pending.displayName || "",
    needsEmail: !pending.email,
    next: sanitizeReturnPath(pending.next, "/")
  });
}

async function handleOAuthCancelPending(request, response) {
  sendJson(
    response,
    200,
    { ok: true },
    { "Set-Cookie": clearOAuthCookie(OAUTH_PENDING_COOKIE_NAME, request) }
  );
}

async function handleOAuthCompleteSignup(request, response) {
  const cookies = parseCookies(request.headers.cookie || "");
  const pending = verifyOAuthPayload(cookies[OAUTH_PENDING_COOKIE_NAME]);
  if (!pending || !isValidOAuthProvider(pending.provider) || !pending.providerUserId) {
    throw new HttpError(400, "간편로그인 인증 시간이 만료되었습니다. 다시 시도해 주세요.");
  }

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

  const email = normalizeEmail(pending.email || payload.email);
  if (!validateEmail(email)) {
    throw new HttpError(400, "올바른 이메일 주소를 입력해 주세요.");
  }

  if (await db.findOAuthIdentity(pending.provider, pending.providerUserId)) {
    throw new HttpError(409, "이미 연동된 간편로그인 계정입니다. 다시 로그인해 주세요.");
  }
  if (await db.findUserByEmail(email)) {
    throw new HttpError(409, "이미 가입된 이메일입니다. 기존 계정으로 로그인한 뒤 내 정보에서 간편로그인을 연동해 주세요.");
  }

  const displayName = normalizeDisplayName(payload.displayName || pending.displayName, email);
  const now = new Date().toISOString();
  const consentMeta = {
    version: PRIVACY_POLICY_VERSION,
    privacyConsentAt: now,
    ageConfirmedAt: now,
    signupProvider: pending.provider
  };
  const userRecord = {
    id: randomUUID(),
    email,
    displayName,
    passwordHash: null,
    role: "user",
    status: "active",
    permissions: { consent: consentMeta },
    privacyConsentAt: now,
    privacyConsentVersion: PRIVACY_POLICY_VERSION,
    ageConfirmedAt: now,
    signupProvider: pending.provider,
    createdAt: now,
    updatedAt: now
  };

  let createdUser;
  try {
    createdUser = await db.insertUser(userRecord);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new HttpError(409, "이미 가입된 이메일입니다.");
    }
    throw error;
  }

  try {
    await db.insertOAuthIdentity({
      id: randomUUID(),
      userId: createdUser.id,
      provider: pending.provider,
      providerUserId: pending.providerUserId,
      providerEmail: pending.email || email,
      providerDisplayName: pending.displayName || displayName,
      createdAt: now,
      updatedAt: now
    });
  } catch (error) {
    await db.deleteUserAccount(createdUser.id).catch(() => {});
    if (isUniqueConstraintError(error)) {
      throw new HttpError(409, "이미 연동된 간편로그인 계정입니다.");
    }
    throw error;
  }

  const session = await createUserSession(createdUser, request);
  let merge = null;
  if (guest) {
    merge = await db.mergeGuestIntoAccount({
      guestSessionId: guest.id,
      userId: createdUser.id,
      idempotencyKey: guestMergeIdempotencyKey
    });
  }
  const mergeComplete = !guest || Boolean(merge?.completed ?? ["completed", "succeeded"].includes(merge?.status));
  if (guest && mergeComplete && typeof db.transferGuestRecommendationExposures === "function") {
    try {
      await db.transferGuestRecommendationExposures(guest.id, createdUser.id);
    } catch {
      // 추천 노출 소유권 이전 실패 시에도 가입 완료 응답 유지
    }
  }

  const linkedProviders = await listSafeLinkedProviders(createdUser.id);
  const responseCookies = [
    session.cookie,
    clearOAuthCookie(OAUTH_PENDING_COOKIE_NAME, request),
    ...(guest && mergeComplete ? [clearGuestCookie(request, { cookieName: GUEST_COOKIE_NAME })] : [])
  ];
  sendJson(
    response,
    201,
    {
      authenticated: true,
      user: publicUser(createdUser, linkedProviders),
      csrfToken: session.csrfToken,
      merge,
      next: sanitizeReturnPath(pending.next, "/")
    },
    { "Set-Cookie": responseCookies }
  );
}

async function handleOAuthUnlink(request, response, providerParam) {
  const auth = await requireSession(request, { requireCsrf: true });
  const provider = String(providerParam || "").trim().toLowerCase();
  if (!isValidOAuthProvider(provider)) {
    throw new HttpError(400, "지원하지 않는 간편로그인 제공자입니다.");
  }
  const userRecord = await db.findUserById(auth.user.id);
  if (!userRecord) {
    throw new HttpError(404, "계정을 찾을 수 없습니다.");
  }
  const currentLinks = await db.listOAuthIdentitiesByUserId(auth.user.id);
  const target = currentLinks.find((item) => item.provider === provider);
  if (!target) {
    throw new HttpError(404, "연동된 간편로그인 계정이 아닙니다.");
  }
  if (!userRecord.passwordHash && currentLinks.length <= 1) {
    throw new HttpError(
      400,
      "마지막 로그인 수단은 해제할 수 없습니다. 비밀번호를 먼저 설정하거나 다른 간편로그인을 연결해 주세요."
    );
  }
  await db.deleteOAuthIdentity(auth.user.id, provider);
  const linkedProviders = await listSafeLinkedProviders(auth.user.id);
  sendJson(response, 200, { ok: true, linkedProviders });
}

async function handleUpdatePassword(request, response) {
  const auth = await requireSession(request, { requireCsrf: true });
  if (!rateLimiter.enforceKey(`auth-email:${hashClientAddress(auth.user.email)}`, response, 10, 60_000)) {
    return;
  }
  const payload = asObject(await readJson(request, 8_000));
  const userRecord = await db.findUserById(auth.user.id);
  if (!userRecord) {
    throw new HttpError(404, "계정을 찾을 수 없습니다.");
  }

  if (userRecord.passwordHash) {
    const currentPassword = String(payload.currentPassword || "");
    if (!currentPassword || !(await verifyPassword(currentPassword, userRecord.passwordHash))) {
      throw new HttpError(401, "현재 비밀번호가 올바르지 않습니다.");
    }
  }

  const newPassword = String(payload.newPassword || "");
  const failures = validatePassword(newPassword);
  if (failures.length) {
    throw new HttpError(400, "비밀번호 보안 기준을 확인해 주세요.", failures);
  }

  const nextHash = await hashPassword(newPassword);
  const updatedAt = new Date().toISOString();
  await db.updateUserPassword(auth.user.id, nextHash, updatedAt);
  if (typeof db.deleteOtherSessionsByUserId === "function") {
    await db.deleteOtherSessionsByUserId(auth.user.id, auth.session.tokenHash);
  }
  const linkedProviders = await listSafeLinkedProviders(auth.user.id);
  sendJson(response, 200, {
    ok: true,
    hasPassword: true,
    user: publicUser({ ...userRecord, passwordHash: nextHash, updatedAt }, linkedProviders)
  });
}

const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;

function resolvePasswordResetOrigin(request) {
  return trimTrailingSlash(resolveTrustedAppOrigin(request));
}

async function handlePasswordResetRequest(request, response) {
  const payload = asObject(await readJson(request, 8_000));
  const email = normalizeEmail(payload.email);
  if (!validateEmail(email)) {
    throw new HttpError(400, "올바른 이메일 주소를 입력해 주세요.");
  }

  // 계정 열거 방지 + 남용 방지: 동일 이메일 재설정 요청은 15분당 5회로 제한한다.
  if (!rateLimiter.enforceKey(`pwd-reset-email:${hashClientAddress(email)}`, response, 5, 15 * 60_000)) {
    return;
  }

  const emailConfigured = isEmailConfigured();
  const user = await db.findUserByEmail(email);
  if (user && normalizeUserStatus(user.status) === "active") {
    const rawToken = createSessionToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS).toISOString();
    await db.createPasswordResetToken({
      id: randomUUID(),
      userId: user.id,
      tokenHash: hashSessionToken(rawToken),
      expiresAt,
      usedAt: null,
      requestedIpHash: hashClientAddress(getClientIp(request)),
      createdAt: now.toISOString()
    });
    const origin = resolvePasswordResetOrigin(request);
    if (origin) {
      const resetUrl = `${origin}/me.html?resetToken=${encodeURIComponent(rawToken)}#reset-password`;
      await sendPasswordResetEmail({
        to: user.email,
        displayName: user.displayName,
        resetUrl,
        expiresMinutes: 30
      });
    } else if (IS_DEPLOYED) {
      console.warn("[password-reset] APP_BASE_URL is not configured; skipped sending reset email");
    }
  }

  sendJson(response, 200, {
    ok: true,
    emailConfigured,
    message: emailConfigured
      ? "입력하신 이메일로 가입된 계정이 있다면 비밀번호 재설정 안내 메일을 발송했습니다. 메일함과 스팸함을 확인해 주세요."
      : "비밀번호 재설정 요청이 접수되었습니다. 현재 서버에 이메일 발송 설정이 연결되어 있지 않아 메일이 발송되지 않을 수 있습니다."
  });
}

async function handlePasswordResetConfirm(request, response) {
  const payload = asObject(await readJson(request, 8_000));
  const rawToken = String(payload.token || "").trim();
  const newPassword = String(payload.newPassword || "");

  if (!rawToken || rawToken.length < 20 || rawToken.length > 256) {
    throw new HttpError(400, "비밀번호 재설정 링크가 올바르지 않습니다. 다시 요청해 주세요.");
  }
  const failures = validatePassword(newPassword);
  if (failures.length) {
    throw new HttpError(400, "비밀번호 보안 기준을 확인해 주세요.", failures);
  }

  const nowIso = new Date().toISOString();
  const tokenHash = hashSessionToken(rawToken);
  const resetRecord = await db.findActivePasswordResetTokenByHash(tokenHash, nowIso);
  if (!resetRecord) {
    throw new HttpError(400, "비밀번호 재설정 링크가 만료되었거나 이미 사용되었습니다. 다시 요청해 주세요.");
  }

  const user = await db.findUserById(resetRecord.userId);
  if (!user || normalizeUserStatus(user.status) !== "active") {
    throw new HttpError(400, "비밀번호를 재설정할 수 없는 계정입니다.");
  }

  const consumed = await db.markPasswordResetTokenUsed(resetRecord.id, nowIso);
  if (!consumed) {
    throw new HttpError(400, "비밀번호 재설정 링크가 만료되었거나 이미 사용되었습니다. 다시 요청해 주세요.");
  }

  const nextHash = await hashPassword(newPassword);
  await db.updateUserPassword(user.id, nextHash, nowIso);
  await db.deleteSessionsByUserId(user.id);
  if (typeof db.deletePasswordResetTokensByUserId === "function") {
    await db.deletePasswordResetTokensByUserId(user.id);
  }
  requestContextCache.delete(request);

  sendJson(
    response,
    200,
    {
      ok: true,
      message: "비밀번호가 재설정되었습니다. 새 비밀번호로 로그인해 주세요."
    },
    {
      "Set-Cookie": clearSessionCookie(request, { cookieName: SESSION_COOKIE_NAME })
    }
  );
}

async function handleExportAccountData(request, response) {
  const auth = await requireSession(request);
  const [userRecord, linkedProviders, pantryItems, history, shortcuts] = await Promise.all([
    db.findUserById(auth.user.id),
    listSafeLinkedProviders(auth.user.id),
    db.listPantryItems({ userId: auth.user.id, guestSessionId: null }),
    db.getRecommendationHistory(auth.user.id, 50),
    db.listShortcuts({ userId: auth.user.id, guestSessionId: null })
  ]);
  if (!userRecord) {
    throw new HttpError(404, "계정을 찾을 수 없습니다.");
  }

  const exportPayload = {
    exportedAt: new Date().toISOString(),
    privacyPolicyVersion: PRIVACY_POLICY_VERSION,
    storageMode: "server",
    user: publicUser(userRecord, linkedProviders),
    linkedProviders,
    pantryItems: (pantryItems || []).map((item) => ({
      id: item.id,
      name: item.name,
      quantity: item.quantity || "",
      expiresAt: item.expiresAt || null,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt
    })),
    menuSelections: (history?.selections || history?.logs || []).map((entry) => ({
      id: entry.id,
      recommendationId: entry.recommendationId,
      recipeId: entry.recipeId,
      recipeName: entry.recipeSnapshot?.name || entry.snapshot?.name || "",
      realizedSavings: Number(entry.realizedSavings ?? entry.estimatedSavings ?? 0),
      createdAt: entry.createdAt
    })),
    totalSavings: Number(history?.totalSavings || 0),
    shortcuts: (shortcuts || []).map((item) => ({
      shortcutId: item.shortcutId,
      shortcutSnapshot: item.shortcutSnapshot || {},
      createdAt: item.createdAt
    }))
  };

  sendJson(response, 200, exportPayload, {
    "Content-Disposition": 'attachment; filename="naengteol-my-data.json"'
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
  const userRecord = await db.findUserById(auth.user.id);
  if (!userRecord) {
    throw new HttpError(404, "계정을 찾을 수 없습니다.");
  }

  if (userRecord.passwordHash) {
    const password = String(payload.password || "");
    if (!password || !(await verifyPassword(password, userRecord.passwordHash))) {
      throw new HttpError(401, "비밀번호가 올바르지 않습니다.");
    }
  } else {
    const confirmEmail = normalizeEmail(payload.confirmEmail || "");
    if (!confirmEmail || confirmEmail !== normalizeEmail(userRecord.email)) {
      throw new HttpError(401, "본인 확인을 위해 계정 이메일 주소를 정확히 입력해 주세요.");
    }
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
    {
      "Set-Cookie": [
        clearSessionCookie(request, { cookieName: SESSION_COOKIE_NAME }),
        clearOAuthCookie(OAUTH_PENDING_COOKIE_NAME, request)
      ]
    }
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
    warning = "AI 추천 호출에 일시적인 오류가 있어 검토된 기본 레시피를 사용했습니다.";
    console.warn("Groq recommendation failed. Using fallback.", sanitizeErrorMessage(error, [process.env.GROQ_API_KEY]));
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

async function createUserSession(user, request, { persistent = true } = {}) {
  const token = createSessionToken();
  const tokenHash = hashSessionToken(token);
  const csrfToken = createCsrfToken();
  const now = new Date();
  const isPersistent = persistent !== false;
  const ttlMs = isPersistent ? SESSION_TTL_MS : TEMP_SESSION_TTL_MS;
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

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
    persistent: isPersistent,
    cookie: serializeSessionCookie(token, request, {
      cookieName: SESSION_COOKIE_NAME,
      ttlMs,
      sessionOnly: !isPersistent
    })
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

function publicUser(user, linkedProviders = []) {
  const consentSource = asObject(user.permissions?.consent);
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: normalizeUserRole(user.role),
    status: normalizeUserStatus(user.status),
    hasPassword: Boolean(user.passwordHash),
    linkedProviders: Array.isArray(linkedProviders) ? linkedProviders : [],
    consent: {
      version: user.privacyConsentVersion || consentSource.version || null,
      privacyConsentAt: user.privacyConsentAt || consentSource.privacyConsentAt || null,
      ageConfirmedAt: user.ageConfirmedAt || consentSource.ageConfirmedAt || null,
      signupProvider: user.signupProvider || consentSource.signupProvider || "email"
    },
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
