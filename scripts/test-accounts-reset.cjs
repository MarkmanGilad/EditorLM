// Real PostgreSQL rehearsal of the one-time, owner-approved beta replacement.
// Only its own randomly named localhost database is created/dropped. No Docker.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync, readdirSync, existsSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { spawn } = require('node:child_process');
const { prepareBetaReset, PUBLICATION_TIME } = require('./prepare-accounts-beta-reset.cjs');
const root = resolve(__dirname, '..');
const psql = process.env.EDITORLM_TEST_PSQL || join(root, '.test-postgres/pgsql/bin/psql.exe');
const port = Number(process.env.EDITORLM_TEST_PGPORT || 55439);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || !existsSync(psql)) throw Error('Configure a local test psql executable and port');
const database = `editorlm_reset_test_${randomBytes(8).toString('hex')}`;
let assertions = 0;
const quote = value => "'" + value.replaceAll("'", "''") + "'";
function sql(statement, db = database, singleBatch = false) {
  return new Promise((accept, reject) => {
    const child = spawn(psql, ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', db], {
      windowsHide: true, cwd: root, env: { ...process.env, PGCLIENTENCODING: 'UTF8', PGCONNECT_TIMEOUT: '5', PGPASSWORD: '' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    const timeout = setTimeout(() => child.kill(), 30000);
    child.stdout.on('data', chunk => stdout += chunk);
    child.stderr.on('data', chunk => stderr += chunk);
    child.stdin.on('error', () => {});
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('close', code => { clearTimeout(timeout); code === 0 ? accept(stdout.trim()) : reject(Error(stderr.trim() || `psql exit ${code}`)); });
    // \gexec sends its field as one complete query, unlike psql's ordinary
    // per-statement stdin execution. Exercise a dashboard-like whole batch too.
    if (singleBatch && statement.includes('$editorlm_test_batch$')) throw Error('test delimiter collision');
    child.stdin.end(singleBatch ? `select $editorlm_test_batch$${statement}$editorlm_test_batch$\n\\gexec\n` : statement);
  });
}
const check = async (name, fn) => { await fn(); process.stdout.write(`ok ${++assertions} - ${name}\n`); };
async function main() {
  const reset = await prepareBetaReset(root);
  await sql(`do $$ begin
    if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
    if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
    if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
    if not exists(select 1 from pg_roles where rolname='editorlm_account_web') then create role editorlm_account_web nologin; end if;
  end $$; create database ${database};`, 'postgres');
  try {
    await sql(`create schema auth;
      create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
      create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
      grant usage on schema auth to anon, authenticated, service_role;
      create table auth.provider_fixture(id text primary key); insert into auth.provider_fixture values ('keep-auth');
      create schema storage; create table storage.provider_fixture(id text primary key); insert into storage.provider_fixture values ('keep-storage');
      create schema unrelated_fixture; create table unrelated_fixture.keep(id text primary key); insert into unrelated_fixture.keep values ('keep-unrelated');`);
    for (const name of readdirSync(join(root, 'gateway/supabase/migrations')).sort()) {
      if (name.endsWith('.sql') && name <= '202609040001_editorlm_capabilities.sql') {
        await sql(readFileSync(join(root, 'gateway/supabase/migrations', name), 'utf8'));
      }
    }
    for (const release of reset.manifest.baseline.releases) {
      const envelope = readFileSync(join(root, 'gateway/skill-service/capability-releases', release.id, release.version, 'envelope.json'), 'utf8');
      await sql(`insert into public.capability_releases(capability_id, version, status, signed_envelope, published_at)
        values (${quote(release.id)}, ${quote(release.version)}, 'published', ${quote(envelope)}::jsonb, '${PUBLICATION_TIME}');`);
    }
    await sql(`insert into public.editorlm_invites(email, allowance_tokens) values
      ('reset-one@example.invalid', 2000000), ('reset-two@example.invalid', 2000000), ('reset-three@example.invalid', 2000000);`);
    const stateQuery = readFileSync(join(root, 'scripts/accounts-reset-state-check.sql'), 'utf8');
    const inspectState = async () => JSON.parse(await sql(`begin read only;
      select row_to_json(state) from (${stateQuery.trim().replace(/;$/, '')}) state; rollback;`));
    await check('post-failure diagnostic executes read-only against the old schema', async () => {
      const state = await inspectState();
      assert.equal(state.auth_users, 0);
      assert.equal(state.public_table_count, 11);
      assert.equal(state.new_account_identity_column, 0);
      assert.equal(state.baseline_receipt, null);
      assert.equal(state.replacement_receipt, null);
      assert.deepEqual(state.auth_triggers, [{ name: 'on_auth_user_created', enabled: 'O' }]);
    });
    const before = await sql(`select md5(jsonb_agg(to_jsonb(r) order by capability_id)::text) from public.capability_releases r`);
    const oldIntact = async () => {
      assert.equal(await sql('select count(*) from public.editorlm_invites'), '3');
      assert.equal(await sql('select count(*) from auth.users'), '0');
      assert.equal(await sql("select count(*) from pg_namespace where nspname in ('editorlm_private','editorlm_web')"), '0');
      assert.equal(await sql("select count(*) from pg_tables where schemaname='public'"), '11');
      assert.equal(await sql("select count(*) from pg_trigger where tgrelid='auth.users'::regclass and not tgisinternal and tgname='on_auth_user_created' and tgenabled='O'"), '1');
      assert.equal(await sql('select md5(jsonb_agg(to_jsonb(r) order by capability_id)::text) from public.capability_releases r'), before);
    };
    // Put each synthetic state change inside the SAME transaction as the reset.
    // ON_ERROR_STOP closes the connection and rolls both changes back together.
    const refuses = async (mutation, error) => {
      assert.ok(reset.sql.includes('begin;\n'));
      const changed = reset.sql.replace('begin;\n', () => `begin;\n${mutation}\n`);
      await assert.rejects(sql(changed, database, true), error);
      await oldIntact();
    };
    await check('late failure restores all old objects, invitations, trigger and immutable releases', async () => {
      const broken = reset.sql.replace('create table editorlm_private.beta_reset_installation (', () => "do $$ begin raise exception 'synthetic_late_reset_failure'; end $$;\ncreate table editorlm_private.beta_reset_installation (");
      await assert.rejects(sql(broken, database, true), /ERROR:\s+synthetic_late_reset_failure\r?\n/);
      await oldIntact();
    });
    for (const [name, mutation, error] of [
      ['new Auth user', "insert into auth.users(id,email) values ('88000000-0000-4000-8000-000000000001','reset-new@example.invalid');", /beta_reset_requires_empty_auth/],
      ['invitation count change', "insert into public.editorlm_invites(email,allowance_tokens) values ('fourth@example.invalid',2000000);", /beta_reset_invitation_count_changed/],
      ['unexpected relation', 'create table public.unexpected_fixture(id integer);', /beta_reset_relation_inventory_changed/],
      ['unexpected function', 'create function public.unexpected_fixture() returns integer language sql as $$ select 1 $$;', /beta_reset_function_inventory_changed/],
      ['unexpected domain', 'create domain public.unexpected_fixture as text;', /beta_reset_type_inventory_changed/],
      ['disabled Auth trigger', 'alter table auth.users disable trigger on_auth_user_created;', /beta_reset_auth_trigger_changed/],
      ['additional Auth trigger', 'create trigger unexpected_fixture after insert on auth.users for each row execute function public.create_editorlm_account_for_user();', /beta_reset_auth_trigger_changed/],
      ['changed model pricing', 'update public.embedding_service_config set input_microusd_per_million_tokens=1;', /beta_reset_configuration_changed/],
      ['inactive catalog entry', "update public.capability_catalog set active=false where capability_id='medical.il-disability';", /beta_reset_catalog_changed/],
      ['missing core-included OCR catalog entry', "delete from public.capability_catalog where capability_id='ocr.heb';", /beta_reset_catalog_changed/],
      ['revoked published package', "update public.capability_releases set status='revoked', revoked_at=now() where capability_id='medical.il-disability';", /beta_reset_publication_changed/],
      ['restricted package', "update public.capability_releases set status='restricted' where capability_id='editorlm.core';", /beta_reset_publication_changed/],
      ['extra published release', "insert into public.capability_releases select capability_id, '1.4.1', status, signed_envelope, published_at, revoked_at from public.capability_releases where capability_id='editorlm.core';", /beta_reset_publication_changed/],
      ['unrelated dependent view', 'create view unrelated_fixture.keep_view as select * from public.editorlm_invites;', /cannot drop .*because other objects depend/],
      ['unsafe account-web Auth permission', 'grant select on auth.users to editorlm_account_web;', /baseline_account_web_auth_access_unsafe/],
    ]) await check(`replacement refuses ${name} without changing old data`, () => refuses(mutation, error));
    await check('changed release bytes, timestamps or a missing package refuse replacement', async () => {
      for (const mutation of [
        "update public.capability_releases set signed_envelope=jsonb_set(signed_envelope,'{sha256}','\"changed\"') where capability_id='editorlm.core';",
        "update public.capability_releases set published_at=now() where capability_id='editorlm.core';",
        "delete from public.capability_releases where capability_id='editorlm.core';",
      ]) await refuses(`alter table public.capability_releases disable trigger guard_editorlm_capability_release;
        ${mutation}
        alter table public.capability_releases enable trigger guard_editorlm_capability_release;`, /beta_reset_publication_changed/);
    });
    await check('account or pending-request rows block replacement even with empty Auth', async () => {
      // The real FK prevents orphans; disable only in this rolled-back fixture
      // to exercise the additional data guard independently of the Auth guard.
      await refuses(`set local session_replication_role=replica;
        insert into public.editorlm_accounts(id) values ('88000000-0000-4000-8000-000000000002');
        insert into public.embedding_requests(account_id,request_id,chunk_count,reserved_tokens) values
          ('88000000-0000-4000-8000-000000000002','88000000-0000-4000-8000-000000000003',1,100);
        set local session_replication_role=origin;`, /beta_reset_account_data_present/);
    });
    await check('complete reset commits once under concurrent attempts and preserves provider objects and releases', async () => {
      const outcomes = await Promise.allSettled([sql(reset.sql, database, true), sql(reset.sql, database, true)]);
      assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
      assert.equal(outcomes.find(result => result.status === 'fulfilled').value.split(/\r?\n/).at(-1),
        `editorlm_beta_replaced|${reset.manifest.sourceSha256}|0|0|0|5|f`);
      assert.match(outcomes.find(result => result.status === 'rejected').reason.message, /beta_reset_already_installed_or_wrong_schema/);
      assert.equal(await sql('select source_sha256 from editorlm_private.beta_reset_installation'), reset.manifest.sourceSha256);
      assert.equal(await sql('select source_sha256 from editorlm_private.baseline_installation'), reset.manifest.baseline.sourceSha256);
      assert.equal(await sql('select discarded_invitation_count from editorlm_private.beta_reset_installation'), '3');
      assert.equal(await sql('select md5(jsonb_agg(to_jsonb(r) order by capability_id)::text) from public.capability_releases r'), before);
      assert.equal(await sql('select id from auth.provider_fixture'), 'keep-auth');
      assert.equal(await sql('select id from storage.provider_fixture'), 'keep-storage');
      assert.equal(await sql('select id from unrelated_fixture.keep'), 'keep-unrelated');
      assert.equal(await sql('select count(*) from public.capability_catalog'), '7');
      const state = await inspectState();
      assert.equal(state.baseline_receipt, 'editorlm_private.baseline_installation');
      assert.equal(state.replacement_receipt, 'editorlm_private.beta_reset_installation');
      assert.equal(state.new_account_identity_column, 1);
      for (const table of ['auth.users', 'public.editorlm_invites', 'public.editorlm_accounts', 'public.credit_ledger', 'public.editorlm_admins']) {
        assert.equal(await sql(`select count(*) from ${table}`), '0');
      }
      assert.equal(await sql(`select not signup_enabled and not grants_enabled and not checkout_enabled and not provider_paused
        and signup_grant_tokens=2000000 and absorbed_weekly_limit_microusd is null and provider_daily_limit_microusd is null
        from public.embedding_service_config`), 't');
    });
    await check('reset replay is refused and installation receipts remain private', async () => {
      await assert.rejects(sql(reset.sql, database, true), /beta_reset_already_installed_or_wrong_schema/);
      for (const role of ['anon', 'authenticated', 'service_role', 'editorlm_account_web']) {
        await assert.rejects(sql(`begin; set local role ${role}; select * from editorlm_private.beta_reset_installation; rollback;`), /permission denied/);
      }
      assert.equal(await sql('select source_sha256 from editorlm_private.beta_reset_installation'), reset.manifest.sourceSha256);
    });
    await check('read-only hosted verification checks the exact receipts, releases and disabled beta defaults', async () => {
      const historicalVerification = readFileSync(join(root, 'scripts/accounts-reset-verification.sql'), 'utf8').trim().replace(/;$/, '');
      // The operator SQL pins the September 5 handoff. Current generators have
      // different receipts; keep the production SQL frozen and bind only this
      // disposable test's positive fixture to the freshly generated manifests.
      const receipts = {
        replacement_receipt_matches: reset.manifest.sourceSha256,
        baseline_receipt_matches: reset.manifest.baseline.sourceSha256,
      };
      let receiptCount = 0;
      const verification = historicalVerification.replace(/'[a-f0-9]{64}' as (replacement_receipt_matches|baseline_receipt_matches)/g,
        (_, name) => { receiptCount++; return `${quote(receipts[name])} as ${name}`; });
      assert.equal(receiptCount, 2);
      const historical = JSON.parse(await sql(`begin; set transaction read only;
        select row_to_json(verification) from (${historicalVerification}) verification; rollback;`));
      if (verification !== historicalVerification) {
        assert.equal(historical.status, 'review_required', 'Historical operator receipts must reject a different generated handoff');
        assert.equal(historical.replacement_receipt_matches && historical.baseline_receipt_matches, false);
      }
      const inspect = async (mutation = '') => JSON.parse(await sql(`begin; ${mutation}
        set transaction read only;
        select row_to_json(verification) from (${verification}) verification; rollback;`));
      const result = await inspect();
      assert.equal(result.status, 'verified');
      for (const [key, value] of Object.entries(result)) if (key !== 'status') assert.equal(value, true);
      // Separate transaction changes are rolled back, not applied to any live DB.
      for (const [mutation, failedCheck] of [
        ["update editorlm_private.beta_reset_installation set source_sha256=repeat('0',64);", 'replacement_receipt_matches'],
        ['update public.embedding_service_config set signup_enabled=true;', 'beta_settings_correct'],
        ["update public.capability_releases set status='revoked',revoked_at=now() where capability_id='medical.il-disability';", 'signed_packages_preserved'],
      ]) {
        // Cannot SET TRANSACTION READ ONLY after a write; the verification itself
        // is already independently tested in a read-only transaction above.
        const altered = JSON.parse(await sql(`begin; ${mutation}
          select row_to_json(verification) from (${verification}) verification; rollback;`));
        assert.equal(altered.status, 'review_required');
        assert.equal(altered[failedCheck], false);
      }
    });
    process.stdout.write(`PASS ${assertions} real PostgreSQL beta replacement checks.\n`);
  } finally {
    await sql(`drop database ${database}`, 'postgres');
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
