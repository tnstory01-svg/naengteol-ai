// KAMIS·유통 소매 식재료 시세 메모리 캐시 스토어 및 1인분 레시피 원가 계산기
//
// 설계 목적:
//   - Supabase 무료 플랜의 월 Egress(5GB) 한도를 보호하기 위해 기본 1시간(3,600,000ms) TTL 메모리 캐시를 유지한다.
//   - DATABASE_MODE=none(storageDisabled=true) 환경이나 DB 테이블 마이그레이션 전/장애 상황에서도
//     로컬 시드 데이터(INGREDIENT_PRICES_SEED)로 안전하게 폴백해 물가 조회 API와 원가 계산이 멈추지 않게 한다.
//   - LocalDatabase와 SupabaseDatabase가 동일한 정규화·검색 필터 동작을 공유할 수 있도록 순수 헬퍼를 함께 제공한다.

import { ingredientKey as normalizeIngredientToken, ingredientNamesMatch } from "../../public/food-catalog.js";
import { asArray, asObject, clampInt, normalizeShortText } from "../shared.js";

export const DEFAULT_INGREDIENT_PRICE_TTL_MS = 60 * 60 * 1000;

// 조리 원가 계산에서 0원으로 취급하는 기본 수분·얼음 재료명 집합
const FREE_WATER_TOKENS = new Set(["물", "얼음"]);
// 시세 DB에 직접 등재되지 않은 소량 양념·부재료에 적용하는 1인분 기본 환산 비용(원)
const UNMATCHED_SEASONING_COST_KRW = 150;

/**
 * 식재료 시세 레코드의 필수·선택 필드를 표준 camelCase 구조로 정규화한다.
 */
export function normalizeIngredientPriceRecord(record, syncedAtDefault = "") {
  const source = asObject(record);
  const key = normalizeShortText(source.ingredientKey, 120);
  const name = normalizeShortText(source.ingredientName, 120);
  const aliases = normalizeAliasList(source.aliases);

  const rawPrevWeek = source.prevWeekPriceKrw;
  const hasPrevWeek = rawPrevWeek !== null && rawPrevWeek !== undefined && rawPrevWeek !== "";
  const prevWeekPriceKrw = hasPrevWeek && Number.isFinite(Number(rawPrevWeek))
    ? clampInt(Math.round(Number(rawPrevWeek)), 0, 10_000_000, 0)
    : null;

  const rawChangeRate = Number(source.changeRatePct);
  const changeRatePct = Number.isFinite(rawChangeRate) ? Number(rawChangeRate.toFixed(2)) : 0;

  const rawPriceDate = typeof source.priceDate === "string" ? source.priceDate.trim().slice(0, 10) : "";
  const priceDate = /^\d{4}-\d{2}-\d{2}$/.test(rawPriceDate) ? rawPriceDate : "";

  return {
    ingredientKey: key,
    ingredientName: name,
    aliases,
    category: normalizeShortText(source.category, 60),
    unitLabel: normalizeShortText(source.unitLabel, 60),
    retailPriceKrw: clampInt(Math.round(Number(source.retailPriceKrw ?? 0) || 0), 0, 10_000_000, 0),
    prevWeekPriceKrw,
    changeRatePct,
    servingCostKrw: clampInt(Math.round(Number(source.servingCostKrw ?? 0) || 0), 0, 10_000_000, 0),
    shoppingItemId:
      typeof source.shoppingItemId === "string" && source.shoppingItemId.trim()
        ? normalizeShortText(source.shoppingItemId, 120)
        : null,
    sourceApi: normalizeShortText(source.sourceApi, 60) || "kamis_daily_price",
    priceDate,
    syncedAt: typeof source.syncedAt === "string" && source.syncedAt.trim() ? source.syncedAt.trim() : syncedAtDefault
  };
}

/**
 * 카테고리, 이름·별칭 검색어, 알뜰 하락 품목 여부(bargainsOnly), 최대 개수로 시세 목록을 필터링한다.
 */
export function filterIngredientPrices(
  records,
  { category = "", query = "", bargainsOnly = false, limit = 200 } = {}
) {
  const trimmedCategory = String(category || "").trim();
  const trimmedQuery = String(query || "").trim().toLocaleLowerCase("ko-KR");
  const onlyBargains = Boolean(bargainsOnly);

  const filtered = asArray(records)
    .filter((item) => {
      if (!item || !item.ingredientKey || !item.ingredientName) {
        return false;
      }
      if (trimmedCategory && String(item.category || "").trim() !== trimmedCategory) {
        return false;
      }
      if (onlyBargains && !(Number(item.changeRatePct || 0) < 0)) {
        return false;
      }
      if (trimmedQuery && !matchesPriceQuery(item, trimmedQuery)) {
        return false;
      }
      return true;
    })
    .sort(
      (left, right) =>
        Number(left.changeRatePct || 0) - Number(right.changeRatePct || 0) ||
        String(left.ingredientKey).localeCompare(String(right.ingredientKey))
    );

  if (limit === null || limit === undefined) {
    return filtered;
  }
  const safeLimit = clampInt(limit, 1, 500, 200);
  return filtered.slice(0, safeLimit);
}

