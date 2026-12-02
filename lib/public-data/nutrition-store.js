// 식약처 영양성분·보관방법·소비기한 카탈로그 메모리 캐시 스토어 및 우선 소진 재료 랭커
//
// 설계 목적:
//   - Supabase 무료 플랜의 월 Egress(5GB) 한도를 보호하기 위해 기본 1시간(3,600,000ms) TTL 메모리 캐시를 유지한다.
//   - DATABASE_MODE=none(storageDisabled=true) 환경이나 DB 마이그레이션 전/장애 상황에서도
//     로컬 시드 데이터(INGREDIENT_NUTRITION_SEED)로 안전하게 폴백해 소비기한 힌트·우선 소진 추천이 멈추지 않게 한다.
//   - LocalDatabase와 SupabaseDatabase가 동일한 정규화·검색 필터 규칙을 공유하도록 순수 헬퍼를 함께 제공한다.

import { ingredientKey as normalizeIngredientToken, ingredientNamesMatch } from "../../public/food-catalog.js";
import { asArray, asObject, clampInt, normalizeShortText } from "../shared.js";

export const DEFAULT_INGREDIENT_NUTRITION_TTL_MS = 60 * 60 * 1000;

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const VALID_STORAGE_METHODS = new Set(["refrigerated", "frozen", "room_temp"]);
// 추천 우선 소진 재료로 간주하는 최대 권장 소비기한(일): 14일 이하 신선·냉장 식재료
const PERISHABLE_SHELF_LIFE_DAYS = 14;

/**
 * 식재료 영양·소비기한 레코드의 필수·선택 필드를 표준 camelCase 구조로 정규화한다.
 */
export function normalizeIngredientNutritionRecord(record, syncedAtDefault = "") {
  const source = asObject(record);
  const ingredientKey = normalizeShortText(source.ingredientKey, 120);
  const ingredientName = normalizeShortText(source.ingredientName, 120);
  const rawStorageMethod = String(source.storageMethod || "").trim();
  const storageMethod = VALID_STORAGE_METHODS.has(rawStorageMethod) ? rawStorageMethod : "refrigerated";

  return {
    ingredientKey,
    foodCode: normalizeShortText(source.foodCode, 60),
    ingredientName,
    aliases: normalizeAliasList(source.aliases),
    category: normalizeShortText(source.category, 60),
    servingSizeG: clampInt(Math.round(Number(source.servingSizeG ?? 100) || 100), 1, 10_000, 100),
    caloriesKcal: toNonNegativeDecimal(source.caloriesKcal, 2),
    carbsG: toNonNegativeDecimal(source.carbsG, 2),
    proteinG: toNonNegativeDecimal(source.proteinG, 2),
    fatG: toNonNegativeDecimal(source.fatG, 2),
    sodiumMg: toNonNegativeDecimal(source.sodiumMg, 2),
    storageMethod,
    recommendedShelfLifeDays: clampInt(
      Math.round(Number(source.recommendedShelfLifeDays ?? 7) || 7),
      1,
      1095,
      7
    ),
    storageTip: normalizeShortText(source.storageTip, 300),
    sourceApi: normalizeShortText(source.sourceApi, 60) || "mfds_food_nutr",
    syncedAt: typeof source.syncedAt === "string" && source.syncedAt.trim() ? source.syncedAt.trim() : syncedAtDefault
  };
}

/**
 * 카테고리, 이름·별칭 검색어, 보관방법(storageMethod), 최대 개수로 영양·소비기한 목록을 필터링한다.
 */
export function filterIngredientNutrition(
  records,
  { category = "", query = "", storageMethod = "", limit = 200 } = {}
) {
  const trimmedCategory = String(category || "").trim();
  const trimmedQuery = String(query || "").trim().toLocaleLowerCase("ko-KR");
  const trimmedStorageMethod = String(storageMethod || "").trim();

  const filtered = asArray(records)
    .filter((item) => {
      if (!item || !item.ingredientKey || !item.ingredientName) {
        return false;
      }
      if (trimmedCategory && String(item.category || "").trim() !== trimmedCategory) {
        return false;
      }
      if (trimmedStorageMethod && String(item.storageMethod || "").trim() !== trimmedStorageMethod) {
        return false;
      }
      if (trimmedQuery && !matchesNutritionQuery(item, trimmedQuery)) {
        return false;
      }
      return true;
    })
    .sort(
      (left, right) =>
        Number(left.recommendedShelfLifeDays || 7) - Number(right.recommendedShelfLifeDays || 7) ||
        String(left.ingredientKey).localeCompare(String(right.ingredientKey))
    );

  if (limit === null || limit === undefined) {
    return filtered;
  }
  const safeLimit = clampInt(limit, 1, 500, 200);
  return filtered.slice(0, safeLimit);
}

