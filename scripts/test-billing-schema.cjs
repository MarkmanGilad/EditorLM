// An actual dump/restore rehearsal, restricted by the parent runner to random
// localhost databases. All account rows are synthetic, never an operator backup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { prepareBillingSchema, REQUEST_ADDITIONS, BILLING_MODULES, AUTH_TRIAL_GATE, LEGACY_GRANT_GATE } = require('./prepare-billing-schema.cjs');
const { prepareAdministratorAccess, MODULE: ADMINISTRATOR_MODULE } = require('./prepare-administrator-access.cjs');
const { MODULE: DASHBOARD_MODULE } = require('./prepare-admin-user-dashboard.cjs');
const { MODULE: SUPPORT_MODULE } = require('./prepare-support-reports.cjs');

async function testBillingSchema({ sql, database, baseline, postgresTool, pgDump, pgRestore, check }) {
  assert.match(database, /^editorlm_billing_test_[a-f0-9]{16}$/);
  const source = `${database}_before_billing`, restored = `${database}_billing_restore`;
  const directory = fs.mkdtempSync(join(tmpdir(), 'editorlm-billing-rehearsal-'));
  const backup = join(directory, 'synthetic.dump');
  const created = [];
  const root = resolve(__dirname, '..');
  const modules = BILLING_MODULES.map(name => fs.readFileSync(join(root, 'gateway/supabase/baseline', name), 'utf8').replace(/\r\n/g, '\n'));
  // Keep the shipped billing-plans-001 payload immutable. The later function
  // update is a separate handoff, stripped from the pre-billing fixture too.
  modules.push(fs.readFileSync(join(root, 'gateway/supabase/baseline', ADMINISTRATOR_MODULE), 'utf8').replace(/\r\n/g, '\n'));
  modules.push(fs.readFileSync(join(root, 'gateway/supabase/baseline', DASHBOARD_MODULE), 'utf8').replace(/\r\n/g, '\n'));
  // Later separate handoffs re-declare the web-record discriminator; strip them from the pre-billing fixture.
  modules.push(fs.readFileSync(join(root, 'gateway/supabase/baseline', SUPPORT_MODULE), 'utf8').replace(/\r\n/g, '\n'));
  const previous = [...modules, LEGACY_GRANT_GATE, ...REQUEST_ADDITIONS, AUTH_TRIAL_GATE].reduce((text, addition) => text.replace(addition, ''), baseline.sql)
    .replace(/^insert into editorlm_private\.schema_updates[^\n]*\n/m, '');
  assert.ok(!previous.includes('create table public.editorlm_plans'));
  const update = await prepareBillingSchema(baseline.manifest.sourceSha256);
  const fingerprint = fs.readFileSync(join(root, 'scripts/accounts-restore-fingerprint.sql'), 'utf8');
  const inspect = async name => JSON.parse(await sql(fingerprint, name));
  const account = '99000000-0000-4000-8000-000000000001';
  try {
    for (const name of [source, restored]) { await sql(`create database ${name}`, 'postgres'); created.push(name); }
    await sql(`create schema auth;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
      create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
      grant usage on schema auth to anon,authenticated,service_role;`, source);
    // Pre-billing modules intentionally remain in the repository; strip only
    // the reviewed new module/gates to seed the earlier contract and its receipt.
    await sql(previous, source);
    await sql(`update public.embedding_service_config set signup_enabled=true,grants_enabled=true;
      insert into auth.users values('${account}','upgrade-fixture@example.invalid',now());
      begin; set local role service_role; set local "request.jwt.claims"='{"role":"service_role"}';
      select public.reserve_embedding_request('${account}','99000000-0000-4000-8000-000000000002',50,1,repeat('a',64)); commit;`, source);
    const before = await inspect(source);
    await postgresTool(pgDump, ['--format=custom', `--file=${backup}`, `--dbname=${source}`]);
    await postgresTool(pgRestore, ['--exit-on-error', `--dbname=${restored}`, backup]);
    await check('billing schema rehearsal restores pre-update data and rejects mismatched baseline or altered functions', async () => {
      assert.deepEqual(await inspect(restored), before);
      const wrong = await prepareBillingSchema('0'.repeat(64));
      await assert.rejects(sql(wrong.sql, restored), /billing_baseline_mismatch/);
      assert.deepEqual(await inspect(restored), before);
      await sql("create or replace function public.authorize_capability_transport_request() returns text language sql as $$ select 'allowed'::text $$", restored);
      await assert.rejects(sql(update.sql, restored), /billing_source_function_changed/);
      const definition = before.find(row => row.kind === 'function' && row.item.startsWith('public.authorize_capability_transport_request(')).value.definition;
      await sql(definition, restored);
    });
    await check('billing update rolls back a late error and preserves existing rows, balances, Auth and packages', async () => {
      const broken = update.sql.replace("  insert into editorlm_private.schema_updates(id,content_sha256,installed_by)",
        "  raise exception 'billing_synthetic_failure';\n  insert into editorlm_private.schema_updates(id,content_sha256,installed_by)");
      await assert.rejects(sql(broken, restored), /billing_synthetic_failure/);
      assert.deepEqual(await inspect(restored), before);
      await sql(update.sql, restored);
      const after = await inspect(restored);
      // New configuration metadata is the sole addition to an existing row.
      // No existing credit/account/Auth row or sequence may change.
      for (const old of before.filter(row => ['table', 'sequence'].includes(row.kind))) {
        const current = structuredClone(after.find(row => row.kind === old.kind && row.item === old.item));
        if (old.item === 'public.embedding_service_config') {
          current.value = JSON.parse(await sql(`begin; set local timezone='UTC'; select jsonb_build_object('rows',count(*),'sha256',
            encode(sha256(convert_to(coalesce(string_agg((to_jsonb(t)-'legacy_entitlement_fallback_enabled'-'default_trial_plan_id'-'web_trial_mode'-'trial_terms_version'-'trial_privacy_version')::text,E'\\n'
              order by (to_jsonb(t)-'legacy_entitlement_fallback_enabled'-'default_trial_plan_id'-'web_trial_mode'-'trial_terms_version'-'trial_privacy_version')::text collate "C"),''),'UTF8')),'hex'))
            from public.embedding_service_config t; commit;`, restored));
        }
        assert.deepEqual(current, old);
      }
      assert.deepEqual(await inspect(source), before);
    });
    await check('billing update replays without writes, rejects changed content and matches a fresh schema', async () => {
      const after = await inspect(restored);
      await sql(update.sql, restored);
      assert.deepEqual(await inspect(restored), after);
      const changed = update.sql.replaceAll(update.manifest.contentSha256, 'f'.repeat(64));
      await assert.rejects(sql(changed, restored), /billing_update_content_changed/);
      await sql((await prepareAdministratorAccess(root)).sql, restored);
      await sql((await require('./prepare-admin-user-dashboard.cjs').prepareAdminUserDashboard(root)).sql, restored);
      await sql((await require('./prepare-support-reports.cjs').prepareSupportReports(root)).sql, restored);
      const schema = rows => rows.filter(row => !['table', 'sequence'].includes(row.kind));
      assert.deepEqual(schema(await inspect(restored)), schema(await inspect(database)));
      assert.equal(await sql(`select count(*) from public.editorlm_plan_assignments`, restored), '0');
      assert.equal(await sql(`select allowance_tokens||':'||used_tokens||':'||reserved_tokens from public.embedding_entitlements where account_id='${account}'`, restored), '2000000:0:50');
    });
  } finally {
    for (const name of created.reverse()) await sql(`drop database ${name}`, 'postgres');
    const target = resolve(directory), tempRoot = resolve(tmpdir());
    assert.ok(target.startsWith(tempRoot + require('node:path').sep) && require('node:path').basename(target).startsWith('editorlm-billing-rehearsal-'));
    fs.rmSync(target, { recursive: true, force: true });
  }
}
module.exports = { testBillingSchema };
