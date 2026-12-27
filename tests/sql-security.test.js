import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const schema = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
const repair = await readFile(new URL('../supabase/migrations/202609080001_security_cleanup.sql', import.meta.url), 'utf8');
const hardening = await readFile(new URL('../supabase/migrations/202612010001_db_connection_and_rpc_hardening.sql', import.meta.url), 'utf8');
const publicRecipes = await readFile(new URL('../supabase/migrations/202612020001_public_recipes_catalog.sql', import.meta.url), 'utf8');
const ingredientPrices = await readFile(new URL('../supabase/migrations/202612020002_ingredient_prices_catalog.sql', import.meta.url), 'utf8');
const ingredientNutrition = await readFile(new URL('../supabase/migrations/202612020003_ingredient_nutrition_and_quota_guard.sql', import.meta.url), 'utf8');
const selfDeleteAndBreach = await readFile(new URL('../supabase/migrations/202612260001_self_delete_and_breach_incidents.sql', import.meta.url), 'utf8');
const oauthAndConsent = await readFile(new URL('../supabase/migrations/202612270001_oauth_identities_and_consent_audit.sql', import.meta.url), 'utf8');
const passwordResets = await readFile(new URL('../supabase/migrations/202612270002_password_resets.sql', import.meta.url), 'utf8');
const baseline = schema.split('-- Security and cleanup repair (202609080001).')[0];
// PGlite has built-in gen_random_uuid; pgcrypto installation is deployment-specific.
const executable = (sql) => sql.replace('create extension if not exists pgcrypto;', '');