/**
 * 시드 영양·소비기한 데이터와 DB 데이터를 ingredientKey 기준으로 병합한다(동일 키는 DB 우선).
 */
export function mergeIngredientNutrition(seedNutrition, dbNutrition) {
  const byKey = new Map();
  for (const item of asArray(seedNutrition)) {
    if (item?.ingredientKey && item?.ingredientName) {
      byKey.set(item.ingredientKey, item);
    }
  }
  for (const item of asArray(dbNutrition)) {
    if (item?.ingredientKey && item?.ingredientName) {
      byKey.set(item.ingredientKey, item);
    }
  }
  return [...byKey.values()];
}

/**
 * 식재료 이름과 영양·소비기한 카탈로그를 대조해 보관 방법·권장 소비기한·예상 만료일·영양 힌트를 계산한다.
 * - 매칭되는 식재료가 없으면 null을 반환한다.
 * - suggestedExpiresAt은 referenceDateIso 기준 UTC 달력 일자에 recommendedShelfLifeDays를 더한 YYYY-MM-DD 문자열이다.
 */
export function findShelfLifeHint(
  ingredientName,
  nutritionList = [],
  referenceDateIso = new Date().toISOString()
) {
  const matched = findMatchingNutritionRecord(ingredientName, nutritionList);
  if (!matched) {
    return null;
  }

  const baseUtcMs = parseIsoDateUtcMidnightMs(referenceDateIso) ?? todayUtcMidnightMs();
  const shelfLifeDays = clampInt(matched.recommendedShelfLifeDays, 1, 1095, 7);
  const suggestedExpiresAt = new Date(baseUtcMs + shelfLifeDays * MS_PER_DAY).toISOString().slice(0, 10);

  return {
    ingredientKey: matched.ingredientKey,
    ingredientName: matched.ingredientName,
    storageMethod: matched.storageMethod,
    recommendedShelfLifeDays: shelfLifeDays,
    suggestedExpiresAt,
    storageTip: matched.storageTip,
    nutrition: {
      servingSizeG: matched.servingSizeG,
      caloriesKcal: matched.caloriesKcal,
      carbsG: matched.carbsG,
      proteinG: matched.proteinG,
      fatG: matched.fatG,
      sodiumMg: matched.sodiumMg
    }
  };
}

/**
 * 냉장고 등록 소비기한과 식재료별 권장 소비기한 DB를 바탕으로 우선 소진 추천 재료(최대 3개)를 정렬한다.
 * - nutritionList가 비어 있고 pantryItems에도 유효한 expiresAt이 하나도 없으면 null을 반환해
 *   recommend.js의 기존 기본 우선순위 로직이 그대로 동작하도록 보존한다.
 * - 우선순위:
 *   1) pantryItems에 유효한 expiresAt이 등록된 재료(남은 일수 오름차순)
 *   2) nutritionList에서 매칭되며 recommendedShelfLifeDays <= 14인 신선·냉장 재료(소비기한 오름차순)
 *   3) 위 조건에 해당하는 재료가 없으면 입력 재료 앞 2개 반환
 */
