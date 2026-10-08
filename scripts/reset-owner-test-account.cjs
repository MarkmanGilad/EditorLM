/* Read-only compatibility preview. Destructive legacy account SQL is retired.
 * Use scripts/reset-cloud-test-user.py on the private control host for the
 * reviewed cloud/account/license reset. This tool never mutates server data. */
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const PROJECT = 'kggaqypblwbpttlovtns';
const EMAIL = 'markman.gilad@gmail.com';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function options(args) {
  if (!args.length || args.length === 1 && args[0] === '--preview') return { mode: 'preview' };
  throw Error('owner_reset_retired_use_private_cloud_test_reset');
}

const previewSql = `begin read only;
select a.id as account_id,a.auth_user_id,a.status,a.ever_paid,
 e.allowance_tokens,e.used_tokens,e.reserved_tokens,
 (select count(*) from public.editorlm_admins where account_id=a.id) as admin_rows,
 (select count(*) from public.embedding_requests where account_id=a.id) as embedding_requests,
 (select count(*) from public.credit_ledger where account_id=a.id) as ledger_rows
from auth.users u join public.editorlm_accounts a on a.auth_user_id=u.id
left join public.embedding_entitlements e on e.account_id=a.id where lower(u.email)='${EMAIL}';
commit;`;

// Destructive legacy SQL is retired. Use reset-cloud-test-user.py on the private control host.

function main(args) {
  options(args);
  const root = path.resolve(__dirname, '..');
  const cli = path.join(root, '.test-runtime', 'supabase-cli-2.116.0', process.platform === 'win32' ? 'supabase.exe' : 'supabase');
  if (!fs.existsSync(cli)) throw Error('owner_reset_cli_missing');
  function query(sql) {
    const file = path.join(root, '.test-runtime', `owner-reset-${randomUUID()}.sql`);
    fs.writeFileSync(file, sql, { flag: 'wx', mode: 0o600 });
    try {
      const result = spawnSync(cli, ['db', 'query', '--linked', '--project-ref', PROJECT, '--workdir', path.join(root, 'gateway'),
        '--output', 'json', '--file', file], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 60000,
        env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: 'true', DO_NOT_TRACK: '1' } });
      if (result.status !== 0) {
        // Surface only a known guard name from the database error; never echo raw CLI output.
        const guard = /owner_test_[a-z_]+|operator_required/.exec(`${result.stdout}${result.stderr}`);
        throw Error(guard ? `owner_reset_refused_${guard[0]}` : 'owner_reset_cli_failed');
      }
      try { return JSON.parse(result.stdout); } catch { throw Error('owner_reset_response_invalid'); }
    } finally { fs.unlinkSync(file); }
  }
  console.log(JSON.stringify(query(previewSql)));
}

module.exports = { options, previewSql };
if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) {
    console.error(/^owner_reset_[a-z_]+$/.test(error.message) ? error.message : 'owner_reset_failed_sensitive_diagnostics_withheld');
    process.exitCode = 1;
  }
}
