// 식재료 시세 DB 어댑터·TTL 캐시·1인분 원가 계산·추천 엔진 연동 단위 테스트
//
// 검증 범위:
//   1. LocalDatabase의 레거시 보정(ingredientPrices: []), 동일 ingredientKey 덮어쓰기(행 수 불변), bargainsOnly/검색어/limit 필터
//   2. SupabaseDatabase(mock fetch)의 200건 배치 UPSERT, change_rate_pct 숫자 변환, 미적용 테이블 fallbackOnMissing 처리
//   3. createIngredientPriceStore의 1시간 TTL 메모리 캐시, invalidate(), storageDisabled 시드 폴백, bargains 상위 5개 요약
//   4. estimateRecipeHomeCost의 물·얼음 0원 처리, 미매칭 양념 150원, [1200, 9500] 10원 단위 반올림, 부족 재료 예상 원가 산출
//   5. recommend.js(createFallbackRecommendation / normalizeRecommendation)의 시세 주입 시 동적 절약액·totals 평균 계산 및 미주입 시 3,500원 하위 호환

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LocalDatabase } from "../lib/local-db.js";
import { SupabaseDatabase } from "../lib/supabase-db.js";
import { createIngredientPriceStore, estimateRecipeHomeCost } from "../lib/public-data/price-store.js";
import { createFallbackRecommendation, normalizeRecommendation } from "../lib/recommend.js";

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function withMockFetch(handler, run) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve(run()).finally(() => {
    globalThis.fetch = original;
  });
}

function sampleIngredientPrices() {
  return [
    {
      ingredientKey: "food-eggs",
      ingredientName: "계란",
      aliases: ["달걀", "특란"],
      category: "축산물",
      unitLabel: "특란 30구",
      retailPriceKrw: 6900,
      prevWeekPriceKrw: 7200,
      changeRatePct: -4.17,
      servingCostKrw: 460,
      shoppingItemId: "food-eggs",
      sourceApi: "kamis_daily_price",
      priceDate: "2026-12-02"
    },
    {
      ingredientKey: "food-kimchi",
      ingredientName: "김치",
      aliases: ["배추김치", "포기김치"],
      category: "가공식품",
      unitLabel: "1kg",
      retailPriceKrw: 7800,
      prevWeekPriceKrw: 8500,
      changeRatePct: -8.24,
      servingCostKrw: 520,
      shoppingItemId: "food-kimchi",
      sourceApi: "kamis_daily_price",
      priceDate: "2026-12-02"
    },
    {
      ingredientKey: "food-instant-rice",
      ingredientName: "즉석밥",
      aliases: ["밥", "햇반"],
      category: "가공식품",
      unitLabel: "210g",
      retailPriceKrw: 1800,
      prevWeekPriceKrw: 1800,
      changeRatePct: 0,
      servingCostKrw: 1800,
      shoppingItemId: "food-instant-rice",
      sourceApi: "kamis_daily_price",
      priceDate: "2026-12-02"
    },
    {
      ingredientKey: "veg-green-onion",
      ingredientName: "대파",
      aliases: ["쪽파", "파"],
      category: "채소류",
      unitLabel: "1단",
      retailPriceKrw: 2400,
      prevWeekPriceKrw: 2800,
      changeRatePct: -14.29,
      servingCostKrw: 240,
      shoppingItemId: null,
      sourceApi: "kamis_daily_price",
      priceDate: "2026-12-02"
    },
    {
      ingredientKey: "veg-onion",
      ingredientName: "양파",
      aliases: ["통양파"],
      category: "채소류",
      unitLabel: "1.5kg",
      retailPriceKrw: 3200,
      prevWeekPriceKrw: 3400,
      changeRatePct: -5.88,
      servingCostKrw: 320,
      shoppingItemId: null,
      sourceApi: "kamis_daily_price",
      priceDate: "2026-12-02"
    },
    {
      ingredientKey: "veg-cabbage",
      ingredientName: "양배추",
      aliases: ["통양배추"],
      category: "채소류",
      unitLabel: "1통",
      retailPriceKrw: 3900,
      prevWeekPriceKrw: 4000,
      changeRatePct: -2.5,
      servingCostKrw: 390,
      shoppingItemId: null,
      sourceApi: "kamis_daily_price",
      priceDate: "2026-12-02"
    },
    {
      ingredientKey: "food-tofu",
      ingredientName: "두부",
      aliases: ["찌개용두부"],
      category: "가공식품",
      unitLabel: "300g",
      retailPriceKrw: 1500,
      prevWeekPriceKrw: 1450,
      changeRatePct: 3.45,
      servingCostKrw: 750,
      shoppingItemId: "food-tofu",
      sourceApi: "kamis_daily_price",
      priceDate: "2026-12-02"
    }
  ];
}