export function rankPriorityIngredients(
  ingredients = [],
  pantryItems = [],
  nutritionList = [],
  nowIso = new Date().toISOString()
) {
  const cleanIngredients = asArray(ingredients)
    .map((entry) => normalizeShortText(entry, 80))
    .filter(Boolean);
  const pantry = asArray(pantryItems);
  const nutrition = asArray(nutritionList).filter((item) => item && item.ingredientName);

  const nowUtcMs = parseIsoDateUtcMidnightMs(nowIso) ?? todayUtcMidnightMs();
  const pantryWithExpiry = pantry
    .map((item) => ({
      name: normalizeShortText(item?.name, 80),
      expiryUtcMs: parseIsoDateUtcMidnightMs(item?.expiresAt)
    }))
    .filter((item) => item.name && item.expiryUtcMs !== null);

  if (!nutrition.length && !pantryWithExpiry.length) {
    return null;
  }

  if (!cleanIngredients.length) {
    return [];
  }

  const expiryGroup = [];
  const perishableGroup = [];
  const seenNames = new Set();

  cleanIngredients.forEach((name, orderIndex) => {
    const token = name.toLocaleLowerCase("ko-KR");
    if (seenNames.has(token)) {
      return;
    }
    seenNames.add(token);

    // 1순위: 냉장고 DB에 직접 등록된 소비기한 중 가장 임박한 날짜 기준
    const matchedPantry = pantryWithExpiry.filter((item) => ingredientNamesMatch(item.name, name));
    if (matchedPantry.length > 0) {
      const earliestExpiryMs = Math.min(...matchedPantry.map((item) => item.expiryUtcMs));
      const daysUntilExpiry = Math.round((earliestExpiryMs - nowUtcMs) / MS_PER_DAY);
      expiryGroup.push({ name, daysUntilExpiry, orderIndex });
      return;
    }

    // 2순위: 영양·소비기한 카탈로그상 14일 이하로 상하기 쉬운 신선 식재료
    const matchedNutrition = findMatchingNutritionRecord(name, nutrition);
    if (matchedNutrition && Number(matchedNutrition.recommendedShelfLifeDays || 0) <= PERISHABLE_SHELF_LIFE_DAYS) {
      perishableGroup.push({
        name,
        shelfLifeDays: Number(matchedNutrition.recommendedShelfLifeDays),
        orderIndex
      });
    }
  });

  expiryGroup.sort(
    (left, right) => left.daysUntilExpiry - right.daysUntilExpiry || left.orderIndex - right.orderIndex
  );
  perishableGroup.sort(
    (left, right) => left.shelfLifeDays - right.shelfLifeDays || left.orderIndex - right.orderIndex
  );

  const prioritized = [...expiryGroup.map((entry) => entry.name), ...perishableGroup.map((entry) => entry.name)];
  if (prioritized.length > 0) {
    return prioritized.slice(0, 3);
  }

  // 3순위: 상하기 쉬운 재료가 없으면 기존 계약대로 입력 앞 2개를 반환한다.
  return cleanIngredients.slice(0, 2);
}

/**
 * 식재료 영양·소비기한 메모리 TTL 캐시 스토어를 생성한다.
 * - ttlMs(기본 1시간) 동안 DB를 재조회하지 않고 메모리 스냅샷을 재사용해 Supabase Egress를 절감한다.
 * - invalidate() 호출 시 캐시를 비워 다음 요청에서 최신 DB/시드 데이터를 다시 불러온다.
 */
export function createIngredientNutritionStore({
  db = null,
  storageDisabled = false,
  seedNutrition = null,
  ttlMs = DEFAULT_INGREDIENT_NUTRITION_TTL_MS
} = {}) {
  const effectiveTtlMs = Math.max(0, Number(ttlMs) || 0);
  let cachedEntry = null;
  let inFlightLoad = null;
  let generation = 0;

  async function resolveSeedNutrition() {
    if (Array.isArray(seedNutrition)) {
      return seedNutrition
        .map((item) => normalizeIngredientNutritionRecord(item))
        .filter((item) => item.ingredientKey && item.ingredientName);
    }
    try {
      // 병렬 워커가 작성하는 시드 파일 또는 선택적 시드 구성에서도 안전하게 동작하도록 동적 import를 사용한다.
      const mod = await import("./ingredient-nutrition-seed.js");
      return asArray(mod.INGREDIENT_NUTRITION_SEED || mod.default)
        .map((item) => normalizeIngredientNutritionRecord(item))
        .filter((item) => item.ingredientKey && item.ingredientName);
    } catch {
      return [];
    }
  }

  async function loadCatalog() {
    if (cachedEntry && effectiveTtlMs > 0 && Date.now() < cachedEntry.expiresAt) {
      return {
        items: cachedEntry.items,
        source: cachedEntry.source,
        cached: true
      };
    }

    if (inFlightLoad) {
      return inFlightLoad;
    }

    const loadGeneration = generation;
    inFlightLoad = (async () => {
      const seed = await resolveSeedNutrition();
      let items = seed;
      let source = "seed";

      if (!storageDisabled && db && typeof db.listIngredientNutrition === "function") {
        try {
          const dbRows = await db.listIngredientNutrition({ limit: 500, fallbackOnMissing: true });
          const normalizedDbRows = asArray(dbRows)
            .map((item) => normalizeIngredientNutritionRecord(item))
            .filter((item) => item.ingredientKey && item.ingredientName);
          if (normalizedDbRows.length > 0) {
            items = mergeIngredientNutrition(seed, normalizedDbRows);
            source = "database";
          }
        } catch {
          // DB 일시 장애 시에도 팬트리 소비기한 힌트와 추천 랭킹이 동작하도록 시드 데이터로 폴백한다.
          items = seed;
          source = "seed-fallback";
        }
      }

      if (effectiveTtlMs > 0 && loadGeneration === generation) {
        cachedEntry = {
          items,
          source,
          expiresAt: Date.now() + effectiveTtlMs
        };
      }

      return {
        items,
        source,
        cached: false
      };
    })().finally(() => {
      inFlightLoad = null;
    });

    return inFlightLoad;
  }

  return {
    /**
     * 필터 조건에 맞는 식재료 영양·소비기한 배열을 반환한다(추천 엔진 우선 소진 재료 계산용).
     */
    async list(filters = {}) {
      const snapshot = await loadCatalog();
      return filterIngredientNutrition(snapshot.items, filters);
    },

    /**
     * API 응답 계약({ items, total, meta: { source, cached } }) 형태로 영양·소비기한 검색 결과를 반환한다.
     */
    async search({ category = "", query = "", storageMethod = "", limit = 50 } = {}) {
      const snapshot = await loadCatalog();
      const matched = filterIngredientNutrition(snapshot.items, {
        category,
        query,
        storageMethod,
        limit: null
      });
      const safeLimit = clampInt(limit, 1, 200, 50);

      return {
        items: matched.slice(0, safeLimit),
        total: matched.length,
        meta: {
          source: snapshot.source,
          cached: snapshot.cached
        }
      };
    },

    /**
     * 특정 식재료명의 소비기한·보관 팁·영양 정보 힌트를 캐시된 카탈로그에서 조회한다.
     */
    async findHint(ingredientName, referenceDateIso = new Date().toISOString()) {
      const trimmed = normalizeShortText(ingredientName, 80);
      if (!trimmed) {
        return null;
      }
      const snapshot = await loadCatalog();
      return findShelfLifeHint(trimmed, snapshot.items, referenceDateIso);
    },

    /**
     * 영양·소비기한 동기화 직후 메모리 캐시를 비워 다음 요청에서 최신 데이터를 읽게 한다.
     */
    invalidate() {
      generation += 1;
      cachedEntry = null;
      inFlightLoad = null;
    }
  };
}

