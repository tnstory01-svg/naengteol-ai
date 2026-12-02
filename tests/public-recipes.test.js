// 식약처 공공 레시피 저장·캐시·추천·API 연동 단위 테스트
//
// 검증 범위:
//   1. LocalDatabase의 v2 마이그레이션 보정, upsertPublicRecipes 멱등성, listPublicRecipes 필터링
//   2. SupabaseDatabase(mock fetch)의 배치 UPSERT 청크 분할(200건), PostgREST 인젝션 방지, 미적용 테이블 폴백
//   3. createPublicRecipeStore의 1시간 TTL 메모리 캐시(Egress 절약), invalidate, storageDisabled/장애 폴백
//   4. createFallbackRecommendation·normalizeRecommendation의 기존 48종 카탈로그 하위 호환 및 확장 재료 우선 추천

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LocalDatabase } from "../lib/local-db.js";
import { SupabaseDatabase } from "../lib/supabase-db.js";
import { createPublicRecipeStore } from "../lib/public-data/recipe-store.js";
import { createFallbackRecommendation, normalizeRecommendation } from "../lib/recommend.js";
import { flattenCatalog } from "../public/food-catalog.js";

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

function samplePublicRecipes() {
  return [
    {
      externalId: "mfds-1001",
      sourceApi: "mfds_cookrcp01",
      name: "애호박새우젓볶음",
      category: "반찬",
      cookingMethod: "볶기",
      cookTimeMinutes: 12,
      difficulty: "easy",
      servings: 1,
      reason: "애호박과 새우젓으로 감칠맛을 살린 초간단 반찬입니다.",
      requiredIngredients: [
        { name: "애호박", amount: "1/2개(150g)" },
        { name: "새우젓", amount: "1작은술" },
        { name: "다진마늘", amount: "1/2작은술" }
      ],
      optionalIngredients: [{ name: "대파", amount: "10g" }],
      equipment: ["프라이팬", "도마", "칼"],
      steps: [
        "애호박을 반달 모양으로 0.5cm 두께로 썹니다.",
        "달군 팬에 식용유와 다진마늘을 넣고 약불에서 향을 냅니다.",
        "애호박과 새우젓을 넣고 중불에서 4분간 볶아 익힙니다."
      ],
      doneness: "애호박이 투명하게 부드러워지고 물기가 자작하게 줄어든 상태",
      nutrition: { calories: 115, carbs: 8, protein: 4, fat: 7, sodium: 420 },
      thumbnailUrl: "https://www.foodsafetykorea.go.kr/uploadimg/sample-1001.jpg",
      sourceRefs: ["mfds-cookrcp01"],
      reviewedAt: "2026-12-02",
      adaptationNote: "식약처 조리식품 레시피를 1인분 자취 조리 기준으로 정리했습니다."
    },
    {
      externalId: "mfds-1002",
      sourceApi: "mfds_cookrcp01",
      name: "숙주나물무침",
      category: "반찬",
      cookingMethod: "데치기",
      cookTimeMinutes: 10,
      difficulty: "easy",
      servings: 1,
      reason: "숙주를 살짝 데쳐 아삭하게 무친 밑반찬입니다.",
      requiredIngredients: [
        { name: "숙주", amount: "150g" },
        { name: "참기름", amount: "1작은술" }
      ],
      optionalIngredients: [],
      equipment: ["냄비", "볼"],
      steps: [
        "끓는 물에 숙주를 넣고 1분간 데칩니다.",
        "찬물에 헹군 뒤 물기를 꼭 짭니다.",
        "소금과 참기름으로 가볍게 버무려 완성합니다."
      ],
      doneness: "숙주 줄기가 투명해지되 아삭한 식감이 살아 있는 상태",
      nutrition: { calories: 78, carbs: 5, protein: 3, fat: 5, sodium: 280 },
      thumbnailUrl: null,
      sourceRefs: ["mfds-cookrcp01"],
      reviewedAt: "2026-12-02",
      adaptationNote: "식약처 조리식품 레시피를 1인분 자취 조리 기준으로 정리했습니다."
    },
    {
      externalId: "mfds-1003",
      sourceApi: "mfds_cookrcp01",
      name: "가지볶음덮밥",
      category: "일품",
      cookingMethod: "볶기",
      cookTimeMinutes: 25,
      difficulty: "medium",
      servings: 1,
      reason: "가지를 간장 양념에 볶아 밥과 함께 즐기는 한 그릇 메뉴입니다.",
      requiredIngredients: [
        { name: "가지", amount: "1개" },
        { name: "간장", amount: "1큰술" }
      ],
      optionalIngredients: [],
      equipment: ["프라이팬", "도마", "칼"],
      steps: [
        "가지를 한입 크기로 어슷 썹니다.",
        "팬에 기름을 두르고 가지를 중강불에서 5분간 볶습니다.",
        "간장 양념을 넣고 2분 더 볶아 따뜻한 밥 위에 올립니다."
      ],
      doneness: "가지 속이 부드럽게 익고 양념이 윤기 나게 배어든 상태",
      nutrition: { calories: 380, carbs: 62, protein: 9, fat: 10, sodium: 610 },
      thumbnailUrl: null,
      sourceRefs: ["mfds-cookrcp01"],
      reviewedAt: "2026-12-02",
      adaptationNote: "식약처 조리식품 레시피를 1인분 자취 조리 기준으로 정리했습니다."
    }
  ];
}

