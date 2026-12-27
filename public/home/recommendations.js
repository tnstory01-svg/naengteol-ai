/**
 * 홈 화면 3단계: 절약 리포트, 우선 처리 재료 칩, 레시피 카드 렌더링 및 메뉴 선택 모듈.
 * 메뉴 선택 시 카드별 멱등성 키(freshKey)를 재사용해 네트워크 재시도에도 중복 저장을 막는다.
 *
 * [UX 원칙]
 * - 카드에는 고르는 데 필요한 것(시간·난이도·절약액·더 필요한 재료)만 먼저 보이고,
 *   분량·조리 순서·출처·주의 문구는 "재료와 조리법 보기"를 눌렀을 때만 펼친다(No Useless Info).
 * - 결과 안내에는 내부 용어(fallback, Groq 등) 없이 요약만 쓴다.
 * - 로그인 권유는 이 브라우저에서 한 번만 보여 준다.
 * - [Look ahead] 없는 재료는 카드에서 바로 장바구니(생활도구)로 보낸다. 장 볼 목록을 다시 적지 않게 한다.
 * - [Care about Users] 고른 메뉴는 onRecipeSelected로 알려, 다른 화면에 다녀와도 "선택 완료"가 유지되게 한다.
 */

import { FOOD_CATALOG_SOURCES, OPTIONAL_INGREDIENT_NOTE } from "../food-catalog.js";
import { formatApiError } from "../shared/api-client.js";
import { recordLocalMenuSelection } from "../shared/local-account.js";
import { addToShoppingList } from "../shared/shopping-list.js";
import {
  difficultyLabel,
  escapeAttr,
  escapeHtml,
  formatKrw,
  freshKey,
  isFirstTime,
  uniqueValues
} from "../shared/ui-utils.js";

// 공공 API 정제 레시피 출처 메타데이터 (식약처 COOKRCP01 등)
const PUBLIC_RECIPE_SOURCES = Object.freeze({
  "mfds-cookrcp01": {
    label: "식품의약품안전처 조리식품의 레시피 DB",
    url: "https://www.foodsafetykorea.go.kr/api/openApiInfo.do"
  }
});

/**
 * 추천 응답 전체(안내 문구, 절약 리포트, 우선 재료, 레시피 카드)를 화면에 반영한다.
 */
export function renderRecommendation(context, data) {
  const { elements, state, showMessage } = context;
  showMessage(data.summary || "입력한 재료로 만들 수 있는 메뉴를 골랐어요.", false);

  const totals = data.totals || {};
  elements.reportPanel?.removeAttribute("hidden");
  elements.bestSavings.textContent = formatKrw(totals.bestSavings || 0);
  elements.deliveryCost.textContent = formatKrw(totals.averageDeliveryCost || 12000);
  elements.homeCost.textContent = formatKrw(totals.estimatedHomeCookingCost || 3500);
  elements.savingsBarFill.style.width = `${Math.min(100, Math.round(((totals.bestSavings || 0) / 12000) * 100))}%`;

  state.latestRecommendationId = data.recommendationId || null;
  renderPriorityIngredients(elements.priorityIngredients, data.priorityIngredients || []);
  renderRecipes(context, data.recipes || [], state.latestRecommendationId);
}

/**
 * 먼저 써야 할 재료 칩 목록을 렌더링한다.
 */
export function renderPriorityIngredients(container, items) {
  container.innerHTML = "";

  if (!items.length) {
    container.innerHTML = '<span class="empty-state">털기 후 표시됩니다.</span>';
    return;
  }

  for (const item of items) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = item;
    container.append(chip);
  }
}

/**
 * 추천 레시피 목록을 카드로 생성하고 '이 요리 할래요' 선택 핸들러를 연결한다.
 */
