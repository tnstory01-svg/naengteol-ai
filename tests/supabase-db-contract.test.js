import test from "node:test";
import assert from "node:assert/strict";
import { SupabaseDatabase } from "../lib/supabase-db.js";
import { LocalDatabase } from "../lib/local-db.js";

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function withMockFetch(handler, run) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve(run()).finally(() => { globalThis.fetch = original; });
}

function database() {
  return new SupabaseDatabase({ url: "https://example.supabase.co", serviceRoleKey: "test-service-role" });
}

test("both adapters reject missing or ambiguous CRUD owners before accessing storage", async () => {
  for (const db of [new LocalDatabase("unused-invalid-owner.json"), database()]) {
    for (const owner of [{}, { userId: "u1", guestSessionId: "g1" }]) {
      for (const run of [
        () => db.listPantryItems(owner),
        () => db.insertPantryItem({ ...owner, name: "egg" }),
        () => db.updateOwnedPantryItem(owner, "p1", { quantity: "2" }),
        () => db.deleteOwnedPantryItem(owner, "p1"),
        () => db.listShortcuts(owner),
        () => db.recordShortcut({ ...owner, shortcutId: "quick" }),
        () => db.deleteShortcut({ ...owner, shortcutId: "quick" })
      ]) await assert.rejects(run, /exactly one owner/);
    }
  }
});

test("Supabase owned CRUD sends scoped queries and maps missing rows consistently", async () => {
  for (const owner of [{ userId: "u1" }, { guestSessionId: "g1" }]) {
    const column = owner.userId ? "user_id" : "guest_session_id";
    const value = owner.userId || owner.guestSessionId;
    const calls = [];
    const db = database();
    await withMockFetch(async (url, options) => {
      const parsed = new URL(url);
      assert.equal(parsed.searchParams.get(column), `eq.${value}`);
      assert.equal(parsed.searchParams.has(owner.userId ? "guest_session_id" : "user_id"), false);
      calls.push({ query: parsed.searchParams, method: options.method, body: options.body });
      return jsonResponse([]);
    }, async () => {
      assert.deepEqual(await db.listPantryItems(owner), []);
      assert.equal(calls.at(-1).query.get("order"), "expires_at.asc.nullslast,created_at.desc");
      assert.equal(await db.updateOwnedPantryItem(owner, "p1", { quantity: "2" }), null);
      assert.equal(calls.at(-1).method, "PATCH");
      assert.equal(calls.at(-1).query.get("id"), "eq.p1");
      assert.deepEqual(JSON.parse(calls.at(-1).body), { quantity: "2" });
      assert.equal(await db.deleteOwnedPantryItem(owner, "p1"), false);
      assert.equal(calls.at(-1).method, "DELETE");
      assert.equal(calls.at(-1).query.get("id"), "eq.p1");
      assert.deepEqual(await db.listShortcuts(owner), []);
      assert.equal(calls.at(-1).query.get("order"), "created_at.asc");
      assert.equal(await db.deleteShortcut({ ...owner, shortcutId: "quick" }), false);
      assert.equal(calls.at(-1).query.get("shortcut_id"), "eq.quick");
      assert.equal(calls.at(-1).query.has("id"), false);
    });
  }
});

test("pantry patches preserve omitted fields and allow explicit clearing", async () => {
  const db = database();
  for (const update of [
    (patch) => db.updateOwnedPantryItem({ guestSessionId: "g1" }, "p1", patch),
    (patch) => db.updatePantryItem("u1", "p1", patch)
  ]) {
    let body;
    await withMockFetch(async (_url, options) => {
      body = JSON.parse(options.body);
      return jsonResponse([{ id: "p1", name: "egg", quantity: "", expires_at: null }]);
    }, async () => {
      await update({ quantity: "", expiresAt: null });
      assert.deepEqual(body, { quantity: "", expires_at: null });
      await update({ name: "egg", userId: "other", guestSessionId: "other", id: "other" });
      assert.deepEqual(body, { name: "egg" });
    });
  }
});

