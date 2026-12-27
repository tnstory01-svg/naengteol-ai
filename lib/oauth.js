// 간편로그인(OAuth 2.0 + PKCE S256) 코어 모듈 (외부 패키지 의존성 없음).
//
// 지원 제공자: Google · 카카오(Kakao) · 네이버(Naver)
// 보안·개인정보 불변식:
//   - 환경변수 키가 설정된 제공자만 활성화한다(미설정 제공자는 노출하지 않는다).
//   - 상태 쿠키(fi_oauth_state)와 최초 가입 동의 대기 쿠키(fi_oauth_pending)는 HMAC-SHA256 서명 및 10분 만료(exp)로 보호한다.
//   - 외부 OAuth 제공자의 access_token / refresh_token은 최소 프로필 조회 직후 메모리에서 즉시 폐기하며 DB·쿠키에 저장하지 않는다.
//   - 리다이렉트 대상(next)은 같은 사이트 상대 경로만 허용해 오픈 리다이렉트를 차단한다.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { HttpError, resolveTrustedAppOrigin } from "./http.js";
import { normalizeEmail } from "./auth.js";
import { normalizeShortText, trimTrailingSlash } from "./shared.js";

const EPHEMERAL_FALLBACK_SECRET = randomBytes(32).toString("base64url");

export const OAUTH_PROVIDER_DEFS = Object.freeze({
  google: Object.freeze({
    id: "google",
    label: "Google",
    country: "미국 등",
    overseasTransfer: true,
    clientIdEnv: "GOOGLE_CLIENT_ID",
    clientSecretEnv: "GOOGLE_CLIENT_SECRET",
    requireSecret: true,
    authUrlEnv: "GOOGLE_OAUTH_AUTH_URL",
    tokenUrlEnv: "GOOGLE_OAUTH_TOKEN_URL",
    userinfoUrlEnv: "GOOGLE_OAUTH_USERINFO_URL",
    defaultAuthUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    defaultTokenUrl: "https://oauth2.googleapis.com/token",
    defaultUserinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
    scope: "openid email profile",
    usePkce: true,
    extraAuthorizeParams: Object.freeze({ prompt: "select_account" })
  }),
  naver: Object.freeze({
    id: "naver",
    label: "네이버",
    country: "대한민국",
    overseasTransfer: false,
    clientIdEnv: "NAVER_CLIENT_ID",
    clientSecretEnv: "NAVER_CLIENT_SECRET",
    requireSecret: true,
    authUrlEnv: "NAVER_OAUTH_AUTH_URL",
    tokenUrlEnv: "NAVER_OAUTH_TOKEN_URL",
    userinfoUrlEnv: "NAVER_OAUTH_USERINFO_URL",
    defaultAuthUrl: "https://nid.naver.com/oauth2.0/authorize",
    defaultTokenUrl: "https://nid.naver.com/oauth2.0/token",
    defaultUserinfoUrl: "https://openapi.naver.com/v1/nid/me",
    scope: "",
    usePkce: true,
    extraAuthorizeParams: Object.freeze({})
  }),
  kakao: Object.freeze({
    id: "kakao",
    label: "카카오",
    country: "대한민국",
    overseasTransfer: false,
    clientIdEnv: "KAKAO_CLIENT_ID",
    clientSecretEnv: "KAKAO_CLIENT_SECRET",
    requireSecret: false,
    authUrlEnv: "KAKAO_OAUTH_AUTH_URL",
    tokenUrlEnv: "KAKAO_OAUTH_TOKEN_URL",
    userinfoUrlEnv: "KAKAO_OAUTH_USERINFO_URL",
    defaultAuthUrl: "https://kauth.kakao.com/oauth/authorize",
    defaultTokenUrl: "https://kauth.kakao.com/oauth/token",
    defaultUserinfoUrl: "https://kapi.kakao.com/v2/user/me",
    scope: "profile_nickname account_email",
    usePkce: true,
    extraAuthorizeParams: Object.freeze({})
  })
});

export function isValidOAuthProvider(provider) {
  return Object.hasOwn(OAUTH_PROVIDER_DEFS, String(provider || "").toLowerCase());
}

export function getOAuthProviderLabel(provider) {
  const key = String(provider || "").toLowerCase();
  return OAUTH_PROVIDER_DEFS[key]?.label || String(provider || "");
}

