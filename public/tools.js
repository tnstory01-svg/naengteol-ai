// 생활도구 화면: 장바구니 · 메모 · 요리 꿀팁 · 문의 챗봇
//
// [복구 배경]
// 2026-07-11 커밋(fe62b86)에서 이 파일을 장바구니 입력칸과 단순 메모만 남기고 다시 썼다.
// 그때 아래 기능이 화면에서 사라졌다.
//   - 문의 챗봇, 모든 화면의 "문의" 위젯         → support-chat.js로 복구
//   - 자취 필수품 체크리스트 100개 + 쇼핑몰 링크   → shopping-catalog.js로 복구
//   - 메모 수정 · 고정 · 검색                     → 이 파일에서 복구
//   - 꿀팁(tips.js)                               → 파일은 남아 있었으나 연결이 끊겨 있었음, 탭으로 다시 연결
// 2026-12: 놀곳추천은 기능에서 빼고, 꿀팁은 요리 관련 팁만 남겼다.
// 서버는 예전 주소(/tips.html 등)를 /tools.html#tips 등으로 보내는데
// 이 화면에 해당 칸이 없어 빈 화면처럼 보였다. 이제 각 주소가 해당 탭을 연다.
//
// 저장 위치: 모두 이 브라우저(localStorage). 서버로 보내지 않는다.
//
// [UX 원칙]
// - No Memorizing / No Change: 주소에 탭이 없으면 마지막으로 쓴 탭을 연다(매번 장바구니에서 다시 옮겨 가지 않게).
// - No Misguidance: 물건·메모 삭제와 "체크 전체 해제"는 바로 지우되 "되돌리기"를 준다. 안내는 화면 위에 붙어 따라온다.
// - Care about Users: 쓰던 새 메모는 저장 버튼을 누르지 않아도 이 브라우저에 임시로 남겨, 탭·화면을 옮겨도 이어 쓴다.

import { SHOPPING_CATEGORIES, createShoppingLinks } from "./shopping-catalog.js";
import { initPageGuestBar } from "./shared/auth-modal.js";
import { SHOPPING_LIST_KEY } from "./shared/shopping-list.js";
import { initChatPanel, initSupportWidget } from "./support-chat.js";
import { escapeHtml, escapeAttr, formatDateTime, normalizeText, freshKey, readLocalJson, showUndoMessage, writeLocalJson } from "./shared/ui-utils.js";

const STORAGE = {
  shopping: SHOPPING_LIST_KEY, // 직접 추가한 물건(현재 버전). 홈 메뉴 카드의 "없는 재료 담기"도 여기에 더한다.
  notes: "naengteol.notes.v1", // 메모(현재 버전)
  basket: "naengteol.basket.v1", // 체크리스트에서 고른 필수품 id
  noteDraft: "naengteol.notes.draft.v1", // 아직 저장하지 않은 새 메모(제목·내용)
  // 2026-07 이전 버전이 쓰던 키. 처음 한 번만 현재 키로 옮기고 지운다.
  legacyNotes: "fridge_ingredients_notes",
  legacyBasket: "fridge_ingredients_basket"
};
const TABS = ["shopping", "notes", "tips", "chatbot"];
const LAST_TAB_KEY = "naengteol:tools-tab";

const $ = (selector) => document.querySelector(selector);

migrateLegacyStorage();

const state = {
  shopping: load(STORAGE.shopping).map(normalizeShoppingItem).filter(Boolean),
  notes: load(STORAGE.notes).map(normalizeNote).filter(Boolean),
  basket: new Set(load(STORAGE.basket).map(String)),
  openCategories: new Set(["category-0"]),
  openGroups: new Set(["category-0-group-0"]),
  editingNoteId: "",
  // 식재료 시세 API 응답을 shoppingItemId 기준으로 캐싱하는 맵(오프라인/미응답 시 빈 상태 유지)
  pricesByShoppingId: new Map()
};

initTabs();
initShopping();
initNotes();
initChatPanel({
  form: $("#chatForm"),
  input: $("#chatInput"),
  messages: $("#chatMessages"),
  promptButtons: [...document.querySelectorAll("[data-chat-prompt]")]
});
initSupportWidget();
initPageGuestBar();

/* ───────────── 탭 ───────────── */