/**
 * 시드 시세와 DB 시세를 ingredientKey 기준으로 병합한다(동일 키는 DB 최신 시세 우선).
 */
export function mergeIngredientPrices(seedPrices, dbPrices) {
  const byKey = new Map();
  for (const item of asArray(seedPrices)) {
    if (item?.ingredientKey && item?.ingredientName) {
      byKey.set(item.ingredientKey, item);
    }
  }
  for (const item of asArray(dbPrices)) {
    if (item?.ingredientKey && item?.ingredientName) {
      byKey.set(item.ingredientKey, item);
    }
  }
  return [...byKey.values()];
}

/**
 * 식재료 시세 메모리 TTL 캐시 스토어를 생성한다.
 * - ttlMs(기본 1시간) 동안 DB를 다시 조회하지 않고 메모리 스냅샷을 재사용해 Egress 비용을 절감한다.
 * - invalidate() 호출 시 다음 조회에서 DB와 시드를 새로 적재한다.
 */
export function createIngredientPriceStore({
  db = null,
  storageDisabled = false,
  seedPrices = null,
  ttlMs = DEFAULT_INGREDIENT_PRICE_TTL_MS
} = {}) {
  const effectiveTtlMs = Math.max(0, Number(ttlMs) || 0);
  let cachedEntry = null;
  let inFlightLoad = null;
  let generation = 0;

  async function resolveSeedPrices() {
    if (Array.isArray(seedPrices)) {
      return seedPrices
        .map((item) => normalizeIngredientPriceRecord(item))
        .filter((item) => item.ingredientKey && item.ingredientName);
    }
    try {
      // 병렬 워커/선택적 시드 구성 환경에서도 안전하게 동작하도록 동적 import를 사용한다.
      const mod = await import("./ingredient-prices-seed.js");
      return asArray(mod.INGREDIENT_PRICES_SEED || mod.default)
        .map((item) => normalizeIngredientPriceRecord(item))
        .filter((item) => item.ingredientKey && item.ingredientName);
    } catch {
      return [];
    }
  }

  async function loadCatalog() {
    if (cachedEntry && effectiveTtlMs > 0 && Date.now() < cachedEntry.expiresAt) {
      return {
        prices: cachedEntry.prices,
        source: cachedEntry.source,
        cached: true
      };
    }

    if (inFlightLoad) {
      return inFlightLoad;
    }

    const loadGeneration = generation;
    inFlightLoad = (async () => {
      const seed = await resolveSeedPrices();
      let prices = seed;
      let source = "seed";

      if (!storageDisabled && db && typeof db.listIngredientPrices === "function") {
        try {
          const dbRows = await db.listIngredientPrices({ limit: 500, fallbackOnMissing: true });
          const normalizedDbRows = asArray(dbRows)
            .map((item) => normalizeIngredientPriceRecord(item))
            .filter((item) => item.ingredientKey && item.ingredientName);
          if (normalizedDbRows.length > 0) {
            prices = mergeIngredientPrices(seed, normalizedDbRows);
            source = "database";
          }
        } catch {
          // DB 일시 장애 시 서비스 중단을 막기 위해 시드 데이터로 폴백한다.
          prices = seed;
          source = "seed-fallback";
        }
      }

      if (effectiveTtlMs > 0 && loadGeneration === generation) {
        cachedEntry = {
          prices,
          source,
          expiresAt: Date.now() + effectiveTtlMs
        };
      }

      return {
        prices,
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
     * 필터 조건에 맞는 식재료 시세 배열을 반환한다(추천 원가 계산 및 단순 목록 조회용).
     */
    async list(filters = {}) {
      const snapshot = await loadCatalog();
      return filterIngredientPrices(snapshot.prices, filters);
    },

    /**
     * API 응답 계약({ prices, bargains, total, meta: { source, cached } }) 형태로 시세 검색 결과를 반환한다.
     * - bargains는 전주 대비 하락폭이 큰 상위 5개 알뜰 식재료 요약이다.
     */
    async search({ category = "", query = "", bargainsOnly = false, limit = 50 } = {}) {
      const snapshot = await loadCatalog();
      const matched = filterIngredientPrices(snapshot.prices, {
        category,
        query,
        bargainsOnly,
        limit: null
      });
      const safeLimit = clampInt(limit, 1, 200, 50);
      const bargains = filterIngredientPrices(snapshot.prices, {
        bargainsOnly: true,
        limit: 5
      });

      return {
        prices: matched.slice(0, safeLimit),
        bargains,
        total: matched.length,
        meta: {
          source: snapshot.source,
          cached: snapshot.cached
        }
      };
    },

    /**
     * 시세 동기화 직후 캐시를 비워 다음 요청에서 최신 DB 데이터를 읽게 한다.
     */
    invalidate() {
      generation += 1;
      cachedEntry = null;
      inFlightLoad = null;
    }
  };
}

/**
 * 레시피의 필수 재료 목록과 실제 식재료 시세 배열을 대조해 1인분 집밥 예상 원가를 산출한다.
 * - ingredientPrices가 비어 있거나 시세 매칭 재료가 1개도 없으면 null을 반환해 호출측이 기본값(3500원)을 쓰게 한다.
 * - "물", "얼음"은 0원 처리하고, 시세 DB에 없는 양념·부재료는 소량 기본치(150원)를 더한다.
 * - 최종 1인분 예상 원가는 10원 단위로 반올림한 뒤 [1200, 9500] 범위로 제한한다.
 */
export function estimateRecipeHomeCost(recipe, ingredientPrices = [], classification = {}) {
  const prices = asArray(ingredientPrices).filter((item) => item && item.ingredientName);
  if (!prices.length || !recipe || typeof recipe !== "object") {
    return null;
  }

  const requiredEntries = asArray(recipe.requiredIngredients)
    .map((entry) => (typeof entry === "string" ? entry : entry?.name))
    .map((name) => normalizeShortText(name, 80))
    .filter(Boolean);

  if (!requiredEntries.length) {
    return null;
  }

  let totalCost = 0;
  let matchedCount = 0;
  const matchedItems = [];

  for (const ingredientName of requiredEntries) {
    if (isFreeWaterIngredient(ingredientName)) {
      continue;
    }
    const matchedPrice = findMatchingIngredientPrice(ingredientName, prices);
    if (matchedPrice) {
      totalCost += Math.max(0, Number(matchedPrice.servingCostKrw || 0));
      matchedCount += 1;
      if (!matchedItems.includes(matchedPrice.ingredientName)) {
        matchedItems.push(matchedPrice.ingredientName);
      }
    } else {
      totalCost += UNMATCHED_SEASONING_COST_KRW;
    }
  }

  // 시세 품목과 매칭된 재료가 1개 이상일 때만 동적 시세 원가를 채택한다.
  if (matchedCount < 1) {
    return null;
  }

  const roundedTotal = Math.round(totalCost / 10) * 10;
  const estimatedHomeCookingCost = clampInt(roundedTotal, 1200, 9500, 3500);

  const missingList = Array.isArray(classification?.missingIngredients)
    ? classification.missingIngredients
    : asArray(recipe.missingIngredients);

  let missingCost = 0;
  for (const missingEntry of missingList) {
    const missingName = normalizeShortText(
      typeof missingEntry === "string" ? missingEntry : missingEntry?.name,
      80
    );
    if (!missingName || isFreeWaterIngredient(missingName)) {
      continue;
    }
    const matchedMissing = findMatchingIngredientPrice(missingName, prices);
    missingCost += matchedMissing
      ? Math.max(0, Number(matchedMissing.servingCostKrw || 0))
      : UNMATCHED_SEASONING_COST_KRW;
  }
  const missingPurchaseCostKrw = Math.max(0, Math.round(missingCost / 10) * 10);

  const topMatchedNames = matchedItems.slice(0, 3);
  const matchedNames = topMatchedNames.join(", ");
  const costEstimateNote = `KAMIS·유통 소매 시세 기준 1인분 예상 원가 ${estimatedHomeCookingCost.toLocaleString("ko-KR")}원 (${matchedNames} 등 반영 · 부족 재료 예상분 약 ${missingPurchaseCostKrw.toLocaleString("ko-KR")}원)`;

  return {
    estimatedHomeCookingCost,
    missingPurchaseCostKrw,
    matchedCount,
    matchedItems: topMatchedNames,
    costEstimateNote
  };
}

function isFreeWaterIngredient(name) {
  return FREE_WATER_TOKENS.has(normalizeIngredientToken(name));
}

function findMatchingIngredientPrice(ingredientName, prices) {
  const targetToken = normalizeIngredientToken(ingredientName);
  if (!targetToken) {
    return null;
  }

  // 1순위: 대표 품목명 정규화 문자열 완전 일치
  const exactNameMatch = prices.find(
    (item) => normalizeIngredientToken(item.ingredientName) === targetToken
  );
  if (exactNameMatch) {
    return exactNameMatch;
  }

  // 2순위: 별칭(aliases) 목록 내 정규화 문자열 완전 일치
  const exactAliasMatch = prices.find((item) =>
    asArray(item.aliases).some((alias) => normalizeIngredientToken(alias) === targetToken)
  );
  if (exactAliasMatch) {
    return exactAliasMatch;
  }

  // 3순위: 공용 food-catalog 별칭 그룹(ingredientNamesMatch) 매칭
  return (
    prices.find(
      (item) =>
        ingredientNamesMatch(ingredientName, item.ingredientName) ||
        asArray(item.aliases).some((alias) => ingredientNamesMatch(ingredientName, alias))
    ) || null
  );
}

function matchesPriceQuery(item, normalizedQuery) {
  if (String(item.ingredientName || "").toLocaleLowerCase("ko-KR").includes(normalizedQuery)) {
    return true;
  }
  if (String(item.ingredientKey || "").toLocaleLowerCase("ko-KR").includes(normalizedQuery)) {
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
