import { describe, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleRequest } from "../server.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const publicDir = path.join(root, "public");

describe("Korean PIPA (개인정보 보호법) disclosure and consent contracts", () => {
  test("privacy.html contains all legally required PIPA disclosures and is CSP-safe", async () => {
    const html = await readFile(path.join(publicDir, "privacy.html"), "utf8");
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i, "privacy.html must not contain inline scripts");
    assert.doesNotMatch(html, /<style\b/i, "privacy.html must not contain inline style tags");
    assert.doesNotMatch(html, /\bstyle=/i, "privacy.html must not contain inline style attributes");

    const requiredSections = [
      "개인정보 처리방침",
      "제1조 (개인정보의 처리 목적)",
      "제2조 (처리하는 개인정보 항목 및 수집 방법)",
      "제3조 (개인정보의 처리 및 보유 기간)",
      "제4조 (개인정보의 파기 절차 및 방법)",
      "제5조 (개인정보의 제3자 제공)",
      "제6조 (개인정보 처리 위탁 및 국외 이전)",
      "제7조 (만 14세 미만 아동의 개인정보 처리 제한)",
      "제8조 (정보주체의 권리·의무 및 행사 방법)",
      "제9조 (자동 수집 장치의 설치·운영 및 거부에 관한 사항)",
      "제10조 (개인정보의 안전성 확보 조치)",
      "제11조 (개인정보 보호책임자 및 권익침해 구제방법)",
      "제12조 (개인정보 유출 시 72시간 내 통지 및 신고)",
      "제13조 (개인정보 처리방침 변경 이력)",
      "2026년 12월 27일",
      "72시간",
      "Vercel Inc.",
      "Supabase Inc.",
      "Google LLC",
      "주식회사 카카오",
      "네이버 주식회사",
      "fi_oauth_state",
      "fi_oauth_pending",
      "내 데이터 다운로드",
      "즉시 폐기",
      "1833-6972",
      "118"
    ];
    for (const token of requiredSections) {
      assert.ok(html.includes(token), `privacy.html missing required disclosure: ${token}`);
    }
  });

  test("all primary HTML pages expose persistent links to privacy.html and terms.html", async () => {
    for (const pageName of ["index.html", "me.html", "tools.html", "ingredients.html", "ingredient.html", "privacy.html", "terms.html"]) {
      const html = await readFile(path.join(publicDir, pageName), "utf8");
      assert.ok(html.includes('href="./privacy.html"'), `${pageName} must link to ./privacy.html`);
      assert.ok(html.includes('href="./terms.html"'), `${pageName} must link to ./terms.html`);
    }
  });

  test("terms.html is CSP-safe and discloses food safety, savings disclaimer, and social login rules", async () => {
    const html = await readFile(path.join(publicDir, "terms.html"), "utf8");
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
    assert.doesNotMatch(html, /<style\b/i);
    assert.doesNotMatch(html, /\bstyle=/i);
    for (const token of ["서비스 이용약관", "간편로그인", "만 14세 이상", "참고용 정보", "회원 탈퇴"]) {
      assert.ok(html.includes(token), `terms.html missing: ${token}`);
    }
  });

  test("me.html and index.html provide consent, OAuth consent, linking, export, social-only self-delete, and breach controls", async () => {
    const meHtml = await readFile(path.join(publicDir, "me.html"), "utf8");
    const indexHtml = await readFile(path.join(publicDir, "index.html"), "utf8");
    assert.ok(meHtml.includes('id="registerAgeConsent"'));
    assert.ok(meHtml.includes('id="registerPrivacyConsent"'));
    assert.ok(meHtml.includes('id="oauthConsentPanel"'));
    assert.ok(meHtml.includes('id="oauthAgeConsent"'));
    assert.ok(meHtml.includes('id="oauthPrivacyConsent"'));
    assert.ok(meHtml.includes('id="linkedAccountsSection"'));
    assert.ok(meHtml.includes('id="exportDataButton"'));
    assert.ok(meHtml.includes('id="clearLocalDataButton"'));
    assert.ok(meHtml.includes('id="deleteAccountSection"'));
    assert.ok(meHtml.includes('id="deleteAccountForm"'));
    assert.ok(meHtml.includes('id="deleteAccountEmail"'));
    assert.ok(meHtml.includes('id="breachNoticeBanner"'));
    assert.ok(meHtml.includes("동의 거부 권리"));
    assert.ok(indexHtml.includes('id="breachNoticeBanner"'));
    assert.ok(indexHtml.includes('id="breachForm"'));
    assert.ok(indexHtml.includes('id="adminBreachList"'));
  });

  test("chatbot surfaces warn users not to enter personal information", async () => {
    const toolsHtml = await readFile(path.join(publicDir, "tools.html"), "utf8");
    const widgetJs = await readFile(path.join(publicDir, "support-chat.js"), "utf8");
    assert.match(toolsHtml, /개인정보는 입력하지 마세요/);
    assert.match(widgetJs, /개인정보는 입력하지 마세요/);
  });

  test("server serves /privacy.html with 200 OK and security headers", async () => {
    const server = http.createServer(handleRequest);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const response = await fetch(`${origin}/privacy.html`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") || "", /^text\/html(?:;|$)/);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.ok(response.headers.get("content-security-policy"));
      const body = await response.text();
      assert.ok(body.includes("개인정보 처리방침"));

      const termsResponse = await fetch(`${origin}/terms.html`);
      assert.equal(termsResponse.status, 200);
      assert.match(termsResponse.headers.get("content-type") || "", /^text\/html(?:;|$)/);
      assert.equal(termsResponse.headers.get("x-content-type-options"), "nosniff");
      assert.ok(termsResponse.headers.get("content-security-policy"));
      assert.ok((await termsResponse.text()).includes("서비스 이용약관"));
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