test('PostgreSQL reproduces old privilege/cleanup defects, then preserves data with the repair', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
    await db.exec(executable(baseline));
    await db.exec(`insert into public.app_users(id,email,display_name,password_hash) values
      ('00000000-0000-4000-8000-000000000001','sql-test@example.invalid','Test','test-only');
      insert into public.guest_ownership_quarantine(source_table,source_id,row_data,reason)
      values('pantry_items',gen_random_uuid(),'{"private":"must survive"}','orphan_owner');
      insert into public.guest_sessions(id,token_hash,csrf_token,expires_at) values
      ('00000000-0000-4000-8000-000000000002','expired-merge','csrf',now()-interval '1 day'),
      ('00000000-0000-4000-8000-000000000003','expired-unlinked','csrf',now()-interval '1 day'),
      ('00000000-0000-4000-8000-000000000004','active','csrf',now()+interval '1 day');
      insert into public.merge_transactions(guest_session_id,user_id,idempotency_key,status)
      values('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','old-merge','succeeded');
      set role anon;`);
    assert.equal((await db.query('select * from public.guest_ownership_quarantine')).rows.length, 1);
    await db.exec('reset role');
    assert.equal((await db.query("select has_function_privilege('anon','public.merge_guest_into_account(uuid,uuid,text)','EXECUTE') as allowed")).rows[0].allowed, true);
    await assert.rejects(db.query('select public.cleanup_expired_guest_sessions(500)'), (error) => ['23503','23001'].includes(error.code));

    await db.exec(repair);
    await db.exec(repair); // Safe replay changes privileges/functions, not records.
    for (const role of ['anon','authenticated']) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.guest_ownership_quarantine'), (error) => error.code === '42501');
      await assert.rejects(db.query("select public.get_realized_savings_total('00000000-0000-4000-8000-000000000001')"), (error) => error.code === '42501');
      await db.exec('reset role');
      const privileges = await db.query(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='public' and c.relkind='r' and (not c.relrowsecurity or has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))`, [role]);
      assert.deepEqual(privileges.rows, []);
    }
    await db.exec('set role service_role');
    assert.equal((await db.query('select * from public.guest_ownership_quarantine')).rows.length, 1);
    assert.equal((await db.query('select public.cleanup_expired_guest_sessions(500) as count')).rows[0].count, 1);
    assert.equal((await db.query('select * from public.merge_transactions')).rows.length, 1);
    assert.equal((await db.query('select * from public.guest_sessions')).rows.length, 2);
    await db.exec(`insert into public.pantry_items(user_id,name,stable_id) values('00000000-0000-4000-8000-000000000001','egg','account');
      insert into public.pantry_items(guest_session_id,name,stable_id) values('00000000-0000-4000-8000-000000000004','rice','guest');`);
    const args = ['00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001','merge-test'];
    const first = await db.query('select public.merge_guest_into_account($1,$2,$3) as id', args);
    const replay = await db.query('select public.merge_guest_into_account($1,$2,$3) as id', args);
    assert.deepEqual(first.rows, replay.rows);
    assert.equal((await db.query("select * from public.pantry_items where user_id='00000000-0000-4000-8000-000000000001'")).rows.length, 2);
    assert.equal((await db.query('select public.cleanup_expired_guest_sessions(500) as count')).rows[0].count, 0);
    assert.equal((await db.query('select * from public.merge_transactions')).rows.length, 2);
  } finally { await db.close(); }
});

test('fresh bootstrap contains exact follow-up repair and hardening migrations in sequence', () => {
  const repairMarker = '-- Security and cleanup repair (202609080001).';
  const hardeningMarker = '-- Connection, query, and RPC hardening (202612010001).';
  const publicRecipesMarker = '-- Public recipe catalog (202612020001).';
  const ingredientPricesMarker = '-- Public ingredient prices catalog (202612020002).';
  const ingredientNutritionMarker = '-- Public ingredient nutrition and free-tier quota guard (202612020003).';
  const selfDeleteMarker = '-- Self-service account deletion RPC & 72-hour personal-data breach incident tracking (202612260001).';
  const oauthConsentMarker = '-- OAuth social login identities and PIPA consent audit columns (202612270001).';
  const passwordResetsMarker = '-- Password reset single-use token hashes (202612270002).';
  const repairStart = schema.indexOf(repairMarker);
  const hardeningStart = schema.indexOf(hardeningMarker);
  const publicRecipesStart = schema.indexOf(publicRecipesMarker);
  const ingredientPricesStart = schema.indexOf(ingredientPricesMarker);
  const ingredientNutritionStart = schema.indexOf(ingredientNutritionMarker);
  const selfDeleteStart = schema.indexOf(selfDeleteMarker);
  const oauthConsentStart = schema.indexOf(oauthConsentMarker);
  const passwordResetsStart = schema.indexOf(passwordResetsMarker);
  assert.ok(repairStart > 0);
  assert.ok(hardeningStart > repairStart);
  assert.ok(publicRecipesStart > hardeningStart);
  assert.ok(ingredientPricesStart > publicRecipesStart);
  assert.ok(ingredientNutritionStart > ingredientPricesStart);
  assert.ok(selfDeleteStart > ingredientNutritionStart);
  assert.ok(oauthConsentStart > selfDeleteStart);
  assert.ok(passwordResetsStart > oauthConsentStart);
  assert.equal(schema.slice(repairStart, repairStart + repair.length), repair);
  assert.equal(schema.slice(repairStart + repair.length, hardeningStart).trim(), '');
  assert.equal(schema.slice(hardeningStart, hardeningStart + hardening.length), hardening);
  assert.equal(schema.slice(hardeningStart + hardening.length, publicRecipesStart).trim(), '');
  assert.equal(schema.slice(publicRecipesStart, publicRecipesStart + publicRecipes.length), publicRecipes);
  assert.equal(schema.slice(publicRecipesStart + publicRecipes.length, ingredientPricesStart).trim(), '');
  assert.equal(schema.slice(ingredientPricesStart, ingredientPricesStart + ingredientPrices.length), ingredientPrices);
  assert.equal(schema.slice(ingredientPricesStart + ingredientPrices.length, ingredientNutritionStart).trim(), '');
  assert.equal(schema.slice(ingredientNutritionStart, ingredientNutritionStart + ingredientNutrition.length), ingredientNutrition);
  assert.equal(schema.slice(ingredientNutritionStart + ingredientNutrition.length, selfDeleteStart).trim(), '');
  assert.equal(
    schema.slice(oauthConsentStart, passwordResetsStart).replaceAll('\r\n', '\n').trim(),
    oauthAndConsent.replaceAll('\r\n', '\n').trim()
  );
  assert.equal(
    schema.slice(passwordResetsStart).replaceAll('\r\n', '\n').trim(),
    passwordResets.replaceAll('\r\n', '\n').trim()
  );
});

test('202612010001 hardening backfills guest_session_id, locks down RPCs, and executes all RPC contracts cleanly', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
    await db.exec(executable(baseline));
    await db.exec(repair);

    const userId = '00000000-0000-4000-8000-000000000101';
    const guestBackfillId = '00000000-0000-4000-8000-000000000102';
    const guestLiveId = '00000000-0000-4000-8000-000000000103';
    const guestExpiredId = '00000000-0000-4000-8000-000000000104';
    const guestMergedOldId = '00000000-0000-4000-8000-000000000105';
    const guestRevokedId = '00000000-0000-4000-8000-000000000106';
    const admin1Id = '00000000-0000-4000-8000-000000000201';
    const admin2Id = '00000000-0000-4000-8000-000000000202';

    await db.query(
      `insert into public.app_users(id,email,display_name,password_hash,role,status) values($1,'user1@example.invalid','User One','hash','user','active')`,
      [userId]
    );
    await db.query(
      `insert into public.guest_sessions(id,token_hash,csrf_token,expires_at,revoked_at) values
        ($1,'guest-hash-backfill','csrf-1',now()+interval '1 day',null),
        ($2,'guest-hash-live','csrf-2',now()+interval '1 day',null),
        ($3,'guest-hash-expired','csrf-3',now()-interval '1 day',null),
        ($4,'guest-hash-merged-old','csrf-4',now()-interval '1 day',now()-interval '12 hours'),
        ($5,'guest-hash-revoked','csrf-5',now()+interval '1 day',now()-interval '1 hour')`,
      [guestBackfillId, guestLiveId, guestExpiredId, guestMergedOldId, guestRevokedId]
    );
    await db.query(
      `insert into public.merge_transactions(guest_session_id,user_id,idempotency_key,status) values($1,$2,'legacy-merge','succeeded')`,
      [guestMergedOldId, userId]
    );

    const legacyRecBackfillId = '00000000-0000-4000-8000-000000000301';
    const legacyRecMalformedId = '00000000-0000-4000-8000-000000000302';
    const legacyRecMissingGuestId = '00000000-0000-4000-8000-000000000303';
    const legacyUserRecId = '00000000-0000-4000-8000-000000000304';
    const expiredGuestRecId = '00000000-0000-4000-8000-000000000305';

    await db.query(
      `insert into public.recommendation_logs(id,user_id,anonymous_id,input_ingredients,preferences,ai_response) values
        ($1,null,$2,'[]','{}','{"recipes":[{"id":"r-backfill","estimatedSavings":1200}]}'),
        ($3,null,'guest:not-a-uuid','[]','{}','{"recipes":[]}'),
        ($4,null,'guest:99999999-9999-4999-8999-999999999999','[]','{}','{"recipes":[]}'),
        ($5,$6,$7,'[]','{}','{"recipes":[]}'),
        ($8,null,$9,'[]','{}','{"recipes":[{"id":"r-exp","estimatedSavings":900}]}')`,
      [
        legacyRecBackfillId,
        `guest:${guestBackfillId}`,
        legacyRecMalformedId,
        legacyRecMissingGuestId,
        legacyUserRecId,
        userId,
        `user-${userId}`,
        expiredGuestRecId,
        `guest:${guestExpiredId}`
      ]
    );
    await db.query(
      `insert into public.menu_selections(guest_session_id,recommendation_id,recipe_id,idempotency_key,recipe_snapshot,estimated_savings)
       values($1,$2,'r-exp','exp-key','{"id":"r-exp","estimatedSavings":900}',900)`,
      [guestExpiredId, expiredGuestRecId]
    );

    await db.exec(hardening);
    await db.exec(hardening); // Safe idempotent replay.

    const backfilled = await db.query('select id, guest_session_id from public.recommendation_logs order by id');
    const backfillById = new Map(backfilled.rows.map((row) => [row.id, row.guest_session_id]));
    assert.equal(backfillById.get(legacyRecBackfillId), guestBackfillId);
    assert.equal(backfillById.get(legacyRecMalformedId), null);
    assert.equal(backfillById.get(legacyRecMissingGuestId), null);
    assert.equal(backfillById.get(legacyUserRecId), null);
    assert.equal(backfillById.get(expiredGuestRecId), guestExpiredId);

    const lockedFunctions = [
      'public.check_database_health()',
      'public.resolve_request_context(text,text,text,timestamptz)',
      'public.ensure_admin_user(uuid,text,text,text,jsonb,timestamptz)',
      'public.admin_update_user_account(uuid,uuid,text,text,timestamptz)',
      'public.get_admin_user_metrics(uuid[])',
      'public.cleanup_expired_sessions(integer,timestamptz)',
      'public.record_recommendation_exposure(uuid,uuid,jsonb,jsonb,jsonb)',
      'public.record_menu_selection(uuid,uuid,uuid,text,text)',
      'public.merge_guest_into_account(uuid,uuid,text)',
      'public.cleanup_expired_guest_sessions(integer)'
    ];

    for (const role of ['anon', 'authenticated']) {
      const tablePrivs = await db.query(
        `select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='public' and c.relkind='r'
            and (not c.relrowsecurity or has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))`,
        [role]
      );
      assert.deepEqual(tablePrivs.rows, []);

      for (const sig of lockedFunctions) {
        const res = await db.query('select has_function_privilege($1, $2, $3) as allowed', [role, sig, 'EXECUTE']);
        assert.equal(res.rows[0].allowed, false, `${role} must not execute ${sig}`);
      }

      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select public.check_database_health()'), (error) => error.code === '42501');
      await assert.rejects(db.query('select public.resolve_request_context(null,null,null,now())'), (error) => error.code === '42501');
      await assert.rejects(db.query('select * from public.ensure_admin_user(gen_random_uuid(),$1,$2,$3)', ['x@example.invalid', 'X', 'h']), (error) => error.code === '42501');
      await assert.rejects(db.query('select public.admin_update_user_account(null,gen_random_uuid(),null,null,now())'), (error) => error.code === '42501');
      await assert.rejects(db.query('select * from public.get_admin_user_metrics(array[]::uuid[])'), (error) => error.code === '42501');
      await assert.rejects(db.query('select public.cleanup_expired_sessions(10,now())'), (error) => error.code === '42501');
      await db.exec('reset role');
    }

    const fnMeta = await db.query(
      `select p.proname, p.prosecdef, p.proconfig
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = any($1)`,
      [[
        'check_database_health',
        'resolve_request_context',
        'ensure_admin_user',
        'admin_update_user_account',
        'get_admin_user_metrics',
        'cleanup_expired_sessions',
        'record_recommendation_exposure',
        'record_menu_selection',
        'merge_guest_into_account',
        'cleanup_expired_guest_sessions'
      ]]
    );
    assert.equal(fnMeta.rows.length, 10);
    for (const row of fnMeta.rows) {
      assert.equal(row.prosecdef, true, `${row.proname} must be security definer`);
      assert.ok(Array.isArray(row.proconfig) && row.proconfig.includes('search_path=pg_catalog, public, pg_temp'), `${row.proname} must pin search_path`);
    }

    await db.exec('set role service_role');

    // 1. check_database_health
    const health = await db.query('select public.check_database_health() as result');
    assert.deepEqual(health.rows[0].result, { ok: true, schema_version: '202612010001' });

    // 2. ensure_admin_user (insert + idempotent upsert by email)
    const ensuredFirst = await db.query(
      `select * from public.ensure_admin_user($1,'Admin1@Example.Invalid','Admin One','hash-1','{"root":true}'::jsonb,now())`,
      [admin1Id]
    );
    assert.equal(ensuredFirst.rows[0].id, admin1Id);
    assert.equal(ensuredFirst.rows[0].role, 'admin');
    assert.equal(ensuredFirst.rows[0].status, 'active');

    const ensuredSecond = await db.query(
      `select * from public.ensure_admin_user($1,'admin1@example.invalid','Admin One Updated','hash-2','{"root":true,"v":2}'::jsonb,now())`,
      ['00000000-0000-4000-8000-000000000299']
    );
    assert.equal(ensuredSecond.rows[0].id, admin1Id);
    assert.equal(ensuredSecond.rows[0].display_name, 'Admin One Updated');
    assert.equal(ensuredSecond.rows[0].password_hash, 'hash-2');

    await db.query(
      `select * from public.ensure_admin_user($1,'admin2@example.invalid','Admin Two','hash-a2','{}'::jsonb,now())`,
      [admin2Id]
    );

    // 3. admin_update_user_account guards + session revocation on suspend
    const notFoundUpdate = await db.query(
      `select public.admin_update_user_account($1,$2,'user',null,now()) as res`,
      [admin1Id, '00000000-0000-4000-8000-000000009999']
    );
    assert.equal(notFoundUpdate.rows[0].res.outcome, 'not_found');

    const selfForbidden = await db.query(
      `select public.admin_update_user_account($1,$1,'user',null,now()) as res`,
      [admin1Id]
    );
    assert.equal(selfForbidden.rows[0].res.outcome, 'self_forbidden');

    const demoteAdmin2 = await db.query(
      `select public.admin_update_user_account($1,$2,'user',null,now()) as res`,
      [admin1Id, admin2Id]
    );
    assert.equal(demoteAdmin2.rows[0].res.outcome, 'updated');
    assert.equal(demoteAdmin2.rows[0].res.user.role, 'user');

    const lastAdmin = await db.query(
      `select public.admin_update_user_account($1,$2,'user',null,now()) as res`,
      [admin2Id, admin1Id]
    );
    assert.equal(lastAdmin.rows[0].res.outcome, 'last_admin');

    await db.query(`select public.admin_update_user_account($1,$2,'admin',null,now())`, [admin1Id, admin2Id]);
    await db.query(`select public.admin_update_user_account($1,$2,null,'suspended',now())`, [admin1Id, admin2Id]);
    const lastActiveAdmin = await db.query(
      `select public.admin_update_user_account($1,$2,null,'suspended',now()) as res`,
      [admin2Id, admin1Id]
    );
    assert.equal(lastActiveAdmin.rows[0].res.outcome, 'last_active_admin');

    await db.query(
      `insert into public.app_user_sessions(user_id,token_hash,csrf_token,expires_at) values
        ($1,'sess-hash-admin1','csrf-a1',now()+interval '1 day'),
        ($1,'sess-hash-expired','csrf-exp',now()-interval '1 hour'),
        ($2,'sess-hash-user1','csrf-u1',now()+interval '1 day')`,
      [admin1Id, userId]
    );
    const suspendUser1 = await db.query(
      `select public.admin_update_user_account($1,$2,null,'suspended',now()) as res`,
      [admin1Id, userId]
    );
    assert.equal(suspendUser1.rows[0].res.outcome, 'updated');
    assert.equal(suspendUser1.rows[0].res.user.status, 'suspended');
    const user1Sessions = await db.query('select * from public.app_user_sessions where user_id = $1', [userId]);
    assert.equal(user1Sessions.rows.length, 0);

    // 4. resolve_request_context (resolves ip_block + session + user + guest independently in one call)
    await db.query(
      `insert into public.ip_blocks(ip_hash,reason,created_by_user_id) values('ip-hash-blocked','abuse',$1)`,
      [admin1Id]
    );
    const ctxBoth = await db.query(
      `select public.resolve_request_context('sess-hash-admin1','guest-hash-live','ip-hash-blocked',now()) as ctx`
    );
    assert.equal(ctxBoth.rows[0].ctx.ip_block.ip_hash, 'ip-hash-blocked');
    assert.equal(ctxBoth.rows[0].ctx.session.token_hash, 'sess-hash-admin1');
    assert.equal(ctxBoth.rows[0].ctx.user.id, admin1Id);
    assert.equal(ctxBoth.rows[0].ctx.guest.id, guestLiveId);

    const ctxExpiredAndRevoked = await db.query(
      `select public.resolve_request_context('sess-hash-expired','guest-hash-revoked','ip-hash-clean',now()) as ctx`
    );
    assert.equal(ctxExpiredAndRevoked.rows[0].ctx.ip_block, null);
    assert.equal(ctxExpiredAndRevoked.rows[0].ctx.session, null);
    assert.equal(ctxExpiredAndRevoked.rows[0].ctx.user, null);
    assert.equal(ctxExpiredAndRevoked.rows[0].ctx.guest, null);

    // 5. recommendation_logs.guest_session_id + selection + merge transfer to user_id
    const liveRecId = '00000000-0000-4000-8000-000000000310';
    await db.query(
      `select public.record_recommendation_exposure($1,$2,'["egg"]'::jsonb,'{}'::jsonb,'{"recipes":[{"id":"r-live","estimatedSavings":4500}]}'::jsonb)`,
      [guestLiveId, liveRecId]
    );
    const createdRec = await db.query('select user_id, guest_session_id, anonymous_id from public.recommendation_logs where id = $1', [liveRecId]);
    assert.equal(createdRec.rows[0].user_id, null);
    assert.equal(createdRec.rows[0].guest_session_id, guestLiveId);
    assert.equal(createdRec.rows[0].anonymous_id, `guest:${guestLiveId}`);

    const selCreated = await db.query(
      `select public.record_menu_selection(null,$1,$2,'r-live','idem-live-1') as res`,
      [guestLiveId, liveRecId]
    );
    assert.equal(selCreated.rows[0].res.outcome, 'created');
    assert.equal(selCreated.rows[0].res.selection.estimated_savings, 4500);

    const selReplayed = await db.query(
      `select public.record_menu_selection(null,$1,$2,'r-live','idem-live-1') as res`,
      [guestLiveId, liveRecId]
    );
    assert.equal(selReplayed.rows[0].res.outcome, 'replayed');

    const selConflict = await db.query(
      `select public.record_menu_selection(null,$1,$2,'r-live','idem-live-other') as res`,
      [guestLiveId, liveRecId]
    );
    assert.equal(selConflict.rows[0].res.outcome, 'conflict');

    await db.query(`select public.merge_guest_into_account($1,$2,'merge-live-1')`, [guestLiveId, admin1Id]);
    const transferredRec = await db.query('select user_id, guest_session_id, anonymous_id from public.recommendation_logs where id = $1', [liveRecId]);
    assert.equal(transferredRec.rows[0].user_id, admin1Id);
    assert.equal(transferredRec.rows[0].guest_session_id, null);
    assert.equal(transferredRec.rows[0].anonymous_id, `user-${admin1Id}`);

    // 6. get_admin_user_metrics (no Cartesian join inflation)
    await db.query(
      `insert into public.pantry_items(user_id,name,stable_id) values
        ($1,'egg','p1'),
        ($1,'milk','p2')`,
      [admin1Id]
    );
    await db.query(
      `insert into public.recommendation_logs(id,user_id,anonymous_id,input_ingredients,preferences,ai_response)
       values(gen_random_uuid(),$1,$2,'[]','{}','{"recipes":[]}')`,
      [admin1Id, `user-${admin1Id}`]
    );
    const metricsRes = await db.query(
      `select user_id, pantry_count, recommendation_count, savings_total
         from public.get_admin_user_metrics($1::uuid[])`,
      [[admin1Id, userId, admin2Id, admin1Id]]
    );
    const metricsByUser = new Map(metricsRes.rows.map((r) => [r.user_id, r]));
    assert.equal(metricsRes.rows.length, 3);
    assert.equal(Number(metricsByUser.get(admin1Id).pantry_count), 2);
    assert.equal(Number(metricsByUser.get(admin1Id).recommendation_count), 2);
    assert.equal(Number(metricsByUser.get(admin1Id).savings_total), 4500);
    assert.equal(Number(metricsByUser.get(userId).pantry_count), 0);
    assert.equal(Number(metricsByUser.get(userId).recommendation_count), 1);
    assert.equal(Number(metricsByUser.get(userId).savings_total), 0);
    assert.equal(Number(metricsByUser.get(admin2Id).pantry_count), 0);
    assert.equal(Number(metricsByUser.get(admin2Id).recommendation_count), 0);
    assert.equal(Number(metricsByUser.get(admin2Id).savings_total), 0);

    // 7. cleanup_expired_sessions cleans expired user sessions + expired/revoked unmerged guests (even with menu_selections) without FK error
    const cleanupRes = await db.query('select public.cleanup_expired_sessions(500, now()) as res');
    assert.equal(cleanupRes.rows[0].res.expired_user_sessions, 1);
    assert.equal(cleanupRes.rows[0].res.expired_guest_sessions, 2);

    const remainingExpired = await db.query('select id from public.guest_sessions where id = any($1::uuid[])', [[guestExpiredId, guestRevokedId]]);
    assert.equal(remainingExpired.rows.length, 0);
    const remainingExpiredLog = await db.query('select id from public.recommendation_logs where id = $1', [expiredGuestRecId]);
    assert.equal(remainingExpiredLog.rows.length, 0);
    const retainedMergedTombstone = await db.query('select id from public.guest_sessions where id = any($1::uuid[])', [[guestMergedOldId, guestLiveId]]);
    assert.equal(retainedMergedTombstone.rows.length, 2);
  } finally {
    await db.close();
  }
});

test('fresh schema.sql bootstrap executes cleanly and passes health check', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
    await db.exec(executable(schema));
    await db.exec('set role service_role');
    const health = await db.query('select public.check_database_health() as result');
    assert.deepEqual(health.rows[0].result, { ok: true, schema_version: '202612010001' });
  } finally {
    await db.close();
  }
});

// 202612020001 공공 레시피 테이블이 RLS로 잠기고 anon/authenticated 권한이 0개이며 service_role만 UPSERT 가능한지 검증한다.
test('202612020001 public_recipes enforces RLS, revokes anon/authenticated privileges, and allows service_role UPSERT', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
    await db.exec(executable(baseline));
    await db.exec(repair);
    await db.exec(hardening);
    await db.exec(publicRecipes);
    await db.exec(publicRecipes); // 멱등 재실행 검증

    for (const role of ['anon', 'authenticated']) {
      const tablePrivs = await db.query(
        `select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='public' and c.relkind='r'
            and (not c.relrowsecurity or has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))`,
        [role]
      );
      assert.deepEqual(tablePrivs.rows, []);

      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.public_recipes'), (error) => error.code === '42501');
      await db.exec('reset role');
    }

    await db.exec('set role service_role');
    await db.query(
      `insert into public.public_recipes (external_id, name, category, cooking_method, cook_time_minutes, steps, nutrition)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
       on conflict (external_id) do update set name = excluded.name, synced_at = now()`,
      ['mfds-100', '애호박새우젓볶음', '반찬', '볶기', 12, '["1단계","2단계","3단계"]', '{"calories":120}']
    );
    await db.query(
      `insert into public.public_recipes (external_id, name, category, cooking_method, cook_time_minutes, steps, nutrition)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
       on conflict (external_id) do update set name = excluded.name, synced_at = now()`,
      ['mfds-100', '애호박새우젓볶음(수정)', '반찬', '볶기', 12, '["1단계","2단계","3단계"]', '{"calories":125}']
    );
    const rows = await db.query('select external_id, name, nutrition from public.public_recipes');
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0].name, '애호박새우젓볶음(수정)');
  } finally {
    await db.close();
  }
});

// 202612020002 식재료 시세 테이블이 RLS로 잠기고 anon/authenticated 권한이 0개이며 service_role UPSERT 시 행 수가 늘어나지 않고 덮어써지는지 검증한다.
test('202612020002 ingredient_prices enforces RLS, revokes anon/authenticated privileges, and overwrites on UPSERT', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
    await db.exec(executable(baseline));
    await db.exec(repair);
    await db.exec(hardening);
    await db.exec(publicRecipes);
    await db.exec(ingredientPrices);
    await db.exec(ingredientPrices); // 멱등 재실행 검증

    for (const role of ['anon', 'authenticated']) {
      const tablePrivs = await db.query(
        `select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='public' and c.relkind='r'
            and (not c.relrowsecurity or has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))`,
        [role]
      );
      assert.deepEqual(tablePrivs.rows, []);

      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.ingredient_prices'), (error) => error.code === '42501');
      await db.exec('reset role');
    }

    await db.exec('set role service_role');
    await db.query(
      `insert into public.ingredient_prices (ingredient_key, ingredient_name, aliases, category, unit_label, retail_price_krw, prev_week_price_krw, change_rate_pct, serving_cost_krw, shopping_item_id, source_api, price_date)
       values ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       on conflict (ingredient_key) do update set
         retail_price_krw = excluded.retail_price_krw,
         prev_week_price_krw = excluded.prev_week_price_krw,
         change_rate_pct = excluded.change_rate_pct,
         serving_cost_krw = excluded.serving_cost_krw,
         synced_at = now()`,
      ['food-eggs', '계란', '["달걀","특란"]', '축산물', '특란 30구', 7200, 7200, 0, 480, 'food-eggs', 'kamis_daily_price', '2026-12-01']
    );
    await db.query(
      `insert into public.ingredient_prices (ingredient_key, ingredient_name, aliases, category, unit_label, retail_price_krw, prev_week_price_krw, change_rate_pct, serving_cost_krw, shopping_item_id, source_api, price_date)
       values ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       on conflict (ingredient_key) do update set
         retail_price_krw = excluded.retail_price_krw,
         prev_week_price_krw = excluded.prev_week_price_krw,
         change_rate_pct = excluded.change_rate_pct,
         serving_cost_krw = excluded.serving_cost_krw,
         synced_at = now()`,
      ['food-eggs', '계란', '["달걀","특란"]', '축산물', '특란 30구', 6900, 7200, -4.17, 460, 'food-eggs', 'kamis_daily_price', '2026-12-02']
    );

    const rows = await db.query('select ingredient_key, retail_price_krw, change_rate_pct, serving_cost_krw from public.ingredient_prices');
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0].ingredient_key, 'food-eggs');
    assert.equal(rows.rows[0].retail_price_krw, 6900);
    assert.equal(Number(rows.rows[0].change_rate_pct), -4.17);
    assert.equal(rows.rows[0].serving_cost_krw, 460);
  } finally {
    await db.close();
  }
});

// 202612020003 영양·소비기한 테이블 RLS 잠금, cleanup_old_unselected_exposures RPC 권한 잠금 및 미선택 오래된 추천 로그 배치 정리 안전성을 검증한다.
test('202612020003 ingredient_nutrition and cleanup_old_unselected_exposures enforce security and preserve selected or recent logs', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
    await db.exec(executable(baseline));
    await db.exec(repair);
    await db.exec(hardening);
    await db.exec(publicRecipes);
    await db.exec(ingredientPrices);
    await db.exec(ingredientNutrition);
    await db.exec(ingredientNutrition); // 멱등 재실행 검증

    for (const role of ['anon', 'authenticated']) {
      const tablePrivs = await db.query(
        `select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='public' and c.relkind='r'
            and (not c.relrowsecurity or has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))`,
        [role]
      );
      assert.deepEqual(tablePrivs.rows, []);

      const fnAllowed = await db.query(
        'select has_function_privilege($1, $2, $3) as allowed',
        [role, 'public.cleanup_old_unselected_exposures(integer,integer,timestamptz)', 'EXECUTE']
      );
      assert.equal(fnAllowed.rows[0].allowed, false, `${role} must not execute cleanup_old_unselected_exposures`);

      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.ingredient_nutrition'), (error) => error.code === '42501');
      await assert.rejects(
        db.query('select public.cleanup_old_unselected_exposures(30, 500, now())'),
        (error) => error.code === '42501'
      );
      await db.exec('reset role');
    }

    const fnMeta = await db.query(
      `select p.proname, p.prosecdef, p.proconfig
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'cleanup_old_unselected_exposures'`
    );
    assert.equal(fnMeta.rows.length, 1);
    assert.equal(fnMeta.rows[0].prosecdef, true);
    assert.ok(
      Array.isArray(fnMeta.rows[0].proconfig) &&
        fnMeta.rows[0].proconfig.includes('search_path=pg_catalog, public, pg_temp')
    );

    await db.exec('set role service_role');

    // 1) ingredient_nutrition UPSERT 멱등성 검증
    await db.query(
      `insert into public.ingredient_nutrition (
         ingredient_key, food_code, ingredient_name, aliases, category,
         serving_size_g, calories_kcal, carbs_g, protein_g, fat_g, sodium_mg,
         storage_method, recommended_shelf_life_days, storage_tip, source_api
       )
       values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       on conflict (ingredient_key) do update set
         calories_kcal = excluded.calories_kcal,
         recommended_shelf_life_days = excluded.recommended_shelf_life_days,
         synced_at = now()`,
      ['food-tofu', 'D0001', '두부', '["찌개용두부"]', '콩·두부류', 100, 84, 2.3, 9.3, 4.8, 5, 'refrigerated', 4, '물에 담가 냉장 보관', 'mfds_food_nutr']
    );
    await db.query(
      `insert into public.ingredient_nutrition (
         ingredient_key, food_code, ingredient_name, aliases, category,
         serving_size_g, calories_kcal, carbs_g, protein_g, fat_g, sodium_mg,
         storage_method, recommended_shelf_life_days, storage_tip, source_api
       )
       values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       on conflict (ingredient_key) do update set
         calories_kcal = excluded.calories_kcal,
         recommended_shelf_life_days = excluded.recommended_shelf_life_days,
         synced_at = now()`,
      ['food-tofu', 'D0001', '두부', '["찌개용두부"]', '콩·두부류', 100, 86, 2.3, 9.3, 4.8, 5, 'refrigerated', 4, '물에 담가 냉장 보관', 'mfds_food_nutr']
    );
    const nutRows = await db.query('select ingredient_key, calories_kcal, recommended_shelf_life_days from public.ingredient_nutrition');
    assert.equal(nutRows.rows.length, 1);
    assert.equal(Number(nutRows.rows[0].calories_kcal), 86);
    assert.equal(nutRows.rows[0].recommended_shelf_life_days, 4);

    // 2) cleanup_old_unselected_exposures 용량 보호 정리 검증:
    //    - 35일 지난 미선택 로그: 삭제되어야 함
    //    - 35일 지났지만 menu_selections로 선택된 로그: 반드시 보존되어야 함
    //    - 5일 전 최근 미선택 로그: 반드시 보존되어야 함
    const userId = '00000000-0000-4000-8000-000000000701';
    const oldUnselectedId = '00000000-0000-4000-8000-000000000801';
    const oldSelectedId = '00000000-0000-4000-8000-000000000802';
    const recentUnselectedId = '00000000-0000-4000-8000-000000000803';

    await db.query(
      `insert into public.app_users(id, email, display_name, password_hash)
       values ($1, 'quota-guard@example.invalid', 'Quota Guard', 'hash')`,
      [userId]
    );
    await db.query(
      `insert into public.recommendation_logs(id, user_id, anonymous_id, input_ingredients, preferences, ai_response, created_at) values
        ($1, $4, $5, '["두부"]'::jsonb, '{}'::jsonb, '{"recipes":[]}'::jsonb, now() - interval '35 days'),
        ($2, $4, $5, '["계란"]'::jsonb, '{}'::jsonb, '{"recipes":[{"id":"r-keep"}]}'::jsonb, now() - interval '35 days'),
        ($3, $4, $5, '["대파"]'::jsonb, '{}'::jsonb, '{"recipes":[]}'::jsonb, now() - interval '5 days')`,
      [oldUnselectedId, oldSelectedId, recentUnselectedId, userId, `user-${userId}`]
    );
    await db.query(
      `insert into public.menu_selections(user_id, recommendation_id, recipe_id, idempotency_key, recipe_snapshot, estimated_savings)
       values ($1, $2, 'r-keep', 'keep-old-selected', '{"id":"r-keep"}'::jsonb, 5000)`,
      [userId, oldSelectedId]
    );

    const cleaned = await db.query('select public.cleanup_old_unselected_exposures(30, 500, now()) as deleted_count');
    assert.equal(cleaned.rows[0].deleted_count, 1);

    const remainingLogs = await db.query('select id from public.recommendation_logs order by id');
    assert.deepEqual(
      remainingLogs.rows.map((row) => row.id),
      [oldSelectedId, recentUnselectedId]
    );
  } finally {
    await db.close();
  }
});

// 202612270001 간편로그인 연동 테이블 RLS 잠금, password_hash NULL 허용, 동의 증빙 컬럼 및 delete_user_account 연쇄 삭제를 검증한다.
test('202612270001 user_oauth_identities and consent audit enforce RLS and cascade delete via delete_user_account', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
    await db.exec(executable(baseline));
    await db.exec(repair);
    await db.exec(hardening);
    await db.exec(publicRecipes);
    await db.exec(ingredientPrices);
    await db.exec(ingredientNutrition);
    await db.exec(selfDeleteAndBreach);
    await db.exec(oauthAndConsent);
    await db.exec(oauthAndConsent); // 멱등 재실행 검증

    for (const role of ['anon', 'authenticated']) {
      const tablePrivs = await db.query(
        `select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='public' and c.relkind='r'
            and (not c.relrowsecurity or has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))`,
        [role]
      );
      assert.deepEqual(tablePrivs.rows, []);

      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.user_oauth_identities'), (error) => error.code === '42501');
      await assert.rejects(db.query("select public.delete_user_account('00000000-0000-4000-8000-000000000901')"), (error) => error.code === '42501');
      await db.exec('reset role');
    }

    await db.exec('set role service_role');
    const socialUserId = '00000000-0000-4000-8000-000000000901';
    await db.query(
      `insert into public.app_users(id, email, display_name, password_hash, privacy_consent_at, privacy_consent_version, age_confirmed_at, signup_provider)
       values ($1, 'oauth-sql@example.invalid', 'OAuth User', null, now(), '2026-12-27', now(), 'google')`,
      [socialUserId]
    );
    await db.query(
      `insert into public.user_oauth_identities(user_id, provider, provider_user_id, provider_email, provider_display_name)
       values ($1, 'google', 'g-sub-1', 'oauth-sql@example.invalid', 'OAuth User')`,
      [socialUserId]
    );
    const del = await db.query('select public.delete_user_account($1) as res', [socialUserId]);
    assert.equal(del.rows[0].res.outcome, 'deleted');
    assert.equal((await db.query('select * from public.user_oauth_identities where user_id = $1', [socialUserId])).rows.length, 0);
    assert.equal((await db.query('select * from public.app_users where id = $1', [socialUserId])).rows.length, 0);
  } finally {
    await db.close();
  }
});

// 202612270002 비밀번호 재설정 토큰 해시 테이블 RLS 잠금 및 delete_user_account 연쇄 삭제를 검증한다.
test('202612270002 user_password_resets enforces RLS and cascade delete via delete_user_account', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
    await db.exec(executable(baseline));
    await db.exec(repair);
    await db.exec(hardening);
    await db.exec(publicRecipes);
    await db.exec(ingredientPrices);
    await db.exec(ingredientNutrition);
    await db.exec(selfDeleteAndBreach);
    await db.exec(oauthAndConsent);
    await db.exec(passwordResets);
    await db.exec(passwordResets); // 멱등 재실행 검증

    for (const role of ['anon', 'authenticated']) {
      const tablePrivs = await db.query(
        `select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='public' and c.relkind='r'
            and (not c.relrowsecurity or has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))`,
        [role]
      );
      assert.deepEqual(tablePrivs.rows, []);

      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.user_password_resets'), (error) => error.code === '42501');
      await db.exec('reset role');
    }

    await db.exec('set role service_role');
    const resetUserId = '00000000-0000-4000-8000-000000000902';
    await db.query(
      `insert into public.app_users(id, email, display_name, password_hash)
       values ($1, 'reset-sql@example.invalid', 'Reset User', 'hash')`,
      [resetUserId]
    );
    await db.query(
      `insert into public.user_password_resets(user_id, token_hash, expires_at)
       values ($1, 'sha256-hash-sample', now() + interval '30 minutes')`,
      [resetUserId]
    );
    const del = await db.query('select public.delete_user_account($1) as res', [resetUserId]);
    assert.equal(del.rows[0].res.outcome, 'deleted');
    assert.equal((await db.query('select * from public.user_password_resets where user_id = $1', [resetUserId])).rows.length, 0);
  } finally {
    await db.close();
  }
});
