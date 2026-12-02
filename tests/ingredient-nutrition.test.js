// 식약처 영양·소비기한 DB 어댑터·TTL 캐시·소비기한 힌트·우선 소진 재료 랭킹·용량 보호 정리 RPC 단위 테스트
//
// 검증 범위:
//   1. LocalDatabase의 레거시 보정(ingredientNutrition: []), upsertIngredientNutrition 멱등성, 필터링 및 cleanupOldUnselectedExposures
//   2. SupabaseDatabase(mock fetch)의 200건 배치 UPSERT, numeric -> Number 변환, 미적용 테이블/RPC 폴백
//   3. createIngredientNutritionStore의 1시간 TTL 메모리 캐시, invalidate(), storageDisabled 시드 폴백, findHint()
//   4. findShelfLifeHint와 rankPriorityIngredients 순수 함수의 소비기한 계산 및 우선 소진 재료 정렬
//   5. recommend.js에서 ingredientNutrition 전달 시 숙주·두부 등 소비기한 짧은 재료가 참치캔보다 먼저 priorityIngredients로 추천되는지 검증

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LocalDatabase } from "../lib/local-db.js";
import { SupabaseDatabase } from "../lib/supabase-db.js";
import {
  createIngredientNutritionStore,
  findShelfLifeHint,
  rankPriorityIngredients
} from "../lib/public-data/nutrition-store.js";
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

function sampleIngredientNutrition() {
  return [
    {
      ingredientKey: "veg-mung-bean-sprouts",
      foodCode: "D000101",
      ingredientName: "숙주",
      aliases: ["숙주나물"],
      category: "채소류",
      servingSizeG: 100,
      caloriesKcal: 18,
      carbsG: 3.1,
      proteinG: 2.0,
      fatG: 0.2,
      sodiumMg: 4,
      storageMethod: "refrigerated",
      recommendedShelfLifeDays: 2,
      storageTip: "물에 씻지 않은 상태로 밀폐 용기에 넣어 2일 내 소진하세요.",
      sourceApi: "mfds_food_nutr"
    },
    {
      ingredientKey: "food-tofu",
      foodCode: "D000102",
      ingredientName: "두부",
      aliases: ["찌개용두부", "부침용두부"],
      category: "콩·두부류",
      servingSizeG: 100,
      caloriesKcal: 84,
      carbsG: 2.3,
      proteinG: 9.3,
      fatG: 4.8,
      sodiumMg: 5,
      storageMethod: "refrigerated",
      recommendedShelfLifeDays: 4,
      storageTip: "남은 두부는 잠길 만큼 찬물을 붓고 밀폐해 매일 물을 갈아 냉장 보관하세요.",
      sourceApi: "mfds_food_nutr"
    },
    {
      ingredientKey: "veg-green-onion",
      foodCode: "D000103",
      ingredientName: "대파",
      aliases: ["쪽파", "파"],
      category: "채소류",
      servingSizeG: 100,
      caloriesKcal: 26,
      carbsG: 5.5,
      proteinG: 1.4,
      fatG: 0.2,
      sodiumMg: 12,
      storageMethod: "refrigerated",
      recommendedShelfLifeDays: 7,
      storageTip: "물기를 제거하고 키친타월로 감싸 세워 냉장하거나 송송 썰어 냉동하세요.",
      sourceApi: "mfds_food_nutr"
    },
    {
      ingredientKey: "food-eggs",
      foodCode: "D000104",
      ingredientName: "계란",
      aliases: ["달걀", "특란"],
      category: "난류",
      servingSizeG: 100,
      caloriesKcal: 148,
      carbsG: 1.1,
      proteinG: 12.5,
      fatG: 10.2,
      sodiumMg: 135,
      storageMethod: "refrigerated",
      recommendedShelfLifeDays: 21,
      storageTip: "뾰족한 쪽이 아래로 가도록 냉장고 안쪽 선반에 보관하세요.",
      sourceApi: "mfds_food_nutr"
    },
    {
      ingredientKey: "food-canned-tuna",
      foodCode: "D000105",
      ingredientName: "참치캔",
      aliases: ["참치", "통조림참치"],
      category: "수산가공품",
      servingSizeG: 100,
      caloriesKcal: 198,
      carbsG: 0.5,
      proteinG: 19.8,
      fatG: 13.0,
      sodiumMg: 390,
      storageMethod: "room_temp",
      recommendedShelfLifeDays: 1095,
      storageTip: "미개봉 상태는 서늘한 실온에, 개봉 후에는 밀폐 용기에 담아 냉장 보관하세요.",
      sourceApi: "mfds_food_nutr"
    },
    {
      ingredientKey: "food-frozen-dumpling",
      foodCode: "D000106",
      ingredientName: "냉동만두",
      aliases: ["만두", "물만두"],
      category: "냉동식품",
      servingSizeG: 100,
      caloriesKcal: 215,
      carbsG: 25.4,
      proteinG: 7.8,
      fatG: 9.1,
      sodiumMg: 410,
      storageMethod: "frozen",
      recommendedShelfLifeDays: 180,
      storageTip: "지퍼백으로 공기를 빼고 -18℃ 이하 냉동실에 보관하세요.",
      sourceApi: "mfds_food_nutr"
    }
  ];
}

