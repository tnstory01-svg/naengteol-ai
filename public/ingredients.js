/**
 * 재료 도감 목록 페이지(ingredients.html) 스크립트.
 *
 * 1) 톱다운 탐색(나무타기): ① 요리 양식(한식·중식·일식·양식·기타) → ② 재료 대분류 → ③ 재료 → ④ 그 양식의 메뉴
 *    - 각 단계에는 고른 양식의 메뉴가 하나라도 있는 항목만 보여 준다(빈 가지로 내려가지 않게).
 *    - 선택 상태는 주소의 ?cuisine=&major=&item= 에 남긴다. 상세 페이지에서 뒤로 가기를 누르면 같은 위치로 돌아온다.
 * 2) 검색: 검색어가 있으면 트리 대신 재료 카드 목록을 보여 준다(이름·별칭·분류·메뉴·양식으로 검색).
 *    - [No Memorizing] 검색어도 주소(?q=)에 남겨, 상세 페이지에서 뒤로 오면 같은 검색 결과가 그대로 보인다.
 */
import { CUISINES, FOOD_CATALOG, findCuisine, flattenCatalog } from "./food-catalog.js";
import { initPageGuestBar } from "./shared/auth-modal.js";
import { difficultyLabel, escapeAttr, escapeHtml, replayAnimation, scrollToStep } from "./shared/ui-utils.js";

const $ = (selector) => document.querySelector(selector);
const items = flattenCatalog();
const totalRecipes = items.reduce((sum, item) => sum + item.recipes.length, 0);
const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

const elements = {
  search: $("#ingredientSearch"),
  count: $("#catalogCount"),
  tree: $("#catalogTree"),
  path: $("#catalogPath"),
  cuisineList: $("#cuisineList"),
  majorLevel: $("#majorLevel"),
  majorList: $("#majorList"),
  itemLevel: $("#itemLevel"),
  itemList: $("#itemList"),
  menuLevel: $("#menuLevel"),
  itemSummary: $("#itemSummary"),
  menuList: $("#menuList"),
  otherMenus: $("#otherCuisineMenus"),
  results: $("#searchResults"),
  resultGrid: $("#ingredientCatalog"),
  empty: $("#catalogEmpty")
};

const LEVELS = ["cuisine", "major", "item", "menu"];
let selection = readSelectionFromUrl();
elements.search.value = new URLSearchParams(window.location.search).get("q") || "";

renderTree("cuisine");
renderSearch();
initPageGuestBar();

elements.search.addEventListener("input", () => {
  renderSearch();
  window.history.replaceState(null, "", `${window.location.pathname}${selectionQuery()}`);
});

// 트리 안의 모든 버튼은 위임으로 처리한다(다시 그려도 이벤트가 유지된다).
elements.tree.addEventListener("click", (event) => {
  const target = event.target.closest("[data-cuisine-id], [data-major-id], [data-item-id], [data-drill]");
  if (!target) return;
  const { cuisineId, majorId, itemId, drill } = target.dataset;

  if (cuisineId) {
    const changed = selection.cuisineId !== cuisineId;
    selection = changed ? { cuisineId, majorId: null, itemId: null } : selection;
    commit(changed ? "major" : null, elements.majorLevel);
  } else if (majorId) {
    const changed = selection.majorId !== majorId;
    selection = { ...selection, majorId, itemId: changed ? null : selection.itemId };
    commit(changed ? "item" : null, elements.itemLevel);
  } else if (itemId) {
    const changed = selection.itemId !== itemId;
    selection = { ...selection, itemId };
    commit(changed ? "menu" : null, elements.menuLevel);
  } else if (drill) {
    // 경로(브레드크럼)를 누르면 그 단계까지 되돌아간다.
    if (drill === "root") selection = { cuisineId: null, majorId: null, itemId: null };
    if (drill === "cuisine") selection = { ...selection, majorId: null, itemId: null };
    if (drill === "major") selection = { ...selection, itemId: null };
    commit(null, null);
  }
});

window.addEventListener("popstate", () => {
  selection = readSelectionFromUrl();
  renderTree("cuisine");
});

/* ───────────── 선택 상태 ───────────── */

// 주소 값이 잘못됐거나 서로 맞지 않으면(예: 중식에 없는 재료) 맞는 단계까지만 살린다.
function readSelectionFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const cuisine = findCuisine(params.get("cuisine"));
  if (!cuisine) return { cuisineId: null, majorId: null, itemId: null };
  const major = majorsFor(cuisine.id).find((entry) => entry.id === params.get("major"));
  if (!major) return { cuisineId: cuisine.id, majorId: null, itemId: null };
  const item = itemsFor(cuisine.id, major.id).find((entry) => entry.id === params.get("item"));
  return { cuisineId: cuisine.id, majorId: major.id, itemId: item?.id || null };
}

function selectionQuery(value = selection) {
  const params = new URLSearchParams();
  if (value.cuisineId) params.set("cuisine", value.cuisineId);
  if (value.majorId) params.set("major", value.majorId);
  if (value.itemId) params.set("item", value.itemId);
  const search = elements.search.value.trim();
  if (search) params.set("q", search);
  const query = params.toString();
  return query ? `?${query}` : "";
}

