/**
 * 프론트엔드 공용 API 클라이언트.
 *
 * 설계 포인트:
 * 1. 분리 출처(GitHub Pages ↔ API 백엔드) 인증을 위해 credentials 옵션을 일관 적용한다.
 * 2. baseUrl이 비어 있으면 선행 '/'를 제거한 상대 경로로 변환해 GitHub Pages 하위 경로에서도
 *    동일하게 동작하도록 한다(기존 me.js의 루트 절대 경로 버그 해결).
 * 3. GET/HEAD 이외 변경 요청에 X-CSRF-Token을 자동 주입하되, options.csrfToken으로 명시적
 *    오버라이드(예: 게스트 병합·회원가입 시 guestCsrfToken, 로그인 시 null)를 지원한다.
 * 4. dedupeGetPaths에 등록된 GET 경로는 동시 다발 호출 시 진행 중인 Promise를 재사용한다.
 */

/**
 * API 기본 URL과 요청 경로를 결합해 환경(단독 서버 / 분리 출처 / 하위 경로)에 맞는 URL을 만든다.
 */
export function resolveApiUrl(baseUrl, requestPath) {
  const value = String(requestPath || "");
  if (/^https?:\/\//i.test(value)) {
    return value;
  }
  const normalizedBase = String(baseUrl || "").replace(/\/+$/, "");
  if (normalizedBase) {
    return `${normalizedBase}${value.startsWith("/") ? value : `/${value}`}`;
  }
  return value.startsWith("/") ? value.slice(1) : value;
}

/**
 * API 오류 객체에서 사용자에게 보여줄 메시지를 추출한다.
 * 세부 오류 배열(details)이 비어 있지 않으면 공백으로 이어 반환하고, 아니면 기본 message를 사용한다.
 */
export function formatApiError(error) {
  const details = Array.isArray(error?.details) ? error.details.filter(Boolean) : [];
  if (details.length > 0) {
    return details.join(" ");
  }
  return error?.message || "요청을 처리하지 못했습니다.";
}

/**
 * JSON 응답 파싱과 오류 정규화, CSRF 헤더 주입, GET 중복 요청 병합을 지원하는 API 클라이언트를 만든다.
 */
export function createApiClient({
  baseUrl = "",
  credentials = "include",
  getCsrfToken,
  dedupeGetPaths = []
} = {}) {
  const dedupedSet = new Set(
    [...dedupeGetPaths].map((entry) => {
      const clean = String(entry || "").split("?")[0];
      return clean.startsWith("/") ? clean : `/${clean}`;
    })
  );
  const pendingGetRequests = new Map();

  function apiUrl(requestPath) {
    return resolveApiUrl(baseUrl, requestPath);
  }

  function canDedupeGet(requestPath) {
    const value = String(requestPath || "");
    if (/^https?:\/\//i.test(value)) {
      return false;
    }
    const clean = value.split("?")[0];
    const normalized = clean.startsWith("/") ? clean : `/${clean}`;
    return dedupedSet.has(normalized);
  }

  async function parseJsonSafely(response) {
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.toLowerCase().includes("json")) {
      return {};
    }
    return response.json().catch(() => ({}));
  }

  async function requestJson(requestUrl, requestOptions) {
    const response = await fetch(requestUrl, requestOptions);
    const data = await parseJsonSafely(response);

    if (!response.ok) {
      const error = new Error(data.error || data.message || `요청 실패 (${response.status})`);
      error.status = response.status;
      error.details = data.details;
      throw error;
    }

    return data;
  }

  async function apiFetch(requestPath, options = {}) {
    const { csrfToken: overrideCsrfToken, ...fetchOptions } = options;
    const method = String(fetchOptions.method || "GET").toUpperCase();
    const headers = new Headers(fetchOptions.headers || {});

    if (fetchOptions.body && !(fetchOptions.body instanceof FormData) && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    // options.csrfToken이 undefined일 때만 getCsrfToken()으로 조회해 null 명시 전달(로그인 등)을 존중한다.
    const csrfToken = overrideCsrfToken === undefined ? getCsrfToken?.() : overrideCsrfToken;
    if (csrfToken && !["GET", "HEAD"].includes(method) && !headers.has("X-CSRF-Token")) {
      headers.set("X-CSRF-Token", csrfToken);
    }

    const requestUrl = apiUrl(requestPath);
    const requestOptions = {
      ...fetchOptions,
      method,
      headers,
      credentials: fetchOptions.credentials || credentials
    };

    if (method === "GET" && !fetchOptions.body && canDedupeGet(requestPath)) {
      const pending = pendingGetRequests.get(requestUrl);
      if (pending) {
        return pending;
      }

      const pendingRequest = requestJson(requestUrl, requestOptions).finally(() => {
        pendingGetRequests.delete(requestUrl);
      });
      pendingGetRequests.set(requestUrl, pendingRequest);
      return pendingRequest;
    }

    return requestJson(requestUrl, requestOptions);
  }

  return { apiUrl, apiFetch };
}
