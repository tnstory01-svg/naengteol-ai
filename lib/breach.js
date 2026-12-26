// 개인정보 유출 72시간 통지·신고(개인정보 보호법 제34조) 도메인 유틸리티
//
// 법적 기준:
//   - 제34조 제1항: 유출 인지 시 72시간 이내 정보주체에게 5대 필수 항목 통지
//     (1) 유출 항목 (2) 유출 시점·경위 (3) 피해 최소화 방법 (4) 대응 조치 및 피해 구제 절차 (5) 담당 부서·연락처
//   - 제34조 제3항·시행령 제40조: 1,000명 이상 유출, 민감·고유식별정보 유출, 또는 외부 불법 접근에 의한 유출 시
//     72시간 이내 개인정보보호위원회 또는 한국인터넷진흥원(KISA) 신고 의무

import { HttpError } from "./http.js";
import { asObject, clampInt, normalizeShortText } from "./shared.js";

export const BREACH_DEADLINE_HOURS = 72;
export const BREACH_DEADLINE_MS = BREACH_DEADLINE_HOURS * 60 * 60 * 1000;
export const BREACH_STATUSES = new Set(["investigating", "notified", "reported", "resolved"]);
export const AUTHORITY_REPORT_PORTAL_URL = "https://www.privacy.go.kr";
export const KISA_BREACH_PHONE = "118";

function normalizeLongText(value, maxLength) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim()
    .slice(0, maxLength);
}

function normalizeIsoTimestamp(value, fallbackIso = null, fieldName = "시각") {
  if (value === undefined || value === null || String(value).trim() === "") {
    return fallbackIso;
  }
  const date = new Date(String(value).trim());
  if (Number.isNaN(date.getTime())) {
    throw new HttpError(400, `${fieldName} 형식이 올바르지 않습니다.`);
  }
  return date.toISOString();
}

export function computeBreachDeadline(detectedAtIso, nowMs = Date.now()) {
  const detectedDate = new Date(detectedAtIso);
  const detectedMs = Number.isNaN(detectedDate.getTime()) ? nowMs : detectedDate.getTime();
  const deadlineMs = detectedMs + BREACH_DEADLINE_MS;
  const remainingMs = deadlineMs - nowMs;
  return {
    detectedAt: new Date(detectedMs).toISOString(),
    deadlineAt: new Date(deadlineMs).toISOString(),
    remainingMs,
    remainingHours: Number((remainingMs / (60 * 60 * 1000)).toFixed(1)),
    overdue: remainingMs < 0
  };
}

export function isAuthorityReportRequired(incident) {
  return Number(incident?.affectedUserCount || 0) >= 1000 || Boolean(incident?.involvesSensitiveOrExternalAttack);
}

export function normalizeBreachCreatePayload(payload, { defaultAffectedCount = 0, nowIso = new Date().toISOString() } = {}) {
  const source = asObject(payload);
  const title = normalizeShortText(source.title, 160);
  const leakedItems = normalizeLongText(source.leakedItems, 400);
  const summary = normalizeLongText(source.summary, 1000);
  if (!title || !leakedItems || !summary) {
    throw new HttpError(400, "사고 제목, 유출 항목, 유출 경위를 모두 입력해 주세요.");
  }

  const detectedAt = normalizeIsoTimestamp(source.detectedAt, nowIso, "유출 인지 시각");
  const { deadlineAt } = computeBreachDeadline(detectedAt);
  const occurredAt = normalizeShortText(source.occurredAt, 120) || "조사 중(확인 즉시 갱신)";
  const mitigationSteps =
    normalizeLongText(source.mitigationSteps, 1000) ||
    "동일하거나 유사한 비밀번호를 사용하는 다른 서비스의 비밀번호를 즉시 변경하고, 의심스러운 이메일·링크를 주의해 주세요.";
  const responseMeasures =
    normalizeLongText(source.responseMeasures, 1000) ||
    "원인 경로 차단, 전체 활성 세션 강제 재인증 및 취약점 긴급 점검을 진행하고 있으며 추가 피해 확인 시 즉시 안내드리겠습니다.";
  const contactInfo =
    normalizeShortText(source.contactInfo, 300) ||
    "냉장고 털기 개인정보 보호 담당 (https://github.com/tnstory01-svg/naengteol-ai/issues / 개인정보침해신고센터 118)";
  const hasExplicitCount =
    source.affectedUserCount !== undefined &&
    source.affectedUserCount !== null &&
    String(source.affectedUserCount).trim() !== "";
  const affectedUserCount = hasExplicitCount
    ? clampInt(source.affectedUserCount, 0, 100_000_000, 0)
    : Math.max(0, Number(defaultAffectedCount) || 0);
  const involvesSensitiveOrExternalAttack = Boolean(source.involvesSensitiveOrExternalAttack);
  const publishNotice = Boolean(source.publishNotice);

  return {
    title,
    detectedAt,
    deadlineAt,
    occurredAt,
    leakedItems,
    summary,
    mitigationSteps,
    responseMeasures,
    contactInfo,
    affectedUserCount,
    involvesSensitiveOrExternalAttack,
    publishNotice,
    status: publishNotice ? "notified" : "investigating",
    notifiedUsersAt: publishNotice ? nowIso : null,
    reportedToAuthorityAt: null
  };
}

