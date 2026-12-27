// HTTP 요청·응답, 보안 헤더, CORS/CSRF, 정적 파일 서빙, 요청 제한 및 쿠키 유틸리티
//
// 보안 불변식:
//   - CORS는 와일드카드(*)를 허용하지 않고 동일 출처 또는 정확히 설정된 FRONTEND_ORIGIN만 자격 증명과 함께 허용한다.
//   - 상태 변경 요청(POST/PUT/PATCH/DELETE)은 Sec-Fetch-Site·Origin 검사와 X-CSRF-Token 검증을 거친다.
//   - Vercel 서버리스 환경은 핸들러 호출 전에 스트림을 소비하고 request.body 게터를 제공하므로 스트림·파싱 본문을 모두 처리한다.
//   - 화면과 API가 다른 사이트인 배포(FRONTEND_ORIGIN 설정)에서만 SameSite=None; Secure를 쓴다.
//     같은 사이트 배포(Vercel 기본)는 HTTPS여도 SameSite=Lax; Secure로 두어, 다른 사이트에서 보낸 요청에 쿠키가 실리지 않게 한다.

import { createReadStream, statSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";

const DEFAULT_SESSION_COOKIE_NAME = "fi_session";
const DEFAULT_GUEST_COOKIE_NAME = "fi_guest";
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_GUEST_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RATE_LIMIT_PRUNE_THRESHOLD = 128;

const NOT_FOUND_HUB_HTML =
  "<!doctype html><html lang=\"ko\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>페이지 안내</title><link rel=\"stylesheet\" href=\"/styles.css\"><main class=\"app-shell hub-shell\"><h1>페이지가 이동했습니다</h1><p>원하는 영역을 선택해 계속 이용하세요.</p><nav class=\"app-nav\"><a class=\"nav-link\" href=\"/\">냉장고 털기</a><a class=\"nav-link\" href=\"/tools.html\">생활도구</a><a class=\"nav-link\" href=\"/me.html\">내 정보</a></nav></main></html>";

export const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml; charset=utf-8"
};

export class HttpError extends Error {
  constructor(statusCode, message, details = undefined) {
    super(message);
    this.statusCode = statusCode;
    this.details = details;
  }
}

// 정적 파일 서빙: 레거시 경로 308 리다이렉트(쿼리 유지), 경로 탈출 차단, 확장자별 캐시 정책을 적용한다.
export function serveStatic(requestUrl, response, { publicDir, legacyRedirects, method = "GET" } = {}) {
  const pathname = typeof requestUrl === "string" ? requestUrl : requestUrl.pathname;
  const search = typeof requestUrl === "string" ? "" : requestUrl.search || "";

  const destination = legacyRedirects instanceof Map
    ? legacyRedirects.get(pathname)
    : legacyRedirects?.[pathname];
  if (destination) {
    const [targetPath, fragment = ""] = destination.split("#");
    response.writeHead(308, {
      ...securityHeaders(),
      Location: `${targetPath}${search}${fragment ? `#${fragment}` : ""}`
    });
    response.end();
    return;
  }

  let safePath;
  try {
    safePath = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  } catch {
    sendNotFoundPage(response, method);
    return;
  }

  const resolvedPublicDir = path.resolve(publicDir);
  const requestedPath = path.resolve(resolvedPublicDir, `.${safePath}`);
  const relativePath = path.relative(resolvedPublicDir, requestedPath);
  const fileStat = statSync(requestedPath, { throwIfNoEntry: false });

  if (relativePath.startsWith("..") || path.isAbsolute(relativePath) || !fileStat?.isFile()) {
    sendNotFoundPage(response, method);
    return;
  }

  const extension = path.extname(requestedPath);
  response.writeHead(200, {
    ...securityHeaders(),
    "Content-Type": MIME_TYPES[extension] || "application/octet-stream",
    "Cache-Control": getStaticCacheControl(safePath, extension)
  });

  if (method === "HEAD") {
    response.end();
    return;
  }

  const stream = createReadStream(requestedPath);
  stream.on("error", () => {
    if (!response.writableEnded) {
      response.end();
    }
  });
  stream.pipe(response);
}

