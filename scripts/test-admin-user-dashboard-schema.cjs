if (require.main === module) require('./test-report.cjs').superviseEntry('test-admin-user-dashboard-schema');
// Forward read-only function update rehearsed on a restored, disposable local DB.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { prepareAdminUserDashboard, MODULE } = require('./prepare-admin-user-dashboard.cjs');
async function testAdminUserDashboardSchema({ sql, database, baseline, postgresTool, pgDump, pgRestore, check }) {
  assert.match(database, /^editorlm_billing_test_[a-f0-9]{16}$/);
  const root = path.resolve(__dirname, '..'), source = `${database}_before_dashboard`, restored = `${database}_dashboard_restore`;
  const folder = fs.mkdtempSync(path.join(tmpdir(),'editorlm-dashboard-rehearsal-'));
  const module = fs.readFileSync(path.join(root,'gateway/supabase/baseline',MODULE),'utf8').replace(/\r\n/g,'\n');
  const previous = baseline.sql.replace(module,'');
  assert.notEqual(previous, baseline.sql);
  const update = await prepareAdminUserDashboard(root);
  const fingerprint = fs.readFileSync(path.join(root,'scripts/accounts-restore-fingerprint.sql'),'utf8');
  const inspect = name => sql(fingerprint,name).then(JSON.parse);
  const created = [], account = '88000000-0000-4000-8000-000000000001';
  try {
    for(const name of [source,restored]) { await sql(`create database ${name}`,'postgres'); created.push(name); }
    await sql(`create schema auth;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
      create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
      grant usage on schema auth to anon,authenticated,service_role;`,source);
    await sql(previous,source);
    await sql(`update public.embedding_service_config set signup_enabled=true,grants_enabled=true,legacy_entitlement_fallback_enabled=false;
      insert into auth.users values('${account}','dashboard-update@example.invalid',now());
      update public.editorlm_accounts set status='active' where id='${account}';
      insert into public.editorlm_admins(account_id) values('${account}');`,source);
    const before = await inspect(source), backup = path.join(folder,'synthetic.dump');
    await postgresTool(pgDump,['--format=custom',`--file=${backup}`,`--dbname=${source}`]);
    await postgresTool(pgRestore,['--exit-on-error',`--dbname=${restored}`,backup]);
    await check('dashboard function update restores a populated DB, requires the billing schema and rolls back late failure',async () => {
      assert.deepEqual(await inspect(restored), before);
      const broken = update.sql.replace('  insert into editorlm_private.schema_updates',"  raise exception 'dashboard_late_fixture_failure';\n  insert into editorlm_private.schema_updates");
      await assert.rejects(sql(broken,restored),/dashboard_late_fixture_failure/);
      assert.deepEqual(await inspect(restored), before);
      await sql("create function public.admin_get_editorlm_user_summary() returns jsonb language sql stable as $$ select '{}'::jsonb $$",restored);
      await assert.rejects(sql(update.sql,restored),/dashboard_function_already_exists/);
      await sql('drop function public.admin_get_editorlm_user_summary()',restored);
      assert.deepEqual(await inspect(restored), before);
    });
    await check('dashboard update preserves every record, matches a fresh schema, is replayable and rejects changed receipts or permissions',async () => {
      await sql(update.sql,restored);
      const after = await inspect(restored);
      for(const old of before.filter(row => ['table','sequence'].includes(row.kind) && row.item!=='editorlm_private.schema_updates')) {
        assert.deepEqual(after.find(row => row.kind===old.kind && row.item===old.item),old);
      }
      const schema = rows => rows.filter(row => !['table','sequence'].includes(row.kind));
      assert.deepEqual(schema(after), schema(await inspect(database)));
      await sql(update.sql,restored);
      assert.deepEqual(await inspect(restored),after);
      await assert.rejects(sql(update.sql.replaceAll(update.manifest.contentSha256,'f'.repeat(64)),restored),/dashboard_update_content_changed/);
      const summary = JSON.parse(await sql(`begin; set local role authenticated;
        set local "request.jwt.claims"='{"sub":"${account}","role":"authenticated","aal":"aal2"}';
        select public.admin_get_editorlm_user_summary(); commit;`,restored));
      assert.equal(summary.registered,0);
      await sql('grant execute on function public.admin_get_editorlm_user_summary() to anon',restored);
      await assert.rejects(sql(update.sql,restored),/dashboard_permissions_changed/);
      await sql('revoke execute on function public.admin_get_editorlm_user_summary() from anon',restored);
      assert.deepEqual(await inspect(restored),after);
      assert.deepEqual(await inspect(source),before);
    });
  } finally {
    for(const name of created.reverse()) await sql(`drop database ${name}`,'postgres');
    const resolved = path.resolve(folder);
    assert.equal(path.dirname(resolved),path.resolve(tmpdir()));
    assert.ok(path.basename(resolved).startsWith('editorlm-dashboard-rehearsal-'));
    fs.rmSync(resolved,{recursive:true,force:true});
  }
}
module.exports = { testAdminUserDashboardSchema };