test("LocalDatabase backfills ingredientPrices, overwrites by ingredientKey without row growth, and filters bargainsOnly", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "local-ingredient-prices-"));
  const file = path.join(dir, "app.db.json");
  // ingredientPrices 키가 없는 기존 로컬 DB 파일 상태를 재현한다.
  await writeFile(file, JSON.stringify({ schemaVersion: 2, users: [], pantryItems: [] }));

  const db = new LocalDatabase(file);
  try {
    await db.init();
    const initialData = await db.get((data) => data);
    assert.deepEqual(initialData.ingredientPrices, []);

    const samples = sampleIngredientPrices();
    const first = await db.upsertIngredientPrices(samples);
    assert.deepEqual(first, { upsertedCount: samples.length, totalCount: samples.length });

    // 동일 ingredientKey 재적재 시 행 수가 늘어나지 않고 최신 시세로 덮어써져야 한다.
    const replay = await db.upsertIngredientPrices([
      { ...samples[0], retailPriceKrw: 6500, changeRatePct: -9.72, servingCostKrw: 430 }
    ]);
    assert.deepEqual(replay, { upsertedCount: 1, totalCount: samples.length });

    const bargains = await db.listIngredientPrices({ bargainsOnly: true });
    assert.equal(bargains.every((item) => item.changeRatePct < 0), true);
    assert.equal(bargains[0].ingredientKey, "veg-green-onion");
    assert.equal(bargains[0].changeRatePct, -14.29);
    // 오름차순(하락폭 큰 순서) 정렬 검증
    for (let index = 1; index < bargains.length; index += 1) {
      assert.ok(bargains[index - 1].changeRatePct <= bargains[index].changeRatePct);
    }

    // 별칭 검색어(햇반) 및 카테고리+limit 필터 검증
    const byAlias = await db.listIngredientPrices({ query: "햇반" });
    assert.equal(byAlias.length, 1);
    assert.equal(byAlias[0].ingredientKey, "food-instant-rice");

    const limitedVeg = await db.listIngredientPrices({ category: "채소류", limit: 2 });
    assert.equal(limitedVeg.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SupabaseDatabase upserts ingredient_prices in 200-row batches and handles PostgREST queries/missing-table fallback", async () => {
  const db = new SupabaseDatabase({
    url: "https://example.supabase.co",
    serviceRoleKey: "test-service-role"
  });

  // 1) 빈 배열은 네트워크 요청 없이 0건 반환
  await withMockFetch(async () => {
    throw new Error("should not call fetch for empty upsert");
  }, async () => {
    assert.deepEqual(await db.upsertIngredientPrices([]), { upsertedCount: 0 });
  });

  // 2) 250건 배치는 200건 + 50건으로 분할해 on_conflict=ingredient_key로 전송한다.
  const bulk = Array.from({ length: 250 }, (_, index) => ({
    ...sampleIngredientPrices()[0],
    ingredientKey: `bulk-item-${index}`,
    ingredientName: `식재료-${index}`
  }));
  const upsertCalls = [];
  await withMockFetch(async (url, options) => {
    upsertCalls.push({
      url: String(url),
      prefer: options.headers.Prefer,
      rows: JSON.parse(options.body)
    });
    return new Response(null, { status: 201 });
  }, async () => {
    const result = await db.upsertIngredientPrices(bulk);
    assert.deepEqual(result, { upsertedCount: 250 });
  });
  assert.equal(upsertCalls.length, 2);
  assert.equal(upsertCalls[0].rows.length, 200);
  assert.equal(upsertCalls[1].rows.length, 50);
  assert.match(upsertCalls[0].url, /\/rest\/v1\/ingredient_prices\?on_conflict=ingredient_key$/);
  assert.equal(upsertCalls[0].prefer, "resolution=merge-duplicates,return=minimal");

  // 3) PostgREST numeric 문자열("change_rate_pct": "-4.17")을 Number로 변환하고 bargainsOnly 필터를 전달한다.
  const listUrls = [];
  await withMockFetch(async (url) => {
    listUrls.push(String(url));
    return jsonResponse([
      {
        ingredient_key: "food-eggs",
        ingredient_name: "계란",
        aliases: ["달걀"],
        category: "축산물",
        unit_label: "특란 30구",
        retail_price_krw: 6900,
        prev_week_price_krw: 7200,
        change_rate_pct: "-4.17",
        serving_cost_krw: 460,
        shopping_item_id: "food-eggs",
        source_api: "kamis_daily_price",
        price_date: "2026-12-02",
        synced_at: "2026-12-02T00:00:00Z"
      }
    ]);
  }, async () => {
    const rows = await db.listIngredientPrices({ bargainsOnly: true, query: "달걀", limit: 10 });
    assert.equal(rows.length, 1);
    assert.equal(typeof rows[0].changeRatePct, "number");
    assert.equal(rows[0].changeRatePct, -4.17);
    assert.match(listUrls[0], /change_rate_pct=lt\.0/);
    assert.equal(listUrls[0].includes("ilike"), false);
  });

  // 4) 테이블 미생성(404/PGRST205/42P01) 시 fallbackOnMissing=true면 [], 기본값(false)이면 예외를 던진다.
  for (const [status, code] of [[404, "PGRST205"], [404, "42P01"]]) {
    await withMockFetch(
      async () => jsonResponse({ code, message: "missing table" }, status),
      async () => {
        assert.deepEqual(await db.listIngredientPrices({ fallbackOnMissing: true }), []);
        await assert.rejects(
          () => db.listIngredientPrices(),
          (error) => error.upstreamCode === code
        );
      }
    );
  }
});

