// Fresh-credit acceptance only: no legacy schema, reset or migration rehearsal.
const { randomBytes } = require('node:crypto');
const { existsSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { spawn } = require('node:child_process');
const { testCreditAccounting } = require('./test-credit-accounting.cjs');

if (process.argv.length !== 2) throw Error('No host, database or other arguments are accepted');
const root = resolve(__dirname, '..');
const psql = process.env.EDITORLM_TEST_PSQL || join(root, '.test-postgres/pgsql/bin/psql.exe');
const port = Number(process.env.EDITORLM_TEST_PGPORT || 55439);
if (!existsSync(psql) || !Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Configure local test psql and port');
const database = 'editorlm_billing_test_' + randomBytes(8).toString('hex');
let passed = 0;

function sql(statement, target) {
  if (!['postgres', database + '_credits'].includes(target)) throw Error('Unexpected test database');
  const environment = { ...process.env, PGHOSTADDR: '127.0.0.1', PGSSLMODE: 'disable',
    PGCLIENTENCODING: 'UTF8', PGCONNECT_TIMEOUT: '15', PGPASSWORD: '', PGOPTIONS: '' };
  delete environment.PGSERVICE;
  delete environment.PGSERVICEFILE;
  return new Promise((accept, reject) => {
    const child = spawn(psql, ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
      '-p', String(port), '-U', 'postgres', '-d', target], {
      windowsHide: true, cwd: root, stdio: ['pipe', 'pipe', 'pipe'],
      env: environment,
    });
    let stdout = '', stderr = '';
    const timeout = setTimeout(() => child.kill(), 40000);
    child.stdout.on('data', chunk => stdout += chunk);
    child.stderr.on('data', chunk => stderr += chunk);
    child.stdin.on('error', () => {});
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('close', code => {
      clearTimeout(timeout);
      if (code === 0) accept(stdout.trim()); else reject(Error(stderr.trim() || `psql exit ${code}`));
    });
    child.stdin.end(statement);
  });
}

// Supabase supplies these platform roles. A clean localhost PostgreSQL
// instance does not, so create only the missing fixture roles before testing.
const platformRoles = `do $$ begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;`;
sql(platformRoles, 'postgres').then(() => testCreditAccounting({ sql, database, check: async (name, action) => {
  await action(); process.stdout.write(`ok ${++passed} - ${name}\n`);
} })).then(() => process.stdout.write(`PASS ${passed} fresh-credit checks\n`)).catch(error => {
  process.stderr.write(String(error.stack || error) + '\n'); process.exitCode = 1;
});
