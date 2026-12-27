/**
 * 재료 상세 페이지(ingredient.html) 스크립트.
 * URL `?id=` 파라미터로 카탈로그 항목을 조회해 보관·안전 정보, 1인분 레시피 3종, 근거 출처를 렌더링한다.
 */
import { CATALOG_REVIEWED_AT, FOOD_CATALOG_SOURCES, OPTIONAL_INGREDIENT_NOTE, findCatalogItem, findCuisine } from "./food-catalog.js";
import { initPageGuestBar } from "./shared/auth-modal.js";
import { escapeHtml, escapeAttr } from "./shared/ui-utils.js";

const root = document.querySelector("#ingredientDetail");
const title = document.querySelector("#ingredientPageTitle");
const params = new URLSearchParams(location.search);
const item = findCatalogItem(params.get("id"));
// 도감 트리(양식 → 분류 → 재료 → 메뉴)에서 들어왔으면 그 양식을 기억해 "돌아가기"가 같은 위치로 가게 한다.
const fromCuisine = findCuisine(params.get("cuisine"));

if (!item) renderMissing();
else {
  renderItem(item);
  focusTargetRecipe();
}
initPageGuestBar();

/**
 * 요청한 `?id=`에 해당하는 재료가 없을 때 XSS에 안전한 고정 안내 카드를 표시한다.
 */
function renderMissing() {
  document.title = "재료를 찾을 수 없습니다 | 자취생의 모든것";
  title.textContent = "재료를 찾을 수 없습니다";
  root.innerHTML = `
    <section class="panel missing-ingredient-card">
      <p class="eyebrow">Unknown ingredient</p>
      <h2>요청한 재료 ID가 없어요.</h2>
      <p class="muted-copy">주소를 다시 확인하거나 재료 도감에서 원하는 재료를 검색하세요.</p>
      <a class="primary-button link-button" href="./ingredients.html">재료 도감으로 돌아가기</a>
    </section>`;
}

/**
 * 선택된 재료의 요약, 보관·안전 정보, 근거 출처 및 3가지 1인분 레시피를 렌더링한다.
 */
function renderItem(value) {
  document.title = `${value.name} 보관법과 요리 | 자취생의 모든것`;
  title.textContent = value.name;
  root.innerHTML = `
    <nav class="detail-back-row" aria-label="현재 위치">
      <a class="text-link" href="${escapeAttr(backHref(value))}">← 재료 도감${fromCuisine ? ` (${escapeHtml(fromCuisine.label)})` : ""}</a>
      <span>${escapeHtml(value.major.label)} / ${escapeHtml(value.medium.label)}</span>
    </nav>
    <section class="panel ingredient-detail-summary">
      <div class="section-heading">
        <p class="eyebrow">${escapeHtml(value.major.label)} · ${escapeHtml(value.medium.label)}</p>
        <h2>${escapeHtml(value.name)}</h2>
      </div>
      <p>${escapeHtml(value.details.summary)}</p>
      <!-- 도감에서 시작해도 홈 흐름으로 이어지게: 이 재료를 담은 채로 냉장고 털기를 연다. -->
      <a class="primary-button link-button add-to-fridge" href="./?add=${encodeURIComponent(value.name)}">${escapeHtml(value.name)} 담고 냉장고 털기</a>
      <dl class="ingredient-facts">
        <div><dt>1인분 시작량</dt><dd>${escapeHtml(value.details.servingGuide)}</dd></div>
        <div><dt>보관</dt><dd>${escapeHtml(value.details.storage)}</dd></div>
        <div><dt>안전·손질</dt><dd>${escapeHtml(value.details.safety)}</dd></div>
      </dl>
      <p class="source-scope">${escapeHtml(value.sourceScope)} · 검토일 ${escapeHtml(value.reviewedAt || CATALOG_REVIEWED_AT)}</p>
      ${renderSources(value.sourceRefs)}
    </section>
    <section aria-labelledby="recipeTitle">
      <div class="section-heading detail-heading">
        <p class="eyebrow">Original adaptations</p>
        <h2 id="recipeTitle">${escapeHtml(value.name)} 요리 3가지</h2>
      </div>
      <div class="ingredient-recipe-grid">
        ${value.recipes.map(renderRecipe).join("")}
      </div>
    </section>`;
  root.querySelector("section")?.setAttribute("aria-busy", "false");
}