function sendNotFoundPage(response, method) {
  response.writeHead(404, {
    ...securityHeaders(),
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(method === "HEAD" ? undefined : NOT_FOUND_HUB_HTML);
}

function getStaticCacheControl(safePath, extension) {
  if (extension === ".webmanifest") {
    return "public, max-age=300";
  }
  if (extension === ".html" || safePath === "/sw.js") {
    return "no-cache";
  }
  return "public, max-age=3600";
}

// 요청 JSON 본문을 크기 제한(maxBytes) 내에서 파싱한다.
// Vercel 런타임은 이미 스트림을 읽어 request.body 게터로 제공하므로 먼저 확인하고, 없을 때만 스트림을 읽는다.
export async function readJson(request, maxBytes = 64_000) {
  if (Number(request.headers["content-length"]) > maxBytes) {
    throw new HttpError(413, "요청 본문이 너무 큽니다.");
  }

  let parsedBody;
  try {
    parsedBody = request.body;
  } catch {
    throw new HttpError(400, "JSON 요청 형식이 올바르지 않습니다.");
  }

  if (parsedBody !== undefined) {
    const text = Buffer.isBuffer(parsedBody)
      ? parsedBody.toString("utf8")
      : typeof parsedBody === "string"
        ? parsedBody
        : JSON.stringify(parsedBody);
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new HttpError(413, "요청 본문이 너무 큽니다.");
    }
    try {
      return text.trim() ? JSON.parse(text) : {};
    } catch {
      throw new HttpError(400, "JSON 요청 형식이 올바르지 않습니다.");
    }
  }

  if (request.readableEnded) {
    return {};
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let overflowed = false;

    request.on("data", (chunk) => {
      if (overflowed) {
        return;
      }
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBytes) {
        overflowed = true;
        chunks.length = 0;
        request.resume();
        reject(new HttpError(413, "요청 본문이 너무 큽니다."));
        return;
      }
      chunks.push(Buffer.from(chunk));
    });

    request.on("end", () => {
      if (overflowed || bytes > maxBytes) {
        return;
      }
      const body = Buffer.concat(chunks).toString("utf8");
      if (!body.trim()) {
        resolve({});
        return;
      }

      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new HttpError(400, "JSON 요청 형식이 올바르지 않습니다."));
      }
    });

    request.on("error", reject);
  });
}

