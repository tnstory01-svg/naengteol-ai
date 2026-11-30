// 챗봇 지식 묶음(knowledge pack)
//
// "최대 컨텍스트" 방침: 앱이 가진 검토된 데이터를 전부 모델에 준다.
//   1) 앱 사용법 · 규칙        2) 재료 도감 48종 + 메뉴별 재료·순서·완성 기준
//   3) 식품 안전 출처          4) 자취 필수품 100개
//   5) 전국 놀곳 198곳         6) 자취 꿀팁(생활도구 > 꿀팁 탭 본문)
//
// 이 묶음은 서버가 켜질 때 한 번 만들고 모든 요청에서 "똑같은 문자열"로 시스템 지시문 맨 앞에 둔다.
// Gemini는 앞부분이 같은 요청(4,096 토큰 이상)을 자동 캐시(implicit caching)하므로,
// 내용을 바꾸지 않는 한 두 번째 요청부터 입력 비용이 크게 줄어든다. 요청마다 달라지는 값
// (시간, 사용자 정보 등)을 여기에 넣으면 캐시가 깨지니 넣지 않는다.
//
// JSON 대신 짧은 줄글 형식으로 바꿔 같은 정보를 더 적은 토큰으로 담는다.

import { readFileSync } from "node:fs";
import path from "node:path";
import { flattenCatalog, FOOD_CATALOG_SOURCES, CATALOG_REVIEWED_AT } from "../../public/food-catalog.js";
import { SHOPPING_CATEGORIES } from "../../public/shopping-catalog.js";
import { PLACE_DATA } from "../../public/places-data.js";
import { SUPPORT_INTENTS } from "./intents.js";

const DIFFICULTY = { easy: "쉬움", medium: "보통", hard: "어려움" };

export function buildKnowledgePack({ publicDir }) {
  const sections = [
    ["앱 사용법", appGuide()],
    [`재료 도감 (검토일 ${CATALOG_REVIEWED_AT})`, foodSection()],
    ["식품 안전 출처", sourceSection()],
    ["자취 필수품 체크리스트 (생활도구 > 장바구니)", shoppingSection()],
    ["전국 놀곳 (생활도구 > 놀곳추천)", placesSection()],
    ["자취 꿀팁 (생활도구 > 꿀팁)", tipsSection(publicDir)]
  ];
  return sections
    .filter(([, body]) => body)
    .map(([title, body]) => `# ${title}\n${body}`)
    .join("\n\n");
}

function appGuide() {
  const lines = [
    "앱 이름: 냉털(냉장고 재료 털기). 자취생이 가진 재료로 메뉴를 고르고 식비와 음식물 낭비를 줄이는 앱.",
    "상단 메뉴: 냉장고 털기 / 재료 도감 / 생활도구 / 내 정보.",
    "냉장고 털기: 재료를 쉼표·줄바꿈으로 입력 → 목표(식비 절약·빠른 조리·가벼운 식사), 인분, 최대 조리 시간 선택 → 메뉴 3개, 부족한 재료, 먼저 쓸 재료, 예상 절약 금액(배달 대비)을 보여줌. '이 요리 할래요'로 메뉴를 고른다. 카테고리로 재료를 골라 입력칸에 넣을 수도 있다.",
    "재료 도감: 재료 48종의 보관법, 안전 기준, 1인분 기준량, 그 재료로 만드는 메뉴 3개씩. 재료·메뉴 이름으로 검색.",
    "생활도구 탭: 장바구니(필수품 체크리스트, 직접 추가, 쇼핑몰 검색 링크, 메모로 정리) / 메모(작성·수정·고정·검색) / 놀곳추천(시·도 → 생활권 선택, 분류 필터, 전국 검색) / 꿀팁(서류·계약·이사·비용·생활·날씨·옷·건강) / 문의(이 챗봇).",
    "장바구니와 메모는 이 브라우저(localStorage)에만 저장되고 서버로 보내지 않는다. 다른 기기와 공유되지 않는다.",
    "로그인·회원가입·재료 저장·선택 기록 저장은 서버 DB가 있는 배포에서만 쓸 수 있다. 현재 운영 배포는 DB를 쓰지 않으므로 이 기능들이 꺼져 있고 '내 정보'에서 안내한다.",
    "비밀번호 규칙(로그인이 켜진 배포): 10자 이상, 영문과 숫자를 모두 포함.",
    "",
    "자주 묻는 질문:"
  ];
  for (const intent of SUPPORT_INTENTS) lines.push(`- [${intent.id}] ${intent.answer}`);
  return lines.join("\n");
}

