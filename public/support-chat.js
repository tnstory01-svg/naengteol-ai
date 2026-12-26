// 문의 챗봇 공용 모듈
// [복구] 2026-07-11 커밋(fe62b86)에서 tools.js를 장바구니·메모만 남기고 다시 쓰면서
// 문의 챗봇(chatbot.html)과 모든 화면 오른쪽 아래의 "문의" 위젯이 함께 사라졌다.
// 서버의 /api/support/chat은 그대로 남아 있었으므로 화면 코드만 되살린다.
// 여러 페이지에서 쓰므로 tools.js에서 분리했다.

import { resolveApiUrl } from "./shared/api-client.js";
import { readSessionJson, writeSessionJson } from "./shared/ui-utils.js";

// [Care about Users] 대화는 이 탭(세션)에 남겨, 화면을 옮겨 다녀도 이어서 묻게 한다.
// 떠 있는 "문의" 위젯과 생활도구 > 문의 탭이 같은 대화를 쓴다. 탭을 닫으면 사라진다(서버에 저장하지 않음).
const CHAT_STORAGE_KEY = "naengteol:support-chat";

// 생활도구 > 문의 탭의 챗봇 패널
export function initChatPanel({ form, input, messages, promptButtons = [] }) {
  if (!form || !input || !messages) return;

  appendChatMessage(
    messages,
    "bot",
    "냉장고 털기, 재료 저장, 로그인, 장바구니, 메모, 요리 꿀팁에 대해 물어보세요."
  );
  restoreConversation(messages);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    await sendChatMessage(messages, text);
  });

  for (const button of promptButtons) {
    button.addEventListener("click", () => sendChatMessage(messages, button.dataset.chatPrompt));
  }
}

// 모든 화면 오른쪽 아래의 떠 있는 "문의" 버튼
export function initSupportWidget() {
  if (document.querySelector("#supportWidget")) return;

  const widget = document.createElement("section");
  widget.id = "supportWidget";
  widget.className = "support-widget";
  widget.innerHTML = `
    <button type="button" id="supportWidgetToggle" class="support-widget-toggle" aria-expanded="false" aria-controls="supportWidgetPanel">
      문의
    </button>
    <div id="supportWidgetPanel" class="support-widget-panel hidden" role="dialog" aria-label="문의 챗봇">
      <div class="support-widget-head">
        <strong>문의 챗봇</strong>
        <button type="button" id="supportWidgetClose" class="secondary-button compact-button">닫기</button>
      </div>
      <div id="supportWidgetMessages" class="chat-window compact-chat" aria-live="polite"></div>
      <form id="supportWidgetForm" class="chat-form">
        <label for="supportWidgetInput">질문</label>
        <div class="chat-input-row">
          <input id="supportWidgetInput" name="message" type="text" maxlength="500" autocomplete="off" required />
          <button type="submit" class="primary-button">전송</button>
        </div>
        <p class="muted-copy chat-privacy-note">비밀번호·연락처 등 개인정보는 입력하지 마세요. <a class="text-link" href="./privacy.html#overseas">개인정보 처리방침</a></p>
      </form>
    </div>
  `;
  document.body.append(widget);

  const toggle = widget.querySelector("#supportWidgetToggle");
  const panel = widget.querySelector("#supportWidgetPanel");
  const input = widget.querySelector("#supportWidgetInput");
  const messages = widget.querySelector("#supportWidgetMessages");

  appendChatMessage(messages, "bot", "어느 화면에서든 질문할 수 있습니다. 앱 사용법을 먼저 안내하고, 모르는 질문은 검색 링크를 드립니다.");
  restoreConversation(messages);

  const setOpen = (open) => {
    panel.classList.toggle("hidden", !open);
    toggle.setAttribute("aria-expanded", String(open));
    if (open) input.focus();
  };

  toggle.addEventListener("click", () => setOpen(panel.classList.contains("hidden")));
  widget.querySelector("#supportWidgetClose").addEventListener("click", () => {
    setOpen(false);
    toggle.focus();
  });
  // 키보드 사용자를 위해 Esc로 닫기
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      setOpen(false);
      toggle.focus();
    }
  });

  widget.querySelector("#supportWidgetForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    await sendChatMessage(messages, text);
  });
}

