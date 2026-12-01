/**
 * 홈 화면 1단계: 대분류 → 중분류 → 재료 → 추천 요리 미리보기 톱다운 탐색기 모듈.
 * DOM 요소와 상태·콜백을 context로 주입받아 순환 참조 없이 동작한다.
 */

import { FOOD_CATALOG as CATEGORY_DATA, ingredientNamesMatch } from "../food-catalog.js";
import { difficultyLabel, escapeHtml, replayAnimation, scrollToStep } from "../shared/ui-utils.js";

// 대분류 타일에 붙는 아이콘. 카탈로그에 없는 id는 기본 아이콘(🧊)을 쓴다.
export const MAJOR_ICONS = Object.freeze({
  staple: "🍚",
  frozen: "🥟",
  retort: "🥫",
  banchan: "🌶️",
  fresh: "🥕",
  "quick-protein": "🥚"
});

const EXPLORER_LEVEL_ORDER = ["major", "medium", "item", "preview"];

/**
 * 톱다운 탐색은 아무것도 고르지 않은 상태(대분류만 보임)에서 시작한다.
 */
export function getDefaultExplorerSelection() {
  return {
    majorId: null,
    mediumId: null,
    itemId: null
  };
}

/**
 * 현재 선택된 대분류·중분류·재료 객체를 카탈로그에서 찾는다. 고르지 않은 단계는 null을 반환한다.
 */
export function getSelectedExplorer(selection = {}) {
  const major = CATEGORY_DATA.find((entry) => entry.id === selection.majorId) || null;
  const medium = major?.children.find((entry) => entry.id === selection.mediumId) || null;
  const item = medium?.items.find((entry) => entry.id === selection.itemId) || null;
  return { major, medium, item };
}

/**
 * 탐색기 UI 전체를 현재 선택 상태에 맞춰 다시 그린다.
 * changedLevel은 방금 새로 열린 단계로, 그 단계부터 아래만 등장 애니메이션을 다시 재생한다.
 */
export function renderCategoryExplorer(context, changedLevel = "major") {
  const { elements, state, getPantryNames, prefersReducedMotion = false } = context;
  const { major, medium, item } = getSelectedExplorer(state.explorer);
  const changedIndex = EXPLORER_LEVEL_ORDER.indexOf(changedLevel);
  const animateFrom = changedIndex === -1 ? Infinity : changedIndex;

  renderCategoryButtons(
    elements.majorCategories,
    CATEGORY_DATA,
    "major",
    major?.id,
    animateFrom <= 0,
    prefersReducedMotion
  );

  elements.mediumLevel.hidden = !major;
  if (major) {
    renderCategoryButtons(
      elements.mediumCategories,
      major.children,
      "medium",
      medium?.id,
      animateFrom <= 1,
      prefersReducedMotion
    );
  }

  elements.itemLevel.hidden = !medium;
  if (medium) {
    renderSmallCategories(
      elements.smallCategories,
      medium.items,
      item?.id,
      animateFrom <= 2,
      prefersReducedMotion
    );
  }

  elements.previewLevel.hidden = !item;
  if (item) {
    const pantryNames = getPantryNames ? getPantryNames() : [];
    renderSelectedIngredient(elements.selectedIngredientSummary, major, medium, item);
    renderCategoryRecipePreview(elements.categoryRecipes, item, pantryNames);
    if (animateFrom <= 3) {
      replayAnimation(elements.previewLevel, "level-enter", prefersReducedMotion);
    }
  }

  renderDrillPath(elements.drillPath, major, medium, item);
}

/**
 * 상단 브레드크럼(선택 경로) 버튼을 그린다.
 */
export function renderDrillPath(container, major, medium, item) {
  const crumbs = [
    `<button type="button" class="drill-crumb" data-drill="root" ${major ? "" : 'aria-current="step"'}>전체</button>`
  ];
  if (major) {
    crumbs.push(
      `<button type="button" class="drill-crumb" data-drill="major" ${medium ? "" : 'aria-current="step"'}>${escapeHtml(major.label)}</button>`
    );
  }
  if (medium) {
    crumbs.push(
      `<button type="button" class="drill-crumb" data-drill="medium" ${item ? "" : 'aria-current="step"'}>${escapeHtml(medium.label)}</button>`
    );
  }
  if (item) {
    crumbs.push(`<span class="drill-crumb is-leaf" aria-current="step">${escapeHtml(item.name)}</span>`);
  }
  container.innerHTML = crumbs.join('<span class="drill-sep" aria-hidden="true">›</span>');
}