export function sendJson(response, statusCode, payload, extraHeaders = {}) {
  response.writeHead(statusCode, {
    ...securityHeaders(),
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  response.end(JSON.stringify(payload));
}

export function sendRedirect(response, location, extraHeaders = {}) {
  response.writeHead(302, {
    ...securityHeaders(),
    "Cache-Control": "no-store",
    Location: location,
    ...extraHeaders
  });
  response.end();
}

export function securityHeaders() {
  const headers = {
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'"
    ].join("; "),
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()"
  };

  if (process.env.NODE_ENV === "production") {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }

  return headers;
}

// 오류 코드별 안전한 HTTP 응답을 생성한다.
// 내부 오류나 DB 상세 메시지가 클라이언트에 유출되지 않도록 500·503 진단 필드만 정제해 내려보낸다.
export function handleError(
  response,
  error,
  context,
  { isDeployed = process.env.NODE_ENV === "production" || process.env.VERCEL === "1" } = {}
) {
  let serverLogExtra;
  if (error?.code === "DATABASE_DISABLED") {
    error = new HttpError(
      503,
      "지금 운영 중인 버전은 로그인·저장 기능을 쓰지 않습니다. 냉장고 털기 추천과 생활도구는 그대로 쓸 수 있습니다.",
      { code: "DATABASE_DISABLED", retryable: false }
    );
  } else if (error?.code === "DATABASE_SCHEMA_OUTDATED") {
    serverLogExtra = {
      failureKind: error.failureKind,
      target: error.target
    };
    error = new HttpError(
      503,
      "서버 데이터베이스 스키마 점검이 필요합니다. 잠시 후 다시 이용해 주세요.",
      {
        code: "DATABASE_SCHEMA_OUTDATED",
        retryable: false,
        upstreamStatus: error.upstreamStatus,
        upstreamCode: error.upstreamCode
      }
    );
  } else if (error?.code === "DATABASE_UNAVAILABLE") {
    serverLogExtra = {
      upstreamStatus: error.upstreamStatus,
      upstreamCode: error.upstreamCode,
      failureKind: error.failureKind,
      target: error.target
    };
    error = new HttpError(
      503,
      "서버 데이터베이스에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.",
      { code: error.code, retryable: error.retryable, upstreamStatus: error.upstreamStatus }
    );
  }
  if (error instanceof HttpError) {
    const diagnostic = error.statusCode >= 500 ? { ...context, ...error.details } : error.details;
    if (error.statusCode >= 500) {
      console.error(JSON.stringify({ ...diagnostic, ...serverLogExtra, status: error.statusCode }));
    }
    sendJson(response, error.statusCode, {
      error: error.message,
      details: diagnostic
    });
    return;
  }

  console.error(JSON.stringify({ ...context, code: "INTERNAL_ERROR", status: 500 }));
  sendJson(response, 500, {
    error: "Unexpected server error",
    details: { ...context, code: "INTERNAL_ERROR", retryable: false },
    detail: isDeployed ? undefined : error?.message
  });
}

// 상태 변경 API 요청의 Sec-Fetch-Site 및 Origin 헤더가 동일 출처 또는 허용된 FRONTEND_ORIGIN인지 확인한다.
export function assertSafeRequestOrigin(request) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method || "")) {
    return;
  }

  const fetchSite = String(request.headers["sec-fetch-site"] || "");
  const origin = request.headers.origin;
  const configuredFrontendOrigin = getConfiguredFrontendOrigin();
  if (fetchSite && !["same-origin", "same-site", "none"].includes(fetchSite) && origin !== configuredFrontendOrigin) {
    throw new HttpError(403, "허용되지 않은 요청 출처입니다.");
  }

  if (!origin) {
    return;
  }

  const allowedOrigins = new Set();
  const requestOrigin = getRequestOrigin(request);
  if (requestOrigin) {
    allowedOrigins.add(requestOrigin);
  }
  if (configuredFrontendOrigin) {
    allowedOrigins.add(configuredFrontendOrigin);
  }

  if (!allowedOrigins.has(origin)) {
    throw new HttpError(403, "허용되지 않은 요청 출처입니다.");
  }
}

export function applyCors(request, response) {
  const origin = request.headers.origin;
  if (!origin) {
    return;
  }

  if (isSameRequestOrigin(request, origin)) {
    return;
  }

  const configuredFrontendOrigin = getConfiguredFrontendOrigin();
  if (!configuredFrontendOrigin || origin !== configuredFrontendOrigin) {
    throw new HttpError(403, "허용되지 않은 요청 출처입니다.");
  }

  response.setHeader("Access-Control-Allow-Origin", configuredFrontendOrigin);
  response.setHeader("Access-Control-Allow-Credentials", "true");
  response.setHeader("Vary", "Origin");
}

export function isSameRequestOrigin(request, origin) {
  return origin === getRequestOrigin(request);
}

const VALID_HOST_PATTERN = /^(?:\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i;

export function getRequestOrigin(request) {
  const host = String(request?.headers?.host || "").trim();
  if (!host || host.length > 255 || !VALID_HOST_PATTERN.test(host)) {
    return "";
  }
  const secure = request.socket?.encrypted || request.headers["x-forwarded-proto"] === "https";
  return `${secure ? "https" : "http"}://${host}`;
}

function parseStrictHttpOrigin(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return "";
  }
  try {
    const parsed = new URL(raw);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
      return "";
    }
    return parsed.origin;
  } catch {
    return "";
  }
}

