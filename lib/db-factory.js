// 데이터베이스 선택 팩토리 및 .env 로더
//
// DATABASE_MODE 동작:
//   none     : DB를 쓰지 않는다. 추천·챗봇·정적 화면만 동작하고 로그인·저장 API는 503(DATABASE_DISABLED).
//   supabase : Supabase를 쓴다(SUPABASE_URL·SUPABASE_SERVICE_ROLE_KEY 필요).
//   local    : ./data/app.db.json(로컬 개발·테스트 전용, 배포에서는 503 DATABASE_CONFIGURATION_REQUIRED로 거부).
//
// 기본값:
//   배포(NODE_ENV=production 또는 VERCEL=1)는 none으로 fail-safe 동작해 예전 환경변수가 남아 있어도 연결을 시도하지 않는다.
//   로컬은 SUPABASE_DB_ENABLED 및 자격 증명이 있으면 supabase, 없으면 local을 사용한다.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { LocalDatabase } from "./local-db.js";
import { SupabaseDatabase } from "./supabase-db.js";
import { clampInt, parseBooleanFlag, trimTrailingSlash } from "./shared.js";

export function loadEnv(envPath, targetEnv = process.env) {
  if (!envPath || !existsSync(envPath)) {
    return;
  }

  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim().replace(/^["']|["']$/g, "");
    if (key && targetEnv[key] === undefined) {
      targetEnv[key] = value;
    }
  }
}

export function resolveDatabaseMode({
  env = process.env,
  isDeployed = env.NODE_ENV === "production" || env.VERCEL === "1",
  supabaseUrl = trimTrailingSlash(env.SUPABASE_URL || ""),
  supabaseServiceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || "",
  supabaseDbEnabled
} = {}) {
  const requested = String(env.DATABASE_MODE || "").trim().toLowerCase();
  if (["none", "local", "supabase"].includes(requested)) {
    return requested;
  }
  if (isDeployed) {
    return "none";
  }
  const hasSupabaseCredentials = Boolean(supabaseUrl && supabaseServiceRoleKey);
  const enabled = supabaseDbEnabled ?? parseBooleanFlag(env.SUPABASE_DB_ENABLED, hasSupabaseCredentials);
  return enabled && hasSupabaseCredentials ? "supabase" : "local";
}

// DB를 쓰지 않는 모드의 자리표시 객체. 어떤 DB 메서드를 불러도 DATABASE_DISABLED 오류를 던져서
// 실수로 DB가 필요한 코드가 실행돼도 조용히 잘못 동작하지 않고 503으로 끝나게 한다.
export function createDisabledDatabase() {
  return new Proxy(
    { provider: "none" },
    {
      get(target, property) {
        if (property in target) {
          return target[property];
        }
        // await db 같은 코드가 Promise로 오해하지 않게 then은 undefined로 둔다.
        if (property === "then") {
          return undefined;
        }
        return async () => {
          const error = new Error("Database is disabled in this deployment.");
          error.code = "DATABASE_DISABLED";
          throw error;
        };
      }
    }
  );
}

// rootDir 기준으로 .env와 기본 로컬 DB 경로(data/app.db.json)를 해석해 어댑터를 생성한다.
export function createDatabase({ rootDir, env = process.env, loadDotEnv = true } = {}) {
  if (loadDotEnv && rootDir) {
    loadEnv(path.join(rootDir, ".env"), env);
  }

  const isDeployed = env.NODE_ENV === "production" || env.VERCEL === "1";
  const baseDir = rootDir || process.cwd();
  const localDbPath = env.LOCAL_DB_PATH || path.join(baseDir, "data", "app.db.json");
  const supabaseUrl = trimTrailingSlash(env.SUPABASE_URL || "");
  const supabaseServiceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || "";
  const supabaseSchema = env.SUPABASE_SCHEMA || "public";
  const hasSupabaseCredentials = Boolean(supabaseUrl && supabaseServiceRoleKey);
  const supabaseDbEnabled = parseBooleanFlag(env.SUPABASE_DB_ENABLED, hasSupabaseCredentials);
  const databaseMode = resolveDatabaseMode({
    env,
    isDeployed,
    supabaseUrl,
    supabaseServiceRoleKey,
    supabaseDbEnabled
  });
  const storageDisabled = databaseMode === "none";
  const legacyFlagIgnored = Boolean(
    isDeployed && !String(env.DATABASE_MODE || "").trim() && env.SUPABASE_DB_ENABLED === "true"
  );

  // 배포 환경에서 DATABASE_MODE=local 또는 미설정 supabase가 들어오면 LocalDatabase를 반환한 뒤
  // 초기화 시점(initializeApp)에서 503 DATABASE_CONFIGURATION_REQUIRED로 fail-closed 차단한다.
  const db = databaseMode === "supabase" && hasSupabaseCredentials
    ? new SupabaseDatabase({
        url: supabaseUrl,
        serviceRoleKey: supabaseServiceRoleKey,
        schema: supabaseSchema,
        maxRows: clampInt(env.SUPABASE_MAX_ROWS, 100, 50_000, 5000)
      })
    : databaseMode === "none"
      ? createDisabledDatabase()
      : new LocalDatabase(localDbPath);

  return {
    db,
    databaseMode,
    storageDisabled,
    isDeployed,
    supabaseConfigured: hasSupabaseCredentials,
    legacyFlagIgnored
  };
}
