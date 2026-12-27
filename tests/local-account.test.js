import { beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  LOCAL_AUTH_KEYS,
  clearAllLocalData,
  createLocalPantryItem,
  deleteLocalPantryItem,
  exportLocalAccountData,
  getLocalSession,
  listLocalHistory,
  listLocalPantry,
  loginLocalAccount,
  logoutLocalAccount,
  mergeLocalGuestToUser,
  recordLocalMenuSelection,
  registerLocalAccount,
  updateLocalPantryItem
} from "../public/shared/local-account.js";

function createMemoryStorage() {
  const store = new Map();
  const storage = {
    get length() {
      return store.size;
    },
    key(index) {
      return [...store.keys()][index] ?? null;
    },
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    }
  };
  return { store, storage };
}

const CONSENT = { ageConfirmed: true, privacyConsent: true };

describe("browser local-only account and storage module", () => {
  let store;
  let sessionStore;

  beforeEach(() => {
    const local = createMemoryStorage();
    const session = createMemoryStorage();
    store = local.store;
    sessionStore = session.store;
    globalThis.localStorage = local.storage;
    globalThis.sessionStorage = session.storage;
  });

  test("validates consent, email, and password rules and never stores plaintext passwords", async () => {
    await assert.rejects(
      () => registerLocalAccount({ email: "user@example.com", displayName: "테스터", password: "ValidPassword123" }),
      (error) => error.status === 400
    );

    await assert.rejects(
      () => registerLocalAccount({ email: "user@example.com", displayName: "테스터", password: "ValidPassword123", ageConfirmed: true, privacyConsent: false }),
      (error) => error.status === 400
    );

    await assert.rejects(
      () => registerLocalAccount({ email: "invalid-email", displayName: "테스터", password: "ValidPassword123", ...CONSENT }),
      (error) => error.status === 400
    );

    await assert.rejects(
      () => registerLocalAccount({ email: "user@example.com", displayName: "테스터", password: "short1", ...CONSENT }),
      (error) => error.status === 400 && Array.isArray(error.details) && error.details.length > 0
    );

    await assert.rejects(
      () => registerLocalAccount({ email: "user@example.com", displayName: "테스터", password: "onlyletterslong", ...CONSENT }),
      (error) => error.status === 400 && Array.isArray(error.details) && error.details.length > 0
    );

    const password = "LocalPassword123";
    const registered = await registerLocalAccount({
      email: "User@Example.com",
      displayName: "로컬 테스터",
      password,
      ...CONSENT
    });

    assert.equal(registered.authenticated, true);
    assert.equal(registered.user.email, "user@example.com");
    assert.equal(registered.user.displayName, "로컬 테스터");
    assert.equal(registered.user.consent.version, "2026-12-27");
    assert.ok(registered.user.consent.privacyConsentAt);
    assert.ok(registered.user.consent.ageConfirmedAt);
    assert.equal(registered.merge, null);

    const rawUsers = store.get(LOCAL_AUTH_KEYS.users) || "";
    assert.equal(rawUsers.includes(password), false, "plaintext password must never be stored");
    assert.match(rawUsers, /pbkdf2\$|sha256\$/);
    assert.match(rawUsers, /privacyConsentAt/);

    await assert.rejects(
      () => registerLocalAccount({ email: "user@example.com", displayName: "중복", password, ...CONSENT }),
      (error) => error.status === 409
    );
  });

  test("supports login, wrong password rejection, session restore, and logout", async () => {
    await registerLocalAccount({
      email: "fridge@example.com",
      displayName: "냉털 유저",
      password: "FridgeUser2026",
      ...CONSENT
    });
    assert.equal(getLocalSession().authenticated, true);
    assert.equal(getLocalSession().user.email, "fridge@example.com");

    logoutLocalAccount();
    assert.equal(getLocalSession().authenticated, false);

    await assert.rejects(
      () => loginLocalAccount({ email: "fridge@example.com", password: "WrongPassword99" }),
      (error) => error.status === 401
    );

    const loggedIn = await loginLocalAccount({
      email: "FRIDGE@example.com",
      password: "FridgeUser2026"
    });
    assert.equal(loggedIn.authenticated, true);
    assert.equal(loggedIn.keepLoggedIn, true);
    assert.equal(loggedIn.user.displayName, "냉털 유저");
    assert.equal(store.has(LOCAL_AUTH_KEYS.session), true, "persistent login stores session in localStorage");
    assert.equal(sessionStore.has(LOCAL_AUTH_KEYS.session), false);
    assert.equal(getLocalSession().authenticated, true);
    assert.equal(getLocalSession().keepLoggedIn, true);

    // 로그인 유지 해제(keepLoggedIn: false) 시 sessionStorage에만 보관되고 localStorage에서 제거된다.
    const tempLoggedIn = await loginLocalAccount({
      email: "fridge@example.com",
      password: "FridgeUser2026",
      keepLoggedIn: false
    });
    assert.equal(tempLoggedIn.keepLoggedIn, false);
    assert.equal(store.has(LOCAL_AUTH_KEYS.session), false);
    assert.equal(sessionStore.has(LOCAL_AUTH_KEYS.session), true);
    assert.equal(getLocalSession().authenticated, true);
    assert.equal(getLocalSession().keepLoggedIn, false);

    logoutLocalAccount();
    assert.equal(store.has(LOCAL_AUTH_KEYS.session), false);
    assert.equal(sessionStore.has(LOCAL_AUTH_KEYS.session), false);
    assert.equal(getLocalSession().authenticated, false);
  });

  test("merges guest pantry and menu selections automatically on register and explicitly on login", async () => {
    createLocalPantryItem(null, { name: "두부", quantity: "1모", expiresAt: "2026-12-30" });
    recordLocalMenuSelection(null, {
      recommendationId: "rec-1",
      recipe: { id: "r-1", name: "두부김치", estimatedSavings: 8500 }
    });
    const replay = recordLocalMenuSelection(null, {
      recommendationId: "rec-1",
      recipe: { id: "r-1", name: "두부김치", estimatedSavings: 8500 }
    });
    assert.equal(replay.selection.outcome, "replayed");
    assert.equal(listLocalHistory(null).logs.length, 1);

    const registered = await registerLocalAccount({
      email: "merge@example.com",
      displayName: "병합 유저",
      password: "MergeUser2026",
      ...CONSENT
    });
    assert.equal(registered.merge?.status, "completed");
    assert.equal(listLocalPantry(registered.user.id).items.length, 1);
    assert.equal(listLocalPantry(null).items.length, 0);
    assert.equal(listLocalHistory(registered.user.id).totalSavings, 8500);
    assert.equal(listLocalHistory(null).logs.length, 0);

    logoutLocalAccount();
    createLocalPantryItem(null, { name: "계란", quantity: "6알" });
    await loginLocalAccount({ email: "merge@example.com", password: "MergeUser2026" });
    const merged = mergeLocalGuestToUser(registered.user.id);
    assert.equal(merged.merge.status, "completed");
    assert.equal(listLocalPantry(registered.user.id).items.length, 2);

    assert.throws(
      () => mergeLocalGuestToUser(registered.user.id),
      (error) => error.status === 404
    );
  });

  test("supports local pantry CRUD and wipes all naengteol browser data on clearAllLocalData", async () => {
    const { user } = await registerLocalAccount({
      email: "pantry@example.com",
      displayName: "재료 유저",
      password: "PantryUser2026",
      ...CONSENT
    });

    const { item } = createLocalPantryItem(user.id, { name: "대파", quantity: "1단", expiresAt: "" });
    assert.equal(item.name, "대파");
    assert.equal(item.expiresAt, null);

    const updated = updateLocalPantryItem(user.id, item.id, { expiresAt: "2026-12-31" });
    assert.equal(updated.item.expiresAt, "2026-12-31");

    deleteLocalPantryItem(user.id, item.id);
    assert.equal(listLocalPantry(user.id).items.length, 0);

    createLocalPantryItem(user.id, { name: "김치" });
    const exported = exportLocalAccountData(user.id);
    assert.equal(exported.storageMode, "browser-local");
    assert.equal(exported.user.email, "pantry@example.com");
    assert.equal(exported.pantryItems.length, 1);
    assert.equal(JSON.stringify(exported).includes("passwordHash"), false);

    globalThis.localStorage.setItem("naengteol:notes", "[]");
    globalThis.sessionStorage.setItem("naengteol:support-chat", "[]");
    globalThis.localStorage.setItem("unrelated:key", "keep");

    clearAllLocalData();
    assert.equal(getLocalSession().authenticated, false);
    assert.equal(listLocalPantry(user.id).items.length, 0);
    assert.equal(store.has("naengteol:notes"), false);
    assert.equal(sessionStore.has("naengteol:support-chat"), false);
    assert.equal(store.get("unrelated:key"), "keep");
  });
});