/**
 * 대분류/중분류 선택 버튼 그리드를 렌더링한다.
 */
export function renderCategoryButtons(container, items, type, selectedId, animate, prefersReducedMotion = false) {
  container.innerHTML = "";

  for (const entry of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `category-button ${entry.id === selectedId ? "active" : ""}`;
    button.dataset[`${type}Id`] = entry.id;
    button.setAttribute("aria-pressed", String(entry.id === selectedId));
    const icon = type === "major"
      ? `<span class="category-icon" aria-hidden="true">${MAJOR_ICONS[entry.id] || "🧊"}</span>`
      : "";
    button.innerHTML = `
      ${icon}
      <strong>${escapeHtml(entry.label)}</strong>
      <span>${escapeHtml(entry.description)}</span>
    `;
    container.append(button);
  }
  if (animate) {
    replayAnimation(container, "stagger", prefersReducedMotion);
  }
}

/**
 * 소분류(재료 칩) 버튼 목록을 렌더링한다.
 */
export function renderSmallCategories(container, items, selectedId, animate, prefersReducedMotion = false) {
  container.innerHTML = "";

  for (const entry of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `category-chip ${entry.id === selectedId ? "active" : ""}`;
    button.dataset.itemId = entry.id;
    button.setAttribute("aria-pressed", String(entry.id === selectedId));
    button.textContent = entry.name;
    container.append(button);
  }
  if (animate) {
    replayAnimation(container, "stagger", prefersReducedMotion);
  }
}

/**
 * 브레드크럼 클릭 시 지정한 단계까지 선택 상태를 되돌린다.
 */
export function resetExplorerTo(context, level) {
  const { state } = context;
  if (level === "root") {
    state.explorer = getDefaultExplorerSelection();
    renderCategoryExplorer(context, "medium");
  } else if (level === "major") {
    state.explorer = { ...state.explorer, mediumId: null, itemId: null };
    renderCategoryExplorer(context, "item");
  } else if (level === "medium") {
    state.explorer = { ...state.explorer, itemId: null };
    renderCategoryExplorer(context, "preview");
  }
}

/**
 * 선택된 재료 요약 카드와 상세 도감 링크를 렌더링한다.
 */
export function renderSelectedIngredient(container, major, medium, item) {
  container.innerHTML = `
    <div>
      <strong>${escapeHtml(item.name)}</strong>
      <span>${escapeHtml(major.label)} / ${escapeHtml(medium.label)}</span>
    </div>
    <p>${escapeHtml(item.priorityNote)}</p>
    <div class="chip-row">
      ${item.ingredients.slice(0, 6).map((ingredient) => `<span class="chip">${escapeHtml(ingredient)}</span>`).join("")}
    </div>
    <a class="text-link" href="./ingredient.html?id=${encodeURIComponent(item.id)}">${escapeHtml(item.name)} 보관법과 전체 요리 보기</a>
  `;
}

/**
 * 선택한 재료의 미리보기 레시피 3종을 카드로 렌더링한다.
 */
export function renderCategoryRecipePreview(container, item, pantryNames = []) {
  container.innerHTML = "";

  item.recipes.forEach((recipe, index) => {
    const fullRecipe = toFullCategoryRecipe(item, recipe, index, pantryNames);
    const article = document.createElement("article");
    article.className = "mini-recipe-card";
    article.innerHTML = `
      <div>
        <h3>${escapeHtml(fullRecipe.name)}</h3>
        <div class="recipe-meta">
          <span class="tag">약 ${fullRecipe.cookTimeMinutes}분</span>
          <span class="tag">${difficultyLabel(fullRecipe.difficulty)}</span>
        </div>
      </div>
      <p>${escapeHtml(fullRecipe.reason)}</p>
      <p class="recipe-availability">저장된 보유 재료 ${fullRecipe.ownedIngredients.length}개 · 추가 확인 필요 ${fullRecipe.missingIngredients.length}개</p>
    `;
    container.append(article);
  });
}

