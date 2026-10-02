// Offline forward-only handoff for the explicitly approved billing schema change.
// Never connects to a database. Existing account/credit/Auth records are untouched.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const UPDATE_ID = 'billing-plans-001';
const hash = value => createHash('sha256').update(value).digest('hex');
const read = async file => (await fs.readFile(file, 'utf8')).replace(/\r\n/g, '\n');
const RESERVE_GATE = "  if not editorlm_private.plan_access_allowed(p_account_id) then return jsonb_build_object('error', 'entitlement_required'); end if;\n";
const DISPATCH_GATE = '  if not editorlm_private.plan_access_allowed(p_account_id) then return false; end if;\n';
const EXPIRY_GATE = '  perform editorlm_private.expire_free_allocations(p_account_id);\n';
const ALLOCATION_GATE = '  if not editorlm_private.free_allocation_dispatch_allowed(p_account_id,p_request_id,p_attempt_id) then return false; end if;\n';
const REQUEST_ADDITIONS = [RESERVE_GATE, DISPATCH_GATE, EXPIRY_GATE, ALLOCATION_GATE];
const AUTH_TRIAL_GATE = '  if settings.web_trial_mode then return new; end if;\n';
const LEGACY_GRANT_GATE = "  perform 1 from public.embedding_service_config where singleton for share;\n  if p_delta_tokens>0 and exists(select 1 from public.embedding_service_config where singleton and web_trial_mode)\n    and not exists(select 1 from public.credit_ledger where operation_key='admin:'||p_action_id::text)\n    then raise exception 'expiring_grant_required'; end if;\n  if p_delta_tokens<0 then\n    perform 1 from public.editorlm_accounts where id=p_account_id for update;\n    if not exists(select 1 from public.credit_ledger where operation_key='admin:'||p_action_id::text) then\n      perform editorlm_private.expire_free_allocations(p_account_id);\n    end if;\n  end if;\n";
const BILLING_MODULES = ['009_plans.sql', '010_free_allocations.sql', '011_trial_activation.sql', '012_website_signin.sql', '013_trial_access_requests.sql'];
function sqlFunction(source, name) {
  const marker = `create function ${name}(`;
  const start = source.indexOf(marker), end = source.indexOf('$$;', start);
  if (start < 0 || end < 0 || source.indexOf(marker, start + 1) >= 0) throw Error('billing_function_inventory_changed');
  const definition = source.slice(start, end + 3);
  const bodyStart = definition.indexOf('as $$');
  if (bodyStart < 0) throw Error('billing_function_format_changed');
  return { definition, body: definition.slice(bodyStart + 5, -3) };
}
async function billingPayload(root = path.resolve(__dirname, '..')) {
  const directory = path.join(root, 'gateway/supabase/baseline');
  const module = (await Promise.all(BILLING_MODULES.map(name => read(path.join(directory, name))))).join('\n');
  const requests = await read(path.join(directory, '002_requests.sql'));
  const previousRequests = REQUEST_ADDITIONS.reduce((text, addition) => text.replace(addition, ''), requests);
  if (REQUEST_ADDITIONS.some(addition => requests.split(addition).length !== 2)) {
    throw Error('billing_request_gates_changed');
  }
  const managed = await read(path.join(directory, '004_managed_access.sql'));
  const accounts = await read(path.join(directory, '001_accounts.sql'));
  if (accounts.split(AUTH_TRIAL_GATE).length !== 2) throw Error('billing_auth_gate_changed');
  if (accounts.split(LEGACY_GRANT_GATE).length !== 2) throw Error('billing_grant_gate_changed');
  const originals = [
    { name: 'public.get_current_editorlm_account', body: sqlFunction(accounts, 'public.get_current_editorlm_account').body },
    { name: 'public.create_editorlm_account_for_user', body: sqlFunction(accounts.replace(AUTH_TRIAL_GATE, ''), 'public.create_editorlm_account_for_user').body },
    { name: 'public.admin_adjust_editorlm_credit', body: sqlFunction(accounts.replace(LEGACY_GRANT_GATE, ''), 'public.admin_adjust_editorlm_credit').body },
    ...['editorlm_private.managed_access_allowed', 'public.authorize_capability_transport_request',
      'public.authorize_capability_request', 'public.list_capability_releases',
      'public.provision_editorlm_capability_entitlements', 'public.provision_new_editorlm_capability']
      .map(name => ({ name, body: sqlFunction(managed, name).body })),
    ...['public.reserve_embedding_request', 'public.begin_embedding_dispatch']
      .map(name => ({ name, body: sqlFunction(previousRequests, name).body })),
  ];
  const replacements = ['public.reserve_embedding_request', 'public.begin_embedding_dispatch']
    .map(name => sqlFunction(requests, name).definition.replace('create function ', 'create or replace function '));
  replacements.push(sqlFunction(accounts, 'public.create_editorlm_account_for_user').definition.replace('create function ', 'create or replace function '));
  replacements.push(sqlFunction(accounts, 'public.admin_adjust_editorlm_credit').definition.replace('create function ', 'create or replace function '));
  const body = `${module}\n${replacements.join('\n')}\n`;
  return { body, sha256: hash(body), originals };
}
async function prepareBillingSchema(expectedBaseline, root = path.resolve(__dirname, '..')) {
  if (typeof expectedBaseline !== 'string' || !/^[a-f0-9]{64}$/.test(expectedBaseline)) throw Error('billing_expected_baseline_required');
  const payload = await billingPayload(root);
  const checks = payload.originals.map(({ name, body }) => {
    const [schema, functionName] = name.split('.');
    return `if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='${schema}' and p.proname='${functionName}')<>1
      or (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='${schema}' and p.proname='${functionName}'
        and encode(sha256(convert_to(replace(p.prosrc,E'\\r\\n',E'\\n'),'UTF8')),'hex')='${hash(body)}')<>1
      then raise exception 'billing_source_function_changed: ${name}'; end if;`;
  }).join('\n');
  const sql = `-- Review with Docs/Billing/03, section 5.1. Backup and restore rehearsal required BEFORE production.
-- Generated offline. Never apply the complete fresh baseline to an existing database.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
set local search_path=pg_catalog,public;
select pg_advisory_xact_lock(hashtext('editorlm:billing-schema'));
do $billing_update$
declare previous_hash text;
begin
  if current_user in ('anon','authenticated','service_role','editorlm_account_web') then raise exception 'billing_operator_required'; end if;
  if to_regclass('editorlm_private.schema_updates') is not null then
    select content_sha256 into previous_hash from editorlm_private.schema_updates where id='${UPDATE_ID}';
    if previous_hash is not null then
      if previous_hash<>'${payload.sha256}' then raise exception 'billing_update_content_changed'; end if;
      return;
    end if;
    raise exception 'billing_update_state_unrecognized';
  end if;
  if to_regclass('editorlm_private.baseline_installation') is null then raise exception 'billing_baseline_missing'; end if;
  if not exists(select 1 from editorlm_private.baseline_installation where singleton and source_sha256='${expectedBaseline}') then
    raise exception 'billing_baseline_mismatch'; end if;
  if to_regclass('public.editorlm_plans') is not null or exists(select 1 from pg_attribute
    where attrelid='public.embedding_service_config'::regclass and attname='legacy_entitlement_fallback_enabled' and not attisdropped)
    then raise exception 'billing_schema_already_changed'; end if;
  ${checks}
  ${payload.body}
  insert into editorlm_private.schema_updates(id,content_sha256,installed_by) values('${UPDATE_ID}','${payload.sha256}',current_user);
end;
$billing_update$;
notify pgrst,'reload schema';
commit;
`;
  return { sql, manifest: { schemaVersion: 1, updateId: UPDATE_ID, expectedBaseline,
    contentSha256: payload.sha256, sqlSha256: hash(sql), mode: 'forward-only-no-record-conversion' } };
}
async function writeBillingSchema(directory, expectedBaseline, root = path.resolve(__dirname, '..')) {
  const result = await prepareBillingSchema(expectedBaseline, root);
  await fs.mkdir(directory); // Refuse overwriting a previously reviewed handoff.
  await fs.writeFile(path.join(directory, 'billing-plans-001.sql'), result.sql, { flag: 'wx' });
  await fs.writeFile(path.join(directory, 'billing-plans-001.manifest.json'), JSON.stringify(result.manifest, null, 2) + '\n', { flag: 'wx' });
  return result.manifest;
}
async function checkBillingSchema(directory, root = path.resolve(__dirname, '..')) {
  const manifest = JSON.parse(await fs.readFile(path.join(directory, 'billing-plans-001.manifest.json'), 'utf8'));
  const expected = await prepareBillingSchema(manifest.expectedBaseline, root);
  const sql = await fs.readFile(path.join(directory, 'billing-plans-001.sql'), 'utf8');
  if (JSON.stringify(manifest) !== JSON.stringify(expected.manifest) || sql !== expected.sql) {
    throw Error('billing_handoff_stale_or_modified');
  }
  return expected.manifest;
}
if (require.main === module) {
  if (process.argv.length === 4 && process.argv[2] === '--check') {
    checkBillingSchema(path.resolve(process.argv[3])).then(result => process.stdout.write(JSON.stringify(result) + '\n'))
      .catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
  } else {
  const [flag, expected, outputFlag, directory, ...extra] = process.argv.slice(2);
  if (flag !== '--expected-baseline' || outputFlag !== '--out' || !directory || extra.length) {
    process.stderr.write('Usage: node scripts/prepare-billing-schema.cjs --expected-baseline <SHA256> --out <new-directory> | --check <directory>\n');
    process.exitCode = 1;
  } else writeBillingSchema(path.resolve(directory), expected).then(result => process.stdout.write(JSON.stringify(result) + '\n'))
    .catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
  }
}
module.exports = { billingPayload, prepareBillingSchema, writeBillingSchema, checkBillingSchema, UPDATE_ID, RESERVE_GATE, DISPATCH_GATE, REQUEST_ADDITIONS, BILLING_MODULES, AUTH_TRIAL_GATE, LEGACY_GRANT_GATE };
