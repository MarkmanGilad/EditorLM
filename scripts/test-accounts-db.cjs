if (require.main === module) require('./test-report.cjs').superviseEntry('test-accounts-db');
// Real, Docker-free PostgreSQL acceptance tests. Creates/drops only its own random
// database on 127.0.0.1. Never accepts a remote host, URL, password or existing DB.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync, statSync } = require('node:fs');
const { resolve, join, dirname, basename } = require('node:path');
const { tmpdir } = require('node:os');
const { spawn } = require('node:child_process');
const { prepareBaseline } = require('./prepare-accounts-baseline.cjs');
const { historicalAccountSeed } = require('./prepare-capability-publication.cjs');
const root = resolve(__dirname, '..');
const psql = process.env.EDITORLM_TEST_PSQL || join(root, '.test-postgres/pgsql/bin/psql.exe');
const port = Number(process.env.EDITORLM_TEST_PGPORT || 55439);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || !existsSync(psql)) throw new Error('Configure a local test psql executable and port');
const binarySuffix = process.platform === 'win32' ? '.exe' : '';
const pgDump = join(dirname(resolve(psql)), 'pg_dump' + binarySuffix);
const pgRestore = join(dirname(resolve(psql)), 'pg_restore' + binarySuffix);
if (![pgDump, pgRestore].every(existsSync)) throw new Error('Local restore rehearsal requires pg_dump and pg_restore beside psql');
const database = `editorlm_billing_test_${randomBytes(8).toString('hex')}`;
const userA = '77000000-0000-4000-8000-000000000001';
const userB = '77000000-0000-4000-8000-000000000002';
const admin = '77000000-0000-4000-8000-000000000003';
const req = n => `77000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const fingerprint = 'a'.repeat(64);
const billingOnly = process.argv.length === 3 && process.argv[2] === '--billing-only';
if (process.argv.length > 2 && !billingOnly) throw new Error('Only --billing-only is supported');
let assertions = 0;

function sql(statement, db = database) {
  return new Promise((accept, reject) => {
    const child = spawn(psql, ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', db], {
      windowsHide: true, cwd: root, env: { ...process.env, PGCLIENTENCODING: 'UTF8', PGCONNECT_TIMEOUT: '15', PGPASSWORD: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    // Windows backend startup can occasionally exceed five seconds. Bound the
    // wait, but never replay a SQL transaction whose outcome may be uncertain.
    const timeout = setTimeout(() => child.kill(), 40000);
    child.stdout.on('data', chunk => stdout += chunk);
    child.stderr.on('data', chunk => stderr += chunk);
    // A rejected preflight closes psql before a large bundle finishes writing.
    // Preserve its SQL error via close/stderr instead of crashing on pipe EOF.
    child.stdin.on('error', () => {});
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('close', code => { clearTimeout(timeout); code === 0 ? accept(stdout.trim()) : reject(new Error(stderr.trim() || `psql exit ${code}`)); });
    child.stdin.end(statement);
  });
}
function asRole(role, subject, statement, aal = 'aal1', claimRole = role) {
  return sql(`begin; set local role ${role}; set local "request.jwt.claims" = '${JSON.stringify({ sub: subject, role: claimRole, aal })}'; ${statement}; commit;`);
}
const worker = statement => asRole('service_role', userA, statement);
const reserve = (account, id, tokens = 100, recovery = null, hash = fingerprint) => worker(`select public.reserve_embedding_request('${account}', '${id}', ${tokens}, 1, '${hash}', ${recovery ? `'${recovery}'` : 'null'})`).then(JSON.parse);
const dispatch = (account, id, attempt) => worker(`select public.begin_embedding_dispatch('${account}', '${id}', '${attempt}')`);
const settle = (account, id, attempt, tokens = 100, basis = 'measured') => worker(`select public.complete_embedding_request('${account}', '${id}', '${attempt}', ${tokens === null ? 'null' : tokens}, '${basis}')`).then(JSON.parse);
const release = (account, id, attempt) => worker(`select public.release_embedding_request('${account}', '${id}', '${attempt}')`);
const check = async (name, fn) => { await fn(); assertions++; process.stdout.write(`ok ${assertions} - ${name}\n`); };

function postgresTool(binary, args) {
  return new Promise((accept, reject) => {
    const child = spawn(binary, ['--no-password', '--host=127.0.0.1', `--port=${port}`, '--username=postgres', ...args], {
      cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
      // The same local backend startup allowance as psql; never retry a dump
      // or restore whose outcome could be uncertain.
      env: { ...process.env, PGPASSWORD: '', PGOPTIONS: '', PGCONNECT_TIMEOUT: '15' },
    });
    let stderr = '';
    const timer = setTimeout(() => child.kill(), 60000);
    child.stderr.on('data', data => stderr += data);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); code === 0 ? accept() : reject(new Error(stderr || 'Local PostgreSQL backup/restore failed')); });
  });
}

async function main() {
  await sql(`do $$ begin
    if not exists(select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists(select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists(select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  end $$; create database ${database};`, 'postgres');
  try {
    await sql(`create schema auth;
      create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
      create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
      grant usage on schema auth to anon, authenticated, service_role;`);
    const baseline = await prepareBaseline(root);
    if (billingOnly) {
      await sql(baseline.sql);
      await require('./test-credit-rates.cjs').testCreditRates({ sql, asRole, check });
      await require('./test-credit-accounting.cjs').testCreditAccounting({ sql, database, check });
      await require('./test-billing-schema.cjs').testBillingSchema({ sql, database, baseline, postgresTool, pgDump, pgRestore, check });
      await require('./test-administrator-schema.cjs').testAdministratorSchema({ sql, database, baseline, postgresTool, pgDump, pgRestore, check });
      await require('./test-admin-user-dashboard-schema.cjs').testAdminUserDashboardSchema({ sql, database, baseline, postgresTool, pgDump, pgRestore, check });
      await require('./test-billing-plans.cjs').testBillingPlans({ sql, asRole, check });
      await require('./test-administrator-access.cjs').testAdministratorAccess({ sql, asRole, check });
      await require('./test-admin-user-dashboard.cjs').testAdminUserDashboard({ sql, asRole, check });
      await require('./test-free-allocations.cjs').testFreeAllocations({ sql, asRole, check });
      await require('./test-trial-activation.cjs').testTrialActivation({ sql, asRole, check, database, postgresTool, pgDump, pgRestore });
      await require('./test-trial-access-requests.cjs').testTrialAccessRequests({ sql, asRole, check });
      process.stdout.write(`PASS ${assertions} focused billing checks on disposable localhost databases.\n`);
      return;
    }
    await check('the old-schema data check runs read-only and reports data and withdrawn releases without secrets', async () => {
      // Only a disposable localhost fixture. Never migrate a hosted database
      // with the old chain; it exists here solely to validate the operator query.
      const inventoryDb = `${database}_inventory`;
      await sql(`create database ${inventoryDb}`, 'postgres');
      try {
        const run = statement => sql(statement, inventoryDb);
        await run(`create schema auth;
          create table auth.users(id uuid primary key, email text);
          create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;`);
        for (const name of readdirSync(join(root, 'gateway/supabase/migrations')).sort()) {
          if (name.endsWith('.sql') && name <= '202609040001_editorlm_capabilities.sql') {
            await run(readFileSync(join(root, 'gateway/supabase/migrations', name), 'utf8'));
          }
        }
        const trust = JSON.parse(readFileSync(join(root, 'resources/capability-trust.json'), 'utf8'));
        const inputs = baseline.manifest.releases.map(release => {
          const assetDirectory = join(root, 'gateway/skill-service/capability-releases', release.id, release.version);
          return { assetDirectory, envelope: JSON.parse(readFileSync(join(assetDirectory, 'envelope.json'), 'utf8')) };
        });
        // Reproduce only the pinned baseline inventory. New releases must pass the live publication policy.
        await run(await historicalAccountSeed(inputs, new Map(trust.keys.map(key => [key.id, key.publicKey]))));
        const query = readFileSync(join(root, 'scripts/accounts-legacy-data-check.sql'), 'utf8');
        const inspect = async () => (await run(`begin read only; ${query}\nrollback;`)).split(/\r?\n/).map(line => {
          const separator = line.indexOf('|');
          return { kind: line.slice(0, separator), item: line.slice(separator + 1) };
        });
        const initial = await inspect();
        assert.ok(initial.some(row => row.kind === 'row_count' && row.item === 'auth.users: 0'));
        assert.ok(initial.some(row => row.kind === 'public_type' && row.item === 'embedding_request_state [e]'));
        const releases = initial.filter(row => row.kind === 'signed_release').map(row => JSON.parse(row.item));
        assert.equal(releases.length, 5);
        for (const [i, input] of inputs.entries()) {
          const actual = releases.find(row => row.id === baseline.manifest.releases[i].id);
          const expected = await run(`select encode(sha256(convert_to('${JSON.stringify(input.envelope).replaceAll("'", "''")}'::jsonb::text, 'UTF8')), 'hex')`);
          assert.equal(actual.envelope_jsonb_sha256, expected);
          assert.equal(actual.status, 'published');
        }
        await run(`insert into public.editorlm_invites(email, allowance_tokens) values ('private-fixture@example.invalid', 2000000);
          insert into auth.users values ('${userA}', 'private-fixture@example.invalid');
          update public.embedding_entitlements set reserved_tokens=100 where account_id='${userA}';
          insert into public.embedding_requests(account_id, request_id, chunk_count, reserved_tokens) values ('${userA}', '${req(991)}', 1, 100);
          update public.capability_releases set status='revoked', revoked_at=now() where capability_id='medical.il-disability';
          update public.capability_catalog set active=false where capability_id='medical.il-disability';`);
        const changed = await inspect();
        assert.ok(changed.some(row => row.kind === 'row_count' && row.item === 'auth.users: 1'));
        assert.ok(changed.some(row => row.kind === 'row_count' && row.item === 'editorlm_invites: 1'));
        assert.ok(changed.some(row => row.kind === 'embedding_state' && row.item === 'reserved: 1'));
        assert.ok(changed.some(row => row.kind === 'reserved_tokens' && row.item === '100'));
        const withdrawn = changed.filter(row => row.kind === 'signed_release').map(row => JSON.parse(row.item)).find(row => row.id === 'medical.il-disability');
        assert.equal(withdrawn.status, 'revoked');
        assert.ok(withdrawn.revoked_at);
        assert.equal(withdrawn.envelope_jsonb_sha256, releases.find(row => row.id === withdrawn.id).envelope_jsonb_sha256);
        assert.ok(changed.filter(row => row.kind === 'catalog').map(row => JSON.parse(row.item)).some(row => row.id === withdrawn.id && row.active === false));
        const output = JSON.stringify(changed);
        for (const forbidden of ['private-fixture@example.invalid', userA, 'payloadBase64', 'signatureBase64']) assert.ok(!output.includes(forbidden));
        assert.equal(await run('select count(*) from auth.users'), '1');
        assert.equal(await run("select status from public.capability_releases where capability_id='medical.il-disability'"), 'revoked');
      } finally {
        await sql(`drop database ${inventoryDb}`, 'postgres');
      }
    });
    await check('fresh deployment refuses Auth identities without changing their data', async () => {
      await sql(`insert into auth.users values ('${userA}', 'preflight@example.invalid', null);`);
      await assert.rejects(sql(baseline.sql), /baseline_requires_empty_auth_users/);
      assert.equal(await sql('select count(*) from auth.users'), '1');
      assert.equal(await sql("select count(*) from pg_namespace where nspname='editorlm_private'"), '0');
      await sql(`delete from auth.users where id='${userA}'`);
    });
    await check('fresh deployment refuses unrelated application tables, functions and types', async () => {
      for (const [create, drop] of [
        ['create table public.unrelated_fixture(id integer)', 'drop table public.unrelated_fixture'],
        ["create function public.unrelated_fixture() returns integer language sql as $$ select 1 $$", 'drop function public.unrelated_fixture()'],
        ["create type public.unrelated_fixture as enum ('keep')", 'drop type public.unrelated_fixture'],
      ]) {
        await sql(create);
        await assert.rejects(sql(baseline.sql), /baseline_requires_empty_application_schema/);
        assert.equal(await sql("select count(*) from pg_namespace where nspname='editorlm_private'"), '0');
        await sql(drop);
      }
    });
    await check('a late deployment error rolls back all modules, Auth triggers and publications', async () => {
      const broken = baseline.sql.replace("notify pgrst, 'reload schema';", "do $$ begin raise exception 'synthetic_deployment_failure'; end $$;");
      await assert.rejects(sql(broken), /synthetic_deployment_failure/);
      assert.equal(await sql("select count(*) from pg_namespace where nspname in ('editorlm_private', 'editorlm_web')"), '0');
      assert.equal(await sql("select count(*) from pg_tables where schemaname='public'"), '0');
      assert.equal(await sql("select count(*) from pg_trigger where tgrelid='auth.users'::regclass and not tgisinternal"), '0');
    });
    await check('an existing account-web group with Auth table access blocks fresh deployment', async () => {
      await sql(`do $$ begin if not exists(select 1 from pg_roles where rolname='editorlm_account_web')
        then create role editorlm_account_web nologin; end if; end $$;
        grant select on auth.users to editorlm_account_web;`);
      await assert.rejects(sql(baseline.sql), /baseline_account_web_auth_access_unsafe/);
      await sql('revoke select on auth.users from editorlm_account_web');
      assert.equal(await sql("select count(*) from pg_namespace where nspname='editorlm_private'"), '0');
    });
    await check('concurrent fresh deployments commit exactly one complete baseline', async () => {
      const outcomes = await Promise.allSettled([sql(baseline.sql), sql(baseline.sql)]);
      assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
      const failed = outcomes.find(result => result.status === 'rejected');
      assert.match(failed.reason.message, /baseline_requires_empty_editorlm_schemas/);
      assert.equal(await sql('select source_sha256 from editorlm_private.baseline_installation'), baseline.manifest.sourceSha256);
      assert.equal(await sql(`select signup_enabled || ':' || grants_enabled || ':' || checkout_enabled from public.embedding_service_config`), 'false:false:false');
      assert.equal(await sql('select count(*) from public.editorlm_accounts'), '0');
      assert.equal(await sql('select count(*) from public.editorlm_admins'), '0');
      assert.equal(await sql('select count(*) from public.capability_releases'), '5');
      for (const release of baseline.manifest.releases) {
        const envelope = readFileSync(join(root, 'gateway/skill-service/capability-releases', release.id, release.version, 'envelope.json'), 'utf8');
        assert.equal(await sql(`select signed_envelope = '${envelope.replaceAll("'", "''")}'::jsonb from public.capability_releases where capability_id='${release.id}' and version='${release.version}'`), 't');
      }
    });
    await check('deployment replay is refused without resetting flags, release bytes or the receipt', async () => {
      await assert.rejects(sql(baseline.sql), /baseline_requires_empty_editorlm_schemas/);
      assert.equal(await sql('select source_sha256 from editorlm_private.baseline_installation'), baseline.manifest.sourceSha256);
      assert.equal(await sql('select count(*) from public.capability_releases'), '5');
      for (const role of ['anon', 'authenticated', 'service_role', 'editorlm_account_web']) {
        await assert.rejects(asRole(role, admin, 'select * from editorlm_private.baseline_installation'), /permission denied/);
      }
    });
    await check('the complete deployment inventory runs read-only against real PostgreSQL metadata', async () => {
      const inventory = readFileSync(join(root, 'scripts/accounts-deployment-inventory.sql'), 'utf8');
      const untracked = await sql(`begin read only; ${inventory}\nrollback;`);
      assert.match(untracked, /migration_tracking\|not_present/);
      await sql(`create schema supabase_migrations;
        create table supabase_migrations.schema_migrations(version text primary key, statements text[]);
        insert into supabase_migrations.schema_migrations values ('202609040001', array['synthetic-private-migration-content']);`);
      // A read-only transaction independently rejects any accidental write added
      // to the operator file. Use the complete file, not a rewritten test query.
      const result = await sql(`begin read only; ${inventory}\nrollback;`);
      assert.match(result, /auth_user_count\|0/);
      assert.match(result, /public_relation\|editorlm_accounts \[r\]/);
      assert.match(result, /public_function\|get_current_editorlm_account\(\)/);
      assert.match(result, /auth_trigger\|/);
      assert.match(result, /schema\|editorlm_private/);
      assert.match(result, /migration_tracking\|supabase_migrations.schema_migrations/);
      assert.ok(!result.includes('synthetic-private-migration-content'));
      assert.equal(await sql('select count(*) from auth.users'), '0');
      assert.equal(await sql('select count(*) from public.credit_ledger'), '0');
    });
    if (process.argv.includes('--publication-fingerprints')) {
      process.stdout.write(await sql(`select capability_id || '|' || version || '|' ||
        encode(sha256(convert_to(signed_envelope::text, 'UTF8')), 'hex')
        from public.capability_releases order by capability_id, version`) + '\n');
    }
    if (process.argv.includes('--inventory-only') || process.argv.includes('--publication-fingerprints')) {
      process.stdout.write(`PASS ${assertions} real PostgreSQL deployment/inventory checks.\n`);
      return;
    }
    const historicalActivation = readFileSync(join(root, 'scripts/accounts-enable-beta-signup.sql'), 'utf8');
    const historicalPin = '48433c141130e8111e867e19df95fb7f1601d78d582427098fd6db252c897e4e';
    assert.equal(historicalActivation.split(historicalPin).length, 2, 'Historical activation pin must remain unchanged');
    // Exercise its guards against this disposable baseline; never rewrite the production activation file.
    const activateBeta = historicalActivation.replace(historicalPin, baseline.manifest.sourceSha256);
    const activationBody = activateBeta.slice(activateBeta.indexOf('do $first_beta_activation$'), activateBeta.indexOf('\ncommit;'));
    const activationKey = 'beta-first-signup:v1';
    await check('first beta activation is pinned, operator-only and refuses changed state without writes', async () => {
      assert.ok(activateBeta.includes(baseline.manifest.sourceSha256), 'Activation must pin the reviewed baseline');
      for (const role of ['anon', 'authenticated', 'service_role', 'editorlm_account_web']) {
        await assert.rejects(asRole(role, admin, activationBody), /beta_activation_operator_required/);
      }
      for (const [change, expected] of [
        ["update editorlm_private.baseline_installation set source_sha256=repeat('0',64)", /beta_activation_baseline_mismatch/],
        ['update public.embedding_service_config set signup_enabled=true', /beta_activation_settings_changed/],
        ['update public.embedding_service_config set grants_enabled=true', /beta_activation_settings_changed/],
        ['update public.embedding_service_config set checkout_enabled=true', /beta_activation_settings_changed/],
        ['update public.embedding_service_config set provider_paused=true', /beta_activation_settings_changed/],
        ['update public.embedding_service_config set signup_grant_tokens=1', /beta_activation_settings_changed/],
        ['update public.embedding_service_config set provider_daily_limit_microusd=1', /beta_activation_settings_changed/],
        ['update public.embedding_service_config set absorbed_weekly_limit_microusd=1', /beta_activation_settings_changed/],
        [`insert into auth.users values ('${userA}', 'first-use@example.invalid', null)`, /beta_activation_requires_empty_accounts/],
        ["insert into public.editorlm_invites(email,allowance_tokens) values('invite@example.invalid',1)", /beta_activation_requires_empty_accounts/],
        ["update public.capability_releases set status='revoked', revoked_at=now() where capability_id='ocr.fra'", /beta_activation_publications_changed/],
      ]) {
        await assert.rejects(sql(`begin; ${change}; ${activationBody}\nrollback;`), expected);
        assert.equal(await sql('select signup_enabled or grants_enabled from public.embedding_service_config'), 'f');
        assert.equal(await sql(`select count(*) from editorlm_private.admin_operation_receipts where operation_key='${activationKey}'`), '0');
      }
    });
    await check('failed activation audit rolls back flags and leaves no partial receipt', async () => {
      await sql("create function public.reject_activation_audit() returns trigger language plpgsql as $$ begin raise exception 'test_activation_audit_failure'; end $$; create trigger reject_activation before insert on public.editorlm_admin_audit for each row execute function public.reject_activation_audit();");
      try { await assert.rejects(sql(activateBeta), /test_activation_audit_failure/); }
      finally { await sql('drop trigger reject_activation on public.editorlm_admin_audit; drop function public.reject_activation_audit();'); }
      assert.equal(await sql('select signup_enabled or grants_enabled from public.embedding_service_config'), 'f');
      assert.equal(await sql(`select count(*) from editorlm_private.admin_operation_receipts where operation_key='${activationKey}'`), '0');
    });
    await check('concurrent first activation commits once and preserves configuration and signed releases', async () => {
      const configBefore = await sql("select to_jsonb(c)-array['signup_enabled','grants_enabled','updated_at'] from public.embedding_service_config c");
      const releasesBefore = await sql('select jsonb_agg(to_jsonb(r) order by capability_id,version) from public.capability_releases r');
      const outcomes = await Promise.allSettled([sql(activateBeta), sql(activateBeta)]);
      assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
      assert.match(outcomes.find(item => item.status === 'rejected').reason.message, /beta_activation_already_recorded_no_change/);
      assert.equal(await sql('select signup_enabled and grants_enabled from public.embedding_service_config'), 't');
      assert.equal(await sql("select to_jsonb(c)-array['signup_enabled','grants_enabled','updated_at'] from public.embedding_service_config c"), configBefore);
      assert.equal(await sql('select jsonb_agg(to_jsonb(r) order by capability_id,version) from public.capability_releases r'), releasesBefore);
      assert.equal(await sql(`select count(*) from editorlm_private.admin_operation_receipts where operation_key='${activationKey}' and service_lifetime`), '1');
      assert.equal(await sql('select count(*) from public.credit_ledger'), '0');
      assert.equal(await sql('select count(*) from auth.users'), '0');
      assert.equal(await sql('select count(*) from public.editorlm_admins'), '0');
    });
    await check('activation replay cannot undo a later kill switch even after its audit log is gone', async () => {
      await sql(`update public.embedding_service_config set signup_enabled=false,grants_enabled=false; delete from public.editorlm_admin_audit where operation_key='${activationKey}'`);
      await assert.rejects(sql(activateBeta), /beta_activation_already_recorded_no_change/);
      assert.equal(await sql('select signup_enabled or grants_enabled from public.embedding_service_config'), 'f');
      // Test-fixture continuation only, never an operator instruction.
      await sql('update public.embedding_service_config set signup_enabled=true,grants_enabled=true');
    });
    await sql(`insert into auth.users values ('${userA}', 'billing-a@example.invalid', null), ('${userB}', 'billing-b@example.invalid', now()), ('${admin}', 'billing-admin@example.invalid', now());`);
    await check('first administrator is an explicit, verified, operator-only and audited assignment', async () => {
      const bootstrap = `select editorlm_private.bootstrap_editorlm_admin('${admin}', '${req(990)}', 'First operator')`;
      assert.equal(await sql('select count(*) from public.editorlm_admins'), '0');
      for (const role of ['anon', 'authenticated', 'service_role', 'editorlm_account_web']) {
        await assert.rejects(asRole(role, admin, bootstrap, 'aal2'), /permission denied/);
      }
      await assert.rejects(sql(`select editorlm_private.bootstrap_editorlm_admin('${userA}', '${req(991)}', 'Unverified')`), /verified_active_account_required/);
      await sql(`create function public.reject_bootstrap_audit() returns trigger language plpgsql as $$ begin raise exception 'test_audit_failure'; end $$;
        create trigger reject_bootstrap before insert on public.editorlm_admin_audit for each row execute function public.reject_bootstrap_audit();`);
      await assert.rejects(sql(bootstrap), /test_audit_failure/);
      assert.equal(await sql('select count(*) from public.editorlm_admins'), '0');
      await sql('drop trigger reject_bootstrap on public.editorlm_admin_audit; drop function public.reject_bootstrap_audit();');
      assert.deepEqual(await Promise.all([sql(bootstrap), sql(bootstrap)]), ['assigned', 'assigned']);
      await assert.rejects(sql(`select editorlm_private.bootstrap_editorlm_admin('${userB}', '${req(991)}', 'Second operator')`), /administrator_already_bootstrapped/);
      await assert.rejects(sql(bootstrap.replace('First operator', 'Changed reason')), /action_conflict/);
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='bootstrap-admin:${req(990)}'`), '1');
    });
    await check('beta defaults disable both spend caps without blocking verified signup', async () => {
      assert.equal(await sql(`select (absorbed_weekly_limit_microusd is null) || ':' || (provider_daily_limit_microusd is null)
        || ':' || provider_paused from public.embedding_service_config`), 'true:true:false');
      assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${userB}'`), '2000000');
      assert.equal(await sql('select editorlm_private.enforce_editorlm_spend_limits(1000000000000)'), 't');
    });
    await check('unverified signup has zero credit and a skill row but no active account', async () => {
      assert.equal(await sql(`select a.status || ':' || e.allowance_tokens || ':' || (s.account_id is not null) from public.editorlm_accounts a join public.embedding_entitlements e on e.account_id=a.id join public.skill_entitlements s on s.account_id=a.id where a.id='${userA}'`), 'invited:0:true');
      await assert.rejects(reserve(userA, req(101)), /account_inactive/);
    });
    await check('verification activates and grants exactly once across repeated updates', async () => {
      await sql(`update auth.users set email_confirmed_at=now() where id='${userA}'; update auth.users set email_confirmed_at=now() where id='${userA}';`);
      assert.equal(await sql(`select count(*) || ':' || sum(delta_tokens) from public.credit_ledger where account_id='${userA}'`), '1:2000000');
    });
    await check('end users cannot spoof settlement authority or write accounting tables', async () => {
      for (const statement of [
        `select public.reserve_embedding_request('${userA}', '${req(102)}', 1, 1, '${fingerprint}', null)`,
        `select public.complete_embedding_request('${userA}', '${req(102)}', '${req(103)}', 1, 'measured')`,
        `update public.embedding_entitlements set allowance_tokens=999999999 where account_id='${userA}'`,
        `select editorlm_private.post_credit('${userA}', 'adjustment', 10, 'attack:1', 'test')`,
      ]) await assert.rejects(asRole('authenticated', userA, statement, 'aal2', 'service_role'), /permission denied/);
    });
    await check('even service-role direct balance writes are denied', async () => {
      await assert.rejects(worker(`update public.embedding_entitlements set allowance_tokens=999999999 where account_id='${userA}'`), /permission denied/);
    });
    await check('ordinary users cannot grant credit even with claimed MFA', async () => {
      await assert.rejects(asRole('authenticated', userA, `select public.admin_adjust_editorlm_credit('${userA}', 1000, '${req(104)}', 'test')`, 'aal2'), /admin_required/);
      await assert.rejects(asRole('authenticated', admin, `select public.admin_adjust_editorlm_credit('${userA}', 1000, '${req(104)}', 'test')`), /admin_mfa_required/);
    });
    await check('MFA admin grants once; conflicting retry is rejected', async () => {
      const statement = `select public.admin_adjust_editorlm_credit('${userA}', 1000, '${req(104)}', 'test grant')`;
      const results = await Promise.all([asRole('authenticated', admin, statement, 'aal2'), asRole('authenticated', admin, statement, 'aal2')]);
      assert.equal(results[0], results[1]);
      await assert.rejects(asRole('authenticated', admin, `select public.admin_adjust_editorlm_credit('${userA}', 2000, '${req(104)}', 'test grant')`, 'aal2'), /credit_operation_conflict/);
      await assert.rejects(asRole('authenticated', admin, `select public.admin_adjust_editorlm_credit('${userA}', 1000, '${req(104)}', 'different reason')`, 'aal2'), /credit_operation_conflict/);
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='admin:${req(104)}'`), '1');
    });
    let a;
    await check('real concurrent reservations dispatch exactly once and hold once', async () => {
      const results = await Promise.all([reserve(userA, req(110)), reserve(userA, req(110))]);
      assert.equal(results.filter(value => value.should_execute).length, 1);
      a = results.find(value => value.should_execute).attempt_id;
      assert.equal(await sql(`select reserved_tokens from public.embedding_entitlements where account_id='${userA}'`), '100');
      const dispatched = await Promise.all([dispatch(userA, req(110), a), dispatch(userA, req(110), a)]);
      assert.deepEqual(dispatched.sort(), ['f', 't']);
    });
    await check('uncertain provider outcome preserves hold and prevents automatic release/re-execution', async () => {
      assert.equal(await worker(`select public.mark_embedding_uncertain('${userA}', '${req(110)}', '${a}')`), 'reconciliation_pending');
      assert.equal(await release(userA, req(110), a), 'f');
      assert.equal((await reserve(userA, req(110))).should_execute, false);
      assert.equal(await sql(`select reserved_tokens from public.embedding_entitlements where account_id='${userA}'`), '100');
    });
    await check('concurrent repeated completion posts exactly one debit and releases the hold', async () => {
      const outcomes = await Promise.all([settle(userA, req(110), a), settle(userA, req(110), a)]);
      assert.equal(outcomes[0].charged_tokens, 100);
      assert.equal(outcomes[1].charged_tokens, 100);
      assert.equal(await sql(`select count(*) from public.credit_ledger where operation_key='usage:${userA}:${req(110)}'`), '1');
      assert.equal(await sql(`select used_tokens || ':' || reserved_tokens from public.embedding_entitlements where account_id='${userA}'`), '100:0');
      await assert.rejects(settle(userA, req(110), a, 99), /embedding_settlement_conflict/);
    });
    await check('recovery is uncharged and bound to the original input', async () => {
      await assert.rejects(reserve(userA, req(112), 100, req(110), 'b'.repeat(64)), /embedding_recovery_unavailable/);
      const recovery = await reserve(userA, req(112), 100, req(110));
      await dispatch(userA, req(112), recovery.attempt_id);
      assert.equal((await settle(userA, req(112), recovery.attempt_id)).charged_tokens, 0);
      await assert.rejects(reserve(userA, req(113), 100, req(110)), /embedding_recovery_already_used/);
      await assert.rejects(reserve(userB, req(114), 100, req(110)), /embedding_recovery_unavailable/);
    });
    await check('missing usage is not charged and records explicitly estimated cost', async () => {
      const r = await reserve(userA, req(120)); await dispatch(userA, req(120), r.attempt_id);
      const outcome = await settle(userA, req(120), r.attempt_id, null, 'unknown');
      assert.equal(outcome.charged_tokens, 0); assert.equal(outcome.state, 'anomaly');
      assert.equal(await sql(`select usage_basis || ':' || cost_basis || ':' || (actual_tokens is null) from public.embedding_requests where account_id='${userA}' and request_id='${req(120)}'`), 'unknown:estimated:true');
    });
    await check('above-reservation usage creates an uncharged terminal anomaly', async () => {
      const r = await reserve(userA, req(121)); await dispatch(userA, req(121), r.attempt_id);
      const outcome = await settle(userA, req(121), r.attempt_id, 101);
      assert.equal(outcome.charged_tokens, 0); assert.equal(outcome.state, 'anomaly');
      assert.equal((await reserve(userA, req(121))).should_execute, false);
    });
    await check('only pre-dispatch release allows retry; stale attempts cannot affect the replacement', async () => {
      const r = await reserve(userA, req(122)); assert.equal(await release(userA, req(122), r.attempt_id), 't');
      const retry = await reserve(userA, req(122)); assert.notEqual(retry.attempt_id, r.attempt_id);
      await assert.rejects(dispatch(userA, req(122), r.attempt_id), /embedding_attempt_stale/);
      await assert.rejects(release(userA, req(122), r.attempt_id), /embedding_attempt_stale/);
      assert.equal(await release(userA, req(122), retry.attempt_id), 't');
    });
    await check('suspension denies both normal and recovery paths but permits in-flight settlement', async () => {
      const r = await reserve(userB, req(130)); await dispatch(userB, req(130), r.attempt_id);
      await sql(`update public.editorlm_accounts set status='suspended' where id='${userB}'`);
      await assert.rejects(reserve(userB, req(131)), /account_inactive/);
      await assert.rejects(reserve(userB, req(132), 100, req(130)), /account_inactive/);
      assert.equal((await settle(userB, req(130), r.attempt_id)).charged_tokens, 100);
    });
    await check('history is account scoped and configuration faults are not zero balances', async () => {
      assert.equal(await asRole('authenticated', userA, `select count(*) from public.get_editorlm_credit_history(null, 100)`), '3');
      await assert.rejects(asRole('authenticated', userA, `select * from public.credit_ledger`), /permission denied/);
      await assert.rejects(asRole('authenticated', req(999), `select * from public.get_current_editorlm_account()`), /account_not_found/);
    });
    await check('usage history includes unknown and absorbed usage without exposing other accounts or input hashes', async () => {
      const history = JSON.parse(await asRole('authenticated', userA, `select json_agg(h) from public.get_editorlm_usage_history(null, null, 100) h`));
      assert.equal(history.length, 4);
      const missing = history.find(row => row.request_id === req(120));
      assert.equal(missing.actual_tokens, null);
      assert.equal(missing.usage_basis, 'unknown');
      assert.equal(missing.cost_basis, 'estimated');
      assert.equal(missing.charged_tokens, 0);
      assert.equal(typeof missing.provider_cost_microusd, 'string');
      assert.equal(history.find(row => row.request_id === req(112)).is_recovery, true);
      assert.equal(history.find(row => row.request_id === req(112)).charged_tokens, 0);
      assert.equal(history.find(row => row.request_id === req(110)).charged_tokens, 100);
      assert.ok(history.every(row => !('input_fingerprint' in row) && !('failure_code' in row)));
      assert.equal(await asRole('authenticated', userB, 'select count(*) from public.get_editorlm_usage_history(null, null, 100)'), '1');
      await assert.rejects(asRole('anon', userA, 'select * from public.get_editorlm_usage_history()'), /permission denied/);
      await assert.rejects(asRole('authenticated', userA, 'select * from public.embedding_requests'), /permission denied/);
      await assert.rejects(asRole('authenticated', userA, `select * from public.get_editorlm_usage_history(now(), null, 25)`), /invalid_history_cursor/);
      await assert.rejects(asRole('authenticated', userA, `select * from public.get_editorlm_usage_history(null, null, 0)`), /invalid_history_cursor/);
    });
    await check('usage pagination handles equal timestamps and preserves historical prices', async () => {
      const pages = await sql(`begin;
        update public.embedding_requests set completed_at='2026-09-05T00:00:00Z' where account_id='${userA}' and state in ('completed','anomaly');
        update public.embedding_service_config set pricing_version='changed-after-request', input_microusd_per_million_tokens=999;
        set local role authenticated; set local "request.jwt.claims"='{"sub":"${userA}","role":"authenticated"}';
        select jsonb_agg(h) from public.get_editorlm_usage_history(null, null, 2) h;
        select jsonb_agg(h) from public.get_editorlm_usage_history('2026-09-05T00:00:00Z', '${req(120)}', 2) h;
        rollback;`);
      const [first, second] = pages.split('\n').map(JSON.parse);
      assert.deepEqual(first.map(row => row.request_id), [req(121), req(120)]);
      assert.deepEqual(second.map(row => row.request_id), [req(112), req(110)]);
      assert.ok([...first, ...second].every(row => row.pricing_version !== 'changed-after-request' && row.input_microusd_per_million_tokens === 130000));
    });
    await check('one-snapshot ledger/cache/holds reconciliation reports zero drift', async () => {
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
    });
    await check('credit requests are idempotent and only one pending request exists', async () => {
      const outcomes = await Promise.all([asRole('authenticated', userA, `select public.request_editorlm_credit('${req(200)}')`), asRole('authenticated', userA, `select public.request_editorlm_credit('${req(201)}')`)]);
      assert.equal(outcomes[0], outcomes[1]);
      const overview = JSON.parse(await asRole('authenticated', userA, 'select public.get_editorlm_account_overview()'));
      assert.equal(overview.credit_request_pending, true);
      assert.equal(overview.available_tokens, 2000900);
      assert.equal(overview.tokens_per_credit, null);
    });
    await check('known-account admin lookup requires MFA and exact identity', async () => {
      await assert.rejects(asRole('authenticated', admin, `select public.admin_lookup_editorlm_account('billing-a@example.invalid')`), /admin_mfa_required/);
      const value = JSON.parse(await asRole('authenticated', admin, `select public.admin_lookup_editorlm_account('billing-a@example.invalid')`, 'aal2'));
      assert.equal(value.id, userA);
      assert.equal(await asRole('authenticated', admin, `select public.admin_lookup_editorlm_account('billing-%')`, 'aal2'), '');
    });
    await check('reactivation and explicit skill controls preserve credit', async () => {
      await asRole('authenticated', admin, `select public.admin_set_editorlm_account_access('${userB}', 'reactivate', '${req(205)}', 'test reactivation')`, 'aal2');
      await asRole('authenticated', admin, `select public.admin_set_editorlm_account_access('${userB}', 'disable_skills', '${req(206)}', 'test disabled')`, 'aal2');
      await sql(`update auth.users set email_confirmed_at=now() where id='${userB}'`);
      assert.equal(await sql(`select enabled from public.skill_entitlements where account_id='${userB}'`), 'f');
      assert.equal(await sql(`select allowance_tokens - used_tokens from public.embedding_entitlements where account_id='${userB}'`), '1999900');
      await assert.rejects(asRole('authenticated', admin, `select public.admin_set_editorlm_account_access('${userB}', 'enable_skills', '${req(206)}', 'changed action')`, 'aal2'), /action_conflict/);
      await assert.rejects(asRole('authenticated', admin, `select public.admin_set_editorlm_account_access('${userB}', 'disable_skills', '${req(206)}', 'changed reason')`, 'aal2'), /action_conflict/);
    });
    await check('partial removal respects held credit and audit failure rolls back a grant', async () => {
      const r = await reserve(userB, req(210), 100);
      await asRole('authenticated', admin, `select public.admin_adjust_editorlm_credit('${userB}', -1999700, '${req(211)}', 'test removal')`, 'aal2');
      await assert.rejects(asRole('authenticated', admin, `select public.admin_adjust_editorlm_credit('${userB}', -101, '${req(212)}', 'too much')`, 'aal2'), /insufficient_available_credit/);
      await sql(`create function public.test_audit_failure() returns trigger language plpgsql as $$ begin raise exception 'audit_test_failure'; end $$;
        create trigger test_audit_failure before insert on public.editorlm_admin_audit for each row execute function public.test_audit_failure();`);
      await assert.rejects(asRole('authenticated', admin, `select public.admin_adjust_editorlm_credit('${userB}', 500, '${req(213)}', 'must rollback')`, 'aal2'), /audit_test_failure/);
      await sql('drop trigger test_audit_failure on public.editorlm_admin_audit; drop function public.test_audit_failure();');
      assert.equal(await sql(`select allowance_tokens - used_tokens from public.embedding_entitlements where account_id='${userB}'`), '200');
      await release(userB, req(210), r.attempt_id);
    });
    await check('signup controls, blocked domains and invite overrides are independently enforced', async () => {
      await sql(`insert into public.editorlm_blocked_grant_domains values ('blocked.invalid');
        insert into public.editorlm_invites(email, allowance_tokens) values ('invited@blocked.invalid', 3000000);
        insert into auth.users values ('${req(220)}', 'zero@blocked.invalid', now()), ('${req(221)}', 'invited@blocked.invalid', now());`);
      assert.equal(await sql(`select a.status || ':' || e.allowance_tokens from public.editorlm_accounts a join public.embedding_entitlements e on e.account_id=a.id where a.id='${req(220)}'`), 'active:0');
      assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${req(221)}'`), '3000000');
      await sql(`update public.embedding_service_config set grants_enabled=false; insert into auth.users values ('${req(222)}', 'nogrant@example.invalid', now());
        update public.embedding_service_config set signup_enabled=false; insert into auth.users values ('${req(223)}', 'pending@example.invalid', now());`);
      assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${req(222)}'`), '0');
      assert.equal(await sql(`select status from public.editorlm_accounts where id='${req(223)}'`), 'invited');
      await sql('update public.embedding_service_config set signup_enabled=true, grants_enabled=true;');
    });
    await check('closure requires a separately confirmed current balance', async () => {
      await assert.rejects(asRole('authenticated', userB, `select public.request_editorlm_account_closure('${req(230)}', 'credit-cancellation-v1', false, 200)`), /credit_cancellation_confirmation_required/);
      await assert.rejects(asRole('authenticated', userB, `select public.request_editorlm_account_closure('${req(230)}', 'credit-cancellation-v1', true, 100)`), /closure_balance_changed/);
    });
    await check('zero-hold uncharged recovery still blocks closure until settled', async () => {
      const r = await reserve(userB, req(231), 100, req(130)); await dispatch(userB, req(231), r.attempt_id);
      const close = () => asRole('authenticated', userB, `select public.request_editorlm_account_closure('${req(230)}', 'credit-cancellation-v1', true, 200)`).then(JSON.parse);
      assert.equal((await close()).state, 'account_closure_pending_requests');
      await assert.rejects(reserve(userB, req(232)), /account_inactive/);
      await assert.rejects(asRole('authenticated', admin, `select public.admin_adjust_editorlm_credit('${userB}', 1000, '${req(233)}', 'late grant')`, 'aal2'), /account_closing/);
      await settle(userB, req(231), r.attempt_id);
      const closed = await close(); assert.equal(closed.state, 'closed_auth_cleanup_pending'); assert.equal(closed.cancelled_tokens, 200);
      assert.equal((await close()).cancelled_tokens, 200);
      assert.equal(await sql(`select count(*) from public.credit_ledger where operation_key='account-closure:${userB}'`), '1');
      assert.equal(await sql(`select allowance_tokens - used_tokens from public.embedding_entitlements where account_id='${userB}'`), '0');
    });
    await check('zero-balance closure writes no zero ledger entry', async () => {
      const closed = JSON.parse(await asRole('authenticated', req(220), `select public.request_editorlm_account_closure('${req(240)}', 'credit-cancellation-v1', true, 0)`));
      assert.equal(closed.cancelled_tokens, 0);
      assert.equal(await sql(`select count(*) from public.credit_ledger where account_id='${req(220)}'`), '0');
    });
    await check('managed skills and capabilities are available without embedding credit', async () => {
      assert.equal(await asRole('authenticated', req(222), 'select public.authorize_skill_request()'), 'allowed');
      assert.equal(await asRole('authenticated', req(222), `select public.authorize_capability_request('medical.il-disability', '1.4.0')`), 'allowed');
      assert.equal(await asRole('authenticated', req(222), 'select count(*) from public.list_capability_releases()'), '5');
      assert.equal(await asRole('authenticated', req(223), 'select public.authorize_skill_request()'), 'entitlement_required');
      assert.equal(await asRole('authenticated', userB, 'select public.authorize_capability_transport_request()'), 'entitlement_required');
    });
    await check('capability withdrawal and restoration never require deleting downloaded assets', async () => {
      await sql(`update public.account_capability_entitlements set eligible=false where account_id='${userA}' and capability_id='medical.il-disability';`);
      assert.equal(await asRole('authenticated', userA, `select public.authorize_capability_request('medical.il-disability', '1.4.0')`), 'capability_entitlement_required');
      assert.equal(await asRole('authenticated', userA, `select public.authorize_capability_request('editorlm.core', '1.4.0')`), 'allowed');
      await sql(`update public.account_capability_entitlements set eligible=true where account_id='${userA}' and capability_id='medical.il-disability';`);
      assert.equal(await asRole('authenticated', userA, `select public.authorize_capability_request('medical.il-disability', '1.4.0')`), 'allowed');
      await assert.rejects(sql(`update public.capability_releases set signed_envelope='{}' where capability_id='medical.il-disability'`), /capability_release_immutable/);
      await assert.rejects(sql('truncate public.capability_releases'), /capability_release_immutable/);
    });
    await check('60-per-minute skills limit is separate from catalog transport and commits denials', async () => {
      await sql(`delete from public.editorlm_rate_limits where account_id='${userA}' and channel='skills'`);
      const outcomes = await asRole('authenticated', userA, 'select public.authorize_skill_request() from generate_series(1, 62)');
      assert.equal(outcomes.split(/\r?\n/).filter(value => value === 'allowed').length, 60);
      assert.equal(outcomes.split(/\r?\n/).filter(value => value === 'rate_limited').length, 2);
      assert.equal(await asRole('authenticated', userA, 'select public.authorize_capability_transport_request()'), 'allowed');
    });
    await check('spend backstop serializes pending exposure and does not block settlement', async () => {
      await sql('update public.embedding_service_config set absorbed_weekly_limit_microusd=40;');
      const pending = await reserve(userA, req(250), 100);
      assert.equal(await dispatch(userA, req(250), pending.attempt_id), 'f');
      assert.equal((await reserve(userA, req(251), 100)).error, 'provider_paused');
      await release(userA, req(250), pending.attempt_id);
      assert.equal(await sql(`select count(*) from public.editorlm_incidents where code='absorbed_cost_backstop'`), '1');
      await sql('update public.embedding_service_config set provider_paused=false, pause_reason=null, absorbed_weekly_limit_microusd=null;');
      const after = await reserve(userA, req(252), 100); assert.equal(after.should_execute, true);
      await release(userA, req(252), after.attempt_id);
    });
    await check('drift is detected without silent repair and final ledger reconciles', async () => {
      await sql(`update public.embedding_entitlements set allowance_tokens=allowance_tokens+1 where account_id='${userA}';`);
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '1');
      await sql(`update public.embedding_entitlements set allowance_tokens=allowance_tokens-1 where account_id='${userA}';`);
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
    });
    await check('known rejection releases once; stale rejected attempt cannot affect retry', async () => {
      await sql(`insert into auth.users values ('${req(500)}', 'worker-contract@example.invalid', now());`);
      const r = await reserve(req(500), req(501), 4); await dispatch(req(500), req(501), r.attempt_id);
      const reject = () => worker(`select public.reject_embedding_dispatch('${req(500)}', '${req(501)}', '${r.attempt_id}', 429)`);
      assert.deepEqual(await Promise.all([reject(), reject()]), ['t', 't']);
      assert.equal(await sql(`select reserved_tokens || ':' || used_tokens from public.embedding_entitlements where account_id='${req(500)}'`), '0:0');
      const again = await reserve(req(500), req(501), 4);
      assert.notEqual(again.attempt_id, r.attempt_id);
      await assert.rejects(reject(), /embedding_attempt_stale/);
      assert.equal(await sql(`select completed_at is null and provider_cost_microusd is null from public.embedding_requests where account_id='${req(500)}' and request_id='${req(501)}'`), 't');
      await release(req(500), req(501), again.attempt_id);
    });
    await check('HTTP 5xx is not a proven rejection and cannot cancel the hold', async () => {
      const r = await reserve(req(500), req(502), 4); await dispatch(req(500), req(502), r.attempt_id);
      await assert.rejects(worker(`select public.reject_embedding_dispatch('${req(500)}', '${req(502)}', '${r.attempt_id}', 503)`), /provider_rejection_unknown/);
      assert.equal(await sql(`select reserved_tokens from public.embedding_entitlements where account_id='${req(500)}'`), '4');
      await settle(req(500), req(502), r.attempt_id, 4);
    });
    await check('invalid vectors retain provider cost, no debit and conflict-safe retry', async () => {
      const r = await reserve(req(500), req(503), 4); await dispatch(req(500), req(503), r.attempt_id);
      const statement = `select public.complete_embedding_request('${req(500)}', '${req(503)}', '${r.attempt_id}', 4, 'measured', false)`;
      const results = await Promise.all([worker(statement), worker(statement)]);
      assert.equal(JSON.parse(results[0]).charged_tokens, 0); assert.equal(results[0], results[1]);
      await assert.rejects(settle(req(500), req(503), r.attempt_id, 4), /embedding_settlement_conflict/);
      assert.equal(await sql(`select failure_code || ':' || cost_basis from public.embedding_requests where account_id='${req(500)}' and request_id='${req(503)}'`), 'provider_response_invalid:measured');
    });
    await check('HMAC key identity is immutable for retry and recovery', async () => {
      const r = await reserve(req(500), req(504), 4); await dispatch(req(500), req(504), r.attempt_id);
      await settle(req(500), req(504), r.attempt_id, 4);
      const state = JSON.parse(await worker(`select public.get_embedding_request_state('${req(500)}', '${req(504)}')`));
      assert.equal(state.fingerprint_key_id, 'v1');
      await assert.rejects(worker(`select public.reserve_embedding_request('${req(500)}', '${req(504)}', 4, 1, '${fingerprint}', null, 'v2')`), /embedding_request_conflict/);
      await assert.rejects(worker(`select public.reserve_embedding_request('${req(500)}', '${req(505)}', 4, 1, '${fingerprint}', '${req(504)}', 'v2')`), /embedding_recovery_unavailable/);
      const recovery = await reserve(req(500), req(505), 4, req(504)); await release(req(500), req(505), recovery.attempt_id);
    });
    await check('already-dispatched work settles while the circuit breaker is paused', async () => {
      const r = await reserve(req(500), req(506), 4); await dispatch(req(500), req(506), r.attempt_id);
      await sql('update public.embedding_service_config set provider_paused=true;');
      assert.equal((await settle(req(500), req(506), r.attempt_id, 4)).charged_tokens, 4);
      await sql('update public.embedding_service_config set provider_paused=false;');
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
    });
    await check('30-per-minute embedding limit is enforced durably with independent accounts', async () => {
      await sql(`delete from public.editorlm_rate_limits where account_id='${req(221)}' and channel='embedding'`);
      for (let n = 0; n < 30; n++) {
        const r = await reserve(req(221), req(300 + n), 1);
        assert.equal(r.should_execute, true); await release(req(221), req(300 + n), r.attempt_id);
      }
      assert.equal((await reserve(req(221), req(340), 1)).error, 'rate_limited');
      assert.equal((await reserve(req(221), req(341), 1)).error, 'rate_limited');
      assert.equal(await sql(`select request_count from public.editorlm_rate_limits where account_id='${req(221)}' and channel='embedding'`), '31');
    });
    await check('own admin eligibility is separate from MFA and revoked roles fail immediately', async () => {
      assert.equal(JSON.parse(await asRole('authenticated', admin, 'select public.get_editorlm_admin_context()')).mfa_required, true);
      assert.equal(JSON.parse(await asRole('authenticated', admin, 'select public.get_editorlm_admin_context()', 'aal2')).mfa_required, false);
      await assert.rejects(asRole('authenticated', userA, 'select public.get_editorlm_admin_context()', 'aal2'), /admin_required/);
      await sql(`update public.editorlm_admins set enabled=false where account_id='${admin}'`);
      await assert.rejects(asRole('authenticated', admin, 'select public.get_editorlm_admin_context()', 'aal2'), /admin_required/);
      await sql(`update public.editorlm_admins set enabled=true where account_id='${admin}'`);
    });
    await check('manual grant resolves one pending request but replay cannot resolve a later request', async () => {
      await sql(`insert into auth.users values ('${req(900)}', 'request-resolution@example.invalid', now())`);
      await asRole('authenticated', req(900), `select public.request_editorlm_credit('${req(901)}')`);
      const grant = `select public.admin_adjust_editorlm_credit('${req(900)}', 100, '${req(902)}', 'resolve request')`;
      await asRole('authenticated', admin, grant, 'aal2');
      assert.equal(await sql(`select status from public.editorlm_credit_requests where id='${req(901)}'`), 'resolved');
      await asRole('authenticated', req(900), `select public.request_editorlm_credit('${req(903)}')`);
      await asRole('authenticated', admin, grant, 'aal2');
      assert.equal(await sql(`select status from public.editorlm_credit_requests where id='${req(903)}'`), 'pending');
    });
    await check('admin retries bind the original actor as well as action amount and reason', async () => {
      await sql(`insert into auth.users values ('${req(910)}', 'second-admin@example.invalid', now()); insert into public.editorlm_admins(account_id) values ('${req(910)}')`);
      await assert.rejects(asRole('authenticated', req(910), `select public.admin_adjust_editorlm_credit('${userA}', 1000, '${req(104)}', 'test grant')`, 'aal2'), /credit_operation_conflict/);
      await assert.rejects(asRole('authenticated', req(910), `select public.admin_set_editorlm_account_access('${userB}', 'disable_skills', '${req(206)}', 'test disabled')`, 'aal2'), /action_conflict/);
    });
    await check('Auth cleanup confirmation cannot initiate closure or claim a still-present identity was deleted', async () => {
      const cleanup = (target, confirmation = target) => asRole('authenticated', admin,
        `select public.admin_record_editorlm_auth_cleanup('${target}', '${req(920)}', '${confirmation}', 'operator cleanup')`, 'aal2');
      await assert.rejects(cleanup(req(900)), /user_closure_required/);
      await assert.rejects(cleanup(userB, 'wrong'), /deletion_confirmation_required/);
      await assert.rejects(cleanup(userB), /auth_cleanup_pending/);
      // This suite owns a synthetic auth.users fixture, not a provider database.
      // The real Auth suite performs this operator step through the Auth API.
      await sql(`delete from auth.users where id='${userB}'`);
      assert.equal(await cleanup(userB), 'recorded');
      assert.equal(await cleanup(userB), 'recorded');
      assert.equal(await sql(`select auth_cleanup_pending from public.editorlm_account_closures where account_id='${userB}'`), 'f');
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='auth-cleanup:${req(920)}'`), '1');
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
    });
    const preview = () => sql(`select editorlm_private.account_retention_preview('${userB}')`).then(JSON.parse);
    const purge = (confirmation = userB, execute = true) => sql(`select editorlm_private.purge_closed_free_account(
      '${userB}', '${admin}', '${req(950)}', '${confirmation}', 'Expired free-account cleanup', ${execute})`).then(JSON.parse);
    await check('retention operations are operator-only and require an active protected actor', async () => {
      for (const role of ['anon', 'authenticated', 'service_role', 'editorlm_account_web']) {
        await assert.rejects(asRole(role, admin, `select editorlm_private.account_retention_preview('${userB}')`, 'aal2'), /permission denied/);
        await assert.rejects(asRole(role, admin, `select editorlm_private.set_account_legal_hold('${userB}', '${admin}', '${req(951)}', 'Test hold', now()+interval '1 day')`, 'aal2'), /permission denied/);
      }
      await assert.rejects(sql(`select editorlm_private.purge_closed_free_account('${userB}', '${userA}', '${req(950)}', '${userB}', 'test')`), /retention_operator_required/);
      await assert.rejects(sql(`begin; update public.editorlm_accounts set auth_user_id=null where id='${admin}';
        select editorlm_private.retention_operator('${admin}'); rollback;`), /retention_operator_required/);
      assert.ok((await preview()).blockers.includes('retention_not_due'));
      await assert.rejects(purge(), /retention_not_eligible/);
    });
    await check('retention uses the original UTC calendar-year boundary without changing timestamps on reads', async () => {
      // Earlier recovery fixtures now create real anomaly incidents. Verify that
      // these block retention, then explicitly resolve only that synthetic case.
      assert.ok((await preview()).blockers.includes('unresolved_incident'));
      assert.equal(await sql(`select count(*) from public.editorlm_incidents where account_id='${userB}' and code='recovery_ratio_high' and resolved_at is null`), '1');
      await sql(`update public.editorlm_incidents set resolved_at=now(), review_owner_id='${admin}',
        review_reason='Synthetic recovery verified', review_at=now()+interval '1 day'
        where (account_id='${userB}' or trigger_account_id='${userB}') and code='recovery_ratio_high' and resolved_at is null`);
      const result = await sql(`begin; set local timezone='UTC';
        update public.editorlm_accounts set deleted_at=now()-interval '1 year'+interval '1 millisecond', retention_until=now()+interval '1 millisecond' where id='${userB}';
        select (editorlm_private.account_retention_preview('${userB}')->>'eligible');
        update public.editorlm_accounts set deleted_at=now()-interval '1 year', retention_until=now() where id='${userB}';
        select (editorlm_private.account_retention_preview('${userB}')->>'eligible');
        rollback;`);
      assert.equal(result.replaceAll('\r\n', '\n'), 'false\ntrue');
      const leap = await sql(`select ('2024-02-29T12:00:00Z'::timestamptz at time zone 'UTC') + interval '1 year'`);
      assert.equal(leap, '2025-02-28 12:00:00');
      await sql(`update public.editorlm_accounts set deleted_at=now()-interval '1 year'-interval '1 day', retention_until=now()-interval '1 day' where id='${userB}'`);
      const before = await sql(`select deleted_at || ':' || retention_until from public.editorlm_accounts where id='${userB}'`);
      assert.equal((await preview()).eligible, true);
      await preview();
      assert.equal(await sql(`select deleted_at || ':' || retention_until from public.editorlm_accounts where id='${userB}'`), before);
    });
    await check('legal holds require a review date, audit retries once and stay effective after review is due', async () => {
      await assert.rejects(sql(`select editorlm_private.set_account_legal_hold('${userB}', '${admin}', '${req(951)}', 'Test hold')`), /invalid_legal_hold/);
      await assert.rejects(sql(`select editorlm_private.set_account_legal_hold('${userB}', '${admin}', '${req(951)}', 'Test hold', now()-interval '1 day')`), /legal_hold_review_required/);
      const setHold = `select editorlm_private.set_account_legal_hold('${userB}', '${admin}', '${req(951)}', 'Test hold', '2099-01-01T00:00:00Z')`;
      await Promise.all([sql(setHold), sql(setHold)]);
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='legal-hold:${req(951)}'`), '1');
      const originalStart = await sql(`select created_at from public.editorlm_legal_holds where account_id='${userB}'`);
      await sql(`select editorlm_private.set_account_legal_hold('${userB}', '${admin}', '${req(956)}', 'Review extended', '2099-02-01T00:00:00Z')`);
      assert.equal(await sql(`select created_at from public.editorlm_legal_holds where account_id='${userB}'`), originalStart);
      assert.ok((await preview()).blockers.includes('legal_hold'));
      await sql(`update public.editorlm_legal_holds set created_at=now()-interval '2 days', review_at=now()-interval '1 day' where account_id='${userB}'`);
      assert.ok((await preview()).blockers.includes('legal_hold'));
      await assert.rejects(purge(), /retention_not_eligible/);
      await assert.rejects(sql(setHold.replace('Test hold', 'Different reason')), /action_conflict/);
      await sql(`select editorlm_private.set_account_legal_hold('${userB}', '${admin}', '${req(952)}', 'Reviewed and released', null, true)`);
      assert.equal((await preview()).eligible, true);
    });
    await check('retention never deletes paid, unsettled, unreconciled or cross-referenced records', async () => {
      for (const [change, blocker] of [
        [`update public.editorlm_accounts set ever_paid=true where id='${userB}'`, 'paid_retention_requires_paid_lifecycle'],
        [`update public.embedding_requests set state='reconciliation_pending' where account_id='${userB}'`, 'unsettled_work'],
        [`insert into public.editorlm_incidents(operation_key,account_id,code) values('retention-test','${userB}','fixture')`, 'unresolved_incident'],
        [`update public.embedding_entitlements set allowance_tokens=used_tokens+1 where account_id='${userB}'`, 'closed_balance_not_zero'],
        [`update public.credit_ledger set related_entry_id=(select min(id) from public.credit_ledger where account_id='${userB}') where account_id='${userA}'`, 'cross_account_ledger_reference'],
      ]) {
        const report = JSON.parse(await sql(`begin; ${change}; select editorlm_private.account_retention_preview('${userB}'); rollback;`));
        assert.equal(report.eligible, false);
        assert.ok(report.blockers.includes(blocker), blocker);
      }
    });
    await check('a legal hold committed while purge waits is rechecked before any deletion', async () => {
      const holding = sql(`begin; set local application_name='editorlm-retention-hold-fixture';
        select editorlm_private.set_account_legal_hold('${userB}', '${admin}', '${req(953)}', 'Concurrent hold', '2099-02-01T00:00:00Z');
        select pg_sleep(2); commit;`);
      let observed = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        observed = await sql(`select exists(select 1 from pg_stat_activity where datname=current_database() and application_name='editorlm-retention-hold-fixture' and wait_event='PgSleep')`) === 't';
        if (observed) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.ok(observed, 'holding transaction is authoritatively live');
      await assert.rejects(purge(), /retention_not_eligible/);
      await holding;
      assert.equal(await sql(`select count(*) from public.editorlm_accounts where id='${userB}'`), '1');
      await sql(`select editorlm_private.set_account_legal_hold('${userB}', '${admin}', '${req(954)}', 'Concurrent test complete', null, true)`);
    });
    await check('explicit retention purge is atomic, retryable and leaves other balances and signed packages unchanged', async () => {
      const other = await sql(`select row_to_json(e) from public.embedding_entitlements e where account_id='${userA}'`);
      const catalog = await sql('select count(*) from public.capability_releases');
      assert.equal((await purge('', false)).eligible, true);
      assert.equal(await sql(`select count(*) from public.editorlm_accounts where id='${userB}'`), '1');
      await assert.rejects(purge('wrong'), /deletion_confirmation_required/);
      // An internal related ledger entry is purged with the same-account group.
      await sql(`update public.credit_ledger set related_entry_id=(select min(id) from public.credit_ledger where account_id='${userB}')
        where account_id='${userB}' and id<>(select min(id) from public.credit_ledger where account_id='${userB}')`);
      const results = await Promise.all([purge(), purge()]);
      assert.deepEqual(results[0], results[1]);
      assert.equal(results[0].state, 'purged');
      for (const table of ['credit_ledger', 'embedding_requests', 'embedding_entitlements', 'account_capability_entitlements', 'skill_entitlements', 'editorlm_account_closures']) {
        assert.equal(await sql(`select count(*) from public.${table} where account_id='${userB}'`), '0');
      }
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='retention:${req(950)}'`), '1');
      assert.equal(await sql(`select row_to_json(e) from public.embedding_entitlements e where account_id='${userA}'`), other);
      assert.equal(await sql('select count(*) from public.capability_releases'), catalog);
      await assert.rejects(reserve(userB, req(955)), /account_inactive/);
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
    });
    const cleanupSql = (action, execute = true, limit = 1000) => `select editorlm_private.cleanup_expired_operational_records('${admin}', '${action}', 'Manual test cleanup', ${execute}, ${limit})`;
    const cleanup = (action, execute = true, limit = 1000) => sql(cleanupSql(action, execute, limit)).then(JSON.parse);
    await check('operational cleanup is operator-only, bounded and cannot expose operation receipts', async () => {
      for (const role of ['anon', 'authenticated', 'service_role', 'editorlm_account_web']) {
        await assert.rejects(asRole(role, admin, cleanupSql(req(960)), 'aal2'), /permission denied/);
        await assert.rejects(asRole(role, admin, 'select * from editorlm_private.admin_operation_receipts', 'aal2'), /permission denied/);
      }
      for (const limit of [0, 1001, 'null']) await assert.rejects(cleanup(req(960), true, limit), /invalid_retention_action/);
    });
    await check('expired flow and MFA cleanup is bounded, retryable and preserves remembered sessions and live counters', async () => {
      await sql(`insert into editorlm_web.records(purpose,id,sealed,account_id,expires_at) values
        ('email_signin',repeat('a',64),'fixture','${userA}',now()-interval '1 second'),
        ('mfa_setup',repeat('b',64),'fixture','${userA}',now()-interval '1 second'),
        ('desktop_handoff',repeat('c',64),'fixture','${userA}',now()),
        ('browser_session',repeat('d',64),'fixture','${userA}',null),
        ('mfa_setup',repeat('e',64),'fixture','${userA}',now()+interval '1 day'),
        ('browser_flow',repeat('f',64),'fixture','${userA}',now()+interval '1 day');
        insert into editorlm_web.rate_limits values(repeat('a',64),12,now()), (repeat('b',64),12,now()+interval '1 day');`);
      const balances = await sql('select jsonb_agg(to_jsonb(e) order by account_id) from public.embedding_entitlements e');
      const ledger = await sql('select jsonb_agg(to_jsonb(l) order by id) from public.credit_ledger l');
      const dry = await cleanup(req(961), false, 2);
      assert.equal(dry.state, 'dry_run'); assert.equal(dry.web_rows, 2);
      assert.equal(await sql('select count(*) from editorlm_web.records'), '6');
      const done = await cleanup(req(961), true, 2);
      assert.equal(done.state, 'cleaned'); assert.equal(done.web_rows, 2); assert.equal(done.web_rate_rows, 1);
      await sql(`insert into editorlm_web.records(purpose,id,sealed,expires_at) values('email_signin',repeat('9',64),'fixture',now())`);
      assert.deepEqual(await cleanup(req(961), true, 2), done);
      assert.equal(await sql(`select count(*) from editorlm_web.records where id=repeat('9',64)`), '1');
      await assert.rejects(cleanup(req(961), true, 3), /action_conflict/);
      const last = await cleanup(req(962));
      assert.equal(last.web_rows, 2);
      assert.equal(await sql('select count(*) from editorlm_web.records'), '3');
      assert.equal(await sql(`select count(*) from editorlm_web.records where purpose='browser_session' and expires_at is null`), '1');
      assert.equal(await sql(`select attempts from editorlm_web.rate_limits where id=repeat('b',64)`), '12');
      assert.equal(await sql('select jsonb_agg(to_jsonb(e) order by account_id) from public.embedding_entitlements e'), balances);
      assert.equal(await sql('select jsonb_agg(to_jsonb(l) order by id) from public.credit_ledger l'), ledger);
    });
    const suspendOld = `select public.admin_set_editorlm_account_access('${req(900)}','suspend','${req(970)}','Original pause')`;
    const oldGrant = `select public.admin_adjust_editorlm_credit('${req(900)}',25,'${req(972)}','Original grant')`;
    const oldHold = `select editorlm_private.set_account_legal_hold('${req(900)}','${admin}','${req(973)}','Original hold','2099-05-01T00:00:00Z')`;
    await check('annual audit cleanup respects the exact UTC boundary and legal holds on both actor and target', async () => {
      await asRole('authenticated', admin, suspendOld, 'aal2');
      await asRole('authenticated', admin, `select public.admin_set_editorlm_account_access('${req(900)}','reactivate','${req(971)}','Current access')`, 'aal2');
      await asRole('authenticated', admin, oldGrant, 'aal2');
      const boundary = await sql(`begin; set local timezone='UTC';
        update public.editorlm_admin_audit set created_at=now()-interval '1 year'+interval '1 millisecond' where target_id='${req(900)}';
        select (${cleanupSql(req(974), false).replace(/^select /, '')})->>'audit_rows';
        update public.editorlm_admin_audit set created_at=now()-interval '1 year' where target_id='${req(900)}';
        select (${cleanupSql(req(974), false).replace(/^select /, '')})->>'audit_rows'; rollback;`);
      const counts = boundary.split(/\r?\n/).map(Number);
      assert.equal(counts[0], 0); assert.ok(counts[1] >= 3);
      await sql(oldHold);
      await sql(`insert into public.editorlm_admin_audit(actor_id,target_id,operation_key,action,reason,result,created_at)
        values('${req(900)}','${req(980)}','orphan-held','fixture','Held actor','applied',now()-interval '2 years'),
          ('${admin}','${req(981)}','orphan-expired','fixture','Expired actor','applied',now()-interval '2 years');
        update public.editorlm_admin_audit set created_at=now()-interval '2 years' where target_id='${req(900)}';
        update editorlm_private.admin_operation_receipts set created_at=now()-interval '2 years'
          where target_id in ('${req(900)}','${req(980)}','${req(981)}');
        insert into public.editorlm_incidents(operation_key,account_id,code,created_at,resolved_at)
          values('held-incident','${req(900)}','fixture',now()-interval '2 years',now()-interval '2 years'),
            ('closed-incident','${userA}','fixture',now()-interval '2 years',now()-interval '2 years'),
            ('open-incident','${userA}','fixture',now()-interval '2 years',null);`);
      const result = await cleanup(req(975));
      assert.equal(result.audit_rows, 1); assert.equal(result.receipt_rows, 1); assert.equal(result.incident_rows, 1);
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='orphan-held'`), '1');
      assert.equal(await sql(`select count(*) from editorlm_private.admin_operation_receipts where operation_key='orphan-held'`), '1');
      assert.equal(await sql(`select count(*) from public.editorlm_incidents where operation_key in ('held-incident','open-incident')`), '2');
      await sql(`select editorlm_private.set_account_legal_hold('${req(900)}','${admin}','${req(976)}','Reviewed hold',null,true)`);
      await sql(`update public.editorlm_admin_audit set created_at=now()-interval '2 years' where operation_key='legal-hold:${req(976)}'`);
      await cleanup(req(977));
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where target_id='${req(900)}'`), '0');
      assert.equal(await sql(`select count(*) from editorlm_private.admin_operation_receipts where operation_key='orphan-held'`), '0');
      assert.equal(await sql(`select count(*) from public.editorlm_incidents where operation_key='held-incident'`), '0');
    });
    await check('expired audit cannot reapply access or legal-hold changes, duplicate grants or reset the receipt age', async () => {
      const balance = await sql(`select row_to_json(e) from public.embedding_entitlements e where account_id='${req(900)}'`);
      const receipts = await sql(`select jsonb_agg(to_jsonb(r) order by operation_key) from editorlm_private.admin_operation_receipts r where target_id='${req(900)}'`);
      assert.equal(await asRole('authenticated', admin, suspendOld, 'aal2'), 'applied');
      await asRole('authenticated', admin, oldGrant, 'aal2');
      assert.equal(await sql(oldHold), 'applied');
      await assert.rejects(asRole('authenticated', admin, suspendOld.replace('Original pause', 'Changed pause'), 'aal2'), /action_conflict/);
      await assert.rejects(asRole('authenticated', req(910), suspendOld, 'aal2'), /action_conflict/);
      assert.equal(await sql(`select status from public.editorlm_accounts where id='${req(900)}'`), 'active');
      assert.equal(await sql(`select released_at is not null from public.editorlm_legal_holds where account_id='${req(900)}'`), 't');
      assert.equal(await sql(`select row_to_json(e) from public.embedding_entitlements e where account_id='${req(900)}'`), balance);
      assert.equal(await sql(`select jsonb_agg(to_jsonb(r) order by operation_key) from editorlm_private.admin_operation_receipts r where target_id='${req(900)}'`), receipts);
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where target_id='${req(900)}'`), '0');
    });
    await check('cleanup audit failure rolls back deletion and its operation receipt together', async () => {
      await sql(`insert into editorlm_web.records(purpose,id,sealed,expires_at) values('email_signin',repeat('8',64),'fixture',now())`);
      await assert.rejects(sql(`begin;
        create function editorlm_private.fail_cleanup_audit() returns trigger language plpgsql as $$ begin raise exception 'fixture_audit_failure'; end $$;
        create trigger reject_cleanup_audit before insert on public.editorlm_admin_audit for each row execute function editorlm_private.fail_cleanup_audit();
        ${cleanupSql(req(978))}; commit;`), /fixture_audit_failure/);
      assert.equal(await sql(`select count(*) from editorlm_web.records where id=repeat('8',64)`), '1');
      assert.equal(await sql(`select count(*) from editorlm_private.admin_operation_receipts where operation_key='operational-retention:${req(978)}'`), '0');
      assert.equal((await cleanup(req(978))).web_rows, 1);
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
    });
    await check('unresolved exception review records owner, reason and deadline without resetting its original dates', async () => {
      const created = await sql(`select created_at from public.editorlm_incidents where operation_key='open-incident'`);
      for (const patch of [
        `review_owner_id='${admin}'`,
        `review_owner_id='${admin}',review_reason='Review needed',review_at='infinity'`,
        `review_owner_id='${admin}',review_reason='',review_at=now()+interval '7 days'`,
      ]) await assert.rejects(sql(`update public.editorlm_incidents set ${patch} where operation_key='open-incident'`), /check constraint/);
      await sql(`update public.editorlm_incidents set review_owner_id='${admin}',review_reason='Reconcile before expiry',review_at=now()+interval '7 days'
        where operation_key='open-incident' and resolved_at is null`);
      assert.equal(await sql(`select created_at from public.editorlm_incidents where operation_key='open-incident'`), created);
      await cleanup(req(979));
      assert.equal(await sql(`select review_owner_id || ':' || review_reason from public.editorlm_incidents where operation_key='open-incident'`), `${admin}:Reconcile before expiry`);
    });
    await check('cleanup skips an actively renewed flow and does not delete its new expiry', async () => {
      await sql(`insert into editorlm_web.records(purpose,id,sealed,expires_at) values('mfa_setup',repeat('7',64),'fixture',now())`);
      const renewal = sql(`begin; set local application_name='editorlm-retention-renew-fixture';
        update editorlm_web.records set expires_at=now()+interval '1 day' where purpose='mfa_setup' and id=repeat('7',64);
        select pg_sleep(2); commit;`);
      let observed = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        observed = await sql(`select exists(select 1 from pg_stat_activity where datname=current_database() and application_name='editorlm-retention-renew-fixture' and wait_event='PgSleep')`) === 't';
        if (observed) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.ok(observed, 'renewal transaction is authoritatively live');
      assert.equal((await cleanup(req(982))).web_rows, 0);
      await renewal;
      assert.equal((await cleanup(req(983))).web_rows, 0);
      assert.equal(await sql(`select count(*) from editorlm_web.records where purpose='mfa_setup' and id=repeat('7',64) and expires_at>now()`), '1');
    });
    const configure = (id, changes, reason = 'Operations fixture') => sql(`select editorlm_private.configure_editorlm_operations(
      '${admin}', '${req(id)}', '${JSON.stringify(changes).replaceAll("'", "''")}'::jsonb, '${reason}')`).then(JSON.parse);
    const resume = id => sql(`select editorlm_private.resume_editorlm_provider('${admin}', '${req(id)}', 'Resume fixture')`);
    const finish = async (account, id, tokens, recovery = null, actual = tokens) => {
      const r = await reserve(account, req(id), tokens, recovery);
      assert.equal(r.should_execute, true);
      assert.equal(await dispatch(account, req(id), r.attempt_id), 't');
      return settle(account, req(id), r.attempt_id, actual, actual === null ? 'unknown' : 'measured');
    };
    await check('no daily or weekly cap: full balance can be consumed, exhaustion requires a manual grant', async () => {
      await sql(`insert into auth.users values ('${req(1000)}', 'no-caps@example.invalid', now());
        update public.embedding_service_config set input_microusd_per_million_tokens=13000000;`);
      // Synthetic historical rate makes absorbed cost exceed the superseded $5
      // backstop. No provider is contacted and no real money is spent.
      await finish(req(1000), 1001, 300000, null, null);
      await finish(req(1000), 1002, 300000, null, null);
      for (let i = 0; i < 7; i++) await finish(req(1000), 1010 + i, i === 6 ? 200000 : 300000);
      assert.equal((await reserve(req(1000), req(1020), 1)).error, 'allowance_exhausted');
      assert.equal(await sql('select provider_paused from public.embedding_service_config'), 'f');
      assert.equal(await asRole('authenticated', req(1000), 'select public.authorize_skill_request()'), 'allowed');
      await asRole('authenticated', admin, `select public.admin_adjust_editorlm_credit('${req(1000)}', 100, '${req(1021)}', 'Manual replenishment')`, 'aal2');
      assert.equal((await finish(req(1000), 1022, 100)).charged_tokens, 100);
      assert.equal((await reserve(req(1000), req(1023), 1)).error, 'allowance_exhausted');
      await sql('update public.embedding_service_config set input_microusd_per_million_tokens=130000;');
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
    });
    await check('optional cap configuration is operator-only, strictly typed and cannot enable paid checkout', async () => {
      for (const role of ['anon', 'authenticated', 'service_role', 'editorlm_account_web']) {
        await assert.rejects(asRole(role, admin, `select editorlm_private.configure_editorlm_operations('${admin}', '${req(1100)}', '{"provider_paused":true}', 'test')`, 'aal2'), /permission denied/);
        await assert.rejects(asRole(role, admin, `select editorlm_private.resume_editorlm_provider('${admin}', '${req(1100)}', 'test')`, 'aal2'), /permission denied/);
        await assert.rejects(asRole(role, admin, 'select * from editorlm_private.editorlm_spend_exposure()', 'aal2'), /permission denied/);
      }
      await assert.rejects(sql(`select editorlm_private.configure_editorlm_operations('${userA}', '${req(1100)}', '{"provider_paused":true}', 'test')`), /retention_operator_required/);
      for (const changes of [{}, {provider_daily_limit_microusd: 0}, {provider_daily_limit_microusd: -1},
        {provider_daily_limit_microusd: '50'}, {provider_daily_limit_microusd: 1.5}, {provider_daily_limit_microusd: true},
        {absorbed_weekly_limit_microusd: 9007199254740992}, {recovery_alert_basis_points: null},
        {recovery_alert_basis_points: 10001}, {signup_enabled: null}, {grants_enabled: 'true'}, {unknown: true}]) {
        await assert.rejects(configure(1100, changes), /invalid_operations_configuration/);
      }
      await assert.rejects(configure(1100, {checkout_enabled: true}), /paid_checkout_not_implemented/);
      await assert.rejects(configure(1100, {provider_paused: false}), /explicit_provider_resume_required/);
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='configure-ops:${req(1100)}'`), '0');
    });
    await check('explicit daily cap serializes concurrent dispatch including pending estimated exposure', async () => {
      await sql(`insert into auth.users values ('${req(1110)}', 'optional-cap@example.invalid', now());`);
      const exposure = JSON.parse(await sql('select row_to_json(e) from editorlm_private.editorlm_spend_exposure() e'));
      // Each candidate costs 13 microdollars. One fits, two reach/exceed the
      // integer ceiling even when earlier synthetic costs have fractional units.
      await configure(1111, {provider_daily_limit_microusd: Math.floor(Number(exposure.daily_microusd) + Number(exposure.pending_microusd)) + 26});
      const a = await reserve(req(1110), req(1112)), b = await reserve(req(1110), req(1113));
      const results = await Promise.all([dispatch(req(1110), req(1112), a.attempt_id), dispatch(req(1110), req(1113), b.attempt_id)]);
      assert.deepEqual([...results].sort(), ['f', 't']);
      assert.equal(await sql('select pause_reason from public.embedding_service_config'), 'provider_daily_spend_limit');
      const winner = results[0] === 't' ? [1112, a] : [1113, b];
      const loser = results[0] === 'f' ? [1112, a] : [1113, b];
      assert.equal((await settle(req(1110), req(winner[0]), winner[1].attempt_id)).charged_tokens, 100);
      await release(req(1110), req(loser[0]), loser[1].attempt_id);
      await configure(1114, {provider_daily_limit_microusd: 1});
      await assert.rejects(resume(1115), /spend_limit_still_exceeded/);
      await configure(1116, {provider_daily_limit_microusd: null});
      assert.equal(await sql('select provider_paused from public.embedding_service_config'), 't');
      assert.equal(await resume(1117), 'resumed');
      const metrics = JSON.parse(await sql(`select metrics from public.editorlm_incidents where code='provider_daily_spend_limit' limit 1`));
      assert.equal(metrics.pending_estimated_microusd >= 13, true);
      assert.equal(metrics.candidate_estimated_microusd, 13);
    });
    await check('optional weekly cap can be disabled and manual pause needs a separate audited resume', async () => {
      await configure(1120, {absorbed_weekly_limit_microusd: 1});
      const r = await reserve(req(1110), req(1121));
      assert.equal(await dispatch(req(1110), req(1121), r.attempt_id), 'f');
      await release(req(1110), req(1121), r.attempt_id);
      await assert.rejects(resume(1122), /spend_limit_still_exceeded/);
      await configure(1123, {absorbed_weekly_limit_microusd: null, provider_daily_limit_microusd: null});
      assert.equal(await sql('select provider_paused from public.embedding_service_config'), 't');
      await resume(1124);
      await configure(1125, {provider_paused: true, grants_enabled: false});
      assert.equal((await reserve(req(1110), req(1126))).error, 'provider_paused');
      assert.equal(await resume(1124), 'resumed'); // receipt, not a fresh resume
      assert.equal(await sql('select provider_paused from public.embedding_service_config'), 't');
      await assert.rejects(configure(1125, {provider_paused: true, grants_enabled: true}), /action_conflict/);
      await configure(1127, {grants_enabled: true});
      await resume(1128);
    });
    await check('configuration and resume receipts survive annual audit cleanup without replaying old settings', async () => {
      await configure(1130, {provider_paused: true});
      await sql(`update public.editorlm_admin_audit set created_at=now()-interval '2 years'
        where operation_key in ('configure-ops:${req(1111)}', 'resume-provider:${req(1128)}');
        update editorlm_private.admin_operation_receipts set created_at=now()-interval '2 years'
        where operation_key in ('configure-ops:${req(1111)}', 'resume-provider:${req(1128)}');`);
      await cleanup(req(1131));
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key in ('configure-ops:${req(1111)}', 'resume-provider:${req(1128)}')`), '0');
      assert.equal(await sql(`select count(*) from editorlm_private.admin_operation_receipts where service_lifetime and operation_key in ('configure-ops:${req(1111)}', 'resume-provider:${req(1128)}')`), '2');
      const old = JSON.parse(await sql(`select result from editorlm_private.admin_operation_receipts where operation_key='configure-ops:${req(1111)}'`));
      await configure(1111, old.changes);
      await resume(1128);
      assert.equal(await sql('select provider_paused || \':\' || (provider_daily_limit_microusd is null) from public.embedding_service_config'), 'true:true');
      await resume(1132);
    });
    await check('recovery threshold is alert-only at account and aggregate scope with an exact 2 percent boundary', async () => {
      // Only this disposable test database is moved to a previous UTC day so
      // unrelated earlier cases cannot affect this aggregate boundary fixture.
      await sql(`update public.embedding_requests set completed_at=date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' - interval '1 day' where completed_at is not null;
        insert into auth.users values ('${req(1200)}', 'recovery-alert@example.invalid', now());`);
      await finish(req(1200), 1201, 100);
      await finish(req(1200), 1202, 4900);
      await finish(req(1200), 1203, 100, req(1201));
      assert.equal(await sql(`select count(*) from public.editorlm_incidents where operation_key like 'recovery-ratio:${req(1200)}:%'`), '0');
      await finish(req(1200), 1204, 100);
      await finish(req(1200), 1205, 100, req(1204));
      const rows = JSON.parse(await sql(`select json_agg(i) from public.editorlm_incidents i where operation_key like 'recovery-ratio:${req(1200)}:${req(1205)}:%'`));
      assert.equal(rows.length, 2);
      assert.deepEqual(rows.map(r => r.account_id).sort(), [req(1200), null].sort());
      for (const row of rows) {
        assert.equal(row.code, 'recovery_ratio_high');
        assert.equal(row.metrics.charged_tokens, 5100);
        assert.equal(row.metrics.measured_recovery_tokens, 200);
        assert.equal(row.metrics.estimated_recovery_tokens, 0);
      }
      await finish(req(1200), 1206, 100);
      await finish(req(1200), 1207, 100, req(1206), null);
      const unknown = JSON.parse(await sql(`select metrics from public.editorlm_incidents where operation_key='recovery-ratio:${req(1200)}:${req(1207)}:account' and code='recovery_ratio_estimated'`));
      assert.equal(unknown.estimated_recovery_tokens, 100);
      assert.equal(await sql('select provider_paused from public.embedding_service_config'), 'f');
      assert.equal(await sql(`select used_tokens from public.embedding_entitlements where account_id='${req(1200)}'`), '5200');
    });
    await check('recovery alerts with zero charged tokens use UTC days independent of session timezone', async () => {
      await finish(req(1200), 1210, 100);
      await sql(`update public.embedding_requests set completed_at=date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' - interval '1 day' where completed_at is not null;`);
      await finish(req(1200), 1211, 100, req(1210));
      const key = `recovery-ratio:${req(1200)}:${req(1211)}:account`;
      const before = await sql(`select metrics::text from public.editorlm_incidents where operation_key='${key}'`);
      assert.equal(JSON.parse(before).charged_tokens, 0);
      assert.equal(JSON.parse(before).measured_recovery_tokens, 100);
      await sql(`begin; set local timezone='Pacific/Honolulu';
        select editorlm_private.record_editorlm_recovery_thresholds('${req(1200)}', '${req(1211)}'); commit;`);
      assert.equal(await sql(`select metrics::text from public.editorlm_incidents where operation_key='${key}'`), before);
      assert.equal(await sql(`select count(*) from public.editorlm_incidents where operation_key='${key}'`), '1');
      assert.equal(await sql('select provider_paused from public.embedding_service_config'), 'f');
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
    });
    const claimMail = (account, request) => worker(`select public.claim_editorlm_incident_mail('${account}', '${request}')`).then(JSON.parse);
    const completeMail = (account, request, notification, outcome) => worker(`select public.complete_editorlm_incident_mail(
      '${account}', '${request}', '${notification}', '${outcome}')`);
    let claimedMail;
    await check('incident email RPCs are worker-only and cannot accept forged codes, metrics or recipients', async () => {
      for (const role of ['anon', 'authenticated', 'editorlm_account_web']) {
        await assert.rejects(asRole(role, admin, `select public.claim_editorlm_incident_mail('${req(1200)}', '${req(1207)}')`, 'aal2', 'service_role'), /permission denied/);
        await assert.rejects(asRole(role, admin, `select public.complete_editorlm_incident_mail('${req(1200)}', '${req(1207)}', '${req(1300)}', 'accepted')`, 'aal2', 'service_role'), /permission denied/);
      }
      await assert.rejects(worker('select * from editorlm_private.alert_mail_counter'), /permission denied/);
      assert.equal((await claimMail(userA, req(1207))).state, 'none');
      assert.equal((await claimMail(req(1200), req(1399))).state, 'none');
      const fields = await sql(`select proargnames::text from pg_proc where proname='claim_editorlm_incident_mail'`);
      assert.equal(fields, '{p_account_id,p_request_id}');
    });
    await check('concurrent mail claims group one request incidents once and return only server metadata', async () => {
      const results = await Promise.all([claimMail(req(1200), req(1207)), claimMail(req(1200), req(1207))]);
      assert.deepEqual(results.map(row => row.state).sort(), ['claimed', 'none']);
      claimedMail = results.find(row => row.state === 'claimed');
      assert.equal(claimedMail.events.length, 3);
      assert.ok(claimedMail.events.some(row => row.code === 'provider_usage_unknown'));
      assert.ok(claimedMail.events.some(row => row.code === 'recovery_ratio_estimated' && row.account_id === null));
      assert.ok(!JSON.stringify(claimedMail).includes(fingerprint));
      assert.ok(!JSON.stringify(claimedMail).includes('input_fingerprint'));
      assert.equal(await sql('select attempts from editorlm_private.alert_mail_counter'), '1');
    });
    await check('mail acceptance is idempotent, scope-bound and never misreported as delivery or resolution', async () => {
      await assert.rejects(completeMail(userA, req(1207), claimedMail.notification_id, 'accepted'), /incident_attempt_not_found/);
      await assert.rejects(completeMail(req(1200), req(1207), claimedMail.notification_id, 'delivered'), /invalid_incident_outcome/);
      assert.deepEqual(await Promise.all([
        completeMail(req(1200), req(1207), claimedMail.notification_id, 'accepted'),
        completeMail(req(1200), req(1207), claimedMail.notification_id, 'accepted')]), ['accepted', 'accepted']);
      await assert.rejects(completeMail(req(1200), req(1207), claimedMail.notification_id, 'rejected'), /incident_outcome_conflict/);
      assert.equal(await sql(`select count(*) from public.editorlm_incidents where mail_attempt_id='${claimedMail.notification_id}'
        and mail_status='accepted' and notified_at is null and resolved_at is null`), '3');
    });
    await check('mail allowance suppression is durable, leaves incidents visible and never limits embedding', async () => {
      await sql('update editorlm_private.alert_mail_counter set daily_limit=1;');
      assert.equal((await claimMail(req(1200), req(1205))).state, 'quota_suppressed');
      assert.equal((await claimMail(req(1200), req(1205))).state, 'none');
      assert.equal(await sql(`select count(*) from public.editorlm_incidents where trigger_account_id='${req(1200)}'
        and trigger_request_id='${req(1205)}' and mail_status='quota_suppressed' and mail_error_code='email_quota_exhausted'
        and resolved_at is null and notified_at is null`), '2');
      assert.equal(await sql('select attempts from editorlm_private.alert_mail_counter'), '1');
      assert.equal((await finish(req(1200), 1310, 100)).charged_tokens, 100);
      assert.equal(await sql('select provider_paused from public.embedding_service_config'), 'f');
    });
    await check('email allowance resets by UTC day; unknown attempts are visible and never auto-retried', async () => {
      await sql(`update editorlm_private.alert_mail_counter set utc_day=(now() at time zone 'UTC')::date-1;`);
      const row = JSON.parse(await asRole('service_role', req(1200), `set local timezone='Pacific/Honolulu';
        select public.claim_editorlm_incident_mail('${req(1200)}', '${req(1211)}')`));
      assert.equal(row.state, 'claimed');
      assert.equal(await sql(`select (utc_day=(now() at time zone 'UTC')::date) || ':' || attempts from editorlm_private.alert_mail_counter`), 'true:1');
      assert.equal(await completeMail(req(1200), req(1211), row.notification_id, 'unknown'), 'unknown');
      assert.equal((await claimMail(req(1200), req(1211))).state, 'none');
      assert.equal(await sql(`select count(*) from public.editorlm_incidents where mail_attempt_id='${row.notification_id}'
        and mail_error_code='provider_outcome_unknown' and notified_at is null`), '2');
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
    });
    await check('real backup restores accounting, holds, closures, signed releases and permissions without duplicate settlement', async () => {
      const restoreDb = `${database}_restore`;
      assert.match(restoreDb, /^editorlm_billing_test_[a-f0-9]{16}_restore$/);
      const backupDirectory = mkdtempSync(join(tmpdir(), 'editorlm-restore-test-'));
      assert.equal(dirname(resolve(backupDirectory)), resolve(tmpdir()));
      assert.ok(basename(backupDirectory).startsWith('editorlm-restore-test-'));
      const backup = join(backupDirectory, 'synthetic-accounts.dump');
      const inspectSql = readFileSync(join(root, 'scripts/accounts-restore-fingerprint.sql'), 'utf8');
      let restoredCreated = false;
      try {
        const held = await reserve(req(1200), req(1490), 200);
        assert.equal(held.should_execute, true);
        const before = JSON.parse(await sql(inspectSql));
        await postgresTool(pgDump, ['--format=custom', `--file=${backup}`, database]);
        assert.ok(statSync(backup).size > 0);
        await sql(`create database ${restoreDb}`, 'postgres');
        restoredCreated = true;
        // Preserve owners, grants, triggers and data. Never use --clean against
        // an existing target or weaken privileges merely to make restore pass.
        await postgresTool(pgRestore, ['--exit-on-error', '--single-transaction', `--dbname=${restoreDb}`, backup]);
        const restored = JSON.parse(await sql(inspectSql, restoreDb));
        assert.equal(restored.length, before.length);
        for (let i = 0; i < before.length; i++) {
          assert.deepEqual(restored[i], before[i], `Restore mismatch: ${before[i].kind} ${before[i].item}`);
        }
        assert.deepEqual(JSON.parse(await sql(inspectSql)), before);
        const restoredRole = (role, statement) => sql(`begin; set local role ${role};
          set local "request.jwt.claims"='${JSON.stringify({ sub: req(1200), role, aal: 'aal1' })}'; ${statement}; commit;`, restoreDb);
        const restoredWorker = statement => restoredRole('service_role', statement);
        assert.equal(await restoredWorker('select count(*) from public.reconcile_editorlm_credit()'), '0');
        for (const role of ['anon', 'authenticated', 'service_role', 'editorlm_account_web']) {
          await assert.rejects(restoredRole(role, 'select * from public.credit_ledger'), /permission denied/);
          await assert.rejects(restoredRole(role, 'select * from editorlm_private.baseline_installation'), /permission denied/);
        }
        const used = Number(await sql(`select used_tokens from public.embedding_entitlements where account_id='${req(1200)}'`, restoreDb));
        assert.equal(await restoredWorker(`select public.begin_embedding_dispatch('${req(1200)}','${req(1490)}','${held.attempt_id}')`), 't');
        const complete = () => restoredWorker(`select public.complete_embedding_request('${req(1200)}','${req(1490)}','${held.attempt_id}',200,'measured')`).then(JSON.parse);
        assert.equal((await complete()).charged_tokens, 200);
        assert.equal((await complete()).charged_tokens, 200); // Same receipt, not a second debit.
        assert.equal(Number(await sql(`select used_tokens from public.embedding_entitlements where account_id='${req(1200)}'`, restoreDb)), used + 200);
        assert.equal(await restoredWorker('select count(*) from public.reconcile_editorlm_credit()'), '0');
        assert.deepEqual(JSON.parse(await sql(inspectSql)), before); // No restore work touched the source database.
      } finally {
        if (restoredCreated) await sql(`drop database ${restoreDb}`, 'postgres');
        // Only the validated directory this fixture created; contains synthetic
        // data only and is not a configured production backup destination.
        rmSync(backupDirectory, { recursive: true, force: true });
      }
    });
    await require('./test-credit-rates.cjs').testCreditRates({ sql, asRole, check });
    await require('./test-credit-accounting.cjs').testCreditAccounting({ sql, database, check });
    await require('./test-billing-schema.cjs').testBillingSchema({ sql, database, baseline, postgresTool, pgDump, pgRestore, check });
    await require('./test-administrator-schema.cjs').testAdministratorSchema({ sql, database, baseline, postgresTool, pgDump, pgRestore, check });
    await require('./test-admin-user-dashboard-schema.cjs').testAdminUserDashboardSchema({ sql, database, baseline, postgresTool, pgDump, pgRestore, check });
    await require('./test-billing-plans.cjs').testBillingPlans({ sql, asRole, check });
    await require('./test-administrator-access.cjs').testAdministratorAccess({ sql, asRole, check });
    await require('./test-admin-user-dashboard.cjs').testAdminUserDashboard({ sql, asRole, check });
    await require('./test-free-allocations.cjs').testFreeAllocations({ sql, asRole, check });
    await require('./test-trial-activation.cjs').testTrialActivation({ sql, asRole, check, database, postgresTool, pgDump, pgRestore });
    await require('./test-trial-access-requests.cjs').testTrialAccessRequests({ sql, asRole, check });
    process.stdout.write(`PASS ${assertions} real PostgreSQL billing checks, including concurrent sessions and backup/restore.\n`);
  } finally {
    // Exact database created above; no path, production URL or user input enters DROP.
    assert.match(database, /^editorlm_billing_test_[a-f0-9]{16}$/);
    await sql(`drop database ${database};`, 'postgres');
  }
}
main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