/**
 * 대분류를 선택하고 하위 중분류 단계를 연다.
 */
export function selectMajorCategory(context, majorId) {
  const { elements, state, prefersReducedMotion = false } = context;
  const major = CATEGORY_DATA.find((entry) => entry.id === majorId) || CATEGORY_DATA[0];
  const changed = state.explorer.majorId !== major.id;
  state.explorer = {
    majorId: major.id,
    mediumId: changed ? null : state.explorer.mediumId,
    itemId: changed ? null : state.explorer.itemId
  };
  renderCategoryExplorer(context, changed ? "medium" : "none");
  scrollToStep(elements.mediumLevel, prefersReducedMotion);
}

/**
 * 중분류를 선택하고 하위 재료 단계를 연다.
 */
export function selectMediumCategory(context, mediumId) {
  const { elements, state, prefersReducedMotion = false } = context;
  const { major } = getSelectedExplorer(state.explorer);
  if (!major) {
    return;
  }
  const medium = major.children.find((entry) => entry.id === mediumId) || major.children[0];
  const changed = state.explorer.mediumId !== medium.id;
  state.explorer = {
    majorId: major.id,
    mediumId: medium.id,
    itemId: changed ? null : state.explorer.itemId
  };
  renderCategoryExplorer(context, changed ? "item" : "none");
  scrollToStep(elements.itemLevel, prefersReducedMotion);
}

/**
 * 재료를 선택해 미리보기 카드와 3단계 추천 결과를 즉시 갱신한다.
 */
export function selectSmallCategory(context, itemId) {
  const { elements, state, getPantryNames, onSelectRecommendation, prefersReducedMotion = false } = context;
  const { major, medium } = getSelectedExplorer(state.explorer);
  if (!major || !medium) {
    return;
  }
  const item = medium.items.find((entry) => entry.id === itemId) || medium.items[0];
  state.explorer = {
    majorId: major.id,
    mediumId: medium.id,
    itemId: item.id
  };
  renderCategoryExplorer(context, "preview");
  const pantryNames = getPantryNames ? getPantryNames() : [];
  onSelectRecommendation?.(buildCategoryRecommendation(item, pantryNames));
  scrollToStep(elements.previewLevel, prefersReducedMotion);
}

/**
 * 고른 재료를 2단계 입력란에 "쌓는다". 이미 있는 재료는 다시 넣지 않는다.
 * 반환값: 반영할 재료가 있었는지 여부.
 */
export function applySelectedCategoryToForm(context, options = {}) {
  const { elements, state, showMessage, prefersReducedMotion = false } = context;
  const { item } = getSelectedExplorer(state.explorer);
  if (!item) {
    showMessage?.("먼저 1단계에서 재료를 골라 주세요.", true);
    return false;
  }

  const showStatus = options.showStatus !== false;
  const { ingredientsInput, priorityNotesInput, goalSelect, servingsInput, maxCookTimeSelect } = elements;
  const current = ingredientsInput.value.split(/[,\n]/).map((entry) => entry.trim()).filter(Boolean);
  const alreadyListed = current.some((entry) => ingredientNamesMatch(entry, item.name));

  ingredientsInput.value = (alreadyListed ? current : [...current, item.name]).join(", ");
  priorityNotesInput.value = item.priorityNote;
  if (!current.length) {
    goalSelect.value = "quick";
    servingsInput.value = "1";
    maxCookTimeSelect.value = item.recipes.some((recipe) => recipe.cookTimeMinutes <= 10) ? "10" : "20";
  }
  replayAnimation(ingredientsInput, "field-flash", prefersReducedMotion);

  if (showStatus) {
    showMessage?.(
      `${item.name}${alreadyListed ? "은(는) 이미 재료 목록에 있습니다" : "을(를) 재료 목록에 추가했습니다"}. 다른 재료도 위에서 골라 계속 쌓을 수 있어요. 위 조합은 아이디어이며 DB 보유 재료로 처리되지 않습니다.`,
      false
    );
  }
  return true;
}

/**
 * 선택된 재료의 카탈로그 레시피들을 3단계 추천 응답 형식(curated)으로 변환한다.
 */
