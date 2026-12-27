/**
 * @file sync-ingredient-nutrition.js
 * @description 식품의약품안전처 식품영양성분 DB(FoodNtrCpntDbInfo02) 동기화 CLI 스크립트
 * 
 * [사용법]
 * - 내장 시드 영양성분·소비기한 적재: node scripts/sync-ingredient-nutrition.js --seed
 * - 실서버 공공 API 수집 적재 (DATA_GO_KR_API_KEY 설정 필요): node scripts/sync-ingredient-nutrition.js
 * 
 * [핵심 원칙 및 주의사항]
 * 1. 디코딩(Decoding) 인증키 사용: 공공데이터포털에서 발급받은 Decoding 인증키를 `URLSearchParams`에 전달하여 특수문자 인코딩 오류를 방지합니다.
 * 2. 화이트리스트 선별 적재 (Supabase 무료 한도 500MB 보호): 20만 건에 달하는 과자·음료 전수 덤프를 원천 차단하고, 자취생 필수 식재료 50여 개만 필터링하여 DB 용량을 3~5MB 이내로 유지합니다.
 * 3. 덮어쓰기(UPSERT) 및 폴백: API 요청 실패 또는 데이터가 없는 경우 내장된 `INGREDIENT_NUTRITION_SEED`로 자동 폴백합니다.
 */

import { createDatabase } from "../lib/db-factory.js";
import { sanitizeErrorMessage } from "../lib/shared.js";
import { INGREDIENT_NUTRITION_SEED, MFDS_NUTRITION_SOURCE, parseMfdsNutritionPayload, normalizeMfdsNutritionRow } from "../lib/public-data/ingredient-nutrition-seed.js";

/**
 * 식약처 영양성분 및 소비기한 데이터 동기화 핵심 로직 함수
 * @param {Object} options - 옵션 객체
 * @param {Object} options.db - 데이터베이스 인스턴스
 * @param {string} options.databaseMode - 데이터베이스 모드
 * @param {Object} options.env - 환경 변수 객체 (process.env 등)
 * @param {Function} options.fetchImpl - fetch 구현체 (기본 global.fetch)
 * @param {boolean} options.seedOnly - 시드만 적재할지 여부
 * @param {Object} options.logger - 로거 객체 (console 등)
 * @returns {Promise<Object>} 동기화 결과 통계
 */