// 주소의 #shopping, #notes, #tips, #chatbot 으로 탭을 고른다. 없는 값(예전 #places 포함)은 장바구니 탭을 연다.
// 서버의 예전 주소 리다이렉트(/tips.html → /tools.html#tips)와 그대로 맞물린다.
function initTabs() {
  const links = [...document.querySelectorAll("[data-tool-tab]")];
  const tabBar = document.querySelector(".tool-tabs");
  const show = ({ fromUrl = false } = {}) => {
    const requested = window.location.hash.replace("#", "");
    // 주소에 탭이 없으면 마지막으로 쓴 탭을 연다. 처음이면 장바구니.
    const remembered = readLocalJson(LAST_TAB_KEY, null);
    const active = TABS.includes(requested) ? requested : TABS.includes(remembered) ? remembered : "shopping";
    writeLocalJson(LAST_TAB_KEY, active);
    for (const id of TABS) {
      const panel = document.getElementById(id);
      if (panel) panel.hidden = id !== active;
    }
    // 문의 탭에서는 같은 기능인 떠 있는 "문의" 버튼을 숨긴다(CSS: body[data-active-tool]).
    document.body.dataset.activeTool = active;
    // 주소의 #으로 열면 브라우저가 그 칸으로 바로 스크롤해서 탭 막대가 화면 밖으로 밀려났다.
    // 탭 막대가 보이도록 위치를 맞춘다.
    if (fromUrl && requested && tabBar) requestAnimationFrame(() => tabBar.scrollIntoView({ block: "start" }));
    for (const link of links) {
      const selected = link.dataset.toolTab === active;
      link.classList.toggle("active", selected);
      link.setAttribute("aria-selected", String(selected));
      link.tabIndex = selected ? 0 : -1;
    }
  };

  for (const link of links) {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      // pushState 대신 replaceState: 탭을 여러 번 눌러도 뒤로가기 기록이 쌓이지 않게 한다.
      window.history.replaceState(null, "", `#${link.dataset.toolTab}`);
      show();
    });
    // 좌우 화살표로 탭 이동(접근성)
    link.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      const index = links.indexOf(link);
      const next = links[(index + (event.key === "ArrowRight" ? 1 : links.length - 1)) % links.length];
      next.focus();
      next.click();
    });
  }
  window.addEventListener("hashchange", () => show({ fromUrl: true }));
  show({ fromUrl: true });
}

/* ───────────── 장바구니 ───────────── */

function initShopping() {
  const categories = $("#shoppingCategories");

  // 직접 추가한 물건
  $("#shoppingForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const name = normalizeText(new FormData(event.currentTarget).get("name"), 80);
    if (!name) {
      status("추가할 물건 이름을 입력해 주세요.", true);
      return;
    }
    state.shopping.unshift({ id: freshKey(), name, done: false });
    save(STORAGE.shopping, state.shopping);
    event.currentTarget.reset();
    renderShoppingList();
    status(`${name}을(를) 장바구니에 추가했습니다.`);
  });

  // 체크리스트 체크/해제
  categories.addEventListener("change", (event) => {
    const checkbox = event.target.closest("[data-shopping-item]");
    if (!checkbox) return;
    if (checkbox.checked) state.basket.add(checkbox.dataset.shoppingItem);
    else state.basket.delete(checkbox.dataset.shoppingItem);
    save(STORAGE.basket, [...state.basket]);
    renderCatalog();
  });

  // 분류 열기/접기, 항목을 메모로 보내기
  categories.addEventListener("click", (event) => {
    const categoryToggle = event.target.closest("[data-shopping-category-toggle]");
    if (categoryToggle) {
      toggleSet(state.openCategories, categoryToggle.dataset.shoppingCategoryToggle);
      renderCatalog();
      return;
    }
    const groupToggle = event.target.closest("[data-shopping-group-toggle]");
    if (groupToggle) {
      toggleSet(state.openGroups, groupToggle.dataset.shoppingGroupToggle);
      renderCatalog();
      return;
    }
    const memoButton = event.target.closest("[data-shopping-memo]");
    if (!memoButton) return;
    const item = allCatalogItems().find((entry) => entry.id === memoButton.dataset.shoppingMemo);
    if (!item) return;
    addNote({
      title: `찾아볼 물품: ${item.name}`,
      body: [`분야: ${item.categoryLabel} > ${item.groupLabel}`, `메모: ${item.note}`, "", ...linkLines(item.query)].join("\n")
    });
    status(`${item.name}을(를) 메모에 추가했습니다.`);
  });

  $("#addBasketNoteButton").addEventListener("click", () => {
    const items = selectedCatalogItems();
    const custom = state.shopping.filter((item) => !item.done);
    if (!items.length && !custom.length) {
      status("메모에 넣을 물건을 먼저 체크하거나 추가해 주세요.", true);
      return;
    }
    const names = [...items.map((item) => item.name), ...custom.map((item) => item.name)];
    addNote({ title: "자취 장바구니", body: ["사야 할 물건:", ...names.map((name, index) => `${index + 1}. ${name}`)].join("\n") });
    status(`장바구니 물건 ${names.length}개를 메모에 추가했습니다.`);
  });

  $("#clearBasketButton").addEventListener("click", () => {
    const previous = [...state.basket];
    state.basket = new Set();
    save(STORAGE.basket, []);
    renderCatalog();
    undoable(`체크한 필수품 ${previous.length}개를 모두 해제했습니다.`, () => {
      state.basket = new Set(previous);
      save(STORAGE.basket, previous);
      renderCatalog();
    });
  });

  renderShoppingList();
  renderCatalog();
  // 체크리스트 품목 옆에 최신 소매 시세를 얹어주기 위해 비동기로 시세 API를 조회한다.
  loadShoppingPrices();
}

