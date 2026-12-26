/**
 * 공개 개인정보 유출 긴급 통지 배너 모듈 (개인정보 보호법 제34조).
 * 평상시(게시된 유출 공지가 없을 때)에는 배너를 숨겨 두고,
 * 관리자가 긴급 유출 통지를 게시한 경우에만 5대 필수 통지 항목을 화면 상단에 표시한다.
 */

import { escapeHtml, formatDateTime } from "./ui-utils.js";

export async function hydrateSecurityNotices({ container, apiFetch } = {}) {
  if (!container || typeof apiFetch !== "function") {
    return;
  }
  try {
    const data = await apiFetch("/api/notices/security");
    const notices = Array.isArray(data?.notices) ? data.notices : [];
    if (!notices.length) {
      container.hidden = true;
      container.replaceChildren();
      return;
    }
    container.innerHTML = notices
      .map(
        (notice) => `
          <article class="breach-banner-item">
            <div class="breach-banner-head">
              <span class="breach-deadline-badge">긴급 보안 통지</span>
              <h2>${escapeHtml(notice.title)}</h2>
            </div>
            <p>개인정보 보호법 제34조에 따라 개인정보 유출 사실을 알려드립니다. (인지 시각: ${escapeHtml(
              formatDateTime(notice.detectedAt) || notice.detectedAt || "-"
            )})</p>
            <details class="consent-details" open>
              <summary>유출 상세 및 피해 예방 조치 보기</summary>
              <ul>
                <li><strong>유출된 항목</strong>: ${escapeHtml(notice.leakedItems)}</li>
                <li><strong>유출 시점 및 경위</strong>: (${escapeHtml(notice.occurredAt || "조사 중")}) ${escapeHtml(notice.summary)}</li>
                <li><strong>피해 최소화 방법</strong>: ${escapeHtml(notice.mitigationSteps)}</li>
                <li><strong>대응 조치 및 피해 구제 절차</strong>: ${escapeHtml(notice.responseMeasures)}</li>
                <li><strong>담당 부서 및 연락처</strong>: ${escapeHtml(notice.contactInfo)}</li>
              </ul>
            </details>
          </article>
        `
      )
      .join("");
    container.hidden = false;
  } catch {
    container.hidden = true;
  }
}
