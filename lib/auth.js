// 비밀번호 해싱(scrypt), 세션·CSRF 난수 토큰 발급 및 SHA-256 토큰·IP 해싱 유틸리티
//
// 보안 불변식:
//   - 원문 비밀번호, 원문 세션 토큰, 원문 클라이언트 IP는 DB에 저장하지 않고 해시값만 보관한다.
//   - 비밀번호 검증은 타이밍 공격을 막기 위해 timingSafeEqual 상수 시간 비교를 사용한다.

import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual
} from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
// scrypt 비용 파라미터 및 최대 비밀번호 길이(과도한 입력으로 인한 CPU/메모리 DoS 방지)
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const MAX_PASSWORD_LENGTH = 128;
const MIN_PASSWORD_LENGTH = 10;

export const PRIVACY_POLICY_VERSION = "2026-12-27";

export function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

export function validateEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

export function validatePassword(password) {
  const value = String(password || "");
  const failures = [];

  if (value.length < MIN_PASSWORD_LENGTH) {
    failures.push(`비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.`);
  }

  if (value.length > MAX_PASSWORD_LENGTH) {
    failures.push(`비밀번호는 ${MAX_PASSWORD_LENGTH}자 이하여야 합니다.`);
  }

  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    failures.push("비밀번호에는 영문자와 숫자가 모두 포함되어야 합니다.");
  }

  return failures;
}

export async function hashPassword(password) {
  const value = String(password || "");
  const salt = randomBytes(16);
  const hash = await scrypt(value, salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024
  });

  return [
    "scrypt",
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString("base64url"),
    Buffer.from(hash).toString("base64url")
  ].join("$");
}

// 저장된 scrypt$N$r$p$salt$hash 형식에서 파라미터를 파싱한 뒤 상수 시간 비교(timingSafeEqual)로 검증한다.
export async function verifyPassword(password, storedHash) {
  const parts = String(storedHash || "").split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    return false;
  }

  const [, n, r, p, saltValue, hashValue] = parts;
  const expected = Buffer.from(hashValue, "base64url");
  const actual = await scrypt(String(password || ""), Buffer.from(saltValue, "base64url"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: 64 * 1024 * 1024
  });

  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function createSessionToken() {
  return randomBytes(32).toString("base64url");
}

export function createCsrfToken() {
  return randomBytes(24).toString("base64url");
}

// [주의] DB에는 원문 세션 토큰이 아닌 SHA-256 다이제스트만 저장한다.
export function hashSessionToken(token) {
  return createHash("sha256").update(String(token || ""), "utf8").digest("base64url");
}

// [주의] 원문 클라이언트 IP 대신 SHA-256 해시만 저장해 개인정보 노출을 방지한다.
export function hashClientAddress(value) {
  return createHash("sha256").update(String(value || "unknown"), "utf8").digest("base64url");
}