function findMatchingNutritionRecord(ingredientName, nutritionList) {
  const items = asArray(nutritionList).filter((item) => item && item.ingredientName);
  const targetToken = normalizeIngredientToken(ingredientName);
  if (!targetToken || !items.length) {
    return null;
  }

  // 1순위: 대표 식재료명 정규화 토큰 완전 일치
  const exactName = items.find((item) => normalizeIngredientToken(item.ingredientName) === targetToken);
  if (exactName) {
    return exactName;
  }

  // 2순위: 별칭(aliases) 목록 내 정규화 토큰 완전 일치
  const exactAlias = items.find((item) =>
    asArray(item.aliases).some((alias) => normalizeIngredientToken(alias) === targetToken)
  );
  if (exactAlias) {
    return exactAlias;
  }

  // 3순위: 공용 food-catalog 별칭 그룹(ingredientNamesMatch) 매칭
  return (
    items.find(
      (item) =>
        ingredientNamesMatch(ingredientName, item.ingredientName) ||
        asArray(item.aliases).some((alias) => ingredientNamesMatch(ingredientName, alias))
    ) || null
  );
}

function matchesNutritionQuery(item, normalizedQuery) {
  if (String(item.ingredientName || "").toLocaleLowerCase("ko-KR").includes(normalizedQuery)) {
    return true;
  }
  if (String(item.ingredientKey || "").toLocaleLowerCase("ko-KR").includes(normalizedQuery)) {
    return true;
  }
  if (String(item.foodCode || "").toLocaleLowerCase("ko-KR").includes(normalizedQuery)) {
    return true;
  }
  return asArray(item.aliases).some((alias) =>
    String(alias || "").toLocaleLowerCase("ko-KR").includes(normalizedQuery)
  );
}

function normalizeAliasList(value) {
  const seen = new Set();
  const result = [];
  for (const raw of asArray(value)) {
    const cleaned = normalizeShortText(raw, 80);
    const token = cleaned.toLocaleLowerCase("ko-KR");
    if (!cleaned || seen.has(token)) {
      continue;
    }
    seen.add(token);
    result.push(cleaned);
  }
  return result;
}

function toNonNegativeDecimal(value, digits = 2) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }
  return Number(num.toFixed(digits));
}

function parseIsoDateUtcMidnightMs(value) {
  if (typeof value !== "string") {
    return null;
  }
  const text = value.trim();
  if (!text) {
    return null;
  }
  const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]);
    const day = Number(ymdMatch[3]);
    const utcMs = Date.UTC(year, month - 1, day);
    const check = new Date(utcMs);
    if (
      !Number.isNaN(utcMs) &&
      check.getUTCFullYear() === year &&
      check.getUTCMonth() === month - 1 &&
      check.getUTCDate() === day
    ) {
      return utcMs;
    }
    return null;
  }
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate());
}

function todayUtcMidnightMs() {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}