/**
 * 장바구니 체크리스트 품목(shoppingItemId)에 연결할 최신 소매 시세 정보를 비동기로 불러온다.
 * - API 오류나 오프라인 환경에서는 조용히 무시해 기존 체크리스트·로컬스토리지 동작을 유지한다.
 */
async function loadShoppingPrices() {
  try {
    const response = await fetch("./api/public-data/prices?limit=200");
    if (!response.ok) return;
    const payload = await response.json();
    const prices = Array.isArray(payload?.prices) ? payload.prices : [];
    const nextMap = new Map();
    for (const price of prices) {
      if (price?.shoppingItemId && Number.isFinite(Number(price.retailPriceKrw))) {
        nextMap.set(String(price.shoppingItemId), price);
      }
    }
    if (nextMap.size > 0) {
      state.pricesByShoppingId = nextMap;
      renderCatalog();
    }
  } catch {
    // 정적 호스팅이나 네트워크 단절 시에도 기본 체크리스트 UI는 정상 동작해야 한다.
  }
}

function renderShoppingList() {
  const list = $("#shoppingList");
  list.replaceChildren();
  $("#shoppingEmpty").classList.toggle("hidden", state.shopping.length > 0);

  for (const item of state.shopping) {
    const row = document.createElement("li");
    row.className = "tool-list-item";

    const label = document.createElement("label");
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = item.done;
    check.setAttribute("aria-label", `${item.name} 구매 완료`);
    check.addEventListener("change", () => {
      item.done = check.checked;
      save(STORAGE.shopping, state.shopping);
      renderShoppingList();
    });
    const text = document.createElement("span");
    text.textContent = item.name;
    if (item.done) text.className = "tool-done";
    label.append(check, text);

    // [복구] 예전 "추가로 찾을 물품"처럼 직접 넣은 물건도 쇼핑몰 검색 링크를 보여준다.
    const links = document.createElement("div");
    links.className = "shop-link-row";
    for (const link of createShoppingLinks(item.name)) links.append(externalLink(link));

    const actions = document.createElement("div");
    actions.className = "tool-row-actions";
    actions.append(
      button("메모로", () => {
        addNote({ title: `찾아볼 물품: ${item.name}`, body: ["구매 전 가격, 배송비, 리뷰, 사이즈를 확인하세요.", "", ...linkLines(item.name)].join("\n") });
        status(`${item.name}을(를) 메모에 추가했습니다.`);
      }),
      button("삭제", () => {
        const index = state.shopping.findIndex((entry) => entry.id === item.id);
        state.shopping = state.shopping.filter((entry) => entry.id !== item.id);
        save(STORAGE.shopping, state.shopping);
        renderShoppingList();
        undoable(`${item.name}을(를) 장바구니에서 삭제했습니다.`, () => {
          state.shopping.splice(Math.max(0, index), 0, item);
          save(STORAGE.shopping, state.shopping);
          renderShoppingList();
        });
      })
    );

    row.append(label, links, actions);
    list.append(row);
  }
  renderBasketSummary();
}