// 선택을 주소에 반영하고 다시 그린 뒤, 새로 열린 단계로 스크롤한다.
function commit(changedLevel, scrollTarget) {
  window.history.replaceState(null, "", `${window.location.pathname}${selectionQuery()}`);
  renderTree(changedLevel);
  if (scrollTarget) scrollToStep(scrollTarget, prefersReducedMotion);
}

/* ───────────── 트리 데이터 ───────────── */

function recipesFor(item, cuisineId) {
  return item.recipes.filter((recipe) => recipe.cuisine === cuisineId);
}

function itemsInCuisine(cuisineId) {
  return items.filter((item) => recipesFor(item, cuisineId).length > 0);
}

function majorsFor(cuisineId) {
  const majors = new Map();
  for (const item of itemsInCuisine(cuisineId)) {
    const description = FOOD_CATALOG.find((major) => major.id === item.major.id)?.description || "";
    const entry = majors.get(item.major.id) || { ...item.major, description, itemCount: 0, recipeCount: 0 };
    entry.itemCount += 1;
    entry.recipeCount += recipesFor(item, cuisineId).length;
    majors.set(item.major.id, entry);
  }
  return [...majors.values()];
}

function itemsFor(cuisineId, majorId) {
  return itemsInCuisine(cuisineId).filter((item) => item.major.id === majorId);
}

function uniqueRecipeCount(cuisineId) {
  return new Set(items.flatMap((item) => recipesFor(item, cuisineId).map((recipe) => recipe.name))).size;
}

/* ───────────── 트리 렌더링 ───────────── */

function renderTree(changedLevel) {
  const animateFrom = changedLevel ? LEVELS.indexOf(changedLevel) : Infinity;
  const cuisine = findCuisine(selection.cuisineId);
  const major = cuisine ? majorsFor(cuisine.id).find((entry) => entry.id === selection.majorId) : null;
  const item = major ? itemsFor(cuisine.id, major.id).find((entry) => entry.id === selection.itemId) : null;

  renderButtons(elements.cuisineList, CUISINES.map((entry) => ({
    id: entry.id,
    data: "cuisineId",
    icon: entry.icon,
    title: entry.label,
    caption: entry.description,
    meta: `메뉴 ${uniqueRecipeCount(entry.id)}개`
  })), cuisine?.id, animateFrom <= 0);

  elements.majorLevel.hidden = !cuisine;
  if (cuisine) {
    renderButtons(elements.majorList, majorsFor(cuisine.id).map((entry) => ({
      id: entry.id,
      data: "majorId",
      title: entry.label,
      caption: entry.description,
      meta: `재료 ${entry.itemCount}개 · ${cuisine.label} 메뉴 ${entry.recipeCount}개`
    })), major?.id, animateFrom <= 1);
  }

  elements.itemLevel.hidden = !major;
  if (major) renderItemChips(itemsFor(cuisine.id, major.id), cuisine.id, item?.id, animateFrom <= 2);

  elements.menuLevel.hidden = !item;
  if (item) {
    renderMenu(item, cuisine);
    if (animateFrom <= 3) replayAnimation(elements.menuLevel, "level-enter", prefersReducedMotion);
  }

  renderPath(cuisine, major, item);
}

function renderButtons(container, entries, selectedId, animate) {
  container.innerHTML = entries.map((entry) => {
    const active = entry.id === selectedId;
    const attribute = entry.data.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    return `<button type="button" class="category-button ${active ? "active" : ""}" data-${attribute}="${escapeAttr(entry.id)}" aria-pressed="${active}">
      ${entry.icon ? `<span class="category-icon" aria-hidden="true">${entry.icon}</span>` : ""}
      <strong>${escapeHtml(entry.title)}</strong>
      ${entry.caption ? `<span class="category-desc">${escapeHtml(entry.caption)}</span>` : ""}
      <span class="category-meta">${escapeHtml(entry.meta)}</span>
    </button>`;
  }).join("");
  if (animate) replayAnimation(container, "stagger", prefersReducedMotion);
}

function renderItemChips(entries, cuisineId, selectedId, animate) {
  elements.itemList.innerHTML = entries.map((entry) => {
    const active = entry.id === selectedId;
    return `<button type="button" class="category-chip ${active ? "active" : ""}" data-item-id="${escapeAttr(entry.id)}" aria-pressed="${active}">
      <span class="chip-name">${escapeHtml(entry.name)}</span>
      <small class="chip-count">메뉴 ${recipesFor(entry, cuisineId).length}</small>
    </button>`;
  }).join("");
  if (animate) replayAnimation(elements.itemList, "stagger", prefersReducedMotion);
}