test("LocalDatabase backfills ingredientNutrition, overwrites by ingredientKey, filters, and cleans up stale unselected exposures", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "local-ingredient-nutrition-"));
  const file = path.join(dir, "app.db.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 2, users: [], pantryItems: [] }));

  const db = new LocalDatabase(file);
  try {
    await db.init();
    const initialData = await db.get((data) => data);
    assert.deepEqual(initialData.ingredientNutrition, []);

    const samples = sampleIngredientNutrition();
    const first = await db.upsertIngredientNutrition(samples);
    assert.deepEqual(first, { upsertedCount: samples.length, totalCount: samples.length });

    // 동일 ingredientKey 재적재 시 행 수가 늘어나지 않고 최신 영양·소비기한 정보로 덮어써져야 한다.
    const replay = await db.upsertIngredientNutrition([
      { ...samples[1], caloriesKcal: 88.5, recommendedShelfLifeDays: 3 }
    ]);
    assert.deepEqual(replay, { upsertedCount: 1, totalCount: samples.length });

    const refrigeratedVeg = await db.listIngredientNutrition({
      category: "채소류",
      storageMethod: "refrigerated"
    });
    assert.equal(refrigeratedVeg.length, 2);
    assert.equal(refrigeratedVeg[0].ingredientKey, "veg-mung-bean-sprouts");

    const byAlias = await db.listIngredientNutrition({ query: "통조림참치" });
    assert.equal(byAlias.length, 1);
    assert.equal(byAlias[0].ingredientKey, "food-canned-tuna");

    const byStorage = await db.listIngredientNutrition({ storageMethod: "frozen", limit: 5 });
    assert.equal(byStorage.length, 1);
    assert.equal(byStorage[0].ingredientKey, "food-frozen-dumpling");

    // cleanupOldUnselectedExposures 검증:
    //   - 35일 지난 미선택 로그 2건 중 limit=1로 1건만 우선 삭제 후, 다시 호출해 나머지 1건 삭제
    //   - 35일 지났지만 menuSelections에 선택된 로그는 보존
    //   - 5일 전 최근 미선택 로그는 보존
    const nowIso = "2026-12-02T00:00:00.000Z";
    await db.mutate((data) => {
      data.recommendationLogs.push(
        { id: "exp-old-1", recommendationId: "rec-old-1", createdAt: "2026-10-20T00:00:00.000Z" },
        { id: "exp-old-2", recommendationId: "rec-old-2", createdAt: "2026-10-25T00:00:00.000Z" },
        { id: "exp-old-selected", recommendationId: "rec-old-selected", createdAt: "2026-10-20T00:00:00.000Z" },
        { id: "exp-recent", recommendationId: "rec-recent", createdAt: "2026-11-27T00:00:00.000Z" }
      );
      data.menuSelections.push({
        id: "sel-1",
        recommendationId: "rec-old-selected",
        recipeId: "r-1"
      });
    });

    const deletedBatch1 = await db.cleanupOldUnselectedExposures(30, 1, nowIso);
    assert.equal(deletedBatch1, 1);
    const afterBatch1 = await db.get((data) => data.recommendationLogs.map((row) => row.id));
    assert.deepEqual(afterBatch1, ["exp-old-2", "exp-old-selected", "exp-recent"]);

    const deletedBatch2 = await db.cleanupOldUnselectedExposures(30, 500, nowIso);
    assert.equal(deletedBatch2, 1);
    const afterBatch2 = await db.get((data) => data.recommendationLogs.map((row) => row.id));
    assert.deepEqual(afterBatch2, ["exp-old-selected", "exp-recent"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SupabaseDatabase upserts ingredient_nutrition in 200-row batches, converts numerics, and handles cleanup RPC safely", async () => {
  const db = new SupabaseDatabase({
    url: "https://example.supabase.co",
    serviceRoleKey: "test-service-role"
  });

  // 1) 빈 배열은 네트워크 요청 없이 0건 반환
  await withMockFetch(async () => {
    throw new Error("should not call fetch for empty upsert");
  }, async () => {
    assert.deepEqual(await db.upsertIngredientNutrition([]), { upsertedCount: 0 });
  });

  // 2) 250건 배치는 200건 + 50건으로 분할해 on_conflict=ingredient_key로 전송한다.
  const bulk = Array.from({ length: 250 }, (_, index) => ({
    ...sampleIngredientNutrition()[0],
    ingredientKey: `bulk-nutr-${index}`,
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
    const result = await db.upsertIngredientNutrition(bulk);
    assert.deepEqual(result, { upsertedCount: 250 });
  });
  assert.equal(upsertCalls.length, 2);
  assert.equal(upsertCalls[0].rows.length, 200);
  assert.equal(upsertCalls[1].rows.length, 50);
  assert.match(upsertCalls[0].url, /\/rest\/v1\/ingredient_nutrition\?on_conflict=ingredient_key$/);
  assert.equal(upsertCalls[0].prefer, "resolution=merge-duplicates,return=minimal");

  // 3) PostgREST numeric 문자열 컬럼이 Number로 변환되고 storageMethod 필터가 전달된다.
  const listUrls = [];
  await withMockFetch(async (url) => {
    listUrls.push(String(url));
    return jsonResponse([
      {
        ingredient_key: "food-tofu",
        food_code: "D000102",
        ingredient_name: "두부",
        aliases: ["찌개용두부"],
        category: "콩·두부류",
        serving_size_g: 100,
        calories_kcal: "84.50",
        carbs_g: "2.30",
        protein_g: "9.30",
        fat_g: "4.80",
        sodium_mg: "5.00",
        storage_method: "refrigerated",
        recommended_shelf_life_days: 4,
        storage_tip: "찬물에 담가 보관",
        source_api: "mfds_food_nutr",
        synced_at: "2026-12-02T00:00:00Z"
      }
    ]);
  }, async () => {
    const rows = await db.listIngredientNutrition({
      storageMethod: "refrigerated",
      query: "찌개용",
      limit: 10
    });
    assert.equal(rows.length, 1);
    assert.equal(typeof rows[0].caloriesKcal, "number");
    assert.equal(rows[0].caloriesKcal, 84.5);
    assert.equal(rows[0].proteinG, 9.3);
    assert.equal(rows[0].recommendedShelfLifeDays, 4);
    assert.match(listUrls[0], /storage_method=eq\.refrigerated/);
  });

  // 4) 테이블 미생성(404/PGRST205/42P01) 시 fallbackOnMissing=true면 [] 반환
  for (const [status, code] of [[404, "PGRST205"], [404, "42P01"]]) {
    await withMockFetch(
      async () => jsonResponse({ code, message: "missing table" }, status),
      async () => {
        assert.deepEqual(await db.listIngredientNutrition({ fallbackOnMissing: true }), []);
        await assert.rejects(
          () => db.listIngredientNutrition(),
          (error) => error.upstreamCode === code
        );
      }
    );
  }

  // 5) cleanupOldUnselectedExposures RPC 호출 및 미적용(404/PGRST202) 안전 폴백 0 반환
  const rpcCalls = [];
  await withMockFetch(async (url, options) => {
    rpcCalls.push({ url: String(url), body: JSON.parse(options.body) });
    return jsonResponse(12);
  }, async () => {
    const deleted = await db.cleanupOldUnselectedExposures(45, 250, "2026-12-02T00:00:00Z");
    assert.equal(deleted, 12);
  });
  assert.match(rpcCalls[0].url, /\/rest\/v1\/rpc\/cleanup_old_unselected_exposures$/);
  assert.deepEqual(rpcCalls[0].body, {
    p_retention_days: 45,
    p_limit: 250,
    p_now: "2026-12-02T00:00:00Z"
  });

  await withMockFetch(
    async () => jsonResponse({ code: "PGRST202", message: "missing rpc" }, 404),
    async () => {
      assert.equal(await db.cleanupOldUnselectedExposures(30, 500), 0);
    }
  );
});

test("createIngredientNutritionStore caches within TTL, supports invalidate, storageDisabled, and findHint", async () => {
  const seedNutrition = sampleIngredientNutrition().slice(0, 2);
  let dbReadCount = 0;
  const mockDb = {
    async listIngredientNutrition() {
      dbReadCount += 1;
      return [
        { ...sampleIngredientNutrition()[1], caloriesKcal: 90 },
        ...sampleIngredientNutrition().slice(2)
      ];
    }
  };

  const store = createIngredientNutritionStore({
    db: mockDb,
    storageDisabled: false,
    seedNutrition,
    ttlMs: 60_000
  });

  const first = await store.search({ limit: 50 });
  assert.equal(dbReadCount, 1);
  assert.equal(first.meta.source, "database");
  assert.equal(first.meta.cached, false);
  assert.equal(first.total, 6);
  assert.equal(first.items.find((item) => item.ingredientKey === "food-tofu").caloriesKcal, 90);

  const second = await store.search({ storageMethod: "room_temp" });
  assert.equal(dbReadCount, 1);
  assert.equal(second.meta.cached, true);
  assert.equal(second.total, 1);
  assert.equal(second.items[0].ingredientKey, "food-canned-tuna");

  const hint = await store.findHint("달걀", "2026-12-02T09:00:00Z");
  assert.equal(dbReadCount, 1);
  assert.equal(hint.ingredientKey, "food-eggs");
  assert.equal(hint.recommendedShelfLifeDays, 21);
  assert.equal(hint.suggestedExpiresAt, "2026-12-23");

  store.invalidate();
  const third = await store.search({});
  assert.equal(dbReadCount, 2);
  assert.equal(third.meta.cached, false);

  let disabledCalls = 0;
  const disabledStore = createIngredientNutritionStore({
    db: {
      async listIngredientNutrition() {
        disabledCalls += 1;
        return [];
      }
    },
    storageDisabled: true,
    seedNutrition
  });
  const disabledRes = await disabledStore.search({});
  assert.equal(disabledCalls, 0);
  assert.equal(disabledRes.meta.source, "seed");
  assert.equal(disabledRes.total, 2);
});

test("findShelfLifeHint and rankPriorityIngredients prioritize expiring pantry items and perishable nutrition items", () => {
  const nutrition = sampleIngredientNutrition();

  // 1) findShelfLifeHint 단건 조회 검증
  const tofuHint = findShelfLifeHint("찌개용두부", nutrition, "2026-12-02T12:00:00Z");
  assert.ok(tofuHint);
  assert.equal(tofuHint.ingredientKey, "food-tofu");
  assert.equal(tofuHint.storageMethod, "refrigerated");
  assert.equal(tofuHint.recommendedShelfLifeDays, 4);
  assert.equal(tofuHint.suggestedExpiresAt, "2026-12-06");
  assert.equal(tofuHint.nutrition.proteinG, 9.3);
  assert.equal(findShelfLifeHint("존재하지않는재료", nutrition, "2026-12-02"), null);

  // 2) nutritionList가 비어 있고 pantryItems에 expiresAt이 하나도 없으면 null을 반환해 기존 기본 로직을 보존한다.
  assert.equal(
    rankPriorityIngredients(["계란", "김치"], [{ name: "계란", expiresAt: "" }], [], "2026-12-02"),
    null
  );

  // 3) 냉장고 등록 expiresAt 우선 -> 그다음 권장 소비기한 14일 이하 신선 재료 오름차순 (최대 3개)
  const rankedWithExpiry = rankPriorityIngredients(
    ["참치캔", "대파", "두부", "숙주", "계란"],
    [
      { name: "달걀", expiresAt: "2026-12-03" },
      { name: "참치캔", expiresAt: "2027-05-01" }
    ],
    nutrition,
    "2026-12-02T00:00:00Z"
  );
  // 달걀(1일 남음) -> 참치캔(명시적 expiresAt 등록됨, 150일 남음) -> 숙주(미등록 신선 재료 2일) 순으로 상위 3개
  assert.deepEqual(rankedWithExpiry, ["계란", "참치캔", "숙주"]);

  // 4) expiresAt이 전혀 없을 때는 14일 이하 신선 재료(숙주 2일, 두부 4일, 대파 7일)가 우선 선택된다.
  const rankedPerishablesOnly = rankPriorityIngredients(
    ["참치캔", "냉동만두", "대파", "두부", "숙주"],
    [],
    nutrition,
    "2026-12-02T00:00:00Z"
  );
  assert.deepEqual(rankedPerishablesOnly, ["숙주", "두부", "대파"]);

  // 5) 매칭된 신선 재료가 하나도 없으면 입력 앞 2개를 반환한다.
  const rankedNoPerishables = rankPriorityIngredients(
    ["참치캔", "냉동만두", "라면"],
    [],
    nutrition,
    "2026-12-02T00:00:00Z"
  );
  assert.deepEqual(rankedNoPerishables, ["참치캔", "냉동만두"]);
});

test("recommend.js ranks short-shelf-life ingredients (숙주·두부) ahead of canned tuna when ingredientNutrition is provided", () => {
  const nutrition = sampleIngredientNutrition();
  const check = {
    submittedIngredients: ["참치캔", "두부", "숙주"],
    databaseIngredients: []
  };

  // ingredientNutrition 미전달 시 기존 기본 로직 동작 확인
  const legacyFallback = createFallbackRecommendation(
    ["참치캔", "두부", "숙주"],
    { maxCookTimeMinutes: 20 },
    check
  );
  assert.deepEqual(legacyFallback.priorityIngredients, ["두부"]);

  // ingredientNutrition 전달 시 숙주(2일)·두부(4일)가 참치캔(1095일)보다 먼저 priorityIngredients로 선택된다.
  const nutritionFallback = createFallbackRecommendation(
    ["참치캔", "두부", "숙주"],
    { maxCookTimeMinutes: 20 },
    check,
    { ingredientNutrition: nutrition }
  );
  assert.deepEqual(nutritionFallback.priorityIngredients, ["숙주", "두부"]);

  const normalized = normalizeRecommendation(
    nutritionFallback,
    ["참치캔", "두부", "숙주"],
    check,
    { maxCookTimeMinutes: 20 },
    "fallback",
    { ingredientNutrition: nutrition }
  );
  assert.deepEqual(normalized.priorityIngredients, ["숙주", "두부"]);
});