export function buildCategoryRecommendation(item, pantryNames = []) {
  const recipes = item.recipes.map((recipe, index) => toFullCategoryRecipe(item, recipe, index, pantryNames));

  return {
    recipes,
    priorityIngredients: [item.name],
    summary: `${item.name}로 바로 만들기 좋은 자취생 메뉴입니다.`,
    totals: {
      bestSavings: Math.max(...recipes.map((recipe) => recipe.estimatedSavings)),
      averageDeliveryCost: 12000,
      estimatedHomeCookingCost: 3500
    },
    meta: {
      source: "curated",
      logging: {
        stored: false
      }
    }
  };
}

/**
 * 카탈로그 단일 레시피를 보유/부족 재료 판정 및 예상 절약 금액을 포함한 전체 레시피 객체로 확장한다.
 */
export function toFullCategoryRecipe(item, recipe, index, pantryNames = []) {
  const required = recipe.requiredIngredients || [];
  const ownedRequired = required.filter((entry) => pantryNames.some((name) => ingredientNamesMatch(name, entry.name)));
  const missingRequired = required.filter((entry) => !pantryNames.some((name) => ingredientNamesMatch(name, entry.name)));

  return {
    id: recipe.id,
    name: recipe.name,
    reason: recipe.reason,
    ownedIngredients: ownedRequired.map((entry) => entry.name),
    missingIngredients: missingRequired.map((entry) => entry.name),
    requiredIngredients: required,
    optionalIngredients: recipe.optionalIngredients || [],
    equipment: recipe.equipment || [],
    cookTimeMinutes: recipe.cookTimeMinutes,
    difficulty: recipe.difficulty,
    steps: recipe.steps,
    doneness: recipe.doneness,
    sourceRefs: recipe.sourceRefs || [],
    reviewedAt: recipe.reviewedAt,
    adaptationNote: recipe.adaptationNote,
    sourceScope: recipe.sourceScope,
    estimateNote: recipe.estimateNote,
    estimatedDeliveryCost: 12000,
    estimatedHomeCookingCost: 3500 + index * 300,
    estimatedSavings: 8500 - index * 300,
    costEstimateNote: "가격은 1인분 예시이며 실제 구매가·사용량·배달비에 따라 달라집니다."
  };
}

/**
 * 탐색기 이벤트 바인딩과 렌더링 메서드를 묶은 컨트롤러를 생성한다.
 */
export function createCategoryExplorer(context) {
  const { elements, onRequestRecommendation, prefersReducedMotion = false } = context;

  function bindEvents() {
    elements.majorCategories.addEventListener("click", (event) => {
      const button = event.target.closest("[data-major-id]");
      if (button) {
        selectMajorCategory(context, button.dataset.majorId);
      }
    });

    elements.mediumCategories.addEventListener("click", (event) => {
      const button = event.target.closest("[data-medium-id]");
      if (button) {
        selectMediumCategory(context, button.dataset.mediumId);
      }
    });

    elements.smallCategories.addEventListener("click", (event) => {
      const button = event.target.closest("[data-item-id]");
      if (button) {
        selectSmallCategory(context, button.dataset.itemId);
      }
    });

    elements.drillPath.addEventListener("click", (event) => {
      const button = event.target.closest("[data-drill]");
      if (button) {
        resetExplorerTo(context, button.dataset.drill);
      }
    });

    elements.applyCategoryButton.addEventListener("click", () => {
      if (applySelectedCategoryToForm(context)) {
        scrollToStep(elements.inputStep, prefersReducedMotion);
      }
    });

    elements.requestCategoryButton.addEventListener("click", async () => {
      if (!applySelectedCategoryToForm(context, { showStatus: false })) {
        return;
      }
      await onRequestRecommendation?.();
    });
  }

  return {
    bindEvents,
    render: (changedLevel) => renderCategoryExplorer(context, changedLevel),
    resetTo: (level) => resetExplorerTo(context, level),
    selectMajor: (majorId) => selectMajorCategory(context, majorId),
    selectMedium: (mediumId) => selectMediumCategory(context, mediumId),
    selectSmall: (itemId) => selectSmallCategory(context, itemId),
    applyToForm: (options) => applySelectedCategoryToForm(context, options)
  };
}