test("createIngredientPriceStore caches within TTL, supports invalidate, and returns top-5 bargains", async () => {
  const seedPrices = sampleIngredientPrices().slice(0, 3);
  let dbReadCount = 0;
  const mockDb = {
    async listIngredientPrices() {
      dbReadCount += 1;
      return [
        { ...sampleIngredientPrices()[0], retailPriceKrw: 6400 },
        ...sampleIngredientPrices().slice(3)
      ];
    }
  };

  const store = createIngredientPriceStore({
    db: mockDb,
    storageDisabled: false,
    seedPrices,
    ttlMs: 60_000
  });

  const first = await store.search({ limit: 50 });
  assert.equal(dbReadCount, 1);
  assert.equal(first.meta.source, "database");
  assert.equal(first.meta.cached, false);
  assert.equal(first.total, 7);
  assert.equal(first.prices.find((item) => item.ingredientKey === "food-eggs").retailPriceKrw, 6400);
  // bargains는 전주 대비 하락폭이 큰 상위 5개 품목 요약이어야 한다.
  assert.equal(first.bargains.length, 5);
  assert.equal(first.bargains[0].ingredientKey, "veg-green-onion");

  const second = await store.search({ query: "양배추" });
  assert.equal(dbReadCount, 1);
  assert.equal(second.meta.cached, true);
  assert.equal(second.total, 1);

  store.invalidate();
  const third = await store.search({});
  assert.equal(dbReadCount, 2);
  assert.equal(third.meta.cached, false);

  let disabledCalls = 0;
  const disabledStore = createIngredientPriceStore({
    db: {
      async listIngredientPrices() {
        disabledCalls += 1;
        return [];
      }
    },
    storageDisabled: true,
    seedPrices
  });
  const disabledRes = await disabledStore.search({});
  assert.equal(disabledCalls, 0);
  assert.equal(disabledRes.meta.source, "seed");
  assert.equal(disabledRes.total, 3);
});

test("estimateRecipeHomeCost calculates dynamic 1-serving cost, handles water/ice=0 and seasoning=150, and computes missing cost", () => {
  const prices = sampleIngredientPrices();
  const recipe = {
    name: "김치계란밥",
    requiredIngredients: [
      { name: "밥", amount: "1공기" },
      { name: "배추김치", amount: "80g" },
      { name: "달걀", amount: "1개" },
      { name: "참기름", amount: "1작은술" },
      { name: "물", amount: "50ml" }
    ]
  };

  assert.equal(estimateRecipeHomeCost(recipe, []), null);
  assert.equal(estimateRecipeHomeCost({ name: "물만", requiredIngredients: [{ name: "물" }, { name: "참기름" }] }, prices), null);

  const estimate = estimateRecipeHomeCost(recipe, prices, {
    ownedIngredients: ["달걀"],
    inputIngredients: ["밥"],
    missingIngredients: ["배추김치", "참기름", "물"]
  });
  // 즉석밥(1800) + 김치(520) + 계란(460) + 참기름(미매칭 150) + 물(0) = 2930원
  assert.ok(estimate);
  assert.equal(estimate.estimatedHomeCookingCost, 2930);
  // 부족 재료 예상분: 김치(520) + 참기름(150) + 물(0) = 670원
  assert.equal(estimate.missingPurchaseCostKrw, 670);
  assert.deepEqual(estimate.matchedItems, ["즉석밥", "김치", "계란"]);
  assert.match(estimate.costEstimateNote, /KAMIS·유통 소매 시세 기준 1인분 예상 원가 2,930원/);
  assert.match(estimate.costEstimateNote, /부족 재료 예상분 약 670원/);
});

