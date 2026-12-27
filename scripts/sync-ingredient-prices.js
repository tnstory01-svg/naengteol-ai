/**
 * @file sync-ingredient-prices.js
 * @description KAMIS 농수축산물 일일 소매 물가 데이터 동기화 CLI 스크립트
 * 
 * [사용법]
 * - 내장 시드 식재료 시세 적재: node scripts/sync-ingredient-prices.js --seed
 * - 실서버 공공 API 수집 적재 (KAMIS_API_KEY 및 KAMIS_CERT_ID 설정 필요): node scripts/sync-ingredient-prices.js
 * 
 * [덮어쓰기 UPSERT 방식 및 용량 보호 원칙]
 * - 본 시스템은 Supabase 무료 한도(500MB)를 보호하기 위해 날짜별 히스토리를 무한 누적하지 않고,
 *   `ingredientKey`를 기준 고유키(PK)로 삼아 최신 시세 정보로 항상 덮어쓰기(`UPSERT`)합니다.
 * - 이를 통해 테이블 용량을 영구적으로 1MB 미만으로 안전하게 유지합니다.
 * 
 * [주의사항]
 * - `createDatabase({ rootDir })`는 `{ db, databaseMode }` 객체를 반환하므로 반드시 구조 분해 할당해야 합니다.
 */

import { createDatabase } from "../lib/db-factory.js";
import { sanitizeErrorMessage } from "../lib/shared.js";
import { INGREDIENT_PRICES_SEED, KAMIS_PRICE_SOURCE, parseKamisApiPayload, normalizeKamisPriceRow } from "../lib/public-data/ingredient-prices-seed.js";

/**
 * KAMIS 식재료 물가 동기화 핵심 로직 함수
 * @param {Object} options - 옵션 객체
 * @param {Object} options.db - 데이터베이스 인스턴스
 * @param {string} options.databaseMode - 데이터베이스 모드
 * @param {Object} options.env - 환경 변수 객체 (process.env 등)
 * @param {Function} options.fetchImpl - fetch 구현체 (기본 global.fetch)
 * @param {boolean} options.seedOnly - 시드만 적재할지 여부
 * @param {Object} options.logger - 로거 객체 (console 등)
 * @returns {Promise<Object>} 동기화 결과 통계
 */
export async function syncIngredientPrices({
  db,
  databaseMode = "",
  env = process.env,
  fetchImpl = global.fetch,
  seedOnly = false,
  logger = console
} = {}) {
  if (!db) {
    throw new Error("syncIngredientPrices: database instance is required");
  }

  const mode = databaseMode || env.DATABASE_MODE || (env.SUPABASE_URL ? "supabase" : "local");
  if (mode === "none" || db?.provider === "none") {
    logger.info?.("[sync-ingredient-prices] DATABASE_MODE=none 이므로 식재료 물가 동기화를 건너뜁니다.");
    return { synced: 0, mode: "none" };
  }

  // DB 초기화
  if (typeof db.init === "function") {
    await db.init();
  }

  let recordsToUpsert = [];
  const apiKey = env.KAMIS_API_KEY ? env.KAMIS_API_KEY.trim() : "";
  const certId = env.KAMIS_CERT_ID ? env.KAMIS_CERT_ID.trim() : "";
  const forceSeed = seedOnly || !apiKey || !certId;

  if (forceSeed) {
    logger.info?.(`[sync-ingredient-prices] 내장 시드 식재료 시세(${INGREDIENT_PRICES_SEED.length}개)를 적재합니다.`);
    recordsToUpsert = [...INGREDIENT_PRICES_SEED];
  } else {
    logger.info?.("[sync-ingredient-prices] KAMIS 실서버 공공 API에서 소매 물가를 수집합니다...");
    // 부류코드: 100(식량작물), 200(채소류), 300(축산물), 500(수산물), 600(가공식품 등)
    const categoryCodes = ["100", "200", "300", "500", "600"];
    let collected = [];
    const todayStr = new Date().toISOString().split("T")[0];

    for (const catCode of categoryCodes) {
      const url = `https://www.kamis.or.kr/service/price/xml.do?action=dailyPriceByCategoryList&p_product_cls_code=01&p_item_category_code=${catCode}&p_cert_key=${encodeURIComponent(apiKey)}&p_cert_id=${encodeURIComponent(certId)}&p_returntype=json`;
      
      logger.info?.(`[sync-ingredient-prices] 요청 중: 부류코드 ${catCode}`);

      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);

        const res = await fetchImpl(url, { signal: controller.signal });
        clearTimeout(timeoutId);

        if (!res.ok) {
          throw new Error(`HTTP Error: ${res.status} ${res.statusText}`);
        }

        const text = await res.text();
        const rows = parseKamisApiPayload(text);

        for (const row of rows) {
          const normalized = normalizeKamisPriceRow(row, todayStr);
          if (normalized) {
            collected.push(normalized);
          }
        }
      } catch (err) {
        logger.error?.(`[sync-ingredient-prices] 부류코드 ${catCode} 수집 중 오류: ${err.message}`);
      }
    }

    recordsToUpsert = collected.length > 0 ? collected : [...INGREDIENT_PRICES_SEED];
    if (collected.length === 0) {
      logger.warn?.("[sync-ingredient-prices] 실서버 API 수집 결과가 없어 내장 시드 시세로 폴백합니다.");
    }
  }

  // DB에 멱등 UPSERT 수행 (upsertIngredientPrices 메서드 호출)
  if (typeof db.upsertIngredientPrices === "function") {
    await db.upsertIngredientPrices(recordsToUpsert);
    logger.info?.(`[sync-ingredient-prices] 총 ${recordsToUpsert.length}개의 식재료 시세가 성공적으로 덮어쓰기(UPSERT)되었습니다.`);
  } else {
    logger.warn?.("[sync-ingredient-prices] db 인스턴스에 upsertIngredientPrices 메서드가 없습니다. 저장을 건너뜁니다.");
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

      console.log("[sync-ingredient-prices] 식재료 물가 DB 동기화를 시작합니다...");
      const result = await syncIngredientPrices({
        db,
        databaseMode,
        env: process.env,
        seedOnly: seedOnlyArg,
        logger: console
      });
      console.log(`[sync-ingredient-prices] 완료! (총 ${result.synced}건 동기화됨)`);
      process.exit(0);
    } catch (err) {
      console.error(
        "[sync-ingredient-prices] 치명적 오류 발생:",
        sanitizeErrorMessage(err, [process.env.KAMIS_API_KEY, process.env.KAMIS_CERT_ID, process.env.SUPABASE_SERVICE_ROLE_KEY])
      );
      process.exit(1);
    }
  })();
}
