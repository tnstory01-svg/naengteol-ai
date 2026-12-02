// 식약처 조리식품 공공 레시피 서버 메모리 캐시 스토어 및 정규화·필터 유틸리티
//
// 설계 목적:
//   - Supabase 무료 플랜의 월 Egress(5GB) 한도를 보호하기 위해 기본 1시간(3,600,000ms) TTL 메모리 캐시를 유지한다.
//   - DATABASE_MODE=none(storageDisabled=true) 환경이나 DB 테이블 마이그레이션 전/장애 상황에서도
//     로컬 시드 데이터(MFDS_RECIPES_SEED)로 안전하게 폴백해 추천 엔진과 조회 API가 멈추지 않게 한다.
//   - LocalDatabase와 SupabaseDatabase가 동일한 정규화·검색 필터 동작을 공유할 수 있도록 순수 헬퍼를 함께 제공한다.

import { asArray, asObject, clampInt, normalizeShortText } from "../shared.js";

export const DEFAULT_PUBLIC_RECIPE_TTL_MS = 60 * 60 * 1000;

/**
 * 공공 레시피 레코드의 필수·선택 필드를 표준 camelCase 구조로 정규화한다.
 */
export function normalizePublicRecipeRecord(record, syncedAtDefault = "") {
  const source = asObject(record);
  const externalId = normalizeShortText(source.externalId, 120);
  const name = normalizeShortText(source.name, 160);
  const difficulty = ["easy", "medium", "hard"].includes(source.difficulty) ? source.difficulty : "easy";
  const rawSourceRefs = asArray(source.sourceRefs)
    .map((item) => normalizeShortText(item, 80))
    .filter(Boolean);

  return {
    externalId,
    sourceApi: normalizeShortText(source.sourceApi, 60) || "mfds_cookrcp01",
    name,
    category: normalizeShortText(source.category, 60),
    cookingMethod: normalizeShortText(source.cookingMethod, 60),
    cookTimeMinutes: clampInt(source.cookTimeMinutes, 1, 180, 15),
    difficulty,
    servings: clampInt(source.servings, 1, 10, 1),
    reason: typeof source.reason === "string" ? source.reason.trim() : "",
    requiredIngredients: normalizeRecipeIngredientList(source.requiredIngredients),
    optionalIngredients: normalizeRecipeIngredientList(source.optionalIngredients),
    equipment: asArray(source.equipment)
      .map((item) => normalizeShortText(item, 80))
      .filter(Boolean),
    steps: asArray(source.steps)
      .map((step) => String(step || "").trim())
      .filter(Boolean),
    doneness: typeof source.doneness === "string" ? source.doneness.trim() : "",
    nutrition: asObject(source.nutrition),
    thumbnailUrl:
      typeof source.thumbnailUrl === "string" && source.thumbnailUrl.trim() ? source.thumbnailUrl.trim() : null,
    sourceRefs: rawSourceRefs.length ? rawSourceRefs : ["mfds-cookrcp01"],
    reviewedAt: typeof source.reviewedAt === "string" ? source.reviewedAt.trim() : "",
    adaptationNote: typeof source.adaptationNote === "string" ? source.adaptationNote.trim() : "",
    syncedAt: typeof source.syncedAt === "string" && source.syncedAt.trim() ? source.syncedAt.trim() : syncedAtDefault
  };
}

/**
 * 검색어(메뉴명 또는 필수 재료명 부분 일치), 카테고리, 최대 조리 시간으로 공공 레시피를 필터링한다.
 */
export function filterPublicRecipes(
  records,
  { category = "", query = "", maxCookTimeMinutes = null, limit = null } = {}
) {
  const trimmedCategory = String(category || "").trim();
  const trimmedQuery = String(query || "").trim().toLocaleLowerCase("ko-KR");
  const parsedMaxCookTime =
    maxCookTimeMinutes !== null && maxCookTimeMinutes !== undefined && maxCookTimeMinutes !== ""
      ? Number.parseInt(maxCookTimeMinutes, 10)
      : null;
  const hasMaxCookTime = Number.isFinite(parsedMaxCookTime) && parsedMaxCookTime > 0;

  const filtered = asArray(records)
    .filter((item) => {
      if (!item || !item.externalId || !item.name) {
        return false;
      }
      if (trimmedCategory && String(item.category || "").trim() !== trimmedCategory) {
        return false;
      }
      if (hasMaxCookTime && Number(item.cookTimeMinutes || 15) > parsedMaxCookTime) {
        return false;
      }
      if (trimmedQuery && !matchesPublicRecipeQuery(item, trimmedQuery)) {
        return false;
      }
      return true;
    })
    .sort(
      (left, right) =>
        Number(left.cookTimeMinutes || 15) - Number(right.cookTimeMinutes || 15) ||
        String(left.externalId).localeCompare(String(right.externalId))
    );

  if (limit === null || limit === undefined) {
    return filtered;
  }
  const safeLimit = clampInt(limit, 1, 500, 100);
  return filtered.slice(0, safeLimit);
}

/**
 * 시드 레시피와 DB 레시피를 externalId 기준으로 병합한다(동일 ID는 DB 데이터 우선).
 */