function renderCatalog() {
  $("#shoppingCategories").innerHTML = SHOPPING_CATEGORIES.map((category, categoryIndex) => {
    const categoryKey = `category-${categoryIndex}`;
    const isOpen = state.openCategories.has(categoryKey);
    const items = category.groups.flatMap((group) => group.items);
    const checked = items.filter((item) => state.basket.has(item.id)).length;

    return `
      <section class="shopping-category">
        <button type="button" class="shopping-category-toggle" data-shopping-category-toggle="${escapeAttr(categoryKey)}" aria-expanded="${isOpen}">
          <span><strong>${escapeHtml(category.label)}</strong><small>${escapeHtml(category.description)}</small></span>
          <em>${checked}/${items.length} 선택 · ${isOpen ? "접기" : "열기"}</em>
        </button>
        <div class="shopping-category-body ${isOpen ? "" : "hidden"}">
          <div class="shopping-group-grid">
            ${category.groups.map((group, groupIndex) => renderGroup(category, group, `${categoryKey}-group-${groupIndex}`)).join("")}
          </div>
        </div>
      </section>`;
  }).join("");
  renderBasketSummary();
}

function renderGroup(category, group, groupKey) {
  const isOpen = state.openGroups.has(groupKey);
  const checked = group.items.filter((item) => state.basket.has(item.id)).length;
  return `
    <section class="shopping-group">
      <button type="button" class="shopping-group-toggle" data-shopping-group-toggle="${escapeAttr(groupKey)}" aria-expanded="${isOpen}">
        <span>${escapeHtml(group.label)}</span>
        <em>${checked}/${group.items.length} 선택 · ${isOpen ? "접기" : "열기"}</em>
      </button>
      <div class="shopping-group-body ${isOpen ? "" : "hidden"}">
        <div class="shopping-item-grid">
          ${group.items.map((item) => renderCatalogItem({ ...item, categoryLabel: category.label, groupLabel: group.label })).join("")}
        </div>
      </div>
    </section>`;
}

function renderCatalogItem(item) {
  const links = createShoppingLinks(item.query)
    .map((link) => `<a class="shop-link" href="${escapeAttr(link.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.name)}</a>`)
    .join("");
  const price = state.pricesByShoppingId.get(item.id);
  const priceHint =
    price && Number.isFinite(Number(price.retailPriceKrw))
      ? `<small class="shopping-price-hint">평균 ${Number(price.retailPriceKrw).toLocaleString("ko-KR")}원${price.unitLabel ? `/${escapeHtml(price.unitLabel)}` : ""}</small>`
      : "";
  return `
    <article class="shopping-item">
      <label class="shopping-check">
        <input type="checkbox" data-shopping-item="${escapeAttr(item.id)}" ${state.basket.has(item.id) ? "checked" : ""} />
        <span><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.note)}</small>${priceHint}</span>
      </label>
      <div class="shop-link-row">${links}</div>
      <button type="button" class="secondary-button compact-button" data-shopping-memo="${escapeAttr(item.id)}">메모로</button>
    </article>`;
}

