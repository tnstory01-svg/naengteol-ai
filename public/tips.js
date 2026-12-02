/**
 * 생활도구 페이지(tools.html)의 `#tips` 탭(요리 꿀팁)을 제어하는 스크립트.
 * 정적 `[data-tip-card]` 카드를 분야(손질·보관·조리·양념·안전·절약)와 검색어로 거른다.
 */

const searchInput = document.querySelector("#tipSearch");
const filterButtons = [...document.querySelectorAll("[data-tip-filter]")];
const cards = [...document.querySelectorAll("[data-tip-card]")];
const tipCount = document.querySelector("#tipCount");
const tipsEmpty = document.querySelector("#tipsEmpty");

/* ───────────── 필터 · 검색 이벤트 및 초기 렌더링 ───────────── */

let activeFilter = "all";

filterButtons.forEach((button) => {
  button.addEventListener("click", () => {
    activeFilter = button.dataset.tipFilter || "all";
    updateFilterButtons();
    renderTips();
  });
});

if (searchInput) {
  searchInput.addEventListener("input", renderTips);
}

updateFilterButtons();
renderTips();

function updateFilterButtons() {
  filterButtons.forEach((button) => {
    const isActive = (button.dataset.tipFilter || "all") === activeFilter;
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-pressed", String(isActive));
  });
}

/* ───────────── 정적 꿀팁 카드 필터링 ───────────── */

function renderTips() {
  const query = normalize(searchInput?.value || "");
  let visibleCount = 0;

  cards.forEach((card) => {
    const categories = String(card.dataset.tipCategory || "").split(/\s+/);
    const haystack = normalize(`${card.textContent || ""} ${card.dataset.tipKeywords || ""}`);
    const matchesFilter = activeFilter === "all" || categories.includes(activeFilter);
    const matchesQuery = !query || haystack.includes(query);
    const visible = matchesFilter && matchesQuery;

    card.classList.toggle("hidden", !visible);
    if (visible) {
      visibleCount += 1;
    }
  });

  if (tipCount) {
    tipCount.textContent = `${visibleCount}개`;
  }
  if (tipsEmpty) {
    tipsEmpty.classList.toggle("hidden", visibleCount !== 0);
  }
}

function normalize(value) {
  return String(value).trim().toLocaleLowerCase("ko-KR");
}
