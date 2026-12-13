/**
 * 홈 화면 1단계: 대분류 → 중분류 → 재료 톱다운 탐색기 모듈.
 * DOM 요소와 상태·콜백을 context로 주입받아 순환 참조 없이 동작한다.
 *
 * [UX 원칙]
 * - 재료 칩은 "누르면 담기, 다시 누르면 빼기" 한 가지 동작만 한다. 담을지/바로 추천받을지 고르게 하지 않는다(No Forced Choice).
 * - 이미 담은 재료는 칩에 ✓로 표시해, 무엇을 골랐는지 외우거나 아래로 내려가 확인하지 않아도 된다(No Memorizing).
 * - 재료를 눌러도 화면을 다른 곳으로 끌고 가지 않는다. 같은 자리에서 다른 재료를 계속 고른다.
 */

import { FOOD_CATALOG as CATEGORY_DATA } from "../food-catalog.js";
import { escapeHtml, replayAnimation, scrollToStep } from "../shared/ui-utils.js";

// 대분류 타일에 붙는 아이콘. 카탈로그에 없는 id는 기본 아이콘(🧊)을 쓴다.
export const MAJOR_ICONS = Object.freeze({
  staple: "🍚",
  frozen: "🥟",
  retort: "🥫",
  banchan: "🌶️",
  fresh: "🥕",
  "quick-protein": "🥚"
});

const EXPLORER_LEVEL_ORDER = ["major", "medium", "item"];

/**
 * 톱다운 탐색은 아무것도 고르지 않은 상태(대분류만 보임)에서 시작한다.
 */
export function getDefaultExplorerSelection() {
  return {
    majorId: null,
    mediumId: null
  };
}

/**
 * 현재 선택된 대분류·중분류 객체를 카탈로그에서 찾는다. 고르지 않은 단계는 null을 반환한다.
 */
export function getSelectedExplorer(selection = {}) {
  const major = CATEGORY_DATA.find((entry) => entry.id === selection.majorId) || null;
  const medium = major?.children.find((entry) => entry.id === selection.mediumId) || null;
  return { major, medium };
}

/**
 * 탐색기 UI 전체를 현재 선택 상태에 맞춰 다시 그린다.
 * changedLevel은 방금 새로 열린 단계로, 그 단계부터 아래만 등장 애니메이션을 다시 재생한다.
 */
export function renderCategoryExplorer(context, changedLevel = "major") {
  const { elements, state, isPicked = () => false, prefersReducedMotion = false } = context;
  const { major, medium } = getSelectedExplorer(state.explorer);
  const changedIndex = EXPLORER_LEVEL_ORDER.indexOf(changedLevel);
  const animateFrom = changedIndex === -1 ? Infinity : changedIndex;

  renderCategoryButtons(elements.majorCategories, CATEGORY_DATA, "major", major?.id, animateFrom <= 0, prefersReducedMotion);

  elements.mediumLevel.hidden = !major;
  if (major) {
    renderCategoryButtons(elements.mediumCategories, major.children, "medium", medium?.id, animateFrom <= 1, prefersReducedMotion);
  }

  elements.itemLevel.hidden = !medium;
  if (medium) {
    renderIngredientChips(elements.smallCategories, medium.items, isPicked, animateFrom <= 2, prefersReducedMotion);
  }

  renderDrillPath(elements.drillPath, major, medium);
}

/**
 * 상단 브레드크럼(선택 경로) 버튼을 그린다.
 */
export function renderDrillPath(container, major, medium) {
  const crumbs = [
    `<button type="button" class="drill-crumb" data-drill="root" ${major ? "" : 'aria-current="step"'}>전체</button>`
  ];
  if (major) {
    crumbs.push(
      `<button type="button" class="drill-crumb" data-drill="major" ${medium ? "" : 'aria-current="step"'}>${escapeHtml(major.label)}</button>`
    );
  }
  if (medium) {
    crumbs.push(`<span class="drill-crumb is-leaf" aria-current="step">${escapeHtml(medium.label)}</span>`);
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
 * 재료 칩을 그린다. 이미 담은 재료는 ✓(aria-pressed=true)로 표시한다.
 */
export function renderIngredientChips(container, items, isPicked, animate, prefersReducedMotion = false) {
  container.innerHTML = "";

  for (const entry of items) {
    const picked = Boolean(isPicked(entry.name));
    const button = document.createElement("button");
    button.type = "button";
    button.className = `category-chip ${picked ? "active" : ""}`;
    button.dataset.itemId = entry.id;
    button.dataset.ingredientName = entry.name;
    button.setAttribute("aria-pressed", String(picked));
    button.textContent = entry.name;
    container.append(button);
  }
  if (animate) {
    replayAnimation(container, "stagger", prefersReducedMotion);
  }
}

/**
 * 담은 재료가 바뀌었을 때 화면에 보이는 칩의 ✓ 표시만 다시 맞춘다(다시 그리지 않아 애니메이션이 튀지 않는다).
 */
export function syncIngredientChips(container, isPicked) {
  container.querySelectorAll("[data-ingredient-name]").forEach((button) => {
    const picked = Boolean(isPicked(button.dataset.ingredientName));
    button.classList.toggle("active", picked);
    button.setAttribute("aria-pressed", String(picked));
  });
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
    state.explorer = { ...state.explorer, mediumId: null };
    renderCategoryExplorer(context, "item");
  }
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
    mediumId: changed ? null : state.explorer.mediumId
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
  state.explorer = { majorId: major.id, mediumId: medium.id };
  renderCategoryExplorer(context, changed ? "item" : "none");
  scrollToStep(elements.itemLevel, prefersReducedMotion);
}

/**
 * 탐색기 이벤트 바인딩과 렌더링 메서드를 묶은 컨트롤러를 생성한다.
 */
export function createCategoryExplorer(context) {
  const { elements, onToggleIngredient } = context;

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

    // 재료 칩: 누르면 담고, 다시 누르면 뺀다.
    elements.smallCategories.addEventListener("click", (event) => {
      const button = event.target.closest("[data-ingredient-name]");
      if (button) {
        onToggleIngredient?.(button.dataset.ingredientName);
      }
    });

    elements.drillPath.addEventListener("click", (event) => {
      const button = event.target.closest("[data-drill]");
      if (button) {
        resetExplorerTo(context, button.dataset.drill);
      }
    });
  }

  return {
    bindEvents,
    render: (changedLevel) => renderCategoryExplorer(context, changedLevel),
    syncPicked: () => syncIngredientChips(elements.smallCategories, context.isPicked || (() => false)),
    resetTo: (level) => resetExplorerTo(context, level),
    selectMajor: (majorId) => selectMajorCategory(context, majorId),
    selectMedium: (mediumId) => selectMediumCategory(context, mediumId)
  };
}
