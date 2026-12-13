/**
 * 여러 페이지(app.js, me.js 및 도구·도감 화면)에서 함께 쓰는 UI 유틸리티 모듈.
 * 문자열 이스케이프, 날짜·금액 포맷, 폼/상태 메시지 제어, 애니메이션 및 스크롤 보조를 제공한다.
 */

/* ───────────── 문자열 정규화 및 HTML 이스케이프 ───────────── */

const DIFFICULTY_LABELS = Object.freeze({
  easy: "쉬움",
  medium: "보통",
  hard: "어려움"
});

/**
 * HTML 본문 삽입 전 특수문자를 이스케이프한다.
 */
export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

/**
 * HTML 속성 값 삽입 전 백틱(`)까지 포함해 이스케이프한다.
 */
export function escapeAttr(value) {
  return escapeHtml(value).replaceAll("`", "&#096;");
}

/**
 * 배열에서 공백을 정리하고 중복 없는 문자열 목록만 추려 반환한다.
 */
export function uniqueValues(values) {
  const list = Array.isArray(values) ? values : [];
  return [...new Set(list.map((value) => String(value ?? "").trim()).filter(Boolean))];
}

/**
 * 제어 문자를 제거하고 연속 공백을 하나로 줄여 다듬는다.
 * maxLength가 양수일 때만 길이를 자른다.
 */
export function normalizeText(value, maxLength = 0) {
  const normalized = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .replace(/\s+/g, " ");
  return maxLength > 0 ? normalized.slice(0, maxLength) : normalized;
}

/**
 * 난이도 코드를 화면 표시용 한글 라벨로 변환한다.
 */
export function difficultyLabel(value) {
  return DIFFICULTY_LABELS[value] || "쉬움";
}

/* ───────────── 날짜 · 금액 · 멱등성 키 포맷 ───────────── */

/**
 * YYYY-MM-DD 또는 날짜 문자열을 한국어 월/일 형식으로 변환한다.
 * 해석할 수 없는 값이면 빈 문자열을 반환한다.
 */
export function formatDate(value) {
  if (!value) {
    return "";
  }
  const raw = String(value).trim();
  // YYYY-MM-DD 형식은 UTC 오프셋으로 날짜가 하루 밀리지 않게 로컬 자정으로 파싱한다.
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toLocaleDateString("ko-KR", {
    month: "short",
    day: "numeric"
  });
}

/**
 * ISO 타임스탬프를 한국어 월/일 시:분 형식으로 변환한다.
 * 잘못된 날짜 값이면 빈 문자열을 반환한다.
 */