export function normalizeBreachPatchPayload(payload, { nowIso = new Date().toISOString() } = {}) {
  const source = asObject(payload);
  const patch = {};

  if (Object.hasOwn(source, "title")) {
    const title = normalizeShortText(source.title, 160);
    if (!title) throw new HttpError(400, "사고 제목을 입력해 주세요.");
    patch.title = title;
  }
  if (Object.hasOwn(source, "leakedItems")) {
    const leakedItems = normalizeLongText(source.leakedItems, 400);
    if (!leakedItems) throw new HttpError(400, "유출 항목을 입력해 주세요.");
    patch.leakedItems = leakedItems;
  }
  if (Object.hasOwn(source, "summary")) {
    const summary = normalizeLongText(source.summary, 1000);
    if (!summary) throw new HttpError(400, "유출 경위를 입력해 주세요.");
    patch.summary = summary;
  }
  if (Object.hasOwn(source, "occurredAt")) {
    patch.occurredAt = normalizeShortText(source.occurredAt, 120) || "조사 중(확인 즉시 갱신)";
  }
  if (Object.hasOwn(source, "mitigationSteps")) {
    patch.mitigationSteps = normalizeLongText(source.mitigationSteps, 1000);
  }
  if (Object.hasOwn(source, "responseMeasures")) {
    patch.responseMeasures = normalizeLongText(source.responseMeasures, 1000);
  }
  if (Object.hasOwn(source, "contactInfo")) {
    patch.contactInfo = normalizeShortText(source.contactInfo, 300);
  }
  if (Object.hasOwn(source, "affectedUserCount")) {
    patch.affectedUserCount = clampInt(source.affectedUserCount, 0, 100_000_000, 0);
  }
  if (Object.hasOwn(source, "involvesSensitiveOrExternalAttack")) {
    patch.involvesSensitiveOrExternalAttack = Boolean(source.involvesSensitiveOrExternalAttack);
  }
  if (Object.hasOwn(source, "publishNotice")) {
    patch.publishNotice = Boolean(source.publishNotice);
  }
  if (Object.hasOwn(source, "status")) {
    const status = String(source.status || "").trim().toLowerCase();
    if (!BREACH_STATUSES.has(status)) {
      throw new HttpError(400, "유효하지 않은 유출 사고 상태입니다.");
    }
    patch.status = status;
  }
  if (source.markUsersNotified === true) {
    patch.notifiedUsersAt = nowIso;
    if (!patch.status) {
      patch.status = "notified";
    }
  } else if (Object.hasOwn(source, "notifiedUsersAt")) {
    patch.notifiedUsersAt = normalizeIsoTimestamp(source.notifiedUsersAt, null, "이용자 통지 시각");
  }
  if (source.markAuthorityReported === true) {
    patch.reportedToAuthorityAt = nowIso;
    if (!patch.status) {
      patch.status = "reported";
    }
  } else if (Object.hasOwn(source, "reportedToAuthorityAt")) {
    patch.reportedToAuthorityAt = normalizeIsoTimestamp(source.reportedToAuthorityAt, null, "당국 신고 시각");
  }

  if (Object.keys(patch).length === 0) {
    throw new HttpError(400, "변경할 항목이 없습니다.");
  }

  patch.updatedAt = nowIso;
  return patch;
}