export function getOAuthProviderConfig(provider, env = process.env) {
  const key = String(provider || "").toLowerCase();
  const def = OAUTH_PROVIDER_DEFS[key];
  if (!def) {
    return null;
  }
  const clientId = String(env?.[def.clientIdEnv] || "").trim();
  const clientSecret = String(env?.[def.clientSecretEnv] || "").trim();
  if (!clientId) {
    return null;
  }
  if (def.requireSecret && !clientSecret) {
    return null;
  }
  return {
    id: def.id,
    label: def.label,
    country: def.country,
    overseasTransfer: def.overseasTransfer,
    clientId,
    clientSecret,
    authUrl: String(env?.[def.authUrlEnv] || def.defaultAuthUrl).trim(),
    tokenUrl: String(env?.[def.tokenUrlEnv] || def.defaultTokenUrl).trim(),
    userinfoUrl: String(env?.[def.userinfoUrlEnv] || def.defaultUserinfoUrl).trim(),
    scope: def.scope,
    usePkce: def.usePkce,
    extraAuthorizeParams: def.extraAuthorizeParams
  };
}

export function getConfiguredOAuthProviders(env = process.env) {
  return Object.keys(OAUTH_PROVIDER_DEFS)
    .map((id) => getOAuthProviderConfig(id, env))
    .filter(Boolean)
    .map((config) => ({
      id: config.id,
      label: config.label,
      country: config.country,
      overseasTransfer: config.overseasTransfer
    }));
}

export function createPkcePair() {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256"
  };
}

export function createOAuthState() {
  return randomBytes(24).toString("base64url");
}

function resolveSigningSecret(env = process.env) {
  const explicit = String(env?.OAUTH_STATE_SECRET || "").trim();
  if (explicit) {
    return explicit;
  }
  const material = [
    env?.SUPABASE_SERVICE_ROLE_KEY,
    env?.GOOGLE_CLIENT_SECRET,
    env?.KAKAO_CLIENT_SECRET,
    env?.NAVER_CLIENT_SECRET
  ]
    .map((entry) => String(entry || "").trim())
    .filter(Boolean)
    .join("|");
  if (material) {
    return createHash("sha256").update(`naengteol-oauth-signing:${material}`, "utf8").digest("base64url");
  }
  return EPHEMERAL_FALLBACK_SECRET;
}

export function signOAuthPayload(payload, { ttlSeconds = 600, env = process.env } = {}) {
  const exp = Math.floor(Date.now() / 1000) + Math.max(30, Math.floor(Number(ttlSeconds) || 600));
  const body = Buffer.from(JSON.stringify({ ...payload, exp }), "utf8").toString("base64url");
  const sig = createHmac("sha256", resolveSigningSecret(env)).update(body, "utf8").digest("base64url");
  return `${body}.${sig}`;
}