export function formatDateTime(value) {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toLocaleString("ko-KR", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

/**
 * 숫자 금액을 한국 원화 표기(예: 8,500원)로 변환한다.
 */
export function formatKrw(value) {
  const amount = Number(value);
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  return `${safeAmount.toLocaleString("ko-KR")}원`;
}

/**
 * 비보안(HTTP) 환경 등 crypto.randomUUID가 없는 브라우저에서도 예외 없이 멱등성 키를 만든다.
 */
export function freshKey() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/* ───────────── 폼 · 상태 메시지 · 기록 스냅샷 ───────────── */

/**
 * 상태 안내 영역의 문구, 숨김(.hidden), 오류(.error), 접근성 role을 일관되게 갱신한다.
 */
export function setStatusMessage(element, text, isError = false, { alertOnError = false } = {}) {
  if (!element) {
    return;
  }
  const message = String(text ?? "");
  element.textContent = message;
  element.classList.toggle("hidden", !message);
  element.classList.toggle("error", Boolean(isError));
  if (alertOnError) {
    element.setAttribute("role", isError ? "alert" : "status");
  }
}

/**
 * 폼 전송 중 입력 필드를 잠그고 제출 버튼 문구를 임시 변경했다가 복원한다.
 * 주의: 비활성화된 필드는 FormData에서 제외되므로 payload 추출 후 호출해야 한다.
 */
export function setFormLoading(form, isLoading, loadingLabel = "처리 중") {
  if (!form) {
    return;
  }
  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton && loadingLabel) {
    submitButton.dataset.defaultLabel ||= submitButton.textContent;
    submitButton.textContent = isLoading ? loadingLabel : submitButton.dataset.defaultLabel;
  }
  form.querySelectorAll("input, select, textarea, button").forEach((element) => {
    element.disabled = Boolean(isLoading);
  });
}

/**
 * 폼의 입력 값을 일반 객체({ name: value })로 추출한다.
 */
export function formPayload(form) {
  return Object.fromEntries(new FormData(form).entries());
}

/**
 * 메뉴 선택 기록(로컬 DB snapshot / Supabase recipeSnapshot)과 구형 추천 로그 형식을 통합 파싱한다.
 */
export function parseHistorySnapshot(entry) {
  const record = entry || {};
  const snapshot = record.recipeSnapshot || record.snapshot || {};
  const legacyNames = Array.isArray(record.recipeNames) && record.recipeNames.length
    ? record.recipeNames.join(", ")
    : "";
  const title = snapshot.title || snapshot.name || legacyNames || record.recipeName || record.recipeId || "";
  const savings = record.realizedSavings ?? record.bestSavings ?? record.estimatedSavings ?? snapshot.estimatedSavings ?? 0;
  return {
    snapshot,
    title,
    savings
  };
}

/* ───────────── 되돌리기 · 한 번만 보는 안내 · 이 기기에 기억 ───────────── */

/**
 * 지운 직후 안내 문구 옆에 "되돌리기" 버튼을 붙인다. 실수로 지운 것을 한 번에 되살린다(오류 예방).
 * 다른 안내가 같은 자리를 덮어쓰면(textContent) 버튼도 함께 사라진다.
 */
export function showUndoMessage(element, text, onUndo, { label = "되돌리기" } = {}) {
  showActionMessage(element, text, onUndo, { label, className: "undo-button" });
}

/**
 * 안내 문구 옆에 한 번 누르면 되는 제안 버튼을 붙인다(예: 권장 소비 기한 "넣기").
 * 무시해도 아무 일도 일어나지 않는다. 고르기를 강요하지 않는 제안이다.
 */
export function showActionMessage(element, text, onAction, { label, className = "undo-button" } = {}) {
  if (!element) {
    return;
  }
  const copy = document.createElement("span");
  copy.textContent = `${text} `;
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  button.addEventListener("click", () => {
    element.replaceChildren();
    element.classList.add("hidden");
    onAction();
  }, { once: true });
  element.replaceChildren(copy, button);
  element.classList.remove("hidden", "error");
}

/**
 * 같은 안내를 이 브라우저에서 처음 한 번만 보여 주기 위한 확인. 처음이면 true를 돌려주고 기록한다.
 * 저장소를 못 쓰면(사생활 보호 모드 등) 매번 처음으로 본다.
 */
export function isFirstTime(key) {
  try {
    if (globalThis.localStorage.getItem(key)) {
      return false;
    }
    globalThis.localStorage.setItem(key, "1");
  } catch {
    // 저장소를 쓸 수 없어도 안내는 보여 준다.
  }
  return true;
}

/**
 * 이 브라우저에 저장한 JSON 값을 읽는다. 없거나 깨졌으면 fallback을 돌려준다.
 */
export function readLocalJson(key, fallback = null) {
  try {
    const raw = globalThis.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * 값을 이 브라우저에 JSON으로 저장한다. 저장소를 못 써도 화면 동작은 멈추지 않는다.
 */
export function writeLocalJson(key, value) {
  try {
    globalThis.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/**
 * 이 탭(세션)에만 남기는 JSON 값을 읽는다. 다른 화면에 다녀와도 이어지게 할 때 쓴다.
 */
export function readSessionJson(key, fallback = null) {
  try {
    const raw = globalThis.sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * 값을 이 탭(세션)에만 JSON으로 저장한다. 저장소를 못 써도 화면 동작은 멈추지 않는다.
 */
export function writeSessionJson(key, value) {
  try {
    globalThis.sessionStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/**
 * 소비 기한(YYYY-MM-DD)까지 남은 날 수. 오늘이면 0, 지났으면 음수, 날짜가 없거나 잘못됐으면 null.
 */
export function daysUntil(value, now = new Date()) {
  const raw = String(value ?? "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return null;
  }
  const target = new Date(`${raw}T00:00:00`);
  if (Number.isNaN(target.getTime())) {
    return null;
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

/**
 * 남은 날 수를 사람이 읽는 말로 바꾼다(기한 지남 · 오늘까지 · 내일까지 · D-3).
 */
export function dueLabel(days) {
  if (days === null || days === undefined) {
    return "";
  }
  if (days < 0) {
    return "기한 지남";
  }
  if (days === 0) {
    return "오늘까지";
  }
  if (days === 1) {
    return "내일까지";
  }
  return `D-${days}`;
}

/**
 * "계란, 김치\n밥" 같은 입력을 공백 정리·중복 제거된 재료 이름 배열로 나눈다.
 */
export function splitIngredientText(value) {
  return uniqueValues(String(value ?? "").split(/[,\n]/));
}

/* ───────────── 애니메이션 및 스크롤 보조 ───────────── */

/**
 * 같은 요소에서 CSS 등장 애니메이션을 다시 재생한다.
 * 사용자가 동작 줄이기(reduced motion)를 선호하면 클래스를 재추가하지 않는다.
 */
export function replayAnimation(element, className, prefersReducedMotion = false) {
  if (!element || !className) {
    return;
  }
  element.classList.remove(className);
  if (prefersReducedMotion) {
    return;
  }
  void element.offsetWidth;
  element.classList.add(className);
}

/**
 * 다음 단계 요소가 뷰포트 상단에서 멀리 떨어져 있으면 화면 안으로 부드럽게 스크롤한다.
 */
export function scrollToStep(element, prefersReducedMotionOrOptions = false) {
  if (!element || element.hidden) {
    return;
  }
  const options = typeof prefersReducedMotionOrOptions === "boolean"
    ? { prefersReducedMotion: prefersReducedMotionOrOptions }
    : (prefersReducedMotionOrOptions || {});
  const {
    force = false,
    prefersReducedMotion = globalThis.window?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
  } = options;

  const rect = element.getBoundingClientRect();
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  const comfortablyVisible = rect.top >= 0 && rect.top < viewportHeight * 0.55;
  if (!force && comfortablyVisible) {
    return;
  }
  element.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
}