export async function syncIngredientNutrition({
  db,
  databaseMode = "",
  env = process.env,
  fetchImpl = global.fetch,
  seedOnly = false,
  logger = console
} = {}) {
  if (!db) {
    throw new Error("syncIngredientNutrition: database instance is required");
  }

  const mode = databaseMode || env.DATABASE_MODE || (env.SUPABASE_URL ? "supabase" : "local");
  if (mode === "none" || db?.provider === "none") {
    logger.info?.("[sync-ingredient-nutrition] DATABASE_MODE=none 이므로 영양성분 데이터 동기화를 건너뜁니다.");
    return { synced: 0, mode: "none" };
  }

  // DB 초기화
  if (typeof db.init === "function") {
    await db.init();
  }

  let recordsToUpsert = [];
  const apiKey = env.DATA_GO_KR_API_KEY ? env.DATA_GO_KR_API_KEY.trim() : "";
  const forceSeed = seedOnly || !apiKey;

  if (forceSeed) {
    logger.info?.(`[sync-ingredient-nutrition] 내장 시드 식재료 영양성분·소비기한(${INGREDIENT_NUTRITION_SEED.length}개)을 적재합니다.`);
    recordsToUpsert = [...INGREDIENT_NUTRITION_SEED];
  } else {
    logger.info?.("[sync-ingredient-nutrition] 공공데이터포털 식약처 영양성분 API에서 데이터를 수집합니다...");
    const maxItems = parseInt(env.NUTRITION_MAX_ITEMS || "500", 10);
    const pageSize = 100;
    let collected = [];

    for (let page = 1; (page - 1) * pageSize < maxItems; page++) {
      const url = `https://apis.data.go.kr/1471000/FoodNtrCpntDbInfo02/getFoodNtrCpntDbInq02?${new URLSearchParams({
        serviceKey: apiKey,
        type: "json",
        pageNo: String(page),
        numOfRows: String(Math.min(pageSize, maxItems - (page - 1) * pageSize))
      }).toString()}`;

      logger.info?.(`[sync-ingredient-nutrition] 요청 중: 페이지 ${page} (numOfRows=${pageSize})`);

      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);

        const res = await fetchImpl(url, { signal: controller.signal });
        clearTimeout(timeoutId);

        if (!res.ok) {
          throw new Error(`HTTP Error: ${res.status} ${res.statusText}`);
        }

        const text = await res.text();
        const rows = parseMfdsNutritionPayload(text);

        if (rows.length === 0) {
          logger.info?.("[sync-ingredient-nutrition] 더 이상 수집할 데이터가 없습니다.");
          break;
        }

        let filteredCount = 0;
        for (const row of rows) {
          const normalized = normalizeMfdsNutritionRow(row);
          if (normalized) {
            collected.push(normalized);
            filteredCount++;
          }
        }
        logger.info?.(`[sync-ingredient-nutrition] 페이지 ${page} 수집 완료: 원본 ${rows.length}건 중 화이트리스트 선별 ${filteredCount}건`);

        if (rows.length < pageSize || collected.length >= maxItems) {
          break;
        }
      } catch (err) {
        logger.error?.(`[sync-ingredient-nutrition] API 수집 중 오류 발생 (page=${page}): ${err.message}`);
        logger.warn?.("[sync-ingredient-nutrition] API 수집 실패 또는 제한으로 인해 내장 시드 영양성분 데이터로 폴백합니다.");
        collected = [...INGREDIENT_NUTRITION_SEED];
        break;
      }
    }

    recordsToUpsert = collected.length > 0 ? collected : [...INGREDIENT_NUTRITION_SEED];
  }

  // DB에 upsert 실행 (upsertIngredientNutrition 메서드가 있으면 호출, 없으면 upsertIngredientPrices 또는 대안 메서드 호출)
  if (typeof db.upsertIngredientNutrition === "function") {
    await db.upsertIngredientNutrition(recordsToUpsert);
    logger.info?.(`[sync-ingredient-nutrition] 총 ${recordsToUpsert.length}개의 영양성분·소비기한 데이터가 성공적으로 적재(UPSERT)되었습니다.`);
  } else if (typeof db.upsertIngredientPrices === "function") {
    // 호환성을 위한 대체 호출
    await db.upsertIngredientPrices(recordsToUpsert);
    logger.info?.(`[sync-ingredient-nutrition] 총 ${recordsToUpsert.length}개의 영양성분·소비기한 데이터가 가격 카탈로그 저장소를 통해 적재되었습니다.`);
  } else {
    logger.warn?.("[sync-ingredient-nutrition] db 인스턴스에 영양성분 저장 메서드가 없어 저장을 건너뜁니다.");
  }

  return {
    synced: recordsToUpsert.length,
    mode
  };
}

/**
 * 직접 실행(CLI) 여부 판별 및 실행
 */
const isMainModule = (() => {
  if (typeof process === "undefined" || !process.argv || process.argv.length < 2) {
    return false;
  }
  const currentScriptPath = import.meta.url ? new URL(import.meta.url).pathname : "";
  const argv1 = process.argv[1].replace(/\\/g, "/");
  return currentScriptPath.endsWith(argv1.split("/").pop());
})();

if (isMainModule) {
  (async () => {
    try {
      const seedOnlyArg = process.argv.includes("--seed");
      const rootDir = process.cwd();
      const { db, databaseMode } = createDatabase({ rootDir });

      console.log("[sync-ingredient-nutrition] 식약처 영양성분 및 소비기한 DB 동기화를 시작합니다...");
      const result = await syncIngredientNutrition({
        db,
        databaseMode,
        env: process.env,
        seedOnly: seedOnlyArg,
        logger: console
      });
      console.log(`[sync-ingredient-nutrition] 완료! (총 ${result.synced}건 동기화됨)`);
      process.exit(0);
    } catch (err) {
      console.error(
        "[sync-ingredient-nutrition] 치명적 오류 발생:",
        sanitizeErrorMessage(err, [process.env.DATA_GO_KR_API_KEY, process.env.SUPABASE_SERVICE_ROLE_KEY])
      );
      process.exit(1);
    }
  })();
}
