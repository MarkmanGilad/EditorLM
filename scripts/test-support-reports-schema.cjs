// Forward support-report update rehearsed on a restored, disposable local DB.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { prepareSupportReports, MODULE } = require('./prepare-support-reports.cjs');
async function testSupportReportsSchema({ sql, database, baseline, postgresTool, pgDump, pgRestore, check }) {
  assert.match(database, /^editorlm_billing_test_[a-f0-9]{16}$/);
  const root = path.resolve(__dirname, '..'), source = `${database}_before_support`, restored = `${database}_support_restore`;
  const folder = fs.mkdtempSync(path.join(tmpdir(), 'editorlm-support-rehearsal-'));
  const module = fs.readFileSync(path.join(root, 'gateway/supabase/baseline', MODULE), 'utf8').replace(/\r\n/g, '\n');
  const previous = baseline.sql.replace(module, '');
  assert.notEqual(previous, baseline.sql);
  const update = await prepareSupportReports(root);
  const fingerprint = fs.readFileSync(path.join(root, 'scripts/accounts-restore-fingerprint.sql'), 'utf8');
  const inspect = name => sql(fingerprint, name).then(JSON.parse);
  const created = [];
  const record = (purpose, id) => `insert into editorlm_web.records(purpose,id,sealed,expires_at) values('${purpose}','${id}','sealed-fixture',now()+interval '1 day')`;
  try {
    for (const name of [source, restored]) { await sql(`create database ${name}`, 'postgres'); created.push(name); }
    await sql(`create schema auth;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
      create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
      grant usage on schema auth to anon,authenticated,service_role;`, source);
    await sql(previous, source);
    await sql(`${record('website_signin', 'a'.repeat(64))}; ${record('browser_session', 'b'.repeat(64))};`, source);
    await assert.rejects(sql(record('support_report', 'c'.repeat(64)), source), /records_purpose_check/);
    const before = await inspect(source), backup = path.join(folder, 'synthetic.dump');
    await postgresTool(pgDump, ['--format=custom', `--file=${backup}`, `--dbname=${source}`]);
    await postgresTool(pgRestore, ['--exit-on-error', `--dbname=${restored}`, backup]);
    await check('support update restores a populated DB, requires the billing schema and rolls back late failure', async () => {
      assert.deepEqual(await inspect(restored), before);
      const broken = update.sql.replace('  insert into editorlm_private.schema_updates', "  raise exception 'support_late_fixture_failure';\n  insert into editorlm_private.schema_updates");
      await assert.rejects(sql(broken, restored), /support_late_fixture_failure/);
      assert.deepEqual(await inspect(restored), before);
      await sql('create table editorlm_web.download_counts(id int)', restored);
      await assert.rejects(sql(update.sql, restored), /support_objects_partially_exist/);
      await sql('drop table editorlm_web.download_counts', restored);
      assert.deepEqual(await inspect(restored), before);
    });
    await check('support update preserves every record, matches a fresh schema, is replayable and rejects changed receipts or permissions', async () => {
      await sql(update.sql, restored);
      const after = await inspect(restored);
      for (const old of before.filter(row => ['table', 'sequence'].includes(row.kind) && row.item !== 'editorlm_private.schema_updates')) {
        assert.deepEqual(after.find(row => row.kind === old.kind && row.item === old.item), old);
      }
      const schema = rows => rows.filter(row => !['table', 'sequence'].includes(row.kind));
      assert.deepEqual(schema(after), schema(await inspect(database)));
      await sql(update.sql, restored);
      assert.deepEqual(await inspect(restored), after);
      await assert.rejects(sql(update.sql.replaceAll(update.manifest.contentSha256, 'f'.repeat(64)), restored), /support_update_content_changed/);
      await sql('grant select on editorlm_web.download_counts to anon', restored);
      await assert.rejects(sql(update.sql, restored), /support_permissions_changed/);
      await sql('revoke select on editorlm_web.download_counts from anon', restored);
      assert.deepEqual(await inspect(restored), after);
      assert.deepEqual(await inspect(source), before);
    });
    await check('support records and download counters work for the restricted web role only', async () => {
      await sql(`begin; set local role editorlm_account_web; ${record('support_report', 'c'.repeat(64))};
        insert into editorlm_web.download_counts values(current_date,'windows','2.6.46',1)
          on conflict(day,platform,version) do update set requests=editorlm_web.download_counts.requests+1;
        insert into editorlm_web.download_counts values(current_date,'windows','2.6.46',1)
          on conflict(day,platform,version) do update set requests=editorlm_web.download_counts.requests+1; commit;`, restored);
      assert.equal(await sql("select requests from editorlm_web.download_counts where platform='windows'", restored), '2');
      await assert.rejects(sql("begin; set local role editorlm_account_web; delete from editorlm_web.download_counts; commit;", restored), /permission denied/);
      await assert.rejects(sql("begin; set local role editorlm_account_web; insert into editorlm_web.download_counts values(current_date,'linux','1',1); commit;", restored), /download_counts_platform_check/);
      await assert.rejects(sql("begin; set local role anon; select count(*) from editorlm_web.download_counts; commit;", restored), /permission denied/);
    });
  } finally {
    for (const name of created.reverse()) await sql(`drop database ${name}`, 'postgres');
    const resolved = path.resolve(folder);
    assert.equal(path.dirname(resolved), path.resolve(tmpdir()));
    assert.ok(path.basename(resolved).startsWith('editorlm-support-rehearsal-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}
module.exports = { testSupportReportsSchema };
