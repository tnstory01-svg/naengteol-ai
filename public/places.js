/**
 * 생활도구 페이지(tools.html)의 `#places` 탭(놀곳추천)을 제어하는 스크립트.
 * 행정 구분 → 시·도 → 생활권/시군구 계층 선택과 전국 키워드 검색·유형 필터링을 처리한다.
 */
import { PLACE_DATA } from "./places-data.js";
import { escapeHtml } from "./shared/ui-utils.js";

const placeTypeList = document.querySelector("#placeTypeList");
const placeRegionList = document.querySelector("#placeRegionList");
const placeAreaList = document.querySelector("#placeAreaList");
const placeSummary = document.querySelector("#placeSummary");
const placeCardGrid = document.querySelector("#placeCardGrid");
const placeCount = document.querySelector("#placeCount");
const placeEmpty = document.querySelector("#placeEmpty");
const placeSearch = document.querySelector("#placeSearch");
const filterButtons = [...document.querySelectorAll("[data-place-filter]")];


const state = {
  typeId: PLACE_DATA[0].id,
  regionId: PLACE_DATA[0].regions[0].id,
  areaId: PLACE_DATA[0].regions[0].areas[0].id,
  filter: "all"
};

bindEvents();
updateFilterButtons();
renderAll();

/* ───────────── 이벤트 바인딩 및 계층 선택 ───────────── */

function bindEvents() {
  placeTypeList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-type-id]");
    if (!button) {
      return;
    }
    selectType(button.dataset.typeId);
  });

  placeRegionList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-region-id]");
    if (!button) {
      return;
    }
    selectRegion(button.dataset.regionId);
  });

  placeAreaList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-area-id]");
    if (!button) {
      return;
    }
    state.areaId = button.dataset.areaId;
    placeSearch.value = "";
    renderAll();
  });

  placeSearch.addEventListener("input", () => {
    renderPlaces();
  });

  filterButtons.forEach((button) => {
    button.addEventListener("click", () => {
      state.filter = button.dataset.placeFilter || "all";
      updateFilterButtons();
      renderPlaces();
    });
  });
}

function updateFilterButtons() {
  filterButtons.forEach((button) => {
    const isActive = (button.dataset.placeFilter || "all") === state.filter;
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-pressed", String(isActive));
  });
}

function selectType(typeId) {
  const type = PLACE_DATA.find((entry) => entry.id === typeId) || PLACE_DATA[0];
  const region = type.regions[0];
  state.typeId = type.id;
  state.regionId = region.id;
  state.areaId = region.areas[0].id;
  placeSearch.value = "";
  renderAll();
}

function selectRegion(regionId) {
  const type = getSelectedType();
  const region = type.regions.find((entry) => entry.id === regionId) || type.regions[0];
  state.regionId = region.id;
  state.areaId = region.areas[0].id;
  placeSearch.value = "";
  renderAll();
}

/* ───────────── 지역 목록 · 장소 카드 렌더링 ───────────── */

function renderAll() {
  renderTypeList();
  renderRegionList();
  renderAreaList();
  renderSummary();
  renderPlaces();
}

function renderTypeList() {
  placeTypeList.innerHTML = "";
  PLACE_DATA.forEach((type) => {
    placeTypeList.append(createSelectorButton(type, "type", type.id === state.typeId, countPlacesInType(type)));
  });
}

function renderRegionList() {
  const type = getSelectedType();
  placeRegionList.innerHTML = "";
  type.regions.forEach((regionEntry) => {
    placeRegionList.append(createSelectorButton(regionEntry, "region", regionEntry.id === state.regionId, countPlacesInRegion(regionEntry)));
  });
}

function renderAreaList() {
  const regionEntry = getSelectedRegion();
  placeAreaList.innerHTML = "";
  regionEntry.areas.forEach((areaEntry) => {
    placeAreaList.append(createSelectorButton(areaEntry, "area", areaEntry.id === state.areaId, areaEntry.places.length));
  });
}

function renderSummary() {
  const type = getSelectedType();
  const regionEntry = getSelectedRegion();
  const areaEntry = getSelectedArea();
  placeSummary.innerHTML = `
    <div>
      <strong>${escapeHtml(areaEntry.label)}</strong>
      <span>${escapeHtml(type.label)} · ${escapeHtml(regionEntry.label)}</span>
    </div>
    <p>${escapeHtml(areaEntry.description)}</p>
  `;
}

function renderPlaces() {
  const query = normalize(placeSearch.value);
  const areaEntry = getSelectedArea();
  const sourcePlaces = query ? getAllPlaces() : areaEntry.places.map((entry) => ({ ...entry, areaLabel: areaEntry.label, regionLabel: getSelectedRegion().label }));
  const filtered = sourcePlaces.filter((entry) => {
    const matchesFilter = state.filter === "all" || entry.type === state.filter;
    const haystack = normalize(`${entry.name} ${entry.type} ${entry.description} ${entry.mood} ${entry.note} ${entry.areaLabel} ${entry.regionLabel}`);
    return matchesFilter && (!query || haystack.includes(query));
  });

  placeCardGrid.innerHTML = "";
  placeCount.textContent = `${filtered.length}곳`;
  placeEmpty.classList.toggle("hidden", filtered.length !== 0);

  filtered.forEach((entry) => {
    const article = document.createElement("article");
    article.className = "place-card";
    article.innerHTML = `
      <div class="place-card-topline">
        <span class="tip-category">${escapeHtml(entry.type)}</span>
        <span class="metric-label">${escapeHtml(entry.regionLabel)} · ${escapeHtml(entry.areaLabel)}</span>
      </div>
      <h3>${escapeHtml(entry.name)}</h3>
      <p>${escapeHtml(entry.description)}</p>
      <div class="place-meta-row">
        <span>${escapeHtml(entry.mood)}</span>
        <span>${escapeHtml(entry.note)}</span>
      </div>
    `;
    placeCardGrid.append(article);
  });
}

function createSelectorButton(entry, level, isActive, count) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `category-button ${isActive ? "active" : ""}`;
  button.setAttribute("aria-pressed", String(isActive));
  button.dataset[`${level}Id`] = entry.id;
  button.innerHTML = `
    <strong>${escapeHtml(entry.label)}</strong>
    <span>${escapeHtml(entry.description)} · ${count}곳</span>
  `;
  return button;
}

/* ───────────── 데이터 집계 및 검색 정규화 ───────────── */

function getAllPlaces() {
  return PLACE_DATA.flatMap((type) =>
    type.regions.flatMap((regionEntry) =>
      regionEntry.areas.flatMap((areaEntry) =>
        areaEntry.places.map((entry) => ({
          ...entry,
          typeLabel: type.label,
          regionLabel: regionEntry.label,
          areaLabel: areaEntry.label
        }))
      )
    )
  );
}

function getSelectedType() {
  return PLACE_DATA.find((entry) => entry.id === state.typeId) || PLACE_DATA[0];
}

function getSelectedRegion() {
  const type = getSelectedType();
  return type.regions.find((entry) => entry.id === state.regionId) || type.regions[0];
}

function getSelectedArea() {
  const regionEntry = getSelectedRegion();
  return regionEntry.areas.find((entry) => entry.id === state.areaId) || regionEntry.areas[0];
}

function countPlacesInType(type) {
  return type.regions.reduce((sum, regionEntry) => sum + countPlacesInRegion(regionEntry), 0);
}

function countPlacesInRegion(regionEntry) {
  return regionEntry.areas.reduce((sum, areaEntry) => sum + areaEntry.places.length, 0);
}


function normalize(value) {
  return String(value).trim().toLocaleLowerCase("ko-KR");
}