test("LocalDatabase backfills publicRecipes on load, upserts idempotently, and filters by category/query/cookTime", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "local-public-recipes-"));
  const file = path.join(dir, "app.db.json");
  // 기존 v2 파일에 publicRecipes 키가 없는 레거시 상태를 재현한다.
  await writeFile(file, JSON.stringify({ schemaVersion: 2, users: [], pantryItems: [] }));

  const db = new LocalDatabase(file);
  try {
    await db.init();
    const initialData = await db.get((data) => data);
    assert.deepEqual(initialData.publicRecipes, []);

    const samples = samplePublicRecipes();
    const first = await db.upsertPublicRecipes(samples);
    assert.deepEqual(first, { upsertedCount: 3, totalCount: 3 });

    // 동일 externalId 재적재 시 중복 누적 없이 덮어쓰고 syncedAt을 갱신한다.
    const updated = { ...samples[0], name: "애호박새우젓볶음(업데이트)" };
    const replay = await db.upsertPublicRecipes([updated]);
    assert.deepEqual(replay, { upsertedCount: 1, totalCount: 3 });

    const byCategory = await db.listPublicRecipes({ category: "반찬" });
    assert.equal(byCategory.length, 2);

    // 메뉴명 또는 필수 재료명 부분 일치를 모두 지원한다.
    const byIngredientQuery = await db.listPublicRecipes({ query: "새우젓" });
    assert.equal(byIngredientQuery.length, 1);
    assert.equal(byIngredientQuery[0].name, "애호박새우젓볶음(업데이트)");
    assert.ok(byIngredientQuery[0].syncedAt);

    const byTime = await db.listPublicRecipes({ maxCookTimeMinutes: 15, limit: 1 });
    assert.equal(byTime.length, 1);
    assert.equal(byTime[0].externalId, "mfds-1002");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SupabaseDatabase upserts in 200-row batches and handles PostgREST queries and missing-table fallback safely", async () => {
  const db = new SupabaseDatabase({
    url: "https://example.supabase.co",
    serviceRoleKey: "test-service-role"
  });

  // 1) 빈 배열은 네트워크 호출 없이 0건 반환
  await withMockFetch(async () => {
    throw new Error("should not call fetch for empty upsert");
  }, async () => {
    const empty = await db.upsertPublicRecipes([]);
    assert.deepEqual(empty, { upsertedCount: 0 });
  });

  // 2) 250건 업서트는 200건 + 50건 두 번의 청크 POST로 분할 전송한다.
  const bulk = Array.from({ length: 250 }, (_, index) => ({
    ...samplePublicRecipes()[0],
    externalId: `mfds-bulk-${index}`,
    name: `레시피-${index}`
  }));
  const upsertCalls = [];
  await withMockFetch(async (url, options) => {
    upsertCalls.push({
      url: String(url),
      method: options.method,
      prefer: options.headers.Prefer,
      rows: JSON.parse(options.body)
    });
    return new Response(null, { status: 201 });
  }, async () => {
    const result = await db.upsertPublicRecipes(bulk);
    assert.deepEqual(result, { upsertedCount: 250 });
  });
  assert.equal(upsertCalls.length, 2);
  assert.equal(upsertCalls[0].rows.length, 200);
  assert.equal(upsertCalls[1].rows.length, 50);
  assert.match(upsertCalls[0].url, /\/rest\/v1\/public_recipes\?on_conflict=external_id$/);
  assert.equal(upsertCalls[0].prefer, "resolution=merge-duplicates,return=minimal");
  assert.equal(upsertCalls[0].rows[0].external_id, "mfds-bulk-0");

  // 3) listPublicRecipes는 query를 URL에 직접 넣지 않고 안전하게 메모리 필터링한다.
  const listUrls = [];
  await withMockFetch(async (url) => {
    listUrls.push(String(url));
    return jsonResponse([
      {
        external_id: "mfds-1001",
        source_api: "mfds_cookrcp01",
        name: "애호박새우젓볶음",
        category: "반찬",
        cooking_method: "볶기",
        cook_time_minutes: 12,
        difficulty: "easy",
        servings: 1,
        reason: "설명",
        required_ingredients: [{ name: "애호박", amount: "1/2개" }, { name: "새우젓", amount: "1작은술" }],
        optional_ingredients: [],
        equipment: ["프라이팬"],
        steps: ["1", "2", "3"],
        doneness: "익은 상태",
        nutrition: { calories: 115 },
        thumbnail_url: null,
        source_refs: ["mfds-cookrcp01"],
        reviewed_at: "2026-12-02",
        adaptation_note: "1인분 기준",
        synced_at: "2026-12-02T00:00:00Z"
      },
      {
        external_id: "mfds-1002",
        source_api: "mfds_cookrcp01",
        name: "숙주나물무침",
        category: "반찬",
        cooking_method: "데치기",
        cook_time_minutes: 10,
        difficulty: "easy",
        servings: 1,
        reason: "설명",
        required_ingredients: [{ name: "숙주", amount: "150g" }],
        optional_ingredients: [],
        equipment: ["냄비"],
        steps: ["1", "2", "3"],
        doneness: "아삭한 상태",
        nutrition: { calories: 78 },
        thumbnail_url: null,
        source_refs: ["mfds-cookrcp01"],
        reviewed_at: "2026-12-02",
        adaptation_note: "1인분 기준",
        synced_at: "2026-12-02T00:00:00Z"
      }
    ]);
  }, async () => {
    const filtered = await db.listPublicRecipes({
      category: "반찬",
      query: "새우젓",
      maxCookTimeMinutes: 15,
      limit: 10
    });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].externalId, "mfds-1001");
    assert.equal(filtered[0].nutrition.calories, 115);
    assert.match(listUrls[0], /category=eq\.%EB%B0%98%EC%B0%AC/);
    assert.match(listUrls[0], /cook_time_minutes=lte\.15/);
    assert.equal(listUrls[0].includes("ilike"), false);
  });

  // 4) 테이블 미생성(404/PGRST205/42P01) 시 fallbackOnMissing=true면 [] 반환, false면 예외 전달
  for (const [status, code] of [[404, "PGRST205"], [404, "42P01"]]) {
    await withMockFetch(
      async () => jsonResponse({ code, message: "missing table" }, status),
      async () => {
        assert.deepEqual(await db.listPublicRecipes(), []);
        await assert.rejects(
          () => db.listPublicRecipes({ fallbackOnMissing: false }),
          (error) => error.upstreamCode === code
        );
      }
    );
  }
});

