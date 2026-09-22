/* Temporary beta operator tool. Never shipped in the VSIX. No local files or
 * hosting administrators are deleted. Preview is the default; every apply is
 * pinned to the reviewed UUID and owner email. Accounting history is retained. */
const { spawnSync } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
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

function actionId(target) {
  if (!UUID.test(target)) throw Error('owner_reset_identity_invalid');
  const hex = createHash('sha256').update(`editorlm-owner-test-reset-v1:${target}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const previewSql = `begin read only;
select a.id as account_id,a.auth_user_id,a.status,a.ever_paid,
 e.allowance_tokens,e.used_tokens,e.reserved_tokens,
 (select count(*) from public.editorlm_admins where account_id=a.id) as admin_rows,
 (select count(*) from public.embedding_requests where account_id=a.id) as embedding_requests,
 (select count(*) from public.credit_ledger where account_id=a.id) as ledger_rows
from auth.users u join public.editorlm_accounts a on a.auth_user_id=u.id
join public.embedding_entitlements e on e.account_id=a.id where lower(u.email)='${EMAIL}';
commit;`;

function closureSql(target, rehearsal = false) {
  const action = actionId(target);
  return `begin;
set local lock_timeout='5s'; set local statement_timeout='15s';
do $reset$
declare target constant uuid:='${target}'; a public.editorlm_accounts%rowtype; e public.embedding_entitlements%rowtype;
begin
 if current_user<>session_user or current_user not in ('postgres','supabase_admin') then raise exception 'operator_required'; end if;
 perform 1 from public.embedding_service_config where singleton for share;
 select * into strict a from public.editorlm_accounts where id=target for update;
 select * into strict e from public.embedding_entitlements where account_id=target for update;
 if a.ever_paid or a.billing_customer_id is not null or a.billing_plan_id is not null or a.billing_status is not null
  or e.used_tokens<>0 or e.reserved_tokens<>0
  or exists(select 1 from public.embedding_requests where account_id=target)
  or exists(select 1 from public.editorlm_admins where account_id=target)
  or exists(select 1 from public.editorlm_legal_holds where account_id=target)
  or exists(select 1 from public.editorlm_incidents where account_id=target or trigger_account_id=target)
  or exists(select 1 from public.editorlm_credit_requests where account_id=target)
  or exists(select 1 from public.editorlm_invites where redeemed_by=target) then
  raise exception 'owner_test_state_changed_no_reset'; end if;
 -- Resume only this tool's exact closure, never an unrelated closed account.
 if a.status='deleted' and e.allowance_tokens=0
  and exists(select 1 from public.editorlm_account_closures where account_id=target and action_id='${action}'
   and confirmed_balance=2000000 and cancelled_tokens=2000000 and closed_at is not null)
  and (select count(*) from public.credit_ledger where account_id=target)=2
  and (select sum(delta_tokens) from public.credit_ledger where account_id=target)=0
  and (a.auth_user_id is null or a.auth_user_id=target) then return; end if;
 if a.auth_user_id is distinct from target or a.status<>'active'
  or (select count(*) from auth.users where lower(email)='${EMAIL}')<>1
  or not exists(select 1 from auth.users where id=target and lower(email)='${EMAIL}')
  or e.allowance_tokens<>2000000
  or (select count(*) from public.credit_ledger where account_id=target)<>1
  or not exists(select 1 from public.credit_ledger where account_id=target and kind='signup_free_grant' and delta_tokens=2000000)
  or exists(select 1 from public.editorlm_account_closures where account_id=target) then
  raise exception 'owner_test_state_changed_no_reset'; end if;
 insert into public.editorlm_account_closures(account_id,action_id,warning_version,confirmed_balance)
  values(target,'${action}','credit-cancellation-v1',2000000);
 update public.editorlm_accounts set status='closing',updated_at=now() where id=target;
 perform editorlm_private.post_credit(target,'adjustment',-2000000,'account-closure:'||target::text,
  'Owner-confirmed unused test-account credit cancellation');
 update public.editorlm_accounts set status='deleted',deleted_at=now(),retention_until=now()+interval '1 year',updated_at=now() where id=target;
 update public.editorlm_account_closures set cancelled_tokens=2000000,closed_at=now() where account_id=target;
 update public.skill_entitlements set enabled=false where account_id=target;
 delete from public.editorlm_rate_limits where account_id=target;
 insert into public.editorlm_admin_audit(actor_id,target_id,operation_key,action,reason,result)
  values(null,target,'owner-test-reset:${action}','operator_test_account_closure',
   'Owner explicitly approved test reset and cancellation of unused credits',
   '{"state":"closed_auth_cleanup_pending","cancelled_tokens":2000000,"operator_connection":true}');
end $reset$;
select a.status,e.allowance_tokens,e.used_tokens,e.reserved_tokens,c.auth_cleanup_pending
from public.editorlm_accounts a join public.embedding_entitlements e on e.account_id=a.id
join public.editorlm_account_closures c on c.account_id=a.id where a.id='${target}';
${rehearsal ? 'rollback' : 'commit'};`;
}

function cleanupSql(target) {
  const action = actionId(target);
  return `begin;
set local lock_timeout='5s'; set local statement_timeout='15s';
do $cleanup$
declare target constant uuid:='${target}';
begin
 if current_user<>session_user or current_user not in ('postgres','supabase_admin') then raise exception 'operator_required'; end if;
 perform 1 from public.editorlm_accounts where id=target for update;
 if exists(select 1 from auth.users where id=target)
  or not exists(select 1 from public.editorlm_accounts a join public.embedding_entitlements e on e.account_id=a.id
   join public.editorlm_account_closures c on c.account_id=a.id where a.id=target and a.auth_user_id is null and a.status='deleted'
   and e.allowance_tokens=0 and e.used_tokens=0 and e.reserved_tokens=0
   and c.action_id='${action}' and c.cancelled_tokens=2000000 and c.closed_at is not null)
  then raise exception 'auth_deletion_not_verified'; end if;
 update public.editorlm_account_closures set auth_cleanup_pending=false where account_id=target and auth_cleanup_pending;
 insert into public.editorlm_admin_audit(actor_id,target_id,operation_key,action,reason,result)
  values(null,target,'owner-test-auth-cleanup:${action}','operator_test_auth_cleanup',
   'Owner-approved test identity deletion independently verified through database read',
   '{"state":"closed","auth_identity_absent":true}') on conflict(operation_key) do nothing;
end $cleanup$;
select
 (select count(*) from auth.users where id='${target}') as target_auth_users,
 (select count(*) from auth.users where lower(email)='${EMAIL}') as owner_auth_users,
 (select sum(delta_tokens) from public.credit_ledger where account_id='${target}') as ledger_net,
 (select auth_cleanup_pending from public.editorlm_account_closures where account_id='${target}') as auth_cleanup_pending,
 (select count(*) from editorlm_web.records where account_id='${target}') as account_web_records,
 (select count(*) from public.capability_releases where status='published' and revoked_at is null) as signed_packages;
commit;`;
}

async function main(args) {
  const opts = options(args), root = path.resolve(__dirname, '..');
  const cli = path.join(root, '.test-runtime', 'supabase-cli-2.116.0', process.platform === 'win32' ? 'supabase.exe' : 'supabase');
  if (!fs.existsSync(cli)) throw Error('owner_reset_cli_missing');
  function invoke(arguments_) {
    const result = spawnSync(cli, arguments_, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 60000,
      env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: 'true', DO_NOT_TRACK: '1' } });
    if (result.status !== 0) throw Error('owner_reset_cli_failed'); // Never echo CLI output or keys.
    try { return JSON.parse(result.stdout); } catch { throw Error('owner_reset_response_invalid'); }
  }
  function query(sql) {
    const file = path.join(root, '.test-runtime', `owner-reset-${randomUUID()}.sql`);
    fs.writeFileSync(file, sql, { flag: 'wx', mode: 0o600 });
    try { return invoke(['db', 'query', '--linked', '--project-ref', PROJECT, '--workdir', path.join(root, 'gateway'), '--output', 'json', '--file', file]); }
    finally { fs.unlinkSync(file); }
  }
  if (opts.mode === 'preview') { console.log(JSON.stringify(query(previewSql))); return; }
  if (opts.mode === 'rehearse') {
    console.log(JSON.stringify({ status: 'rolled_back_rehearsal', result: query(closureSql(opts.target, true)) })); return;
  }
  let headers;
  try {
    const keys = invoke(['projects', 'api-keys', '--project-ref', PROJECT, '--output', 'json']);
    const service = keys.filter(key => key.name === 'service_role' && /^eyJ[A-Za-z0-9_.-]+$/.test(key.api_key));
    if (service.length !== 1) throw Error('owner_reset_key_ambiguous');
    headers = { apikey: service[0].api_key, Authorization: `Bearer ${service[0].api_key}`, 'Content-Type': 'application/json' };
    const endpoint = `https://${PROJECT}.supabase.co/auth/v1/admin/users/${opts.target}`;
    const auth = await fetch(endpoint, { headers, redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (auth.status !== 404) {
      if (!auth.ok) throw Error('owner_reset_identity_check_failed');
      const user = await auth.json();
      if (user.id !== opts.target || user.email?.toLowerCase() !== EMAIL) throw Error('owner_reset_identity_mismatch');
    }
    query(closureSql(opts.target)); // Locks and validates current state before any identity deletion.
    if (auth.status !== 404) {
      try {
        const response = await fetch(endpoint, { method: 'DELETE', headers, body: '{"should_soft_delete":false}',
          redirect: 'error', signal: AbortSignal.timeout(30000) });
        if (!response.ok) throw Error('delete_failed');
      } catch { throw Error('owner_reset_deletion_outcome_uncertain_check_status_before_retry'); }
    }
    const result = query(cleanupSql(opts.target));
    console.log(JSON.stringify({ status: 'owner_test_account_reset', account_id: opts.target, result }));
  } finally { if (headers) { headers.apikey = ''; headers.Authorization = ''; } }
}

module.exports = { options, actionId, previewSql, closureSql, cleanupSql };
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(/^owner_reset_[a-z_]+$/.test(error.message) ? error.message : 'owner_reset_failed_sensitive_diagnostics_withheld');
  process.exitCode = 1;
});