test("selection uses one transaction-backed RPC and maps immutable snapshot", async () => {
  const calls = [];
  await withMockFetch(async (url, options) => {
    calls.push({ url: String(url), options });
    return jsonResponse({ outcome: "created", selection: { id: "s1", guest_session_id: "g1", recommendation_id: "r1", recipe_id: "recipe-1", idempotency_key: "key-1", recipe_snapshot: { id: "recipe-1", estimatedSavings: 8200 }, estimated_savings: 8200, selected_at: "2026-07-11T00:00:00Z" } });
  }, async () => {
    const result = await database().recordMenuSelection({ guestSessionId: "g1", recommendationId: "r1", recipeId: "recipe-1", idempotencyKey: "key-1" });
    assert.equal(result.realizedSavings, 8200);
    assert.equal(result.recipeId, "recipe-1");
    assert.equal(result.outcome, "created");
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/rest\/v1\/rpc\/record_menu_selection$/);
  assert.deepEqual(JSON.parse(calls[0].options.body), { p_owner_user_id: null, p_guest_session_id: "g1", p_recommendation_id: "r1", p_recipe_id: "recipe-1", p_idempotency_key: "key-1" });
});

test("realized total queries menu selections and never savings logs", async () => {
  const urls = [];
  const total = await withMockFetch(async (url) => {
    urls.push(String(url));
    return jsonResponse([{ estimated_savings: 5000 }, { estimated_savings: 3000 }]);
  }, () => database().getRealizedSavingsTotal({ guestSessionId: "g1" }));
  assert.equal(total, 8000);
  assert.equal(urls.some((url) => url.includes("savings_logs")), false);
});

test("merge sends one idempotent RPC and reads stored step summary", async () => {
  const calls = [];
  const result = await withMockFetch(async (url, options) => {
    calls.push({ url: String(url), body: options?.body ? JSON.parse(options.body) : null });
    if (String(url).endsWith("rpc/merge_guest_into_account")) return jsonResponse("tx1");
    return jsonResponse([{ id: "tx1", guest_session_id: "g1", user_id: "u1", idempotency_key: "merge-1", status: "succeeded", created_at: "2026-07-11T00:00:00Z", completed_at: "2026-07-11T00:00:01Z", merge_transaction_steps: [{ id: "step1", category: "pantry_items", status: "succeeded", attempts: 1, added_count: 2, account_kept_count: 1, skipped_count: 0, failed_count: 0 }] }]);
  }, () => database().mergeGuestIntoAccount({ guestSessionId: "g1", userId: "u1", idempotencyKey: "merge-1" }));
  assert.equal(result.id, "tx1");
  assert.equal(result.completed, true);
  assert.equal(result.steps[0].category, "pantry_items");
  assert.equal(result.steps[0].entity, "pantryItems");
  assert.equal(result.steps[0].completed, true);
  assert.equal(result.steps[0].accountKeptCount, 1);
  assert.equal(calls.filter((call) => call.url.endsWith("rpc/merge_guest_into_account")).length, 1);
  assert.equal(calls[0].body.p_idempotency_key, "merge-1");
});

test("owner and selection identifiers are mandatory", async () => {
  await assert.rejects(() => database().recordMenuSelection({ guestSessionId: "g1", recommendationId: "r1", idempotencyKey: "key" }), /recipeId/);
  await assert.rejects(() => database().recordMenuSelection({ userId: "u1", guestSessionId: "g1", recommendationId: "r1", recipeId: "recipe-1", idempotencyKey: "key" }), /exactly one owner/);
});

test("exposure lookup scopes recommendation IDs to the durable owner", async () => {
  const urls = [];
  const exposure = await withMockFetch(async (url) => {
    urls.push(String(url));
    return jsonResponse([{ id: "r1", user_id: null, anonymous_id: "guest:g1", input_ingredients: ["계란"], preferences: {}, ai_response: { recipes: [{ id: "recipe-1" }], source: "fallback" }, created_at: "2026-07-11T00:00:00Z" }]);
  }, () => database().getRecommendationExposure({ guestSessionId: "g1", recommendationId: "r1" }));
  assert.equal(exposure.id, "r1");
  assert.equal(exposure.recommendation.recipes[0].id, "recipe-1");
  assert.match(urls[0], /id=eq\.r1/);
  assert.equal(urls[0].includes("or=(guest_session_id.eq.g1,anonymous_id.eq.guest%3Ag1)"), true);
});

test("pantry rows preserve guest owner and stable ID columns", async () => {
  let body;
  const item = await withMockFetch(async (_url, options) => {
    body = JSON.parse(options.body);
    return jsonResponse([{ id: "p1", user_id: null, guest_session_id: "g1", stable_id: "egg", anonymous_id: null, name: "계란", quantity: "1팩", expires_at: null, created_at: "2026-07-11T00:00:00Z", updated_at: "2026-07-11T00:00:00Z" }]);
  }, () => database().insertPantryItem({ id: "p1", guestSessionId: "g1", stableId: "egg", name: "계란", quantity: "1팩" }));
  assert.equal(body.guest_session_id, "g1");
  assert.equal(body.stable_id, "egg");
  assert.equal(item.guestSessionId, "g1");
  assert.equal(item.stableId, "egg");
});

test("selection RPC maps replay and conflict outcomes without generic errors", async () => {
  for (const outcome of ["replayed", "conflict"]) {
    const result = await withMockFetch(async () => jsonResponse({ outcome, selection: { id: "s1", guest_session_id: "g1", recommendation_id: "r1", recipe_id: "recipe-1", idempotency_key: "key-1", recipe_snapshot: { id: "recipe-1" }, estimated_savings: 10, selected_at: "2026-07-11T00:00:00Z" } }), () => database().recordMenuSelection({ guestSessionId: "g1", recommendationId: "r1", recipeId: "recipe-1", idempotencyKey: "key-1" }));
    assert.equal(result.outcome, outcome);
    assert.equal(result.id, "s1");
  }
});

test("selection lookup is owner scoped for post-merge replay", async () => {
  let requested;
  const selection = await withMockFetch(async (url) => { requested = String(url); return jsonResponse([{ id: "s1", user_id: "u1", recommendation_id: "r1", recipe_id: "recipe-1", idempotency_key: "key-1", recipe_snapshot: { id: "recipe-1" }, estimated_savings: 10, selected_at: "2026-07-11T00:00:00Z" }]); }, () => database().findMenuSelection({ userId: "u1", idempotencyKey: "key-1" }));
  assert.equal(selection.id, "s1");
  assert.match(requested, /user_id=eq\.u1/);
  assert.match(requested, /idempotency_key=eq\.key-1/);
});

test("duplicate insert retains only its safe SQLSTATE for conflict handling", async () => {
  const privateDetail = "sensitive-email-and-SQL-must-not-leak";
  await withMockFetch(async () => jsonResponse({ code: "23505", message: privateDetail, details: privateDetail, hint: privateDetail }, 409), async () => {
    await assert.rejects(database().insertUser({ id: "u1", email: "test@example.invalid" }), (error) => {
      assert.equal(error.databaseCode, "23505");
      assert.equal(error.upstreamCode, "23505");
      assert.equal(error.upstreamStatus, 409);
      assert.equal(error.target, "app_users");
      assert.equal(error.failureKind, "http_status");
      assert.equal(error.message.includes(privateDetail), false);
      assert.equal(JSON.stringify(error).includes(privateDetail), false);
      return true;
    });
  });
});

test("SupabaseDatabase does not expose legacy snapshot get or mutate methods", () => {
  const db = database();
  assert.equal(db.get, undefined);
  assert.equal(db.mutate, undefined);
});

test("getRecommendationHistory calls realized savings RPC so totalSavings is not truncated by limit", async () => {
  const calls = [];
  const history = await withMockFetch(async (url, options) => {
    calls.push({ url: String(url), body: options?.body ? JSON.parse(options.body) : null });
    if (String(url).includes("rpc/get_realized_savings_total")) {
      return jsonResponse(12500);
    }
    return jsonResponse([
      {
        id: "s1",
        user_id: "u1",
        recommendation_id: "r1",
        recipe_id: "rec-1",
        idempotency_key: "k1",
        recipe_snapshot: { id: "rec-1", name: "계란밥" },
        estimated_savings: 4000,
        selected_at: "2026-08-01T00:00:00Z"
      }
    ]);
  }, () => database().getRecommendationHistory("u1", 1));

  assert.equal(history.selections.length, 1);
  assert.equal(history.selections[0].snapshot.name, "계란밥");
  assert.equal(history.selections[0].recipeSnapshot.name, "계란밥");
  assert.equal(history.totalSavings, 12500);
  assert.equal(calls.some((call) => call.url.endsWith("/rest/v1/rpc/get_realized_savings_total")), true);
});

test("resolveRequestContext calls rpc/resolve_request_context once and maps ipBlock, auth, and guest", async () => {
  const calls = [];
  const db = database();

  await withMockFetch(async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(options.body) });
    return jsonResponse({
      ip_block: { id: "b1", ip_hash: "ip-h", reason: "abuse", created_at: "2026-08-01T00:00:00Z" },
      session: { id: "ses1", user_id: "u1", token_hash: "s-h", csrf_token: "csrf-u", created_at: "2026-08-01T00:00:00Z", last_seen_at: "2026-08-01T00:00:00Z", expires_at: "2099-01-01T00:00:00Z" },
      user: { id: "u1", email: "user@example.com", display_name: "사용자", role: "user", status: "active", permissions: {}, created_at: "2026-08-01T00:00:00Z", updated_at: "2026-08-01T00:00:00Z" },
      guest: { id: "g1", token_hash: "g-h", csrf_token: "csrf-g", created_at: "2026-08-01T00:00:00Z", last_seen_at: "2026-08-01T00:00:00Z", expires_at: "2099-01-01T00:00:00Z", revoked_at: null }
    });
  }, async () => {
    const empty = await db.resolveRequestContext({});
    assert.deepEqual(empty, { ipBlock: null, auth: null, guest: null });
    assert.equal(calls.length, 0);

    const ctx = await db.resolveRequestContext({
      sessionTokenHash: "s-h",
      guestTokenHash: "g-h",
      ipHash: "ip-h",
      nowIso: "2026-08-01T00:00:00Z"
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/rest\/v1\/rpc\/resolve_request_context$/);
    assert.deepEqual(calls[0].body, {
      p_session_token_hash: "s-h",
      p_guest_token_hash: "g-h",
      p_ip_hash: "ip-h",
      p_now: "2026-08-01T00:00:00Z"
    });
    assert.equal(ctx.ipBlock.id, "b1");
    assert.equal(ctx.auth.session.id, "ses1");
    assert.equal(ctx.auth.user.email, "user@example.com");
    assert.equal(ctx.guest.id, "g1");
  });
});