// 오른쪽 "내 장바구니" 요약: 체크리스트에서 고른 것 + 직접 추가한 것(구매 전)
function renderBasketSummary() {
  const basketList = $("#basketList");
  if (!basketList) return;
  const items = selectedCatalogItems();
  const pendingCustom = state.shopping.filter((item) => !item.done);
  $("#basketCount").textContent = `${items.length + pendingCustom.length}개`;
  $("#addBasketNoteButton").disabled = items.length + pendingCustom.length === 0;
  $("#clearBasketButton").disabled = items.length === 0;
  basketList.replaceChildren();

  if (!items.length) {
    const empty = document.createElement("span");
    empty.className = "empty-state";
    empty.textContent = "체크리스트에서 고른 필수품이 없습니다.";
    basketList.append(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "data-row";
    const copy = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = item.name;
    const meta = document.createElement("span");
    meta.textContent = `${item.categoryLabel} · ${item.note}`;
    copy.append(name, meta);
    row.append(copy);
    basketList.append(row);
  }
}

function allCatalogItems() {
  return SHOPPING_CATEGORIES.flatMap((category) =>
    category.groups.flatMap((group) => group.items.map((item) => ({ ...item, categoryLabel: category.label, groupLabel: group.label })))
  );
}

function selectedCatalogItems() {
  return allCatalogItems().filter((item) => state.basket.has(item.id));
}

/* ───────────── 메모 ───────────── */

function initNotes() {
  $("#noteForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const title = normalizeText($("#noteTitle").value, 80);
    if (!title) {
      status("메모 제목을 입력해 주세요.", true);
      $("#noteTitle").focus();
      return;
    }
    const existing = state.notes.find((note) => note.id === state.editingNoteId);
    const now = new Date().toISOString();
    const record = {
      id: existing?.id || freshKey(),
      title,
      body: normalizeBody($("#noteBody").value, 4000),
      pinned: existing?.pinned || false,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };
    state.notes = [record, ...state.notes.filter((note) => note.id !== record.id)];
    save(STORAGE.notes, state.notes);
    if (!existing) writeLocalJson(STORAGE.noteDraft, null);
    clearNoteForm(false);
    renderNotes();
    status(existing ? "메모를 수정했습니다." : "메모를 저장했습니다.");
  });

  $("#newNoteButton").addEventListener("click", () => clearNoteForm(true));
  $("#noteSearch").addEventListener("input", renderNotes);
  // 새 메모를 쓰는 중이면(수정 중이 아니면) 입력할 때마다 임시 저장한다.
  for (const field of [$("#noteTitle"), $("#noteBody")]) {
    field.addEventListener("input", () => {
      if (state.editingNoteId) return;
      const title = $("#noteTitle").value;
      const body = $("#noteBody").value;
      writeLocalJson(STORAGE.noteDraft, title.trim() || body.trim() ? { title, body } : null);
    });
  }
  clearNoteForm(false);
  renderNotes();
}

// 새 메모 칸으로 돌아갈 때, 쓰다 만 내용이 있으면 다시 채워 둔다.
function clearNoteForm(focus) {
  state.editingNoteId = "";
  const draft = readLocalJson(STORAGE.noteDraft, null);
  $("#noteTitle").value = typeof draft?.title === "string" ? draft.title : "";
  $("#noteBody").value = typeof draft?.body === "string" ? draft.body : "";
  $("#noteFormTitle").textContent = draft ? "새 메모 · 쓰던 내용을 이어서 써요" : "새 메모";
  $("#newNoteButton").hidden = true;
  if (focus) $("#noteTitle").focus();
}

function editNote(note) {
  state.editingNoteId = note.id;
  $("#noteTitle").value = note.title;
  $("#noteBody").value = note.body;
  $("#noteFormTitle").textContent = "메모 수정";
  $("#newNoteButton").hidden = false;
  $("#noteTitle").focus();
}

function renderNotes() {
  const list = $("#noteList");
  const query = $("#noteSearch").value.trim().toLowerCase();
  const visible = state.notes
    .filter((note) => `${note.title} ${note.body}`.toLowerCase().includes(query))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || String(b.updatedAt).localeCompare(String(a.updatedAt)));

  list.replaceChildren();
  const empty = $("#noteEmpty");
  empty.classList.toggle("hidden", visible.length > 0);
  empty.textContent = state.notes.length && query ? "검색과 맞는 메모가 없습니다." : "아직 저장한 메모가 없습니다.";

  for (const note of visible) {
    const row = document.createElement("li");
    row.className = "tool-list-item note-row";

    // 메모를 누르면 위 입력칸으로 불러와 수정한다.
    const select = document.createElement("button");
    select.type = "button";
    select.className = "note-select";
    select.setAttribute("aria-label", `${note.title} 수정`);
    const title = document.createElement("strong");
    title.textContent = note.pinned ? `★ ${note.title}` : note.title;
    const body = document.createElement("span");
    body.textContent = note.body.slice(0, 90) || "내용 없음";
    const time = document.createElement("span");
    time.className = "muted-copy";
    time.textContent = formatDateTime(note.updatedAt);
    select.append(title, body, time);
    select.addEventListener("click", () => editNote(note));

    const actions = document.createElement("div");
    actions.className = "tool-row-actions";
    actions.append(
      button(note.pinned ? "고정 해제" : "고정", () => {
        note.pinned = !note.pinned;
        save(STORAGE.notes, state.notes);
        renderNotes();
      }),
      button("삭제", () => {
        state.notes = state.notes.filter((entry) => entry.id !== note.id);
        if (state.editingNoteId === note.id) clearNoteForm(false);
        save(STORAGE.notes, state.notes);
        renderNotes();
        undoable(`‘${note.title}’ 메모를 삭제했습니다.`, () => {
          state.notes = [note, ...state.notes.filter((entry) => entry.id !== note.id)];
          save(STORAGE.notes, state.notes);
          renderNotes();
        });
      })
    );

    row.append(select, actions);
    list.append(row);
  }
}