export function renderRecipes(context, recipes, recommendationId) {
  const { elements } = context;
  elements.recipesContainer.innerHTML = "";

  for (const recipe of recipes) {
    const article = document.createElement("article");
    article.className = "recipe-card";
    article.dataset.recipeId = recipe.id || "";

    const missing = recipe.missingIngredients?.length
      ? recipe.missingIngredients.map(escapeHtml).join(", ")
      : "추가로 확인할 필수 재료 없음";
    const requiredIngredients = normalizeIngredientEntries(recipe.requiredIngredients);
    const optionalIngredients = normalizeIngredientEntries(recipe.optionalIngredients);
    const sourceLinks = renderSourceLinks(recipe.sourceRefs);
    const nutritionLine = formatNutritionSummary(recipe.nutrition);
    const costNote = recipe.costEstimateNote || "가격은 1인분 예시이며 실제 구매가·사용량·배달비에 따라 달라집니다.";

    article.innerHTML = `
      <div class="recipe-topline">
        <div>
          <h3>${escapeHtml(recipe.name)}</h3>
          <div class="recipe-meta">
            <span class="tag">약 ${Number(recipe.cookTimeMinutes) || 0}분</span>
            <span class="tag">${difficultyLabel(recipe.difficulty)}</span>
            <span class="tag money">${formatKrw(recipe.estimatedSavings)} 절약</span>
            ${nutritionLine ? `<span class="tag">${escapeHtml(nutritionLine)}</span>` : ""}
          </div>
        </div>
      </div>
      <p>${escapeHtml(recipe.reason)}</p>
      <p class="recipe-missing"><strong>추가로 확인할 필수 재료</strong> ${missing}</p>
      ${recipe.missingIngredients?.length ? '<button class="secondary-button compact-button add-missing" type="button">없는 재료 장바구니에 담기</button>' : ""}
      <details class="recipe-details">
        <summary>재료와 조리법 보기</summary>
        <div class="recipe-details-body">
          <div>
            <strong>저장된 보유 재료</strong>
            <ul class="ingredient-list">
              ${(recipe.ownedIngredients || []).length ? recipe.ownedIngredients.map((item) => `<li>${escapeHtml(item)}</li>`).join("") : '<li class="empty-state">확인된 보유 재료 없음</li>'}
            </ul>
          </div>
          ${(recipe.inputIngredients || []).length ? `<div><strong>직접 입력한 재료 (보유 미확인)</strong><ul class="ingredient-list">${recipe.inputIngredients.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></div>` : ""}
          <div>
            <strong>필수 재료</strong>
            <ul class="ingredient-list">
              ${requiredIngredients.map((item) => `<li>${escapeHtml(formatIngredientAmount(item))}</li>`).join("") || '<li class="empty-state">필수 재료 정보 없음</li>'}
            </ul>
          </div>
          ${optionalIngredients.length ? `<div><strong>선택 재료</strong><p class="muted-copy">${escapeHtml(OPTIONAL_INGREDIENT_NOTE)}</p><ul class="ingredient-list">${optionalIngredients.map((item) => `<li>${escapeHtml(formatIngredientAmount(item))}</li>`).join("")}</ul></div>` : ""}
          ${recipe.equipment?.length ? `<div><strong>조리도구</strong><p>${recipe.equipment.map(escapeHtml).join(", ")}</p></div>` : ""}
          <div>
            <strong>조리 순서</strong>
            <ol class="steps">
              ${(recipe.steps || []).map((step) => `<li>${escapeHtml(step)}</li>`).join("")}
            </ol>
          </div>
          ${recipe.doneness ? `<div><strong>완료 기준</strong><p>${escapeHtml(recipe.doneness)}</p></div>` : ""}
          <div class="recipe-notes">
            <p>보유 여부는 재료 이름만 대조했습니다. 저장 수량이 필요량보다 충분한지는 직접 확인해 주세요.</p>
            <p>${escapeHtml(costNote)}</p>
            ${recipe.adaptationNote ? `<p>${escapeHtml(recipe.adaptationNote)}</p>` : ""}
            ${recipe.estimateNote ? `<p>${escapeHtml(recipe.estimateNote)}</p>` : ""}
            ${recipe.sourceScope ? `<p>${escapeHtml(recipe.sourceScope)}</p>` : ""}
            ${sourceLinks ? `<p class="source-links">근거: ${sourceLinks}</p>` : ""}
            ${recipe.reviewedAt ? `<p>검토일 ${escapeHtml(recipe.reviewedAt)}</p>` : ""}
          </div>
        </div>
      </details>
      ${recommendationId && recipe.id ? '<button class="primary-button choose-recipe" type="button">이 요리 할래요</button>' : ""}
      <div class="selection-status" role="status"></div>
    `;
    // 저장할 추천 정보가 없는 카드에는 고르기 버튼을 아예 두지 않는다(눌러도 실패하는 버튼을 만들지 않음).
    article.querySelector(".choose-recipe")?.addEventListener("click", () => {
      selectRecipe(context, recommendationId, recipe, article);
    });
    article.querySelector(".add-missing")?.addEventListener("click", () => {
      addMissingToShoppingList(recipe, article);
    });
    elements.recipesContainer.append(article);
  }
}

/**
 * 카드의 "없는 재료"를 생활도구 장바구니에 더하고, 바로 가 볼 수 있는 링크를 카드 안에 보여 준다.
 */
export function addMissingToShoppingList(recipe, article) {
  const status = article.querySelector(".selection-status");
  const added = addToShoppingList(recipe.missingIngredients || []);
  status.classList.remove("error");
  status.innerHTML = `${added ? `없는 재료 ${added}개를 장바구니에 담았어요.` : "없는 재료는 이미 장바구니에 있어요."} <a class="text-link" href="./tools.html#shopping">장바구니 보기</a>`;
}

/**
 * 이미 고른 메뉴 카드를 "선택 완료" 상태로 되돌려 놓는다(다른 화면에 다녀온 뒤 결과를 되살릴 때).
 */
export function markRecipeSelected(context, recipeId) {
  const article = [...context.elements.recipesContainer.querySelectorAll(".recipe-card")]
    .find((card) => card.dataset.recipeId === String(recipeId));
  const button = article?.querySelector(".choose-recipe");
  if (!button) {
    return;
  }
  button.disabled = true;
  button.textContent = "선택 완료";
  article.querySelector(".selection-status").textContent = "고른 메뉴예요. 재료와 조리법을 펼쳐 두었어요.";
  const details = article.querySelector(".recipe-details");
  if (details) {
    details.open = true;
  }
}

/**
 * 사용자가 선택한 메뉴를 서버에 저장하고 카드 상태 및 로그인 내역을 갱신한다.
 */
export async function selectRecipe(context, recommendationId, recipe, article) {
  const { state, apiFetch, showMessage, refreshHistory } = context;

  if (!recommendationId || !recipe.id) {
    showMessage("선택 가능한 추천 정보가 없습니다. 다시 추천받아 주세요.", true);
    return;
  }

  if (!state.authenticated && typeof context.promptLoginIfNeeded === "function") {
    const gate = await context.promptLoginIfNeeded({
      title: "로그인하고 이 메뉴를 기록할까요?",
      subtitle: `로그인하면 ‘${recipe.name}’ 선택 기록과 예상 절약 ${formatKrw(recipe.estimatedSavings)}이 내 기록에 쌓여요.`,
      guestActionLabel: "게스트로 임시 저장하고 계속하기"
    });
    if (!gate.proceed) {
      return;
    }
  }

  const button = article.querySelector(".choose-recipe");
  const status = article.querySelector(".selection-status");
  // 고른 요리는 바로 만들 수 있게 재료와 조리법을 펼쳐 둔다.
  const details = article.querySelector(".recipe-details");
  if (details) {
    details.open = true;
  }

  // 서버 저장 미연결 모드: 이 브라우저(로컬)에 선택 기록을 저장한다.
  if (state.storageDisabled) {
    try {
      recordLocalMenuSelection(state.user?.id || null, { recommendationId, recipe });
    } catch {
      // 로컬 저장소가 차단된 환경에서도 화면 선택 완료 표시는 유지한다.
    }
    button.disabled = true;
    button.textContent = "선택 완료";
    status.classList.remove("error");
    status.textContent = `${recipe.name} 선택 완료 · 예상 절약 ${formatKrw(recipe.estimatedSavings)}`;
    context.onRecipeSelected?.(recipe.id);
    if (state.authenticated) {
      await refreshHistory?.();
    }
    return;
  }

  button.disabled = true;
  status.classList.remove("error");
  status.textContent = "선택을 저장하는 중입니다.";

  try {
    // 응답만 유실된 경우 같은 카드 재시도 시 동일한 idempotencyKey를 재전송해 중복 저장을 방지한다.
    const idempotencyKey = (article.dataset.selectionKey ||= freshKey());
    const data = await apiFetch("/api/menu-selections", {
      method: "POST",
      body: JSON.stringify({ recommendationId, recipeId: recipe.id, idempotencyKey })
    });
    status.textContent = `${recipe.name} 선택 완료 · 예상 절약 ${formatKrw(data.recipeSnapshot?.estimatedSavings ?? recipe.estimatedSavings)}`;
    button.textContent = "선택 완료";
    context.onRecipeSelected?.(recipe.id);
    // 로그인 권유는 이 브라우저에서 처음 한 번만 보여 준다.
    if (!state.authenticated && isFirstTime("naengteol:hint:selection-login")) {
      showMessage("메뉴 선택은 이 기기에 저장되었습니다. 다른 기기에서도 보려면 내 정보에서 로그인하세요.", false);
    }
  } catch (error) {
    button.disabled = false;
    status.textContent = formatApiError(error);
    status.classList.add("error");
    return;
  }

  // 선택 저장 성공 후 내역 새로고침이 실패해도 카드의 선택 완료 상태는 유지한다.
  if (state.authenticated) {
    try {
      await refreshHistory?.();
    } catch (error) {
      showMessage(`메뉴는 저장되었지만 내역을 새로 불러오지 못했습니다. ${formatApiError(error)}`, true);
    }
  }
}

/**
 * 문자열 또는 { name, amount } 형태의 재료 항목을 표준 객체 배열로 정규화한다.
 */
export function normalizeIngredientEntries(items) {
  return (Array.isArray(items) ? items : [])
    .map((item) => (typeof item === "string" ? { name: item, amount: "" } : item))
    .filter((item) => item?.name);
}

/**
 * 재료 이름과 분량을 '이름 · 분량' 형태로 포맷한다.
 */
export function formatIngredientAmount(item) {
  if (typeof item === "string") {
    return item;
  }
  return [item.name, item.amount].filter(Boolean).join(" · ");
}

/**
 * 공공 레시피 영양성분(열량·단백질·나트륨)을 짧은 배지 문구로 포맷한다.
 */
export function formatNutritionSummary(nutrition) {
  if (!nutrition || typeof nutrition !== "object") {
    return "";
  }
  const kcal = Number(nutrition.caloriesKcal);
  if (!Number.isFinite(kcal) || kcal <= 0) {
    return "";
  }
  const parts = [`${Math.round(kcal)}kcal`];
  if (Number.isFinite(Number(nutrition.proteinG)) && Number(nutrition.proteinG) > 0) {
    parts.push(`단백질 ${Number(nutrition.proteinG)}g`);
  }
  if (Number.isFinite(Number(nutrition.sodiumMg)) && Number(nutrition.sodiumMg) > 0) {
    parts.push(`나트륨 ${Math.round(Number(nutrition.sodiumMg))}mg`);
  }
  return parts.join(" · ");
}

/**
 * 레시피 출처 식별자 목록을 안전한 외부 참고 링크 HTML로 변환한다.
 */
export function renderSourceLinks(refs) {
  return uniqueValues(Array.isArray(refs) ? refs : [])
    .map((ref) => {
      const source = FOOD_CATALOG_SOURCES[ref] || PUBLIC_RECIPE_SOURCES[ref];
      return source
        ? `<a href="${escapeAttr(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.label)}</a>`
        : "";
    })
    .filter(Boolean)
    .join(" · ");
}

/**
 * 추천 화면 렌더링 및 선택 컨트롤러를 생성한다.
 */
export function createRecommendationView(context) {
  return {
    renderRecommendation: (data) => renderRecommendation(context, data),
    renderPriorityIngredients: (items) => renderPriorityIngredients(context.elements.priorityIngredients, items),
    renderRecipes: (recipes, recommendationId) => renderRecipes(context, recipes, recommendationId),
    selectRecipe: (recommendationId, recipe, article) => selectRecipe(context, recommendationId, recipe, article),
    markSelected: (recipeId) => markRecipeSelected(context, recipeId)
  };
}
