/**
 * @file sync-public-recipes.js
 * @description 식약처 조리식품 레시피 데이터 동기화 CLI 스크립트
 * 
 * [사용법]
 * - 내장 시드 레시피 적재: node scripts/sync-public-recipes.js --seed
 * - 실서버 공공 API 수집 적재 (MFDS_API_KEY 설정 필요): node scripts/sync-public-recipes.js
 * 
 * [식약처 API 특징 및 보안/용량 보호 원칙]
 * 1. 디코딩(Decoding) 인증키 권장: 공공데이터포털에서 발급받은 Decoding 인증키를 사용해야 특수문자 인코딩 오류를 방지할 수 있습니다.
 * 2. XML 에러 응답 방어: 인증 오류어나 트래픽 초과 시 API가 반환하는 XML 응답을 파싱 단계에서 조기에 감지하여 명확한 에러를 발생시킵니다.
 * 3. 배치 UPSERT: Supabase 무료 한도(500MB DB / 5GB 전송량)를 보호하기 위해 페이지 단위 배치 UPSERT를 수행하며 과도한 요청을 방지합니다.
 * 4. DATABASE_MODE=none 대응: 스테이트리스 모드인 경우 안내 메시지를 출력하고 안전하게 종료합니다.
 */

import { createDatabase } from "../lib/db-factory.js";
import { sanitizeErrorMessage } from "../lib/shared.js";
import { MFDS_RECIPES_SEED, parseMfdsApiPayload, normalizeMfdsRecipeRow } from "../lib/public-data/mfds-recipes-seed.js";

/**
 * 공공 레시피 동기화 핵심 로직 함수
 * @param {Object} options - 옵션 객체
 * @param {Object} options.db - 데이터베이스 인스턴스
 * @param {Object} options.env - 환경 변수 객체 (process.env 등)
 * @param {Function} options.fetchImpl - fetch 구현체 (기본 global.fetch)
 * @param {boolean} options.seedOnly - 시드만 적재할지 여부
 * @param {Object} options.logger - 로거 객체 (console 등)
 * @returns {Promise<Object>} 동기화 결과 통계
 */
export async function syncPublicRecipes({
  db,
  databaseMode = "",
  env = process.env,
  fetchImpl = global.fetch,
  seedOnly = false,
  logger = console
} = {}) {
  if (!db) {
    throw new Error("syncPublicRecipes: database instance is required");
  }

  const mode = databaseMode || env.DATABASE_MODE || (env.SUPABASE_URL ? "supabase" : "local");
  if (mode === "none" || db?.provider === "none") {
    logger.info?.("[sync-public-recipes] DATABASE_MODE=none 이므로 데이터 동기화를 건너뜁니다.");
    return { synced: 0, mode: "none" };
  }

  // DB 초기화
  if (typeof db.init === "function") {
    await db.init();
  }

  let recordsToUpsert = [];
  const apiKey = env.MFDS_API_KEY ? env.MFDS_API_KEY.trim() : "";
  const forceSeed = seedOnly || !apiKey;

  if (forceSeed) {
    logger.info?.(`[sync-public-recipes] 내장 시드 레시피(${MFDS_RECIPES_SEED.length}개)를 적재합니다.`);
    recordsToUpsert = [...MFDS_RECIPES_SEED];
  } else {
    logger.info?.("[sync-public-recipes] 식약처 실서버 공공 API에서 레시피를 수집합니다...");
    const maxItems = parseInt(env.MFDS_RECIPE_MAX_ITEMS || "500", 10);
    const pageSize = 100;
    let collected = [];

    for (let start = 1; start <= maxItems; start += pageSize) {
      const end = Math.min(start + pageSize - 1, maxItems);
      // 식약처 API URL 구조: /api/{KEY}/COOKRCP01/json/{start}/{end}
      const url = `https://openapi.foodsafetykorea.go.kr/api/${encodeURIComponent(apiKey)}/COOKRCP01/json/${start}/${end}`;
      
      logger.info?.(`[sync-public-recipes] 요청 중: index ${start} ~ ${end}`);

      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);

        const res = await fetchImpl(url, { signal: controller.signal });
        clearTimeout(timeoutId);

        if (!res.ok) {
          throw new Error(`HTTP Error: ${res.status} ${res.statusText}`);
        }

        const text = await res.text();
        const rows = parseMfdsApiPayload(text);

        if (rows.length === 0) {
          logger.info?.("[sync-public-recipes] 더 이상 수집할 데이터가 없습니다.");
          break;
        }

        for (const row of rows) {
          const normalized = normalizeMfdsRecipeRow(row);
          if (normalized) {
            collected.push(normalized);
          }
        }

        if (rows.length < pageSize) {
          break;
        }
      } catch (err) {
        logger.error?.(`[sync-public-recipes] API 수집 중 오류 발생 (start=${start}): ${err.message}`);
        logger.warn?.("[sync-public-recipes] API 수집 실패로 인해 내장 시드 레시피로 폴백합니다.");
        collected = [...MFDS_RECIPES_SEED];
        break;
      }
    }

    recordsToUpsert = collected.length > 0 ? collected : [...MFDS_RECIPES_SEED];
  }

  // Supabase 또는 Local DB에 멱등 적재 (upsertPublicRecipes 메서드 호출)
  if (typeof db.upsertPublicRecipes === "function") {
    await db.upsertPublicRecipes(recordsToUpsert);
    logger.info?.(`[sync-public-recipes] 총 ${recordsToUpsert.length}개의 공공 레시피가 성공적으로 적재(UPSERT)되었습니다.`);
  } else {
    logger.warn?.("[sync-public-recipes] db 인스턴스에 upsertPublicRecipes 메서드가 없습니다. 저장을 건너뜁니다.");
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

      console.log("[sync-public-recipes] 데이터베이스 동기화를 시작합니다...");
      const result = await syncPublicRecipes({
        db,
        databaseMode,
        env: process.env,
        seedOnly: seedOnlyArg,
        logger: console
      });
      console.log(`[sync-public-recipes] 완료! (총 ${result.synced}건 동기화됨)`);
      process.exit(0);
    } catch (err) {
      console.error(
        "[sync-public-recipes] 치명적 오류 발생:",
        sanitizeErrorMessage(err, [process.env.MFDS_API_KEY, process.env.SUPABASE_SERVICE_ROLE_KEY])
      );
      process.exit(1);
    }
  })();
}
