/**
 * 재료 도감 목록 페이지(ingredients.html) 스크립트.
 * 48개 카탈로그 항목을 카드로 렌더링하고 이름·별칭·분류·요리명 기준 즉시 검색을 제공한다.
 */
import { flattenCatalog } from "./food-catalog.js";
import { escapeHtml } from "./shared/ui-utils.js";

const search = document.querySelector("#ingredientSearch");
const container = document.querySelector("#ingredientCatalog");
const count = document.querySelector("#catalogCount");
const empty = document.querySelector("#catalogEmpty");
const items = flattenCatalog();

render(items);
search.addEventListener("input", () => {
  const query = normalize(search.value);
  const filtered = query
    ? items.filter((item) => searchableText(item).includes(query))
    : items;
  render(filtered);
});

/**
 * 필터링된 재료 목록을 도감 그리드에 렌더링하고 개수와 빈 상태 안내를 갱신한다.
 */
function render(results) {
  container.innerHTML = "";
  count.textContent = `전체 ${items.length}개 중 ${results.length}개 표시`;
  empty.classList.toggle("hidden", results.length > 0);
  for (const item of results) {
    const article = document.createElement("article");
    article.className = "ingredient-catalog-card";
    article.innerHTML = `
      <div>
        <span class="ingredient-breadcrumb">${escapeHtml(item.major.label)} · ${escapeHtml(item.medium.label)}</span>
        <h2><a href="./ingredient.html?id=${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a></h2>
      </div>
      <p>${escapeHtml(item.details.summary)}</p>
      <div class="chip-row" aria-label="요리 예시">
        ${item.recipes.map((recipe) => `<span class="chip">${escapeHtml(recipe.name)}</span>`).join("")}
      </div>
      <a class="secondary-button link-button" href="./ingredient.html?id=${encodeURIComponent(item.id)}" aria-label="${escapeHtml(item.name)} 상세 보기">보관법과 요리 보기</a>
    `;
    container.append(article);
  }
}

/**
 * 재료명, 별칭, 대·중분류, 대표 레시피 제목을 합쳐 검색용 문자열을 만든다.
 */
function searchableText(item) {
  return normalize([item.name, ...item.aliases, item.major.label, item.medium.label, ...item.recipes.map((recipe) => recipe.name)].join(" "));
}

/**
 * 띄어쓰기와 대소문자를 제거해 한국어·영문 키워드 매칭을 정규화한다.
 */
function normalize(value) {
  return String(value || "").toLocaleLowerCase("ko-KR").replace(/\s+/g, "");
}