export function verifyOAuthPayload(token, { env = process.env, nowSeconds = Math.floor(Date.now() / 1000) } = {}) {
  const text = String(token || "");
  const dot = text.indexOf(".");
  if (dot <= 0 || dot === text.length - 1 || text.indexOf(".", dot + 1) !== -1) {
    return null;
  }
  const body = text.slice(0, dot);
  const providedSig = text.slice(dot + 1);
  const expectedSig = createHmac("sha256", resolveSigningSecret(env)).update(body, "utf8").digest("base64url");
  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object" || typeof parsed.exp !== "number" || parsed.exp <= nowSeconds) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function constantTimeEqualText(left, right) {
  const a = Buffer.from(String(left || ""), "utf8");
  const b = Buffer.from(String(right || ""), "utf8");
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/**
 * 같은 사이트 안의 안전한 상대 경로만 허용한다(오픈 리다이렉트 차단).
 */
export function sanitizeReturnPath(value, fallback = "/") {
  const raw = String(value || "").trim();
  if (!raw || raw.length > 500 || /[\u0000-\u001f\u007f\\]/.test(raw)) {
    return fallback;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//")) {
    return fallback;
  }
  try {
    const base = new URL("https://naengteol.local/");
    const resolved = new URL(raw, base);
    if (resolved.origin !== base.origin) {
      return fallback;
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return fallback;
  }
}

export function buildOAuthCallbackUrl(request, provider, env = process.env) {
  const origin = trimTrailingSlash(resolveTrustedAppOrigin(request, env));
  if (!origin) {
    throw new HttpError(500, "간편로그인 콜백 주소를 확인할 수 없습니다.");
  }
  return `${origin}/api/auth/oauth/${encodeURIComponent(provider)}/callback`;
}

export function buildAuthorizeUrl({ provider, state, codeChallenge, redirectUri, env = process.env }) {
  const config = getOAuthProviderConfig(provider, env);
  if (!config) {
    throw new HttpError(404, "설정되지 않은 간편로그인 제공자입니다.");
  }
  const url = new URL(config.authUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  if (config.scope) {
    url.searchParams.set("scope", config.scope);
  }
  if (config.usePkce && codeChallenge) {
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
  }
  for (const [key, value] of Object.entries(config.extraAuthorizeParams || {})) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function normalizeProviderProfile(provider, rawProfile) {
  const data = rawProfile && typeof rawProfile === "object" ? rawProfile : {};
  if (provider === "google") {
    const providerUserId = normalizeShortText(data.sub, 160);
    const email = normalizeEmail(data.email || "");
    const emailVerified = Boolean(email && data.email_verified === true);
    const displayName = normalizeShortText(data.name || data.given_name || (email ? email.split("@")[0] : ""), 80);
    return { provider, providerUserId, email, emailVerified, displayName };
  }
  if (provider === "kakao") {
    const account = data.kakao_account && typeof data.kakao_account === "object" ? data.kakao_account : {};
    const profile = account.profile && typeof account.profile === "object" ? account.profile : {};
    const properties = data.properties && typeof data.properties === "object" ? data.properties : {};
    const providerUserId = normalizeShortText(data.id != null ? String(data.id) : "", 160);
    const email = normalizeEmail(account.email || "");
    const emailVerified = Boolean(email && account.is_email_valid !== false && account.is_email_verified === true);
    const displayName = normalizeShortText(
      profile.nickname || properties.nickname || (email ? email.split("@")[0] : ""),
      80
    );
    return { provider, providerUserId, email, emailVerified, displayName };
  }
  if (provider === "naver") {
    const inner = data.response && typeof data.response === "object" ? data.response : data;
    const providerUserId = normalizeShortText(inner.id != null ? String(inner.id) : "", 160);
    const email = normalizeEmail(inner.email || "");
    const emailVerified = Boolean(email);
    const displayName = normalizeShortText(
      inner.nickname || inner.name || (email ? email.split("@")[0] : ""),
      80
    );
    return { provider, providerUserId, email, emailVerified, displayName };
  }
  return { provider, providerUserId: "", email: "", emailVerified: false, displayName: "" };
}

/**
 * 인가 코드(code)와 PKCE verifier로 제공자 토큰을 교환해 최소 프로필만 조회한 뒤 토큰은 즉시 폐기한다.
 */
export async function exchangeCodeForProfile({
  provider,
  code,
  codeVerifier,
  state,
  redirectUri,
  env = process.env,
  fetchImpl = globalThis.fetch
}) {
  const config = getOAuthProviderConfig(provider, env);
  if (!config) {
    throw new HttpError(404, "설정되지 않은 간편로그인 제공자입니다.");
  }

  const tokenParams = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.clientId,
    redirect_uri: redirectUri,
    code: String(code || "")
  });
  if (config.clientSecret) {
    tokenParams.set("client_secret", config.clientSecret);
  }
  if (config.usePkce && codeVerifier) {
    tokenParams.set("code_verifier", codeVerifier);
  }
  if (provider === "naver" && state) {
    tokenParams.set("state", state);
  }

  let tokenResponse;
  try {
    tokenResponse = await fetchImpl(config.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: tokenParams.toString(),
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw new HttpError(502, `${config.label} 인증 서버와 통신하지 못했습니다. 잠시 후 다시 시도해 주세요.`);
  }

  const tokenBody = await tokenResponse.json().catch(() => ({}));
  const accessToken = typeof tokenBody?.access_token === "string" ? tokenBody.access_token.trim() : "";
  if (!tokenResponse.ok || !accessToken) {
    throw new HttpError(502, `${config.label} 로그인 토큰 확인에 실패했습니다. 다시 시도해 주세요.`);
  }

  let profileResponse;
  try {
    profileResponse = await fetchImpl(config.userinfoUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw new HttpError(502, `${config.label} 사용자 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.`);
  }

  const rawProfile = await profileResponse.json().catch(() => ({}));
  if (!profileResponse.ok) {
    throw new HttpError(502, `${config.label} 사용자 정보를 확인하지 못했습니다.`);
  }

  const normalized = normalizeProviderProfile(provider, rawProfile);
  if (!normalized.providerUserId) {
    throw new HttpError(502, `${config.label} 계정 식별 정보를 받지 못했습니다.`);
  }
  return normalized;
}
