if (require.main === module) require('./test-report.cjs').superviseEntry('test-administrator-schema');
// Forward function update rehearsed on an actual restored, disposable local DB.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { prepareAdministratorAccess, MODULE } = require('./prepare-administrator-access.cjs');
async function testAdministratorSchema({ sql, database, baseline, postgresTool, pgDump, pgRestore, check }) {
  assert.match(database, /^editorlm_billing_test_[a-f0-9]{16}$/);
  const root = path.resolve(__dirname, '..'), source = `${database}_before_admin`, restored = `${database}_admin_restore`;
  const folder = fs.mkdtempSync(path.join(tmpdir(),'editorlm-administrator-rehearsal-'));
  const module = fs.readFileSync(path.join(root,'gateway/supabase/baseline',MODULE),'utf8').replace(/\r\n/g,'\n');
  const previous = baseline.sql.replace(module,'');
  assert.notEqual(previous, baseline.sql);
  const update = await prepareAdministratorAccess(root);
  const fingerprint = fs.readFileSync(path.join(root,'scripts/accounts-restore-fingerprint.sql'),'utf8');
  const inspect = name => sql(fingerprint,name).then(JSON.parse);
  const created = [], account = '86000000-0000-4000-8000-000000000001';
  try {
    for(const name of [source,restored]) { await sql(`create database ${name}`,'postgres'); created.push(name); }
    await sql(`create schema auth;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
      create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
      grant usage on schema auth to anon,authenticated,service_role;`,source);
    await sql(previous,source);
    await sql(`update public.embedding_service_config set signup_enabled=true,grants_enabled=true,legacy_entitlement_fallback_enabled=false;
      insert into auth.users values('${account}','administrator-update@example.invalid',now());
      insert into public.editorlm_admins(account_id) values('${account}');`,source);
    const before = await inspect(source), backup = path.join(folder,'synthetic.dump');
    await postgresTool(pgDump,['--format=custom',`--file=${backup}`,`--dbname=${source}`]);
    await postgresTool(pgRestore,['--exit-on-error',`--dbname=${restored}`,backup]);
    await check('administrator function update restores a populated DB, rejects altered originals and rolls back late failure',async () => {
      assert.deepEqual(await inspect(restored), before);
      await sql("create or replace function editorlm_private.plan_access_allowed(p_account_id uuid) returns boolean language sql security definer set search_path='' stable as $$ select true $$",restored);
      await assert.rejects(sql(update.sql,restored),/administrator_source_changed/);
      const original = before.find(row => row.kind==='function' && row.item.startsWith('editorlm_private.plan_access_allowed(')).value.definition;
      await sql(original,restored);
      const broken = update.sql.replace('  insert into editorlm_private.schema_updates',"  raise exception 'administrator_late_fixture_failure';\n  insert into editorlm_private.schema_updates");
      await assert.rejects(sql(broken,restored),/administrator_late_fixture_failure/);
      assert.deepEqual(await inspect(restored), before);
    });
    await check('administrator update preserves every account and balance, is replayable and rejects changed receipts or permissions',async () => {
      await sql(update.sql,restored);
      const after = await inspect(restored);
      for(const old of before.filter(row => ['table','sequence'].includes(row.kind) && row.item!=='editorlm_private.schema_updates')) {
        assert.deepEqual(after.find(row => row.kind===old.kind && row.item===old.item),old);
      }
      await sql(update.sql,restored);
      assert.deepEqual(await inspect(restored),after);
      await assert.rejects(sql(update.sql.replaceAll(update.manifest.contentSha256,'f'.repeat(64)),restored),/administrator_update_content_changed/);
      // The account read records request activity; roll back this probe so the
      // following exact preservation assertion still isolates the schema update.
      const data = JSON.parse(await sql(`begin; set local role authenticated;
        set local "request.jwt.claims"='{"sub":"${account}","role":"authenticated"}';
        select public.get_current_editorlm_billing_v2(); rollback;`,restored));
      assert.equal(data.plan.administrator_access,true);
      assert.equal(data.account.allowance_tokens,2000000);
      await sql('grant execute on function public.get_current_editorlm_billing_v2() to anon',restored);
      await assert.rejects(sql(update.sql,restored),/administrator_permissions_changed/);
      await sql('revoke execute on function public.get_current_editorlm_billing_v2() from anon',restored);
      assert.deepEqual(await inspect(restored),after);
      assert.deepEqual(await inspect(source),before);
    });
  } finally {
    for(const name of created.reverse()) await sql(`drop database ${name}`,'postgres');
    const resolved = path.resolve(folder);
    assert.equal(path.dirname(resolved),path.resolve(tmpdir()));
    assert.ok(path.basename(resolved).startsWith('editorlm-administrator-rehearsal-'));
    fs.rmSync(resolved,{recursive:true,force:true});
  }
}
module.exports = { testAdministratorSchema };