test("findActiveSessionAuth embeds app_users!inner in a single HTTP request", async () => {
  const urls = [];
  const auth = await withMockFetch(async (url) => {
    urls.push(String(url));
    return jsonResponse([
      {
        id: "ses1",
        user_id: "u1",
        token_hash: "tok",
        csrf_token: "csrf",
        created_at: "2026-08-01T00:00:00Z",
        last_seen_at: "2026-08-01T00:00:00Z",
        expires_at: "2099-01-01T00:00:00Z",
        app_users: {
          id: "u1",
          email: "active@example.com",
          display_name: "활성",
          role: "user",
          status: "active",
          permissions: {},
          created_at: "2026-08-01T00:00:00Z",
          updated_at: "2026-08-01T00:00:00Z"
        }
      }
    ]);
  }, () => database().findActiveSessionAuth("tok", "2026-08-01T00:00:00Z"));

  assert.equal(urls.length, 1);
  assert.match(urls[0], /app_users!inner\(/);
  assert.match(urls[0], /app_users\.status=eq\.active/);
  assert.equal(auth.session.id, "ses1");
  assert.equal(auth.user.email, "active@example.com");
});

test("adminUpdateUserAccount delegates to rpc/admin_update_user_account", async () => {
  const calls = [];
  await withMockFetch(async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(options.body) });
    if (calls.length === 1) {
      return jsonResponse({
        outcome: "updated",
        user: { id: "u2", email: "u2@example.com", display_name: "U2", role: "admin", status: "active", permissions: {}, created_at: "2026-08-01T00:00:00Z", updated_at: "2026-08-02T00:00:00Z" }
      });
    }
    return jsonResponse({ outcome: "last_admin" });
  }, async () => {
    const updated = await database().adminUpdateUserAccount({
      actorUserId: "u1",
      targetUserId: "u2",
      role: "admin",
      status: "active",
      nowIso: "2026-08-02T00:00:00Z"
    });
    assert.equal(updated.outcome, "updated");
    assert.equal(updated.user.role, "admin");
    assert.match(calls[0].url, /\/rest\/v1\/rpc\/admin_update_user_account$/);

    const blocked = await database().adminUpdateUserAccount({
      actorUserId: "u1",
      targetUserId: "u2",
      role: "user",
      nowIso: "2026-08-02T00:00:00Z"
    });
    assert.equal(blocked.outcome, "last_admin");
    assert.equal(blocked.user, null);
  });
});