function renderMenu(item, cuisine) {
  const detailBase = `./ingredient.html?id=${encodeURIComponent(item.id)}&cuisine=${encodeURIComponent(cuisine.id)}`;
  elements.itemSummary.innerHTML = `
    <div>
      <strong>${escapeHtml(item.name)}</strong>
      <span>${escapeHtml(item.major.label)} / ${escapeHtml(item.medium.label)}</span>
    </div>
    <p>${escapeHtml(item.details.summary)}</p>
    <div class="button-row">
      <a class="primary-button link-button" href="./?add=${encodeURIComponent(item.name)}">${escapeHtml(item.name)} 담고 냉장고 털기</a>
      <a class="text-link" href="${escapeAttr(detailBase)}">보관법과 전체 요리 보기</a>
    </div>`;

  elements.menuList.innerHTML = recipesFor(item, cuisine.id).map((recipe) => `
    <article class="mini-recipe-card catalog-menu-card">
      <div>
        <h3>${escapeHtml(recipe.name)}</h3>
        <div class="recipe-meta">
          <span class="tag">${escapeHtml(cuisine.label)}</span>
          <span class="tag">약 ${recipe.cookTimeMinutes}분</span>
          <span class="tag">${escapeHtml(difficultyLabel(recipe.difficulty))}</span>
        </div>
      </div>
      <p>${escapeHtml(recipe.reason)}</p>
      <p class="menu-ingredients"><strong>필수 재료</strong> ${recipe.requiredIngredients.map((entry) => escapeHtml(entry.name)).join(", ")}</p>
      <a class="secondary-button link-button" href="${escapeAttr(`${detailBase}#recipe-${recipe.id}`)}">조리법 보기</a>
    </article>`).join("");

  // 같은 재료로 만드는 다른 양식 메뉴도 알려 준다(예: 계란 → 한식 외에 중식 계란볶음밥).
  const others = item.recipes.filter((recipe) => recipe.cuisine !== cuisine.id);
  elements.otherMenus.hidden = others.length === 0;
  elements.otherMenus.innerHTML = others.length
    ? `다른 양식 메뉴: ${others.map((recipe) => `<a class="text-link" href="${escapeAttr(`./ingredient.html?id=${encodeURIComponent(item.id)}&cuisine=${encodeURIComponent(recipe.cuisine)}#recipe-${recipe.id}`)}">${escapeHtml(recipe.name)}(${escapeHtml(findCuisine(recipe.cuisine)?.label || "")})</a>`).join(", ")}`
    : "";
}

function renderPath(cuisine, major, item) {
  const crumb = (level, label, current) => current
    ? `<span class="drill-crumb is-leaf" aria-current="step">${escapeHtml(label)}</span>`
    : `<button type="button" class="drill-crumb" data-drill="${level}">${escapeHtml(label)}</button>`;
  const crumbs = [crumb("root", "전체", !cuisine)];
  if (cuisine) crumbs.push(crumb("cuisine", cuisine.label, !major));
  if (major) crumbs.push(crumb("major", major.label, !item));
  if (item) crumbs.push(crumb("item", item.name, true));
  elements.path.innerHTML = crumbs.join('<span class="drill-sep" aria-hidden="true">›</span>');
}

/* ───────────── 검색 ───────────── */

function renderSearch() {
  const query = normalize(elements.search.value);
  elements.tree.hidden = Boolean(query);
  elements.results.hidden = !query;

  if (!query) {
    elements.count.textContent = `재료 ${items.length}개 · 메뉴 ${totalRecipes}개. 아래에서 차례로 고르거나 바로 검색하세요.`;
    elements.resultGrid.innerHTML = "";
    return;
  }

  const results = items.filter((item) => searchableText(item).includes(query));
  elements.count.textContent = `전체 ${items.length}개 중 ${results.length}개 표시`;
  elements.empty.classList.toggle("hidden", results.length > 0);
  elements.resultGrid.innerHTML = results.map((item) => `
    <article class="ingredient-catalog-card">
      <div>
        <span class="ingredient-breadcrumb">${escapeHtml(item.major.label)} · ${escapeHtml(item.medium.label)}</span>
        <h2><a href="./ingredient.html?id=${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a></h2>
      </div>
      <p>${escapeHtml(item.details.summary)}</p>
      <div class="chip-row" aria-label="요리 예시">
        ${item.recipes.map((recipe) => `<span class="chip">${escapeHtml(recipe.name)} <small>${escapeHtml(findCuisine(recipe.cuisine)?.label || "")}</small></span>`).join("")}
      </div>
      <a class="secondary-button link-button" href="./ingredient.html?id=${encodeURIComponent(item.id)}" aria-label="${escapeAttr(item.name)} 상세 보기">보관법과 요리 보기</a>
    </article>`).join("");
}

/**
 * 재료명, 별칭, 대·중분류, 메뉴 이름과 양식(한식·중식 등)을 합쳐 검색용 문자열을 만든다.
 */
function searchableText(item) {
  return normalize([
    item.name,
    ...item.aliases,
    item.major.label,
    item.medium.label,
    ...item.recipes.flatMap((recipe) => [recipe.name, findCuisine(recipe.cuisine)?.label || ""])
  ].join(" "));
}

/**
 * 띄어쓰기와 대소문자를 제거해 한국어·영문 키워드 매칭을 정규화한다.
 */
function normalize(value) {
  return String(value || "").toLocaleLowerCase("ko-KR").replace(/\s+/g, "");
}