test("recommend.js uses ingredientPrices when provided and preserves 3500 KRW fallback when omitted", () => {
  const prices = sampleIngredientPrices();
  const check = {
    submittedIngredients: ["계란", "김치", "밥"],
    databaseIngredients: [{ name: "달걀", quantity: "2개" }]
  };

  // 1) ingredientPrices 미주입 시 기존 3,500원 및 기본 문구가 100% 유지되어야 한다.
  const legacyFallback = createFallbackRecommendation(["계란", "김치", "밥"], { maxCookTimeMinutes: 15 }, check);
  const legacyNormalized = normalizeRecommendation(legacyFallback, ["계란", "김치", "밥"], check, { maxCookTimeMinutes: 15 }, "fallback");
  for (const recipe of legacyNormalized.recipes) {
    assert.equal(recipe.estimatedHomeCookingCost, 3500);
    assert.equal(recipe.estimatedSavings, 8500);
    assert.equal(recipe.costEstimateNote, "가격은 1인분 예시이며 실제 구매가·사용량·배달비에 따라 달라집니다.");
  }
  assert.equal(legacyNormalized.totals.estimatedHomeCookingCost, 3500);

  // 2) ingredientPrices 주입 시 실제 시세 기반 원가·절약액·totals 평균이 반영되어야 한다.
  const pricedFallback = createFallbackRecommendation(
    ["계란", "김치", "밥"],
    { maxCookTimeMinutes: 15 },
    check,
    { ingredientPrices: prices }
  );
  const pricedNormalized = normalizeRecommendation(
    pricedFallback,
    ["계란", "김치", "밥"],
    check,
    { maxCookTimeMinutes: 15 },
    "fallback",
    { ingredientPrices: prices }
  );

  for (const recipe of pricedNormalized.recipes) {
    assert.ok(recipe.estimatedHomeCookingCost >= 1200 && recipe.estimatedHomeCookingCost <= 9500);
    assert.equal(recipe.estimatedSavings, recipe.estimatedDeliveryCost - recipe.estimatedHomeCookingCost);
    assert.equal(recipe.savingsDifference, recipe.estimatedSavings);
    assert.match(recipe.costEstimateNote, /KAMIS·유통 소매 시세 기준/);
  }
  const expectedAvg =
    Math.round(
      pricedNormalized.recipes.reduce((sum, r) => sum + r.estimatedHomeCookingCost, 0) / 3 / 10
    ) * 10;
  assert.equal(pricedNormalized.totals.estimatedHomeCookingCost, expectedAvg);

  // 3) AI 추천이 명시적 estimatedHomeCookingCost를 비워 보낸 경우에도 시세 원가를 보완 계산한다.
  const aiWithoutHomeCost = {
    recipes: [
      {
        name: "대파계란볶음밥",
        reason: "간단한 한 끼",
        requiredIngredients: [
          { name: "밥", amount: "1공기" },
          { name: "계란", amount: "1개" },
          { name: "대파", amount: "1/2대" }
        ],
        optionalIngredients: [],
        equipment: ["프라이팬"],
        cookTimeMinutes: 10,
        difficulty: "easy",
        steps: ["대파를 썬다.", "계란과 볶는다.", "밥을 넣고 볶는다."],
        doneness: "밥알이 고슬고슬한 상태",
        estimatedDeliveryCost: 12000
      }
    ],
    priorityIngredients: ["대파"],
    summary: "시세 반영 테스트"
  };
  const aiNormalized = normalizeRecommendation(
    aiWithoutHomeCost,
    ["밥", "계란", "대파"],
    check,
    { maxCookTimeMinutes: 15 },
    "groq",
    { ingredientPrices: prices }
  );
  // 즉석밥(1800) + 계란(460) + 대파(240) = 2500원
  assert.equal(aiNormalized.recipes[0].estimatedHomeCookingCost, 2500);
  assert.equal(aiNormalized.recipes[0].estimatedSavings, 9500);
  assert.match(aiNormalized.recipes[0].costEstimateNote, /KAMIS·유통 소매 시세 기준 1인분 예상 원가 2,500원/);
});