test("checkHealth calls rpc/check_database_health and maps 404 PGRST202 to DATABASE_SCHEMA_OUTDATED", async () => {
  const healthy = await withMockFetch(
    async (url) => {
      assert.match(String(url), /\/rest\/v1\/rpc\/check_database_health$/);
      return jsonResponse({ ok: true, schema_version: "202612010001" });
    },
    () => database().checkHealth()
  );
  assert.deepEqual(healthy, { ok: true, schemaVersion: "202612010001" });

  await withMockFetch(
    async () => jsonResponse({ code: "PGRST202", message: "Could not find the function" }, 404),
    async () => {
      await assert.rejects(database().checkHealth(), (error) => {
        assert.equal(error.code, "DATABASE_SCHEMA_OUTDATED");
        assert.equal(error.retryable, false);
        assert.equal(error.upstreamStatus, 404);
        assert.equal(error.upstreamCode, "PGRST202");
        assert.equal(error.target, "rpc/check_database_health");
        return true;
      });
    }
  );
});

test("safe error metadata strips query parameters, filters invalid upstream codes, and classifies network failures", async () => {
  const secretMessage = "secret@example.com";
  await withMockFetch(
    async () => jsonResponse({ code: "NOT_SAFE_CODE_LEAK", message: secretMessage }, 500),
    async () => {
      await assert.rejects(database().findUserByEmail(secretMessage), (error) => {
        assert.equal(error.code, "DATABASE_UNAVAILABLE");
        assert.equal(error.retryable, true);
        assert.equal(error.target, "app_users");
        assert.equal(error.failureKind, "http_status");
        assert.equal(error.upstreamCode, undefined);
        assert.equal(JSON.stringify(error).includes(secretMessage), false);
        return true;
      });
    }
  );

  await withMockFetch(
    async () => {
      const timeoutErr = new Error("aborted");
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    },
    async () => {
      await assert.rejects(database().findUserById("u1"), (error) => {
        assert.equal(error.code, "DATABASE_UNAVAILABLE");
        assert.equal(error.retryable, true);
        assert.equal(error.target, "app_users");
        assert.equal(error.failureKind, "timeout");
        return true;
      });
    }
  );
});

