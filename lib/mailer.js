// 비밀번호 재설정 이메일 발송 모듈 (외부 패키지 의존성 없음, Node 내장 fetch 사용).
//
// 지원 방식:
//   1) EMAIL_WEBHOOK_URL (+ 선택 EMAIL_WEBHOOK_SECRET Bearer 토큰)
//   2) RESEND_API_KEY (+ 선택 MAIL_FROM)
//   3) 미설정 시 안전하게 { delivered: false, provider: "unconfigured" } 반환
//
// 보안 불변식:
//   - 원문 재설정 토큰 및 resetUrl은 절대 로그에 출력하지 않는다.

function escapeHtmlText(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function isEmailConfigured(env = process.env) {
  return Boolean(
    String(env?.EMAIL_WEBHOOK_URL || "").trim() ||
    String(env?.RESEND_API_KEY || "").trim()
  );
}

export function getEmailProviderName(env = process.env) {
  if (String(env?.EMAIL_WEBHOOK_URL || "").trim()) {
    return "webhook";
  }
  if (String(env?.RESEND_API_KEY || "").trim()) {
    return "resend";
  }
  return "unconfigured";
}

function buildPasswordResetMessage({ displayName, resetUrl, expiresMinutes = 30 }) {
  const safeName = String(displayName || "회원").trim() || "회원";
  const subject = "[냉털] 비밀번호 재설정 안내";
  const text = [
    `${safeName}님, 안녕하세요.`,
    "",
    "냉장고 털기(냉털) 계정의 비밀번호 재설정 요청이 접수되었습니다.",
    `아래 링크를 열어 새 비밀번호를 설정해 주세요. (유효 시간: ${expiresMinutes}분, 1회용)`,
    "",
    resetUrl,
    "",
    "본인이 요청하지 않으셨다면 이 메일을 무시해 주세요. 기존 비밀번호는 변경되지 않습니다."
  ].join("\n");

  const html = [
    `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Malgun Gothic', sans-serif; color: #2a211c; line-height: 1.6; max-width: 520px; margin: 0 auto;">`,
    `<h2 style="color: #d0431a; margin-bottom: 12px;">냉털 비밀번호 재설정</h2>`,
    `<p>${escapeHtmlText(safeName)}님, 안녕하세요.</p>`,
    `<p>비밀번호 재설정 요청이 접수되었습니다. 아래 버튼을 눌러 새 비밀번호를 설정해 주세요.<br>링크는 <strong>${Number(expiresMinutes) || 30}분 동안 1회만</strong> 사용할 수 있습니다.</p>`,
    `<p style="margin: 24px 0;"><a href="${escapeHtmlText(resetUrl)}" style="display: inline-block; padding: 12px 20px; background: #d0431a; color: #ffffff; text-decoration: none; border-radius: 999px; font-weight: 700;">새 비밀번호 설정하기</a></p>`,
    `<p style="font-size: 13px; color: #6f6259;">버튼이 열리지 않으면 아래 주소를 브라우저 주소창에 복사해 붙여 넣어 주세요:<br>${escapeHtmlText(resetUrl)}</p>`,
    `<p style="font-size: 13px; color: #6f6259;">본인이 요청하지 않으셨다면 이 메일을 무시해 주세요.</p>`,
    `</div>`
  ].join("");

  return { subject, text, html };
}

function isPrivateOrLocalHost(hostname) {
  const host = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) {
    return true;
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::"
  ) {
    return true;
  }
  if (/^(?:fc|fd)[0-9a-f]{2}:/i.test(host) || /^fe[89ab][0-9a-f]:/i.test(host)) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 이메일 웹훅 URL의 프로토콜·내부망 SSRF 차단 여부를 검증한다.
 * 프로덕션(NODE_ENV=production 또는 VERCEL=1)에서는 HTTPS 외부 호스트만 허용한다.
 */
export function isAllowedWebhookUrl(rawUrl, env = process.env) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    return false;
  }
  const isDeployed = env?.NODE_ENV === "production" || env?.VERCEL === "1";
  if (isDeployed) {
    if (parsed.protocol !== "https:") {
      return false;
    }
    if (isPrivateOrLocalHost(parsed.hostname)) {
      return false;
    }
  }
  return true;
}

export async function sendPasswordResetEmail(
  { to, displayName, resetUrl, expiresMinutes = 30 },
  { env = process.env, fetchImpl = globalThis.fetch } = {}
) {
  const recipient = String(to || "").trim();
  if (!recipient || !resetUrl) {
    return { delivered: false, provider: "unconfigured", error: "invalid_arguments" };
  }

  const webhookUrl = String(env?.EMAIL_WEBHOOK_URL || "").trim();
  const resendApiKey = String(env?.RESEND_API_KEY || "").trim();
  const message = buildPasswordResetMessage({ displayName, resetUrl, expiresMinutes });

  if (webhookUrl) {
    if (!isAllowedWebhookUrl(webhookUrl, env)) {
      console.warn("[mailer] rejected disallowed webhook URL");
      return { delivered: false, provider: "webhook", error: "invalid_webhook_url" };
    }
    const parsedWebhook = new URL(webhookUrl);
    const headers = { "Content-Type": "application/json" };
    const webhookSecret = String(env?.EMAIL_WEBHOOK_SECRET || "").trim();
    if (webhookSecret) {
      headers.Authorization = `Bearer ${webhookSecret}`;
    }
    try {
      const response = await fetchImpl(parsedWebhook.toString(), {
        method: "POST",
        headers,
        body: JSON.stringify({
          type: "password_reset",
          to: recipient,
          subject: message.subject,
          text: message.text,
          html: message.html,
          resetUrl,
          expiresMinutes: Number(expiresMinutes) || 30
        }),
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) {
        console.warn(`[mailer] webhook delivery failed with status ${response.status}`);
        return { delivered: false, provider: "webhook", status: response.status };
      }
      return { delivered: true, provider: "webhook" };
    } catch {
      console.warn("[mailer] webhook delivery request failed");
      return { delivered: false, provider: "webhook", error: "network_error" };
    }
  }

  if (resendApiKey) {
    const from = String(env?.MAIL_FROM || "").trim() || "냉털 <no-reply@naengteol.app>";
    try {
      const response = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${resendApiKey}`
        },
        body: JSON.stringify({
          from,
          to: [recipient],
          subject: message.subject,
          text: message.text,
          html: message.html
        }),
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) {
        console.warn(`[mailer] resend delivery failed with status ${response.status}`);
        return { delivered: false, provider: "resend", status: response.status };
      }
      return { delivered: true, provider: "resend" };
    } catch {
      console.warn("[mailer] resend delivery request failed");
      return { delivered: false, provider: "resend", error: "network_error" };
    }
  }

  return { delivered: false, provider: "unconfigured" };
}
