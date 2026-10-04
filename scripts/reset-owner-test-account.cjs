/* Temporary development operator tool. Never shipped in the VSIX. Hard-deletes the
 * owner's test account and all of its hosted rows (requests, ledger, audit) in one
 * transaction; local files are untouched. Preview is the default; every apply is
 * pinned to the reviewed UUID and owner email and refuses administrator accounts. */
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const PROJECT = 'kggaqypblwbpttlovtns';
const EMAIL = 'markman.gilad@gmail.com';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function options(args) {
  if (!args.length || args.length === 1 && args[0] === '--preview') return { mode: 'preview' };
  if (args.length !== 5 || !['--rehearse', '--apply'].includes(args[0]) || args[1] !== '--account'
      || !UUID.test(args[2]) || args[3] !== '--confirm-email' || args[4] !== EMAIL) throw Error('owner_reset_arguments_invalid');
  return { mode: args[0].slice(2), target: args[2] };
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

// Children with ON DELETE RESTRICT (or no foreign key) are removed explicitly before the
// account; the remaining account tables cascade from editorlm_accounts and auth.users.
const ACCOUNT_TABLES = ['public.editorlm_request_allocations', 'public.embedding_requests', 'public.editorlm_free_allocations',
  'public.credit_ledger', 'public.editorlm_account_closures', 'public.editorlm_credit_requests', 'public.editorlm_legal_holds',
  'public.editorlm_rate_limits', 'public.embedding_entitlements', 'public.skill_entitlements',
  'public.account_capability_entitlements', 'editorlm_private.trial_redemptions', 'editorlm_web.records'];

function deleteSql(target, rehearsal = false) {
  if (!UUID.test(target)) throw Error('owner_reset_identity_invalid');
  return `begin;
set local lock_timeout='5s'; set local statement_timeout='30s';
do $reset$
declare target constant uuid:='${target}'; a public.editorlm_accounts%rowtype;
begin
 if current_user<>session_user or current_user not in ('postgres','supabase_admin') then raise exception 'operator_required'; end if;
 select * into strict a from public.editorlm_accounts where id=target for update;
 if a.auth_user_id is distinct from target
  or (select count(*) from auth.users where lower(email)='${EMAIL}')<>1
  or not exists(select 1 from auth.users where id=target and lower(email)='${EMAIL}')
  or exists(select 1 from public.editorlm_admins where account_id=target) then
  raise exception 'owner_test_identity_mismatch_no_reset'; end if;
${ACCOUNT_TABLES.map(table => ` delete from ${table} where account_id=target;`).join('\n')}
 delete from public.editorlm_invites where redeemed_by=target;
 delete from public.editorlm_incidents where account_id=target or trigger_account_id=target;
 delete from public.editorlm_admin_audit where target_id=target;
 delete from editorlm_private.admin_operation_receipts where target_id=target;
 delete from public.editorlm_accounts where id=target;
 delete from auth.users where id=target;
end $reset$;
select
 (select count(*) from auth.users where lower(email)='${EMAIL}') as owner_auth_users,
 (select count(*) from public.editorlm_accounts where id='${target}') as account_rows,
 (select count(*) from public.embedding_requests where account_id='${target}') as embedding_requests,
 (select count(*) from public.credit_ledger where account_id='${target}') as ledger_rows;
${rehearsal ? 'rollback' : 'commit'};`;
}

function main(args) {
  const opts = options(args), root = path.resolve(__dirname, '..');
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
  if (opts.mode === 'preview') { console.log(JSON.stringify(query(previewSql))); return; }
  const rehearsal = opts.mode === 'rehearse';
  const result = query(deleteSql(opts.target, rehearsal));
  console.log(JSON.stringify({ status: rehearsal ? 'rolled_back_rehearsal' : 'owner_test_account_deleted', account_id: opts.target, result }));
}

module.exports = { options, previewSql, deleteSql };
if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) {
    console.error(/^owner_reset_[a-z_]+$/.test(error.message) ? error.message : 'owner_reset_failed_sensitive_diagnostics_withheld');
    process.exitCode = 1;
  }
}