function foodSection() {
  return flattenCatalog().map((item) => {
    const head = `## ${item.name}` + (item.aliases?.length ? ` (별칭: ${item.aliases.filter((alias) => alias !== item.name).join(", ")})` : "") + ` [${item.major?.label} > ${item.medium?.label}]`;
    const details = item.details || {};
    const lines = [head];
    if (details.storage) lines.push(`보관: ${details.storage}`);
    if (details.safety) lines.push(`안전: ${details.safety}`);
    if (details.servingGuide) lines.push(`분량: ${details.servingGuide}`);
    for (const recipe of item.recipes || []) {
      const required = (recipe.requiredIngredients || []).map(formatIngredient).join(", ");
      const optional = (recipe.optionalIngredients || []).map(formatIngredient).join(", ");
      lines.push(`- 메뉴 ${recipe.name} (${recipe.cookTimeMinutes}분, ${DIFFICULTY[recipe.difficulty] || recipe.difficulty || "보통"}, ${recipe.servings || 1}인분): ${recipe.reason || ""}`);
      if (required) lines.push(`  필수: ${required}`);
      if (optional) lines.push(`  선택: ${optional}`);
      if (recipe.equipment?.length) lines.push(`  도구: ${recipe.equipment.join(", ")}`);
      if (recipe.steps?.length) lines.push(`  순서: ${recipe.steps.map((step, index) => `${index + 1}) ${step}`).join(" ")}`);
      if (recipe.doneness) lines.push(`  완성: ${recipe.doneness}`);
    }
    return lines.join("\n");
  }).join("\n");
}

function sourceSection() {
  return Object.values(FOOD_CATALOG_SOURCES).map((source) => `- ${source.label}: ${source.scope} (${source.url})`).join("\n");
}

function shoppingSection() {
  return SHOPPING_CATEGORIES.map((category) =>
    [`## ${category.label}: ${category.description}`, ...category.groups.map((group) => `- ${group.label}: ${group.items.map((item) => `${item.name}(${item.note})`).join(" / ")}`)].join("\n")
  ).join("\n");
}

function placesSection() {
  const lines = [];
  for (const type of PLACE_DATA) {
    for (const region of type.regions) {
      lines.push(`## ${region.label}: ${region.description}`);
      for (const area of region.areas) {
        lines.push(`- ${area.label}(${area.description}): ${area.places.map((place) => `${place.name}[${place.type}] ${place.description} ${place.note ? `(${place.note})` : ""}`.trim()).join(" / ")}`);
      }
    }
  }
  return lines.join("\n");
}

// 꿀팁 본문은 tools.html의 #tips 탭에 HTML로만 있다. 태그를 걷어 내고 글만 쓴다.
// Vercel에서는 vercel.json의 includeFiles로 public/ 파일을 함수에 함께 싣는다. 못 읽으면 이 절만 뺀다.
function tipsSection(publicDir) {
  try {
    const html = readFileSync(path.join(publicDir, "tools.html"), "utf8");
    const start = html.indexOf('<section id="tips"');
    const end = html.indexOf('<section id="chatbot"');
    if (start < 0 || end < 0) return "";
    // 검색칸·필터 버튼 같은 화면 요소는 빼고 꿀팁 카드(data-tip-card)의 제목·설명·목록만 쓴다.
    const cards = html.slice(start, end).match(/<article[^>]*data-tip-card[\s\S]*?<\/article>/g) || [];
    return cards.map((card) => {
      const text = (pattern) => [...card.matchAll(pattern)].map((match) => stripTags(match[1])).filter(Boolean);
      const category = text(/<span class="tip-category">([\s\S]*?)<\/span>/g)[0] || "";
      const title = text(/<h3>([\s\S]*?)<\/h3>/g)[0] || "";
      const paragraphs = text(/<p>([\s\S]*?)<\/p>/g);
      const items = text(/<li>([\s\S]*?)<\/li>/g);
      return [`## [${category}] ${title}`, ...paragraphs, ...items.map((item) => `- ${item}`)].join("\n");
    }).join("\n");
  } catch {
    return "";
  }
}

function stripTags(value) {
  return String(value).replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

function formatIngredient(entry) {
  return entry.amount ? `${entry.name} ${entry.amount}` : entry.name;
}