test("createPublicRecipeStore caches DB reads within TTL, supports invalidate, and falls back when storageDisabled", async () => {
  const seedRecipes = samplePublicRecipes().slice(0, 2);
  let dbReadCount = 0;
  const mockDb = {
    async listPublicRecipes() {
      dbReadCount += 1;
      return [
        { ...samplePublicRecipes()[0], name: "DB우선_애호박새우젓볶음" },
        samplePublicRecipes()[2]
      ];
    }
  };

  const store = createPublicRecipeStore({
    db: mockDb,
    storageDisabled: false,
    seedRecipes,
    ttlMs: 60_000
  });

  // 첫 조회는 DB 호출(cached: false), 두 번째 조회는 캐시 적중(cached: true, DB 재호출 없음)
  const first = await store.search({ limit: 30 });
  assert.equal(dbReadCount, 1);
  assert.equal(first.meta.source, "database");
  assert.equal(first.meta.cached, false);
  assert.equal(first.total, 3);
  assert.equal(first.recipes.find((r) => r.externalId === "mfds-1001").name, "DB우선_애호박새우젓볶음");

  const second = await store.search({ query: "숙주" });
  assert.equal(dbReadCount, 1);
  assert.equal(second.meta.cached, true);
  assert.equal(second.total, 1);

  // invalidate() 호출 후에는 다음 조회에서 DB를 다시 읽는다.
  store.invalidate();
  const third = await store.search({});
  assert.equal(dbReadCount, 2);
  assert.equal(third.meta.cached, false);

  // storageDisabled=true 모드에서는 DB를 전혀 호출하지 않고 시드만 반환한다.
  let disabledDbCalls = 0;
  const disabledStore = createPublicRecipeStore({
    db: {
      async listPublicRecipes() {
        disabledDbCalls += 1;
        return [];
      }
    },
    storageDisabled: true,
    seedRecipes
  });
  const disabledResult = await disabledStore.search({});
  assert.equal(disabledDbCalls, 0);
  assert.equal(disabledResult.meta.source, "seed");
  assert.equal(disabledResult.total, 2);
});

