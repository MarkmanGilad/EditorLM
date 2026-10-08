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
    `print(json.dumps({'freeze':r.freeze_sql('${uid}','${admin}'),'close':r.close_sql('${uid}','${admin}','${action}'),'final':r.finalize_sql('${uid}','${admin}')}))`],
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
    sql(`insert into auth.users values('${uid}','markman.gilad@gmail.com',now()),('${admin}','admin@example.invalid',now());
      update public.editorlm_accounts set status='active' where id in ('${uid}','${admin}');
      insert into public.editorlm_admins(account_id) values('${admin}');
      select editorlm_private.post_credit('${uid}','adjustment',1000,'reset-fixture','isolated fixture');`);
    const otherBefore=sql(`select row_to_json(a)::text from public.editorlm_accounts a where id='${admin}'`);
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
    sql(`insert into auth.users values('77000000-0000-4000-8000-000000000004','markman.gilad@gmail.com',now())`);
    assert.equal(sql(`select count(*) from public.editorlm_accounts where id='77000000-0000-4000-8000-000000000004'`),'1');checks++;
    console.log(`PASS ${checks} reset SQL checks in a fresh disposable localhost database.`);
  } finally {
    assert.match(db,/^editorlm_cloud_reset_test_[a-f0-9]{16}$/);
    sql(`drop database ${db}`,'postgres');
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
