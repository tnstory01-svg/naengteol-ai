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
      "Vercel Inc.",
      "Supabase Inc.",
      "Google LLC",
      "1833-6972",
      "118"
    ];
    for (const token of requiredSections) {
      assert.ok(html.includes(token), `privacy.html missing required disclosure: ${token}`);
    }
  });

  test("all primary HTML pages expose a persistent link to privacy.html", async () => {
    for (const pageName of ["index.html", "me.html", "tools.html", "ingredients.html", "ingredient.html", "privacy.html"]) {
      const html = await readFile(path.join(publicDir, pageName), "utf8");
      assert.ok(html.includes('href="./privacy.html"'), `${pageName} must link to ./privacy.html`);
    }
  });

  test("me.html provides mandatory age and privacy consent controls and local data deletion", async () => {
    const html = await readFile(path.join(publicDir, "me.html"), "utf8");
    assert.ok(html.includes('id="registerAgeConsent"'));
    assert.ok(html.includes('id="registerPrivacyConsent"'));
    assert.ok(html.includes('id="clearLocalDataButton"'));
    assert.ok(html.includes("동의 거부 권리"));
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
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