test("getAdminOverviewSnapshot uses rpc/get_admin_user_metrics and createSession avoids synchronous DELETE", async () => {
  const calls = [];
  await withMockFetch(async (url, options) => {
    calls.push({ url: String(url), method: options.method });
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/app_users") && options.headers?.Range) {
      return new Response(JSON.stringify([{ id: "u1", email: "a@example.com", display_name: "A", role: "admin", status: "active", permissions: {}, created_at: "2026-08-01T00:00:00Z", updated_at: "2026-08-01T00:00:00Z" }]), {
        status: 200,
        headers: { "content-type": "application/json", "content-range": "0-0/1" }
      });
    }
    if (parsed.pathname.endsWith("/ip_blocks") && options.headers?.Range) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json", "content-range": "0-0/0" }
      });
    }
    if (options.headers?.Prefer === "count=exact") {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json", "content-range": "0-0/1" }
      });
    }
    if (parsed.pathname.endsWith("/rpc/get_admin_user_metrics")) {
      return jsonResponse([{ user_id: "u1", pantry_count: 3, recommendation_count: 4, savings_total: 9000 }]);
    }
    return jsonResponse([]);
  }, async () => {
    const snapshot = await database().getAdminOverviewSnapshot({
      userPage: 1,
      userPageSize: 25,
      ipBlockPage: 1,
      ipBlockPageSize: 50,
      nowIso: "2026-08-01T00:00:00Z"
    });
    assert.deepEqual(snapshot.data.userMetrics.u1, {
      pantryCount: 3,
      recommendationCount: 4,
      savingsTotal: 9000
    });
    assert.equal(calls.some((call) => call.url.includes("rpc/get_admin_user_metrics")), true);
    assert.equal(calls.some((call) => call.url.includes("pantry_items")), false);
    assert.equal(calls.some((call) => call.url.includes("recommendation_logs")), false);
    assert.equal(calls.some((call) => call.url.includes("menu_selections")), false);
  });

  const sessionCalls = [];
  await withMockFetch(async (url, options) => {
    sessionCalls.push({ url: String(url), method: options.method });
    return new Response(null, { status: 201 });
  }, () => database().createSession({ id: "s1", userId: "u1", tokenHash: "th", csrfToken: "c", createdAt: "2026-08-01T00:00:00Z", lastSeenAt: "2026-08-01T00:00:00Z", expiresAt: "2026-08-08T00:00:00Z" }));
  assert.equal(sessionCalls.length, 1);
  assert.equal(sessionCalls[0].method, "POST");
});
