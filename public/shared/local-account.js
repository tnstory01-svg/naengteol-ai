/**
 * 브라우저 로컬 전용 계정·재료·선택 기록 저장소.
 * 서버 DB가 연결되지 않은 환경(DATABASE_MODE=none 또는 일시적 연결 불가)에서도
 * 로그인·회원가입 화면과 재료/기록 관리가 이 브라우저 안에서 동작하도록 지원한다.
 *
 * 보안·동작 원칙:
 * - 비밀번호는 원문으로 저장하지 않고 랜덤 솔트와 함께 PBKDF2-SHA256(또는 SHA-256) 해시로 보관한다.
 * - 이메일·비밀번호 규칙은 서버(lib/auth.js)와 동일하게 맞춘다(10~128자, 영문·숫자 포함).
 * - 이 데이터는 현재 브라우저(localStorage)에만 저장되며 다른 기기나 서버와 동기화되지 않는다.
 */

import { freshKey, normalizeText, readLocalJson, readSessionJson, writeLocalJson, writeSessionJson } from "./ui-utils.js";

export const LOCAL_AUTH_KEYS = Object.freeze({
  users: "naengteol:local-auth:users",
  session: "naengteol:local-auth:session",
  pantryPrefix: "naengteol:local-auth:pantry:",
  historyPrefix: "naengteol:local-auth:history:"
});

const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 128;
const PBKDF2_ITERATIONS = 100_000;
export const LOCAL_PRIVACY_POLICY_VERSION = "2026-12-27";

function createLocalError(status, message, details = undefined) {
  const error = new Error(message);
  error.status = status;
  if (details) {
    error.details = details;
  }
  return error;
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function validateEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

function validatePassword(password) {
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

function normalizeDisplayName(value, email) {
  const fallback = email.includes("@") ? email.split("@")[0] : "사용자";
  return normalizeText(value, 80) || fallback;
}

function normalizeDate(value) {
  const text = String(value || "").trim();
  if (!text) {
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw createLocalError(400, "날짜는 YYYY-MM-DD 형식이어야 합니다.");
  }
  const date = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw createLocalError(400, "올바른 날짜를 입력해 주세요.");
  }
  return text;
}

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex) {
  const clean = String(hex || "");
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16);
  }
  return out;
}

function createRandomSaltHex(byteLength = 16) {
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  return toHex(bytes);
}