test("recommend engine preserves 48-item catalog for core ingredients and promotes matching public recipes with nutrition", () => {
  const publicRecipes = samplePublicRecipes();
  const catalogNames = new Set(flattenCatalog().flatMap((item) => item.recipes.map((r) => r.name)));

  // 1) 기존 핵심 재료(계란, 김치, 밥)는 기존 48종 카탈로그 레시피가 그대로 선택되어야 한다.
  const classicFallback = createFallbackRecommendation(
    ["계란", "김치", "밥"],
    { maxCookTimeMinutes: 5 },
    { submittedIngredients: ["계란", "김치", "밥"], databaseIngredients: [] },
    { publicRecipes }
  );
  const classicNormalized = normalizeRecommendation(
    classicFallback,
    ["계란", "김치", "밥"],
    { submittedIngredients: ["계란", "김치", "밥"], databaseIngredients: [] },
    { maxCookTimeMinutes: 5 },
    "fallback",
    { publicRecipes }
  );
  assert.equal(classicNormalized.recipes.length, 3);
  for (const recipe of classicNormalized.recipes) {
    assert.equal(catalogNames.has(recipe.name), true, `${recipe.name} must come from the core 48-item catalog`);
  }

  // 2) 확장 재료(애호박, 새우젓, 다진마늘)는 기존 48종 카탈로그보다 더 많이 일치하므로 공공 레시피가 1순위로 추천되고 nutrition이 보존된다.
  const extendedIngredients = ["애호박", "새우젓", "다진마늘"];
  const extendedCheck = { submittedIngredients: extendedIngredients, databaseIngredients: [] };
  const extendedFallback = createFallbackRecommendation(
    extendedIngredients,
    { maxCookTimeMinutes: 20 },
    extendedCheck,
    { publicRecipes }
  );
  const extendedNormalized = normalizeRecommendation(
    extendedFallback,
    extendedIngredients,
    extendedCheck,
    { maxCookTimeMinutes: 20 },
    "fallback",
    { publicRecipes }
  );

  assert.equal(extendedNormalized.recipes[0].name, "애호박새우젓볶음");
  assert.equal(extendedNormalized.recipes[0].externalId, "mfds-1001");
  assert.equal(extendedNormalized.recipes[0].sourceApi, "mfds_cookrcp01");
  assert.equal(extendedNormalized.recipes[0].category, "반찬");
  assert.equal(extendedNormalized.recipes[0].cookingMethod, "볶기");
  assert.deepEqual(extendedNormalized.recipes[0].nutrition, {
    calories: 115,
    carbs: 8,
    protein: 4,
    fat: 7,
    sodium: 420
  });
  assert.deepEqual(extendedNormalized.recipes[0].sourceRefs, ["mfds-cookrcp01"]);
  assert.match(extendedNormalized.recipes[0].adaptationNote, /1인분/);
});