export function mergePublicRecipes(seedRecipes, dbRecipes) {
  const byId = new Map();
  for (const item of asArray(seedRecipes)) {
    if (item?.externalId && item?.name) {
      byId.set(item.externalId, item);
    }
  }
  for (const item of asArray(dbRecipes)) {
    if (item?.externalId && item?.name) {
      byId.set(item.externalId, item);
    }
  }
  return [...byId.values()];
}

/**
 * 공공 레시피 메모리 TTL 캐시 스토어를 생성한다.
 * - ttlMs 동안 DB를 다시 조회하지 않고 메모리 스냅샷을 재사용한다.
 * - invalidate() 호출 시 다음 요청에서 DB/시드를 새로 적재한다.
 */
export function createPublicRecipeStore({
  db = null,
  storageDisabled = false,
  seedRecipes = null,
  ttlMs = DEFAULT_PUBLIC_RECIPE_TTL_MS
} = {}) {
  const effectiveTtlMs = Math.max(0, Number(ttlMs) || 0);
  let cachedEntry = null;
  let inFlightLoad = null;
  let generation = 0;

  async function resolveSeedRecipes() {
    if (Array.isArray(seedRecipes)) {
      return seedRecipes.map((item) => normalizePublicRecipeRecord(item)).filter((item) => item.externalId && item.name);
    }
    try {
      // 병렬 워커/선택적 시드 구성 환경에서도 안전하게 동작하도록 동적 import를 사용한다.
      const mod = await import("./mfds-recipes-seed.js");
      return asArray(mod.MFDS_RECIPES_SEED || mod.default)
        .map((item) => normalizePublicRecipeRecord(item))
        .filter((item) => item.externalId && item.name);
    } catch {
      return [];
    }
  }

  async function loadCatalog() {
    if (cachedEntry && effectiveTtlMs > 0 && Date.now() < cachedEntry.expiresAt) {
      return {
        recipes: cachedEntry.recipes,
        source: cachedEntry.source,
        cached: true
      };
    }

    if (inFlightLoad) {
      return inFlightLoad;
    }

    const loadGeneration = generation;
    inFlightLoad = (async () => {
      const seed = await resolveSeedRecipes();
      let recipes = seed;
      let source = "seed";

      if (!storageDisabled && db && typeof db.listPublicRecipes === "function") {
        try {
          const dbRows = await db.listPublicRecipes({ limit: 500, fallbackOnMissing: true });
          const normalizedDbRows = asArray(dbRows)
            .map((item) => normalizePublicRecipeRecord(item))
            .filter((item) => item.externalId && item.name);
          if (normalizedDbRows.length > 0) {
            recipes = mergePublicRecipes(seed, normalizedDbRows);
            source = "database";
          }
        } catch {
          // DB 일시 장애 시 서비스 중단을 막기 위해 시드 데이터로 폴백한다.
          recipes = seed;
          source = "seed-fallback";
        }
      }

      if (effectiveTtlMs > 0 && loadGeneration === generation) {
        cachedEntry = {
          recipes,
          source,
          expiresAt: Date.now() + effectiveTtlMs
        };
      }

      return {
        recipes,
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
     * 필터 조건에 맞는 공공 레시피 배열을 반환한다(추천 엔진 연동 및 단순 목록 조회용).
     */
    async list(filters = {}) {
      const snapshot = await loadCatalog();
      return filterPublicRecipes(snapshot.recipes, filters);
    },

    /**
     * API 응답 계약({ recipes, total, meta: { source, cached } }) 형태로 검색 결과를 반환한다.
     */
    async search({ category = "", query = "", maxCookTimeMinutes = null, limit = 30 } = {}) {
      const snapshot = await loadCatalog();
      const matched = filterPublicRecipes(snapshot.recipes, { category, query, maxCookTimeMinutes });
      const safeLimit = clampInt(limit, 1, 100, 30);
      return {
        recipes: matched.slice(0, safeLimit),
        total: matched.length,
        meta: {
          source: snapshot.source,
          cached: snapshot.cached
        }
      };
    },

    /**
     * 동기화 직후 캐시를 즉시 비워 다음 조회 시 DB 최신 데이터를 반영하게 한다.
     */
    invalidate() {
      generation += 1;
      cachedEntry = null;
      inFlightLoad = null;
    }
  };
}

function matchesPublicRecipeQuery(recipe, normalizedQuery) {
  if (String(recipe.name || "").toLocaleLowerCase("ko-KR").includes(normalizedQuery)) {
    return true;
  }
  return asArray(recipe.requiredIngredients).some((entry) => {
    const ingredientName = typeof entry === "string" ? entry : entry?.name;
    return String(ingredientName || "").toLocaleLowerCase("ko-KR").includes(normalizedQuery);
  });
}

function normalizeRecipeIngredientList(value) {
  return asArray(value)
    .map((entry) => {
      if (typeof entry === "string") {
        return { name: normalizeShortText(entry, 80), amount: "" };
      }
      const item = asObject(entry);
      return {
        name: normalizeShortText(item.name, 80),
        amount: normalizeShortText(item.amount, 80)
      };
    })
    .filter((entry) => entry.name);
}