// 대화창마다 주고받은 대화를 기억해 다음 질문과 함께 보낸다(AI가 앞 대화를 이어서 이해하도록).
// 서버(lib/chatbot/harness.js)가 최근 20개·8,000자까지만 쓰므로 여기서도 20개만 보관한다.
// 서버에 저장하지 않고 페이지를 새로 열면 사라진다.
const HISTORY_LIMIT = 20;
const conversations = new WeakMap();

/**
 * 이 탭에서 나눈 대화를 되살려 보여 주고, 다음 질문의 맥락으로 이어 쓴다.
 */
function storedHistory() {
  const stored = readSessionJson(CHAT_STORAGE_KEY, null);
  return Array.isArray(stored)
    ? stored
      .filter((entry) => entry && (entry.role === "user" || entry.role === "model") && typeof entry.text === "string")
      .slice(-HISTORY_LIMIT)
    : null;
}

function restoreConversation(messages) {
  const history = storedHistory() || [];
  for (const entry of history) {
    appendChatMessage(messages, entry.role === "user" ? "user" : "bot", entry.text);
  }
  conversations.set(messages, history);
}

async function sendChatMessage(messages, text) {
  // 같은 화면의 위젯과 문의 탭이 함께 쓰는 대화를 이어 보낸다. 저장소를 못 쓰면 이 창의 대화만 쓴다.
  const history = storedHistory() || conversations.get(messages) || [];
  appendChatMessage(messages, "user", text);
  const pending = appendChatMessage(messages, "bot", "답변을 찾고 있습니다…");

  try {
    // [수정] 예전 코드는 fetch("/api/support/chat")로 같은 주소만 호출해서,
    // 화면과 API 주소가 다른 배포(GitHub Pages + 별도 백엔드)에서는 작동하지 않았다.
    // 다른 화면(app.js, me.js)처럼 runtime-config.js의 API 주소를 쓴다.
    const response = await fetch(resolveApiUrl(window.NAENGTEOL_API_BASE_URL, "/api/support/chat"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ message: text, history })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "문의 응답을 만들 수 없습니다.");
    pending.querySelector("p").textContent = data.answer;
    renderSuggestions(pending, data.suggestions || [], messages);
    renderChatLinks(pending, data.links || []);
    // 성공한 질문·답만 기록한다(실패한 요청은 다음 질문의 맥락에 넣지 않음).
    const next = [...history, { role: "user", text }, { role: "model", text: data.answer }].slice(-HISTORY_LIMIT);
    conversations.set(messages, next);
    writeSessionJson(CHAT_STORAGE_KEY, next);
  } catch (error) {
    pending.querySelector("p").textContent = `${error.message} 잠시 후 다시 시도해 주세요.`;
  }

  messages.scrollTop = messages.scrollHeight;
}

function appendChatMessage(container, sender, text) {
  const row = document.createElement("div");
  row.className = `chat-message ${sender}`;
  const who = document.createElement("span");
  who.textContent = sender === "user" ? "나" : "봇";
  const body = document.createElement("p");
  body.textContent = text;
  row.append(who, body);
  container.append(row);
  container.scrollTop = container.scrollHeight;
  return row;
}

// 추천 질문은 예전엔 눌러도 반응 없는 글자(span)였다. 눌러서 바로 물어볼 수 있게 버튼으로 바꾼다.
function renderSuggestions(container, suggestions, messages) {
  if (!suggestions.length) return;
  const chips = document.createElement("div");
  chips.className = "chat-suggestions";
  for (const item of suggestions) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.textContent = item;
    chip.addEventListener("click", () => sendChatMessage(messages, item));
    chips.append(chip);
  }
  container.append(chips);
}

function renderChatLinks(container, links) {
  // 서버가 준 링크 중 http(s)만 허용한다(javascript: 등 차단).
  const safe = links.filter((link) => /^https?:\/\//i.test(String(link.url || "")));
  if (!safe.length) return;
  const row = document.createElement("div");
  row.className = "chat-link-row";
  for (const link of safe) {
    const anchor = document.createElement("a");
    anchor.href = link.url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.textContent = link.name;
    row.append(anchor);
  }
  container.append(row);
}
