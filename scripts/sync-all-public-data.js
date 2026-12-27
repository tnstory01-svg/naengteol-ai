/**
 * @file sync-all-public-data.js
 * @description 통합 공공 데이터 및 운영 관리 배치 동기화 스크립트
 * 
 * [통합 동기화 및 유지보수 작업 목록]
 * 1. 식약처 조리식품 레시피 동기화 (`syncPublicRecipes`)
 * 2. KAMIS 농수축산물 소매 물가 동기화 (`syncIngredientPrices`)
 * 3. 식약처 식품영양성분 및 보관·소비기한 동기화 (`syncIngredientNutrition`)
 * 4. 만료된 사용자/게스트 세션 정리 (`cleanupExpiredSessions`)
 * 5. 30일 경과 미선택 추천 로그 및 잔여 익스포저 정리 (`cleanupOldUnselectedExposures` 또는 관련 정리 함수)
 * 
 * [Supabase 무료 플랜 7일 미사용 일시중지(Inactivity Pause) 방지 효과]
 * - Supabase 무료 요금제 프로젝트는 7일 동안 데이터베이스 활동(읽기/쓰기/쿼리)이 전혀 없으면 자동으로 일시중지(Pause)됩니다.
 * - 본 통합 동기화 스크립트를 GitHub Actions 등을 통해 주 2회 이상 주기적으로 실행하면, 
 *   정기적인 DB 쓰기/조회 활동이 발생하므로 무료 플랜 일시중지를 완벽하게 예방할 수 있습니다.
 * 
 * [사용법]
 * - node scripts/sync-all-public-data.js [--seed]
 */

import { createDatabase } from "../lib/db-factory.js";
import { sanitizeErrorMessage } from "../lib/shared.js";
import { syncPublicRecipes } from "./sync-public-recipes.js";
import { syncIngredientPrices } from "./sync-ingredient-prices.js";
import { syncIngredientNutrition } from "./sync-ingredient-nutrition.js";

/**
 * 모든 공공 데이터 동기화 및 유지보수 정리를 한 번에 수행하는 통합 함수
 * @param {Object} options - 옵션 객체
 * @param {Object} options.db - 데이터베이스 인스턴스
 * @param {string} options.databaseMode - 데이터베이스 모드
 * @param {Object} options.env - 환경 변수 객체 (process.env 등)
 * @param {boolean} options.seedOnly - 시드만 적재할지 여부
 * @param {Object} options.logger - 로거 객체 (console 등)
 * @returns {Promise<Object>} 전체 동기화 및 정리 결과 통계
 */
