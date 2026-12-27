// 백엔드 공통 순수 유틸리티 모음
// - 외부 의존성 없이 입력 정규화, 방어적 변환, 소유자 검증을 제공한다.

// 일반 객체(배열·null 제외)만 통과시키고 그 외에는 빈 객체를 반환한다.
export function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

// 배열만 통과시키고 그 외에는 빈 배열을 반환한다.
export function asArray(value) {
  return Array.isArray(value) ? value : [];
}

// JSON 직렬화 가능한 값을 깊게 복사한다(undefined는 그대로 반환).
export function cloneJson(value) {
  if (value === undefined) {
    return undefined;
  }
  return JSON.parse(JSON.stringify(value));
}

// 정수 파싱 후 [min, max] 범위로 제한하며, 유효하지 않으면 fallback을 사용한다.
export function clampInt(value, min, max, fallback) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, number));
}

// 제어 문자를 제거하고 공백을 한 칸으로 줄인 뒤 최대 길이로 자른다.
export function normalizeShortText(value, maxLength) {
  const text = String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .replace(/\s+/g, " ");
  return typeof maxLength === "number" ? text.slice(0, maxLength) : text;
}

// 비배열 입력에도 안전하게 공백을 다듬고 중복을 제거해 원래 순서를 유지한다.
export function uniqueValues(values) {
  if (!Array.isArray(values)) {
    return [];
  }
  const seen = new Set();
  const result = [];
  for (const value of values) {
    const normalized = String(value || "").trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

// URL 끝의 불필요한 슬래시를 제거한다.
export function trimTrailingSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}

// 환경변수 등의 불리언 플래그 문자열을 해석하고 비어 있으면 fallback을 반환한다.
export function parseBooleanFlag(value, fallback) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

// 비어 있지 않은 문자열이면 양끝 공백을 제거해 반환하고, 아니면 fallback을 반환한다.
export function asString(value, fallback) {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

// 문자열 배열 항목을 정규화하고 비어 있으면 fallback을 반환한다.
export function asStringArray(value, fallback) {
  if (!Array.isArray(value)) {
    return fallback;
  }
  const normalized = value.map((item) => normalizeShortText(item, 120)).filter(Boolean);
  return normalized.length ? normalized : fallback;
}

// 계정 사용자(userId) 또는 게스트 세션(guestSessionId) 중 정확히 하나의 소유자만 지정됐는지 검증한다.
export function assertOwner({ userId, guestSessionId } = {}) {
  if (Boolean(userId) === Boolean(guestSessionId)) {
    throw new Error("Provide exactly one owner: userId or guestSessionId");
  }
}

// 로그나 경고 출력 전에 URL 쿼리스트링과 비밀값(API 키 등)을 마스킹해 민감정보 유출을 차단한다.
export function sanitizeErrorMessage(error, secretValues = []) {
  let text = String(error?.message ?? error ?? "Unknown error")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  text = text.replace(/(https?:\/\/[^\s?#]+)\?[^\s"']+/gi, "$1?[REDACTED]");

  for (const rawSecret of asArray(secretValues)) {
    const secret = String(rawSecret || "").trim();
    if (secret.length < 6) {
      continue;
    }
    text = text.replaceAll(secret, "[REDACTED]");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      text = text.replaceAll(encoded, "[REDACTED]");
    }
  }

  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}
