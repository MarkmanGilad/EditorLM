// Current-contract reset acceptance on its own fresh localhost database only.
const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');
const {existsSync} = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {prepareBaseline} = require('./prepare-accounts-baseline.cjs');
const root = path.resolve(__dirname, '..');
const psql = process.env.EDITORLM_TEST_PSQL || path.join(root,'.test-postgres/pgsql/bin/psql.exe');
const python = process.env.EDITORLM_TEST_PYTHON || 'python';
const port = Number(process.env.EDITORLM_TEST_PGPORT || 55439);
assert.ok(Number.isInteger(port) && port>=1024 && port<=65535 && existsSync(psql));
assert.equal(process.argv.length,2);
const db='editorlm_cloud_reset_test_'+randomBytes(8).toString('hex');
const uid='77000000-0000-4000-8000-000000000001';
const admin='77000000-0000-4000-8000-000000000002';
const action='77000000-0000-4000-8000-000000000003';
const prior='77000000-0000-4000-8000-000000000005';
const email='markman@mt-law.co.il';
function sql(text,database=db) {
  const result=spawnSync(psql,['-X','-q','-A','-t','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p',String(port),'-U','postgres','-d',database],
    {input:text,encoding:'utf8',windowsHide:true,timeout:120000,
      env:{...process.env,PGPASSWORD:'',PGOPTIONS:'',PGCLIENTENCODING:'UTF8',PGCONNECT_TIMEOUT:'5'}});
  if(result.status!==0)throw Error(result.stderr || 'Isolated reset SQL failed');
  return result.stdout.trim();
}
function generatedSql() {
  const result=spawnSync(python,['-B','-c',
    "import importlib.util,json;from pathlib import Path;s=importlib.util.spec_from_file_location('r',Path('scripts/reset-cloud-test-user.py'));r=importlib.util.module_from_spec(s);s.loader.exec_module(r);"+
    `r.EMAIL='${email}';print(json.dumps({'freeze':r.freeze_sql('${uid}','${admin}'),'close':r.close_sql('${uid}','${admin}','${action}'),'final':r.finalize_sql('${uid}','${admin}'),`+
    `'purge':r.purge_account_sql('${uid}','${admin}',['${prior}']),'guard':'begin;'+r.purge_guard_sql('${uid}','${admin}',['${prior}'])+'commit;',`+
    `'priorClose':r.close_sql('${prior}','${admin}','77000000-0000-4000-8000-000000000006'),'priorFinal':r.finalize_sql('${prior}','${admin}')}))`],
    {cwd:root,encoding:'utf8',windowsHide:true,timeout:20000});
  assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
}
async function main() {
  const queries=generatedSql();let checks=0;
  sql(`create database ${db}`,'postgres');
  try {
    sql(`create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
      create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
      create function auth.role() returns text language sql stable as $$select auth.jwt()->>'role'$$;
      grant usage on schema auth to anon,authenticated,service_role;`);
    sql((await prepareBaseline(root)).sql);
    sql(`insert into auth.users values('${uid}','${email}',now()),('${admin}','admin@example.invalid',now()),('${prior}','${email}',now());
      update public.editorlm_accounts set status='active' where id in ('${uid}','${admin}');
      update public.editorlm_accounts set status='active' where id='${prior}';
      insert into public.editorlm_admins(account_id) values('${admin}');
      select editorlm_private.post_credit('${uid}','adjustment',1000,'reset-fixture','isolated fixture');`);
    sql(queries.priorClose);sql(`delete from auth.users where id='${prior}'`);sql(queries.priorFinal);
    // Represent an old completed reset that retained trial identity protection.
    sql(`insert into editorlm_private.trial_identity_keys values('reset-test',repeat('1',64));
      insert into editorlm_private.trial_redemptions(id,account_id) values('77000000-0000-4000-8000-000000000007','${prior}');
      insert into editorlm_private.trial_identities values('reset-test',repeat('2',64),'77000000-0000-4000-8000-000000000007');
      create schema editorlm_office;create table editorlm_office.records(account_id uuid,sealed text);
      insert into editorlm_office.records values('${uid}','fixture'),('${prior}','old-fixture'),('${admin}','other');
      insert into editorlm_web.records(purpose,id,sealed,account_id) values('browser_session',repeat('a',64),'fixture','${prior}');
      insert into public.editorlm_invites(email,allowance_tokens) values('${email}',100);`);
    const otherBefore=sql(`select row_to_json(a)::text from public.editorlm_accounts a where id='${admin}'`);
    sql(`update public.editorlm_accounts set ever_paid=true where id='${prior}'`);
    assert.throws(()=>sql(queries.guard),/test_reset_history_unsafe/);checks++;
    sql(`update public.editorlm_accounts set ever_paid=false where id='${prior}'`);
    sql(queries.guard);checks++;
    sql(`update public.editorlm_accounts set ever_paid=true where id='${uid}'`);
    assert.throws(()=>sql(queries.freeze),/test_reset_account_unsafe/);checks++;
    sql(`update public.editorlm_accounts set ever_paid=false where id='${uid}'`);
    sql(queries.freeze);
    assert.equal(sql(`select status from public.editorlm_accounts where id='${uid}'`),'suspended');checks++;
    sql(queries.close);
    assert.equal(sql(`select status from public.editorlm_accounts where id='${uid}'`),'deleted');checks++;
    assert.equal(sql(`select allowance_tokens-used_tokens from public.embedding_entitlements where account_id='${uid}'`),'0');checks++;
    assert.equal(sql(`select count(*) from public.credit_ledger where account_id='${uid}'`),'2');checks++;
    assert.throws(()=>sql(queries.final),/test_reset_auth_cleanup_pending/);checks++;
    // Test fixture simulates the supported provider's Auth-row removal. Product tool never issues this SQL.
    sql(`delete from auth.users where id='${uid}'`);
    sql(queries.final);
    sql(queries.close);sql(queries.final); // Resume after Auth's FK detached the account.
    assert.equal(sql(`select count(*) from public.editorlm_accounts where id='${uid}' and status='deleted' and auth_user_id is null`),'1');checks++;
    assert.equal(sql(`select count(*) from public.editorlm_admin_audit where target_id='${uid}' and action='operator_test_cloud_reset'`),'3');checks++;
    assert.equal(sql(`select row_to_json(a)::text from public.editorlm_accounts a where id='${admin}'`),otherBefore);checks++;
    // An unhandled future account reference must roll back the entire purge.
    sql(`create table public.reset_unknown_reference(owner_id uuid);insert into public.reset_unknown_reference values('${prior}')`);
    assert.throws(()=>sql(queries.purge),/test_reset_account_reference_remains/);checks++;
    assert.equal(sql(`select count(*) from public.editorlm_accounts where id in ('${uid}','${prior}')`),'2');checks++;
    sql('drop table public.reset_unknown_reference');
    sql(queries.purge);sql(queries.purge); // Covers commit succeeded / response lost.
    for (const table of ['public.editorlm_accounts','public.credit_ledger','public.embedding_requests',
      'public.editorlm_account_closures','public.editorlm_plan_assignments','public.editorlm_capability_grants',
      'editorlm_private.trial_redemptions','editorlm_web.records','editorlm_office.records']) {
      const column=table==='public.editorlm_accounts'?'id':'account_id';
      assert.equal(sql(`select count(*) from ${table} where ${column} in ('${uid}','${prior}')`),'0',table);checks++;
    }
    assert.equal(sql("select count(*) from editorlm_private.trial_identities where key_id='reset-test'"),'0');checks++;
    assert.equal(sql(`select count(*) from public.editorlm_invites where email='${email}'`),'0');checks++;
    assert.equal(sql(`select count(*) from public.editorlm_admin_audit where target_id in ('${uid}','${prior}')`),'0');checks++;
    assert.equal(sql(`select count(*) from editorlm_private.admin_operation_receipts where target_id in ('${uid}','${prior}')`),'0');checks++;
    assert.equal(sql(`select sealed from editorlm_office.records where account_id='${admin}'`),'other');checks++;
    assert.equal(sql(`select row_to_json(a)::text from public.editorlm_accounts a where id='${admin}'`),otherBefore);checks++;
    sql(`insert into auth.users values('77000000-0000-4000-8000-000000000004','${email}',now())`);
    assert.equal(sql(`select count(*) from public.editorlm_accounts where id='77000000-0000-4000-8000-000000000004'`),'1');checks++;
    assert.throws(()=>sql(queries.purge),/test_reset_email_registered_again/);checks++;
    console.log(`PASS ${checks} reset SQL checks in a fresh disposable localhost database.`);
  } finally {
    assert.match(db,/^editorlm_cloud_reset_test_[a-f0-9]{16}$/);
    sql(`drop database ${db}`,'postgres');
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
