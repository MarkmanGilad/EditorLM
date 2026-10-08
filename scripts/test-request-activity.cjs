// Real, Docker-free PostgreSQL acceptance tests. Creates/drops only its own random
// database on 127.0.0.1. Never accepts a remote host, URL, password or existing DB.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync, existsSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { spawn } = require('node:child_process');
const root = resolve(__dirname, '..');
const psql = process.env.EDITORLM_TEST_PSQL || join(root, '.test-postgres/pgsql/bin/psql.exe');
const port = Number(process.env.EDITORLM_TEST_PGPORT || 55439);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || !existsSync(psql)) throw new Error('Configure a local test psql executable and port');
const database = `editorlm_billing_test_${randomBytes(8).toString('hex')}`;
let assertions = 0;

function sql(statement, db = database) {
  return new Promise((accept, reject) => {
    const child = spawn(psql, ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', db], {
      windowsHide: true, cwd: root, env: { ...process.env, PGCLIENTENCODING: 'UTF8', PGCONNECT_TIMEOUT: '5', PGPASSWORD: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    const timeout = setTimeout(() => child.kill(), 20000);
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
const check = async (name, fn) => { await fn(); assertions++; process.stdout.write(`ok ${assertions} - ${name}\n`); };

async function main() {
 await sql(`do $$ begin
   if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
   if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
   if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
 end $$; create database ${database}`, 'postgres');
 try {
  await sql(`create schema auth;
   create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
   create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
   create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
   create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
   grant usage on schema auth to anon,authenticated,service_role;`);
  // Isolate activity/schema behavior from unrelated unpublished package inventory.
  const {MODULES}=require('../scripts/prepare-accounts-baseline.cjs');
  await sql('begin;'+MODULES.map(name=>readFileSync(join(root,'gateway/supabase/baseline',name),'utf8')).join('\n')+'commit;');
  await require('../scripts/test-admin-user-dashboard.cjs').testAdminUserDashboard({sql,asRole,check});
  console.log(`PASS ${assertions} dashboard/activity checks on disposable localhost database`);
 } finally {await sql(`drop database ${database} with (force)`, 'postgres');}
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