function addNote({ title, body }) {
  const now = new Date().toISOString();
  state.notes.unshift({ id: freshKey(), title: normalizeText(title, 80) || "제목 없는 메모", body: normalizeBody(body, 4000), pinned: false, createdAt: now, updatedAt: now });
  save(STORAGE.notes, state.notes);
  renderNotes();
}

/* ───────────── 저장소 ───────────── */

// 2026-07 이전 버전(fridge_ingredients_*) 사용자의 메모·체크리스트가 새 버전에서 안 보이던 문제를 막는다.
// 같은 id가 이미 있으면 건너뛰므로 여러 번 실행돼도 중복되지 않는다.
function migrateLegacyStorage() {
  try {
    const legacyNotes = load(STORAGE.legacyNotes);
    if (legacyNotes.length) {
      const current = load(STORAGE.notes);
      const ids = new Set(current.map((note) => note.id));
      save(STORAGE.notes, [...current, ...legacyNotes.filter((note) => note && !ids.has(note.id))]);
      localStorage.removeItem(STORAGE.legacyNotes);
    }
    const legacyBasket = load(STORAGE.legacyBasket);
    if (legacyBasket.length) {
      save(STORAGE.basket, [...new Set([...load(STORAGE.basket), ...legacyBasket])]);
      localStorage.removeItem(STORAGE.legacyBasket);
    }
  } catch {
    // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 옮기지 않고 넘어간다.
  }
}

// 현재 버전 메모에는 updatedAt·pinned가 없을 수 있어 기본값을 채운다.
function normalizeNote(note) {
  if (!note || typeof note !== "object" || !note.id) return null;
  const createdAt = note.createdAt || new Date().toISOString();
  return { id: String(note.id), title: String(note.title || "제목 없는 메모"), body: String(note.body || ""), pinned: Boolean(note.pinned), createdAt, updatedAt: note.updatedAt || createdAt };
}

function normalizeShoppingItem(item) {
  if (!item || typeof item !== "object" || !item.id || !item.name) return null;
  return { id: String(item.id), name: String(item.name), done: Boolean(item.done) };
}

function load(keyName) {
  try {
    const value = JSON.parse(localStorage.getItem(keyName) || "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function save(keyName, value) {
  try {
    localStorage.setItem(keyName, JSON.stringify(value));
  } catch {
    // [수정] 예전 코드는 여기서 다시 throw해서, 저장 공간이 없으면 화면 갱신까지 멈췄다.
    // 화면은 계속 쓰게 두고 저장 실패만 알린다.
    status("브라우저 저장 공간을 사용할 수 없어 새로고침하면 사라집니다.", true);
  }
}

/* ───────────── 공용 ───────────── */

function status(message, error = false) {
  const node = $("#toolsStatus");
  node.textContent = message;
  node.classList.remove("hidden");
  node.setAttribute("role", error ? "alert" : "status");
  node.classList.toggle("error", error);
}

// 지운 직후 "되돌리기" 버튼을 붙여 실수로 지운 것을 되살릴 수 있게 한다.
function undoable(message, restore) {
  const node = $("#toolsStatus");
  node.setAttribute("role", "status");
  showUndoMessage(node, message, () => {
    restore();
    status("되돌렸습니다.");
  });
}

function button(text, handler) {
  const value = document.createElement("button");
  value.type = "button";
  value.className = "secondary-button compact-button";
  value.textContent = text;
  value.addEventListener("click", handler);
  return value;
}

function externalLink(link) {
  const anchor = document.createElement("a");
  anchor.className = "shop-link";
  anchor.href = link.url;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  anchor.textContent = link.name;
  return anchor;
}

function linkLines(query) {
  return createShoppingLinks(query).map((link) => `${link.name}: ${link.url}`);
}

function toggleSet(set, value) {
  if (set.has(value)) set.delete(value);
  else set.add(value);
}

// 메모 본문은 줄바꿈을 유지하면서 제어 문자와 과도한 연속 빈 줄만 정리한다.
function normalizeBody(value, maxLength) {
  return String(value || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim()
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .slice(0, maxLength);
}
