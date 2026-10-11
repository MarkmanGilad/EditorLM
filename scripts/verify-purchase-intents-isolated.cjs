// Targeted purchase-policy regression on a disposable localhost database.
const {randomBytes}=require('node:crypto');
const {spawn}=require('node:child_process');
const {existsSync}=require('node:fs');
const {resolve}=require('node:path');
const {prepareBaseline}=require('./prepare-accounts-baseline.cjs');
const {testPurchaseIntents}=require('./test-purchase-intents.cjs');
const port=Number(process.env.EDITORLM_TEST_PGPORT);
const psql=process.env.EDITORLM_TEST_PSQL;
if(!Number.isInteger(port)||port<1024||port>65535||!psql||!existsSync(psql)||process.argv.length!==2)
  throw new Error('Explicit local psql and port are required');
const database='editorlm_billing_test_'+randomBytes(8).toString('hex')+'_credits';
const root=resolve(__dirname,'..');
function sql(statement,db=database){
  return new Promise((accept,reject)=>{
    const child=spawn(psql,['-X','-q','-A','-t','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p',String(port),'-U','postgres','-d',db],
      {cwd:root,windowsHide:true,env:{...process.env,PGPASSWORD:'',PGOPTIONS:'',PGCLIENTENCODING:'UTF8',PGCONNECT_TIMEOUT:'15'},stdio:['pipe','pipe','pipe']});
    let output='',error='';const timeout=setTimeout(()=>child.kill(),40000);
    child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>error+=part);
    child.stdin.on('error',()=>{});
    child.on('error',caught=>{clearTimeout(timeout);reject(caught);});
    child.on('close',code=>{clearTimeout(timeout);code===0?accept(output.trim()):reject(new Error(error||'Local SQL process failed'));});
    child.stdin.end(statement);
  });
}
const admin='bd000000-0000-4000-8000-000000000001';
const role=(name,subject,statement,aal='aal1')=>sql(`begin;set local role ${name};
  set local "request.jwt.claims"='${JSON.stringify({role:name,sub:subject,aal})}';${statement};commit`);
async function main(){
  let created=false,count=0;
  try{
    await sql(`create database ${database}`,'postgres');created=true;
    await sql(`create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
      create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
      create function auth.role() returns text language sql stable as $$select auth.jwt()->>'role'$$;
      grant usage on schema auth to anon,authenticated,service_role;`);
    await sql((await prepareBaseline(root,{ledgerUnit:'microcredits'})).sql);
    await sql(`select editorlm_private.bind_payment_deployment('sandbox','abcdefghijklmnopqrst','https://test-account.editorlm.com');
      insert into auth.users values('${admin}','admin@example.invalid',clock_timestamp());
      update public.editorlm_accounts set status='active' where id='${admin}';
      insert into public.editorlm_admins(account_id) values('${admin}');`);
    await testPurchaseIntents({query:sql,role,manage:statement=>role('authenticated',admin,statement,'aal2'),
      check:async(name,fn)=>{await fn();count++;process.stdout.write(`ok ${count} - ${name}\n`);}});
    process.stdout.write(`PASS ${count} isolated purchase policy checks on localhost\n`);
  }finally{if(created)await sql(`drop database ${database} with (force)`,'postgres');}
}
main().catch(error=>{process.stderr.write(error.message+'\n');process.exitCode=1;});