/**
 * 비밀번호 재설정 링크·OAuth 콜백 등 보안 민감 URL에 사용할 신뢰 출처를 결정한다.
 * 프로덕션 배포 환경에서는 신뢰 환경변수(APP_BASE_URL/PUBLIC_APP_URL/FRONTEND_ORIGIN/VERCEL_*)를 우선 사용하며,
 * 신뢰 설정이 없는 배포 환경에서는 임의 Host 헤더 주입(Host Header Poisoning)을 차단한다.
 */
export function resolveTrustedAppOrigin(request, env = process.env) {
  for (const candidate of [env?.APP_BASE_URL, env?.PUBLIC_APP_URL, env?.FRONTEND_ORIGIN]) {
    const origin = parseStrictHttpOrigin(candidate);
    if (origin) {
      return origin;
    }
  }

  for (const vercelHost of [env?.VERCEL_PROJECT_PRODUCTION_URL, env?.VERCEL_URL]) {
    const cleaned = String(vercelHost || "")
      .trim()
      .replace(/^https?:\/\//i, "")
      .replace(/\/+$/, "");
    if (cleaned && cleaned.length <= 255 && VALID_HOST_PATTERN.test(cleaned)) {
      return `https://${cleaned}`;
    }
  }

  const isDeployed = env?.NODE_ENV === "production" || env?.VERCEL === "1";
  if (isDeployed) {
    return "";
  }
  return getRequestOrigin(request);
}

export function handleCorsPreflight(request, response) {
  const requestedMethod = String(request.headers["access-control-request-method"] || "").toUpperCase();
  const allowedMethods = ["GET", "POST", "PUT", "PATCH", "DELETE"];
  if (!allowedMethods.includes(requestedMethod)) {
    throw new HttpError(403, "허용되지 않은 CORS 요청 방식입니다.");
  }

  const requestedHeaders = String(request.headers["access-control-request-headers"] || "")
    .split(",")
    .map((header) => header.trim().toLowerCase())
    .filter(Boolean);
  const allowedHeaders = new Set(["content-type", "x-csrf-token"]);
  if (requestedHeaders.some((header) => !allowedHeaders.has(header))) {
    throw new HttpError(403, "허용되지 않은 CORS 요청 헤더입니다.");
  }

  response.writeHead(204, {
    ...securityHeaders(),
    "Access-Control-Allow-Methods": allowedMethods.join(", "),
    "Access-Control-Allow-Headers": [...allowedHeaders].join(", "),
    "Access-Control-Max-Age": "600"
  });
  response.end();
}

export function getConfiguredFrontendOrigin() {
  const configured = String(process.env.FRONTEND_ORIGIN || "").trim();
  if (!configured) {
    return "";
  }
  if (configured === "*") {
    throw new Error("FRONTEND_ORIGIN must be an exact origin, not a wildcard.");
  }

  let url;
  try {
    url = new URL(configured);
  } catch {
    throw new Error("FRONTEND_ORIGIN must be a valid absolute origin.");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("FRONTEND_ORIGIN must contain only an http(s) scheme and host.");
  }
  return url.origin;
}

export function assertCsrf(request, session, errorMessage = "보안 토큰이 만료되었거나 올바르지 않습니다.") {
  const token = String(request.headers["x-csrf-token"] || "");
  const expected = String(session?.csrfToken || "");
  if (!token || !expected) {
    throw new HttpError(403, errorMessage);
  }
  const actualBuf = Buffer.from(token, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    throw new HttpError(403, errorMessage);
  }
}

// 슬라이딩 윈도우 기반 요청 제한기: 만료된 버킷을 주기적으로 정리해 메모리가 무한히 증가하지 않도록 한다.
export function createRateLimiter() {
  const buckets = new Map();

  function pruneExpired(now) {
    for (const [key, entry] of buckets) {
      if (entry.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }

  function enforceKey(key, response, maxRequests, windowMs) {
    const now = Date.now();
    if (buckets.size >= RATE_LIMIT_PRUNE_THRESHOLD) {
      pruneExpired(now);
    }

    const current = buckets.get(key);
    if (!current || current.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }

    current.count += 1;
    if (current.count > maxRequests) {
      sendJson(response, 429, { error: "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요." });
      return false;
    }

    return true;
  }

  function enforce(request, response, bucket, maxRequests, windowMs) {
    return enforceKey(`${bucket}:${getClientIp(request)}`, response, maxRequests, windowMs);
  }

  return {
    enforce,
    enforceKey,
    prune: (now = Date.now()) => pruneExpired(now),
    get size() {
      return buckets.size;
    }
  };
}

const defaultRateLimiter = createRateLimiter();

export function enforceRateLimit(request, response, bucket, maxRequests, windowMs) {
  return defaultRateLimiter.enforce(request, response, bucket, maxRequests, windowMs);
}

// 세션·게스트 쿠키 생성 및 삭제를 하나의 공통 직렬화 규칙으로 처리한다.
export function serializeCookie(name, value, request, { maxAgeSeconds = 0, sameSite, sessionOnly = false } = {}) {
  const secure = isSecureCookieRequired(request);
  const crossSiteFrontend = secure && Boolean(String(process.env.FRONTEND_ORIGIN || "").trim());
  const effectiveSameSite = sameSite || (crossSiteFrontend ? "None" : "Lax");
  const includeMaxAge = !value || !sessionOnly;
  return [
    `${name}=${value ? encodeURIComponent(value) : ""}`,
    "HttpOnly",
    `SameSite=${effectiveSameSite}`,
    "Path=/",
    includeMaxAge ? `Max-Age=${Math.max(0, Math.floor(Number(maxAgeSeconds) || 0))}` : "",
    secure ? "Secure" : ""
  ]
    .filter(Boolean)
    .join("; ");
}

export function serializeSessionCookie(
  token,
  request,
  { cookieName = DEFAULT_SESSION_COOKIE_NAME, ttlMs = DEFAULT_SESSION_TTL_MS, sessionOnly = false } = {}
) {
  return serializeCookie(cookieName, token, request, {
    maxAgeSeconds: Math.floor(ttlMs / 1000),
    sessionOnly
  });
}

export function clearSessionCookie(request, { cookieName = DEFAULT_SESSION_COOKIE_NAME } = {}) {
  return serializeCookie(cookieName, "", request, { maxAgeSeconds: 0 });
}

export function serializeGuestCookie(
  token,
  request,
  { cookieName = DEFAULT_GUEST_COOKIE_NAME, ttlMs = DEFAULT_GUEST_TTL_MS } = {}
) {
  return serializeCookie(cookieName, token, request, { maxAgeSeconds: Math.floor(ttlMs / 1000) });
}

export function clearGuestCookie(request, { cookieName = DEFAULT_GUEST_COOKIE_NAME } = {}) {
  return serializeCookie(cookieName, "", request, { maxAgeSeconds: 0 });
}

export function isSecureCookieRequired(request) {
  return (
    process.env.SESSION_COOKIE_SECURE === "true" ||
    process.env.NODE_ENV === "production" ||
    request.headers["x-forwarded-proto"] === "https"
  );
}

export function parseCookies(headerValue) {
  const cookies = {};
  for (const part of String(headerValue || "").split(";")) {
    const separatorIndex = part.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }
    const key = part.slice(0, separatorIndex).trim();
    const value = part.slice(separatorIndex + 1).trim();
    if (!key) {
      continue;
    }
    try {
      cookies[key] = decodeURIComponent(value);
    } catch {
      cookies[key] = value;
    }
  }
  return cookies;
}

export function getClientIp(request) {
  if (process.env.VERCEL === "1") {
    const vercelForwarded = String(request.headers["x-vercel-forwarded-for"] || "").split(",")[0].trim();
    if (vercelForwarded) {
      return vercelForwarded;
    }
  }
  const forwardedFor = String(request.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwardedFor || request.socket?.remoteAddress || "unknown";
}
