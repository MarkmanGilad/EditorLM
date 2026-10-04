// Offline handoff for issue reports and aggregate download-request counts.
// Extends the encrypted web-record discriminator and adds one aggregate table.
// No record conversion, credential handling or account data. Operator-applied.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const UPDATE_ID = 'support-reports-001';
const MODULE = '016_support_reports.sql';
const hash = value => createHash('sha256').update(value).digest('hex');

async function prepareSupportReports(root = path.resolve(__dirname, '..')) {
  const body = (await fs.readFile(path.join(root, 'gateway/supabase/baseline', MODULE), 'utf8')).replace(/\r\n/g, '\n');
  if (!body.includes("'support_report'") || !body.includes('create table editorlm_web.download_counts')) throw Error('support_module_format_changed');
  const contentSha256 = hash(body);
  const current = `(to_regclass('editorlm_web.download_counts') is not null
      and to_regclass('editorlm_web.account_web_support_reports') is not null
      and exists(select 1 from pg_constraint where conrelid='editorlm_web.records'::regclass and conname='records_purpose_check'
        and pg_get_constraintdef(oid) like '%''support_report''%' and pg_get_constraintdef(oid) like '%''desktop_candidate''%'))`;
  const permissions = `if to_regclass('editorlm_web.download_counts') is null
      or not has_table_privilege('editorlm_account_web','editorlm_web.download_counts','select,insert,update')
      or has_table_privilege('editorlm_account_web','editorlm_web.download_counts','delete,truncate,references,trigger')
      or exists(select 1 from (values('anon'),('authenticated'),('service_role')) r(name)
        where has_table_privilege(r.name,'editorlm_web.download_counts','select,insert,update,delete,truncate,references,trigger'))
    then raise exception 'support_permissions_changed'; end if;`;
  const sql = `-- Issue reports and download counts. Follow Docs/Billing/03 section 5.1 backup and restore rehearsal before production.
begin;
set local lock_timeout='5s'; set local statement_timeout='60s'; set local search_path=pg_catalog,public;
select pg_advisory_xact_lock(hashtext('editorlm:billing-schema'));
do $support_update$
declare receipt text; already_current boolean;
begin
  if current_user<>session_user or current_user not in ('postgres','supabase_admin') then raise exception 'support_operator_required'; end if;
  if to_regclass('editorlm_private.schema_updates') is null
    or not exists(select 1 from editorlm_private.schema_updates where id='billing-plans-001') then raise exception 'support_billing_schema_required'; end if;
  select content_sha256 into receipt from editorlm_private.schema_updates where id='${UPDATE_ID}';
  already_current:=${current};
  if receipt is not null then
    if receipt<>'${contentSha256}' then raise exception 'support_update_content_changed'; end if;
    if not already_current then raise exception 'support_installed_objects_changed'; end if;
    ${permissions}
    return;
  end if;
  if not already_current then
    if to_regclass('editorlm_web.download_counts') is not null or to_regclass('editorlm_web.account_web_support_reports') is not null
      then raise exception 'support_objects_partially_exist'; end if;
    if not exists(select 1 from pg_constraint where conrelid='editorlm_web.records'::regclass and conname='records_purpose_check'
        and pg_get_constraintdef(oid) like '%''desktop_candidate''%' and pg_get_constraintdef(oid) not like '%''support_report''%')
      then raise exception 'support_purpose_constraint_changed'; end if;
${body.split('\n').map(line => line ? '    ' + line : line).join('\n')}
  end if;
  ${permissions}
  insert into editorlm_private.schema_updates(id,content_sha256,installed_by) values('${UPDATE_ID}','${contentSha256}',current_user);
end $support_update$;
commit;
`;
  return { sql, manifest: { updateId: UPDATE_ID, contentSha256, sqlSha256: hash(sql),
    mode: 'add-purpose-index-and-aggregate-table-no-record-conversion' } };
}
async function writeSupportReports(directory, root) {
  const result = await prepareSupportReports(root);
  await fs.mkdir(directory); // Never overwrite an already reviewed handoff.
  await fs.writeFile(path.join(directory, `${UPDATE_ID}.sql`), result.sql, { flag: 'wx' });
  await fs.writeFile(path.join(directory, `${UPDATE_ID}.json`), JSON.stringify(result.manifest, null, 2) + '\n', { flag: 'wx' });
  return result.manifest;
}
async function checkSupportReports(directory, root) {
  const expected = await prepareSupportReports(root);
  const manifest = JSON.parse(await fs.readFile(path.join(directory, `${UPDATE_ID}.json`), 'utf8'));
  const sql = await fs.readFile(path.join(directory, `${UPDATE_ID}.sql`), 'utf8');
  if (JSON.stringify(manifest) !== JSON.stringify(expected.manifest) || sql !== expected.sql) throw Error('support_handoff_stale_or_modified');
  return expected.manifest;
}
if (require.main === module) {
  if (process.argv.length !== 4 || !['--out', '--check'].includes(process.argv[2])) { console.error('Usage: node scripts/prepare-support-reports.cjs --out NEW_DIRECTORY | --check DIRECTORY'); process.exitCode = 1; }
  else (process.argv[2] === '--out' ? writeSupportReports : checkSupportReports)(path.resolve(process.argv[3])).then(result => console.log(JSON.stringify(result)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { prepareSupportReports, writeSupportReports, checkSupportReports, UPDATE_ID, MODULE };