export async function syncAllPublicData({
  db,
  databaseMode = "",
  env = process.env,
  seedOnly = false,
  logger = console
} = {}) {
  if (!db) {
    throw new Error("syncAllPublicData: database instance is required");
  }

  const mode = databaseMode || env.DATABASE_MODE || (env.SUPABASE_URL ? "supabase" : "local");
  if (mode === "none" || db?.provider === "none") {
    logger.info?.("[sync-all-public-data] DATABASE_MODE=none 이므로 동기화 및 유지보수 작업을 건너뜁니다.");
    return { success: true, mode: "none", syncedRecipes: 0, syncedPrices: 0, syncedNutrition: 0 };
  }

  // DB 초기화
  if (typeof db.init === "function") {
    await db.init();
  }

  logger.info?.("==================================================");
  logger.info?.("[sync-all-public-data] 3단계 통합 공공 데이터 동기화 및 유지보수 시작");
  logger.info?.(`실행 모드: ${mode} (시드 전용: ${seedOnly})`);
  logger.info?.("==================================================");

  let syncedRecipes = 0;
  let syncedPrices = 0;
  let syncedNutrition = 0;
  let cleanedSessions = 0;
  let cleanedExposures = 0;

  const secretValues = [
    env.MFDS_API_KEY,
    env.KAMIS_API_KEY,
    env.KAMIS_CERT_ID,
    env.DATA_GO_KR_API_KEY,
    env.SUPABASE_SERVICE_ROLE_KEY
  ];

  // 1. 식약처 조리식품 레시피 동기화
  try {
    logger.info?.("\n[1/5] 식약처 조리식품 레시피 동기화 중...");
    const recipeResult = await syncPublicRecipes({ db, databaseMode: mode, env, seedOnly, logger });
    syncedRecipes = recipeResult?.synced || 0;
    logger.info?.(`[1/5] 레시피 동기화 완료: ${syncedRecipes}건`);
  } catch (err) {
    logger.error?.(`[1/5] 레시피 동기화 실패: ${sanitizeErrorMessage(err, secretValues)}`);
  }

  // 2. KAMIS 농수축산물 소매 물가 동기화
  try {
    logger.info?.("\n[2/5] KAMIS 농수축산물 소매 물가 동기화 중...");
    const priceResult = await syncIngredientPrices({ db, databaseMode: mode, env, seedOnly, logger });
    syncedPrices = priceResult?.synced || 0;
    logger.info?.(`[2/5] 물가 동기화 완료: ${syncedPrices}건`);
  } catch (err) {
    logger.error?.(`[2/5] 물가 동기화 실패: ${sanitizeErrorMessage(err, secretValues)}`);
  }

  // 3. 식약처 영양성분 및 소비기한 동기화
  try {
    logger.info?.("\n[3/5] 식약처 식품영양성분 및 보관·소비기한 동기화 중...");
    const nutritionResult = await syncIngredientNutrition({ db, databaseMode: mode, env, seedOnly, logger });
    syncedNutrition = nutritionResult?.synced || 0;
    logger.info?.(`[3/5] 영양성분 동기화 완료: ${syncedNutrition}건`);
  } catch (err) {
    logger.error?.(`[3/5] 영양성분 동기화 실패: ${sanitizeErrorMessage(err, secretValues)}`);
  }

  // 4. 만료된 세션 정리 (cleanupExpiredSessions)
  try {
    logger.info?.("\n[4/5] 만료된 사용자 및 게스트 세션 정리 중...");
    if (typeof db.cleanupExpiredSessions === "function") {
      const cleanResult = await db.cleanupExpiredSessions();
      cleanedSessions = typeof cleanResult === "number" ? cleanResult : (cleanResult?.deletedCount || 0);
      logger.info?.(`[4/5] 만료 세션 정리 완료: ${cleanedSessions}건 삭제됨`);
    } else {
      logger.info?.("[4/5] db 인스턴스에 cleanupExpiredSessions 메서드가 없습니다.");
    }
  } catch (err) {
    logger.error?.(`[4/5] 만료 세션 정리 실패: ${sanitizeErrorMessage(err, secretValues)}`);
  }

  // 5. 30일 경과 미선택 추천 로그 및 익스포저 정리
  try {
    logger.info?.("\n[5/5] 장기 미선택 추천 로그 및 익스포저 정리 중...");
    if (typeof db.cleanupOldUnselectedExposures === "function") {
      const retentionDays = parseInt(env.EXPOSURE_RETENTION_DAYS || "30", 10);
      const expResult = await db.cleanupOldUnselectedExposures(retentionDays);
      cleanedExposures = typeof expResult === "number" ? expResult : (expResult?.deletedCount || 0);
      logger.info?.(`[5/5] 미선택 추천 로그 정리 완료: ${cleanedExposures}건 정리됨`);
    } else {
      logger.info?.("[5/5] db 인스턴스에 cleanupOldUnselectedExposures 메서드가 없어 기본 세션 유지보수로 대체합니다.");
      if (typeof db.cleanupExpiredGuestSessions === "function") {
        await db.cleanupExpiredGuestSessions();
      }
    }
  } catch (err) {
    logger.error?.(`[5/5] 미선택 추천 로그 정리 실패: ${sanitizeErrorMessage(err, secretValues)}`);
  }

  logger.info?.("\n==================================================");
  logger.info?.("[sync-all-public-data] 모든 동기화 및 유지보수 작업이 완료되었습니다.");
  logger.info?.(`통계 - 레시피: ${syncedRecipes}, 물가: ${syncedPrices}, 영양성분: ${syncedNutrition}, 세션정리: ${cleanedSessions}`);
  logger.info?.("==================================================");

  return {
    success: true,
    mode,
    syncedRecipes,
    syncedPrices,
    syncedNutrition,
    cleanedSessions,
    cleanedExposures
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

      const result = await syncAllPublicData({
        db,
        databaseMode,
        env: process.env,
        seedOnly: seedOnlyArg,
        logger: console
      });
      console.log("[sync-all-public-data] 실행 성공:", JSON.stringify(result, null, 2));
      process.exit(0);
    } catch (err) {
      console.error(
        "[sync-all-public-data] 치명적 오류 발생:",
        sanitizeErrorMessage(err, [
          process.env.MFDS_API_KEY,
          process.env.KAMIS_API_KEY,
          process.env.KAMIS_CERT_ID,
          process.env.DATA_GO_KR_API_KEY,
          process.env.SUPABASE_SERVICE_ROLE_KEY
        ])
      );
      process.exit(1);
    }
  })();
}