export function buildUserNoticeTemplate(incident) {
  return [
    `[개인정보 유출 통지] ${incident.title}`,
    "",
    "안녕하세요, 냉장고 털기(자취생의 모든것)입니다.",
    "「개인정보 보호법」 제34조 제1항에 따라 아래와 같이 개인정보 유출 사실을 알려드립니다.",
    "",
    `1. 유출된 개인정보 항목: ${incident.leakedItems}`,
    `2. 유출 시점 및 경위: (${incident.occurredAt}) ${incident.summary}`,
    `3. 피해 최소화를 위해 이용자께서 취하실 조치: ${incident.mitigationSteps}`,
    `4. 서비스 대응 조치 및 피해 구제 절차: ${incident.responseMeasures}`,
    `5. 담당 부서 및 연락처: ${incident.contactInfo}`,
    "",
    `유출 인지 시각: ${incident.detectedAt}`,
    "개인정보 침해 상담: 개인정보침해신고센터(118) / 개인정보분쟁조정위원회(1833-6972)"
  ].join("\n");
}

export function buildAuthorityReportDraft(incident) {
  const deadline = computeBreachDeadline(incident.detectedAt);
  const required = isAuthorityReportRequired(incident);
  const reason =
    Number(incident.affectedUserCount || 0) >= 1000
      ? "유출 규모 1,000명 이상"
      : incident.involvesSensitiveOrExternalAttack
        ? "외부 불법 접근 또는 민감·고유식별정보 관련 유출"
        : "법정 의무 기준 미만(자진 신고·내부 기록용)";

  return [
    "[개인정보 유출 72시간 신고 초안 — 개인정보보호위원회 / KISA]",
    `신고 포털: ${AUTHORITY_REPORT_PORTAL_URL} (전화 상담: ${KISA_BREACH_PHONE})`,
    `서비스명: 냉장고 털기 (naengteol-ai)`,
    `사고 제목: ${incident.title}`,
    `유출 인지 시각: ${deadline.detectedAt}`,
    `72시간 법정 마감 시각: ${deadline.deadlineAt}`,
    `추정 피해 이용자 수: ${Number(incident.affectedUserCount || 0).toLocaleString("ko-KR")}명`,
    `법정 신고 의무 판정: ${required ? "신고 필수" : "자진 신고 검토"} (${reason})`,
    `1) 유출 항목: ${incident.leakedItems}`,
    `2) 유출 추정 시점 및 경위: (${incident.occurredAt}) ${incident.summary}`,
    `3) 이용자 피해 최소화 조치 안내: ${incident.mitigationSteps}`,
    `4) 긴급 대응 및 재발 방지 조치: ${incident.responseMeasures}`,
    `5) 담당자/연락처: ${incident.contactInfo}`,
    `이용자 통지 완료 시각: ${incident.notifiedUsersAt || "미완료"}`,
    `당국 신고 완료 시각: ${incident.reportedToAuthorityAt || "미완료"}`
  ].join("\n");
}

export function enrichBreachIncident(incident, nowMs = Date.now()) {
  const deadline = computeBreachDeadline(incident.detectedAt, nowMs);
  return {
    ...incident,
    deadlineAt: incident.deadlineAt || deadline.deadlineAt,
    remainingMs: deadline.remainingMs,
    remainingHours: deadline.remainingHours,
    overdue: deadline.overdue && !incident.reportedToAuthorityAt && !incident.notifiedUsersAt,
    authorityReportRequired: isAuthorityReportRequired(incident),
    authorityPortalUrl: AUTHORITY_REPORT_PORTAL_URL,
    kisaPhone: KISA_BREACH_PHONE,
    userNoticeTemplate: buildUserNoticeTemplate(incident),
    authorityReportDraft: buildAuthorityReportDraft(incident)
  };
}

export function toPublicBreachNotice(incident) {
  return {
    id: incident.id,
    title: incident.title,
    detectedAt: incident.detectedAt,
    occurredAt: incident.occurredAt,
    leakedItems: incident.leakedItems,
    summary: incident.summary,
    mitigationSteps: incident.mitigationSteps,
    responseMeasures: incident.responseMeasures,
    contactInfo: incident.contactInfo,
    updatedAt: incident.updatedAt || incident.createdAt
  };
}