// crypto.subtle이 없는 비보안(HTTP LAN 등) 환경용 순수 JS SHA-256 폴백.
function sha256FallbackHex(input) {
  const utf8 = new TextEncoder().encode(String(input));
  const bitLen = utf8.length * 8;
  const paddedLen = Math.ceil((utf8.length + 9) / 64) * 64;
  const data = new Uint8Array(paddedLen);
  data.set(utf8);
  data[utf8.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const k = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + k[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

async function hashLocalPassword(password, saltHex = createRandomSaltHex()) {
  const subtle = globalThis.crypto?.subtle;
  const encoder = new TextEncoder();
  if (subtle && typeof subtle.importKey === "function" && typeof subtle.deriveBits === "function") {
    const key = await subtle.importKey("raw", encoder.encode(String(password)), "PBKDF2", false, ["deriveBits"]);
    const derived = await subtle.deriveBits(
      { name: "PBKDF2", salt: fromHex(saltHex), iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
      key,
      256
    );
    return `pbkdf2$${PBKDF2_ITERATIONS}$${saltHex}$${toHex(new Uint8Array(derived))}`;
  }
  const digest = sha256FallbackHex(`${saltHex}:${String(password)}`);
  return `sha256$${saltHex}$${digest}`;
}

function equalHex(left, right) {
  const a = String(left || "");
  const b = String(right || "");
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}

async function verifyLocalPassword(password, storedHash) {
  const parts = String(storedHash || "").split("$");
  if (parts[0] === "pbkdf2" && parts.length === 4) {
    const [, iterationsRaw, saltHex, expectedHex] = parts;
    const iterations = Number(iterationsRaw) || PBKDF2_ITERATIONS;
    const subtle = globalThis.crypto?.subtle;
    if (!subtle || typeof subtle.importKey !== "function" || typeof subtle.deriveBits !== "function") {
      return false;
    }
    const key = await subtle.importKey("raw", new TextEncoder().encode(String(password)), "PBKDF2", false, ["deriveBits"]);
    const derived = await subtle.deriveBits(
      { name: "PBKDF2", salt: fromHex(saltHex), iterations, hash: "SHA-256" },
      key,
      256
    );
    return equalHex(toHex(new Uint8Array(derived)), expectedHex);
  }
  if (parts[0] === "sha256" && parts.length === 3) {
    const [, saltHex, expectedHex] = parts;
    return equalHex(sha256FallbackHex(`${saltHex}:${String(password)}`), expectedHex);
  }
  return false;
}

function readUsers() {
  const users = readLocalJson(LOCAL_AUTH_KEYS.users, []);
  return Array.isArray(users) ? users : [];
}

function writeUsers(users) {
  writeLocalJson(LOCAL_AUTH_KEYS.users, users);
}

function publicLocalUser(user) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role || "user",
    status: user.status || "active",
    hasPassword: Boolean(user.passwordHash),
    linkedProviders: [],
    consent: {
      version: user.privacyConsentVersion || LOCAL_PRIVACY_POLICY_VERSION,
      privacyConsentAt: user.privacyConsentAt || user.createdAt || null,
      ageConfirmedAt: user.ageConfirmedAt || user.privacyConsentAt || user.createdAt || null,
      signupProvider: user.signupProvider || "local-email"
    },
    createdAt: user.createdAt
  };
}

function ownerKey(userId) {
  return userId ? `user:${userId}` : "guest";
}

function pantryStorageKey(userId) {
  return `${LOCAL_AUTH_KEYS.pantryPrefix}${ownerKey(userId)}`;
}

function historyStorageKey(userId) {
  return `${LOCAL_AUTH_KEYS.historyPrefix}${ownerKey(userId)}`;
}

function readPantryList(userId) {
  const items = readLocalJson(pantryStorageKey(userId), []);
  return Array.isArray(items) ? items : [];
}

function writePantryList(userId, items) {
  writeLocalJson(pantryStorageKey(userId), items);
}

function readHistoryList(userId) {
  const entries = readLocalJson(historyStorageKey(userId), []);
  return Array.isArray(entries) ? entries : [];
}

function writeHistoryList(userId, entries) {
  writeLocalJson(historyStorageKey(userId), entries);
}

function removeLocalKey(key) {
  try {
    globalThis.localStorage?.removeItem?.(key);
  } catch {
    writeLocalJson(key, null);
  }
}

function removeSessionKey(key) {
  try {
    globalThis.sessionStorage?.removeItem?.(key);
  } catch {
    writeSessionJson(key, null);
  }
}

function writeLocalSession(sessionData, keepLoggedIn = true) {
  const persistent = keepLoggedIn !== false;
  removeLocalKey(LOCAL_AUTH_KEYS.session);
  removeSessionKey(LOCAL_AUTH_KEYS.session);
  const payload = { ...sessionData, persistent };
  if (persistent) {
    writeLocalJson(LOCAL_AUTH_KEYS.session, payload);
  } else {
    writeSessionJson(LOCAL_AUTH_KEYS.session, payload);
  }
}

function performGuestMerge(userId) {
  const guestPantry = readPantryList(null);
  const guestHistory = readHistoryList(null);
  if (!guestPantry.length && !guestHistory.length) {
    return null;
  }

  const userPantry = readPantryList(userId);
  const existingNames = new Set(userPantry.map((item) => String(item.name || "").trim().toLowerCase()));
  for (const item of guestPantry) {
    const key = String(item.name || "").trim().toLowerCase();
    if (key && !existingNames.has(key)) {
      userPantry.push({ ...item, userId });
      existingNames.add(key);
    }
  }
  writePantryList(userId, userPantry);

  const userHistory = readHistoryList(userId);
  const existingKeys = new Set(
    userHistory.map((entry) => `${entry.recommendationId || ""}:${entry.recipeId || ""}:${entry.id || ""}`)
  );
  const mergedHistory = [...userHistory];
  for (const entry of guestHistory) {
    const key = `${entry.recommendationId || ""}:${entry.recipeId || ""}:${entry.id || ""}`;
    if (!existingKeys.has(key)) {
      mergedHistory.push({ ...entry, userId });
      existingKeys.add(key);
    }
  }
  mergedHistory.sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")));
  writeHistoryList(userId, mergedHistory);

  removeLocalKey(pantryStorageKey(null));
  removeLocalKey(historyStorageKey(null));

  return {
    status: "completed",
    steps: [
      { name: "pantryItems", status: "completed" },
      { name: "menuSelections", status: "completed" }
    ]
  };
}

/**
 * 현재 브라우저에 저장된 로컬 로그인 세션을 조회한다.
 */
export function getLocalSession() {
  const localSaved = readLocalJson(LOCAL_AUTH_KEYS.session, null);
  const sessionSaved = localSaved?.userId ? null : readSessionJson(LOCAL_AUTH_KEYS.session, null);
  const saved = localSaved?.userId ? localSaved : sessionSaved;
  if (!saved?.userId) {
    return { authenticated: false, user: null, csrfToken: null, localOnly: true };
  }
  const user = readUsers().find((entry) => entry.id === saved.userId);
  if (!user) {
    removeLocalKey(LOCAL_AUTH_KEYS.session);
    removeSessionKey(LOCAL_AUTH_KEYS.session);
    return { authenticated: false, user: null, csrfToken: null, localOnly: true };
  }
  return {
    authenticated: true,
    user: publicLocalUser(user),
    csrfToken: null,
    keepLoggedIn: saved.persistent !== false && Boolean(localSaved?.userId),
    localOnly: true
  };
}

/**
 * 이 브라우저(localStorage)에 새 로컬 계정을 생성하고 즉시 로그인한다.
 */
export async function registerLocalAccount({
  email: rawEmail,
  displayName: rawDisplayName,
  password: rawPassword,
  ageConfirmed = false,
  privacyConsent = false,
  keepLoggedIn = true
} = {}) {
  if (ageConfirmed !== true || privacyConsent !== true) {
    throw createLocalError(400, "만 14세 이상 확인과 개인정보 수집·이용 필수 동의가 필요합니다.");
  }

  const email = normalizeEmail(rawEmail);
  const displayName = normalizeDisplayName(rawDisplayName, email);
  const password = String(rawPassword || "");

  if (!validateEmail(email)) {
    throw createLocalError(400, "올바른 이메일 주소를 입력해 주세요.");
  }
  const passwordFailures = validatePassword(password);
  if (passwordFailures.length) {
    throw createLocalError(400, "비밀번호 보안 기준을 확인해 주세요.", passwordFailures);
  }

  const users = readUsers();
  if (users.some((entry) => normalizeEmail(entry.email) === email)) {
    throw createLocalError(409, "이미 가입된 이메일입니다.");
  }

  const now = new Date().toISOString();
  const passwordHash = await hashLocalPassword(password);
  const record = {
    id: freshKey(),
    email,
    displayName,
    passwordHash,
    role: "user",
    status: "active",
    privacyConsentAt: now,
    privacyConsentVersion: LOCAL_PRIVACY_POLICY_VERSION,
    ageConfirmedAt: now,
    signupProvider: "local-email",
    createdAt: now,
    updatedAt: now
  };
  users.push(record);
  writeUsers(users);

  const user = publicLocalUser(record);
  const persistent = keepLoggedIn !== false;
  writeLocalSession({ userId: user.id, email: user.email, displayName: user.displayName }, persistent);
  const merge = performGuestMerge(user.id);

  return {
    authenticated: true,
    user,
    csrfToken: null,
    keepLoggedIn: persistent,
    merge,
    localOnly: true
  };
}

/**
 * 이 브라우저(localStorage)에 저장된 로컬 계정으로 로그인한다.
 */
export async function loginLocalAccount({ email: rawEmail, password: rawPassword, keepLoggedIn = true } = {}) {
  const email = normalizeEmail(rawEmail);
  const password = String(rawPassword || "");

  if (!validateEmail(email) || !password) {
    throw createLocalError(401, "이메일 또는 비밀번호가 올바르지 않습니다.");
  }

  const record = readUsers().find((entry) => normalizeEmail(entry.email) === email);
  if (!record) {
    throw createLocalError(401, "이메일 또는 비밀번호가 올바르지 않습니다.");
  }

  const valid = await verifyLocalPassword(password, record.passwordHash);
  if (!valid) {
    throw createLocalError(401, "이메일 또는 비밀번호가 올바르지 않습니다.");
  }

  const user = publicLocalUser(record);
  const persistent = keepLoggedIn !== false;
  writeLocalSession({ userId: user.id, email: user.email, displayName: user.displayName }, persistent);

  return {
    authenticated: true,
    user,
    csrfToken: null,
    keepLoggedIn: persistent,
    localOnly: true
  };
}

/**
 * 현재 브라우저의 로컬 로그인 세션을 종료한다.
 */
export function logoutLocalAccount() {
  removeLocalKey(LOCAL_AUTH_KEYS.session);
  removeSessionKey(LOCAL_AUTH_KEYS.session);
  return { ok: true };
}

/**
 * 현재 브라우저 로컬 계정의 열람·다운로드용 데이터(JSON)를 민감 해시 없이 정제해 반환한다(개인정보 보호법 제35조).
 */
export function exportLocalAccountData(userId) {
  const userRecord = readUsers().find((entry) => entry.id === userId);
  if (!userRecord) {
    throw createLocalError(404, "계정을 찾을 수 없습니다.");
  }
  const pantryItems = readPantryList(userId);
  const history = listLocalHistory(userId, 50);
  return {
    exportedAt: new Date().toISOString(),
    privacyPolicyVersion: LOCAL_PRIVACY_POLICY_VERSION,
    storageMode: "browser-local",
    user: publicLocalUser(userRecord),
    linkedProviders: [],
    pantryItems: pantryItems.map((item) => ({
      id: item.id,
      name: item.name,
      quantity: item.quantity || "",
      expiresAt: item.expiresAt || null,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt
    })),
    menuSelections: (history.selections || []).map((entry) => ({
      id: entry.id,
      recommendationId: entry.recommendationId,
      recipeId: entry.recipeId,
      recipeName: entry.title || entry.recipeSnapshot?.name || "",
      realizedSavings: Number(entry.realizedSavings ?? entry.estimatedSavings ?? 0),
      createdAt: entry.createdAt
    })),
    totalSavings: Number(history.totalSavings || 0),
    shortcuts: []
  };
}

/**
 * 정보주체의 삭제 요구권(개인정보 보호법 제36조) 이행:
 * 이 브라우저(localStorage·sessionStorage)에 저장된 앱 데이터(로컬 계정·세션·재료·기록·장바구니·메모 등)를 모두 삭제한다.
 */
export function clearAllLocalData() {
  const users = readUsers();
  const explicitKeys = [
    LOCAL_AUTH_KEYS.users,
    LOCAL_AUTH_KEYS.session,
    pantryStorageKey(null),
    historyStorageKey(null),
    ...users.flatMap((user) => [pantryStorageKey(user.id), historyStorageKey(user.id)])
  ];
  for (const key of explicitKeys) {
    removeLocalKey(key);
  }
  for (const storage of [globalThis.localStorage, globalThis.sessionStorage]) {
    if (!storage || typeof storage.length !== "number" || typeof storage.key !== "function") {
      continue;
    }
    try {
      const keysToDelete = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (typeof key === "string" && key.startsWith("naengteol:")) {
          keysToDelete.push(key);
        }
      }
      for (const key of keysToDelete) {
        storage.removeItem(key);
      }
    } catch {
      // 일부 브라우저의 사생활 보호 모드 등에서 저장소 순회가 제한되어도 명시적 키 삭제는 유지한다.
    }
  }
  return { ok: true };
}

/**
 * 이 브라우저의 게스트 재료·선택 기록을 현재 로컬 계정으로 병합한다.
 */
export function mergeLocalGuestToUser(userId) {
  if (!userId) {
    throw createLocalError(401, "로그인이 필요합니다.");
  }
  const merge = performGuestMerge(userId);
  if (!merge) {
    throw createLocalError(404, "병합할 게스트 데이터가 없습니다.");
  }
  return { merge };
}

/**
 * 현재 소유자(로그인 사용자 또는 게스트)의 로컬 저장 재료 목록을 조회한다.
 */
export function listLocalPantry(userId = null) {
  return { items: readPantryList(userId) };
}

/**
 * 로컬 저장 재료를 추가한다.
 */
export function createLocalPantryItem(userId = null, payload = {}) {
  const name = normalizeText(payload?.name, 80);
  if (!name) {
    throw createLocalError(400, "재료 이름을 입력해 주세요.");
  }
  const quantity = normalizeText(payload?.quantity, 40);
  const expiresAt = normalizeDate(payload?.expiresAt);
  const now = new Date().toISOString();
  const item = {
    id: freshKey(),
    name,
    quantity,
    expiresAt,
    createdAt: now,
    updatedAt: now
  };
  const items = readPantryList(userId);
  items.push(item);
  writePantryList(userId, items);
  return { item };
}

/**
 * 로컬 저장 재료 항목을 수정한다.
 */
export function updateLocalPantryItem(userId = null, itemId, patch = {}) {
  const items = readPantryList(userId);
  const index = items.findIndex((entry) => String(entry.id) === String(itemId));
  if (index === -1) {
    throw createLocalError(404, "재료를 찾을 수 없습니다.");
  }
  const current = items[index];
  const updated = { ...current, updatedAt: new Date().toISOString() };
  if (Object.hasOwn(patch, "name")) {
    const name = normalizeText(patch.name, 80);
    if (!name) {
      throw createLocalError(400, "재료 이름을 입력해 주세요.");
    }
    updated.name = name;
  }
  if (Object.hasOwn(patch, "quantity")) {
    updated.quantity = normalizeText(patch.quantity, 40);
  }
  if (Object.hasOwn(patch, "expiresAt")) {
    updated.expiresAt = normalizeDate(patch.expiresAt);
  }
  items[index] = updated;
  writePantryList(userId, items);
  return { item: updated };
}

/**
 * 로컬 저장 재료 항목을 삭제한다.
 */
export function deleteLocalPantryItem(userId = null, itemId) {
  const items = readPantryList(userId);
  const next = items.filter((entry) => String(entry.id) !== String(itemId));
  if (next.length === items.length) {
    throw createLocalError(404, "재료를 찾을 수 없습니다.");
  }
  writePantryList(userId, next);
  return { ok: true };
}

/**
 * 현재 소유자의 로컬 메뉴 선택 기록과 누적 절약 금액을 조회한다.
 */
export function listLocalHistory(userId = null, limit = 10) {
  const entries = readHistoryList(userId);
  const totalSavings = entries.reduce((sum, entry) => {
    const amount = Number(entry.realizedSavings ?? entry.estimatedSavings ?? entry.recipeSnapshot?.estimatedSavings ?? 0);
    return sum + (Number.isFinite(amount) ? amount : 0);
  }, 0);
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 10));
  const logs = entries.slice(0, safeLimit);
  return {
    logs,
    selections: logs,
    totalSavings
  };
}

/**
 * 선택한 메뉴를 로컬 기록에 저장한다(같은 추천 ID는 중복 저장하지 않는다).
 */
export function recordLocalMenuSelection(userId = null, { recommendationId, recipe } = {}) {
  if (!recommendationId || !recipe) {
    throw createLocalError(400, "추천과 레시피 정보가 필요합니다.");
  }
  const entries = readHistoryList(userId);
  const existing = entries.find((entry) => String(entry.recommendationId) === String(recommendationId));
  if (existing) {
    return {
      selectionId: existing.id,
      selection: { ...existing, outcome: "replayed" },
      recipeSnapshot: existing.recipeSnapshot || recipe
    };
  }
  const savings = Number(recipe.estimatedSavings) || 0;
  const entry = {
    id: freshKey(),
    recommendationId: String(recommendationId),
    recipeId: String(recipe.id || ""),
    title: recipe.name || "",
    estimatedSavings: savings,
    realizedSavings: savings,
    recipeSnapshot: recipe,
    createdAt: new Date().toISOString()
  };
  entries.unshift(entry);
  writeHistoryList(userId, entries);
  return {
    selectionId: entry.id,
    selection: entry,
    recipeSnapshot: recipe
  };
}