/**
 * 개별 1인분 레시피 카드(필수/선택 재료, 조리도구, 조리 순서, 완료 기준, 출처)를 생성한다.
 */
function renderRecipe(recipe) {
  const cuisine = findCuisine(recipe.cuisine);
  return `<article id="recipe-${escapeAttr(recipe.id)}" class="recipe-card ingredient-recipe-card">
    <div>
      <h3>${escapeHtml(recipe.name)}</h3>
      <div class="recipe-meta">${cuisine ? `<span class="tag">${escapeHtml(cuisine.label)}</span>` : ""}<span class="tag">약 ${recipe.cookTimeMinutes}분</span><span class="tag">1인분</span></div>
    </div>
    <p>${escapeHtml(recipe.reason)}</p>
    ${renderIngredientGroup("필수 재료", recipe.requiredIngredients)}
    ${renderIngredientGroup("선택 재료", recipe.optionalIngredients)}
    ${recipe.optionalIngredients.length ? `<p class="muted-copy">${escapeHtml(OPTIONAL_INGREDIENT_NOTE)}</p>` : ""}
    <div><strong>조리도구</strong><p>${recipe.equipment.map(escapeHtml).join(", ")}</p></div>
    <div><strong>조리 순서</strong><ol class="steps">${recipe.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol></div>
    <div><strong>완료 기준</strong><p>${escapeHtml(recipe.doneness)}</p></div>
    <div class="recipe-notes">
      <p>${escapeHtml(recipe.adaptationNote)}</p>
      ${recipe.estimateNote ? `<p>${escapeHtml(recipe.estimateNote)}</p>` : ""}
      <p>${escapeHtml(recipe.sourceScope)}</p>
      <p>검토일 ${escapeHtml(recipe.reviewedAt)}</p>
      ${renderSources(recipe.sourceRefs)}
    </div>
  </article>`;
}

/**
 * 필수/선택 재료 목록 섹션을 HTML로 조립한다.
 */
function renderIngredientGroup(label, entries) {
  return `<div><strong>${label}</strong><ul class="ingredient-list">${entries.length ? entries.map((entry) => `<li>${escapeHtml(entry.name)} · ${escapeHtml(entry.amount)}</li>`).join("") : '<li class="empty-state">없음</li>'}</ul></div>`;
}

/**
 * 식약처 등 식품안전·공공 참고 출처 ID 목록을 중복 제거해 외부 링크 목록으로 렌더링한다.
 */
function renderSources(refs) {
  const links = [...new Set(refs || [])].map((ref) => {
    const source = FOOD_CATALOG_SOURCES[ref];
    return source ? `<li><a href="${escapeAttr(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.label)}</a><span>${escapeHtml(source.scope)}</span></li>` : "";
  }).filter(Boolean).join("");
  return links ? `<div class="source-block"><strong>근거와 적용 범위</strong><ul>${links}</ul></div>` : "";
}

/**
 * 도감 트리에서 왔으면 그 양식·분류·재료가 선택된 도감 주소를, 아니면 도감 첫 화면을 돌려준다.
 */
function backHref(value) {
  if (!fromCuisine || !value.recipes.some((recipe) => recipe.cuisine === fromCuisine.id)) return "./ingredients.html";
  const query = new URLSearchParams({ cuisine: fromCuisine.id, major: value.major.id, item: value.id });
  return `./ingredients.html?${query}`;
}

/**
 * 주소의 #recipe-... 로 들어오면 그 메뉴 카드로 스크롤하고 강조한다.
 * 카드는 스크립트가 그린 뒤에 생기므로 브라우저 기본 앵커 이동이 동작하지 않아 직접 처리한다.
 */
function focusTargetRecipe() {
  let id = "";
  try {
    id = decodeURIComponent(location.hash.slice(1));
  } catch {
    return; // 깨진 주소(%E0 등)는 무시한다.
  }
  if (!id.startsWith("recipe-")) return;
  const card = document.getElementById(id);
  if (!card) return;
  card.classList.add("is-target");
  card.setAttribute("tabindex", "-1");
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  card.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  card.focus({ preventScroll: true });
}
