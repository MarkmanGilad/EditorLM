// Offline function-only update for the read-only administrator user dashboard.
// Two new read RPCs; no table, record conversion, grant change to data or credential handling.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const UPDATE_ID = 'billing-admin-user-dashboard-001';
const MODULE = '015_admin_user_dashboard.sql';
const hash = value => createHash('sha256').update(value).digest('hex');
function definitions(source) {
  return [...source.matchAll(/create (?:or replace )?function ([a-z_]+\.[a-z_][a-z_0-9]*)\([\s\S]*?\$\$;/g)].map(match => {
    const definition = match[0], start = definition.indexOf('as $$');
    if (start < 0) throw Error('dashboard_function_format_changed');
    return { name: match[1], body: definition.slice(start + 5, -3), definition };
  });
}
async function prepareAdminUserDashboard(root = path.resolve(__dirname, '..')) {
  const dir = path.join(root, 'gateway/supabase/baseline');
  const read = async name => (await fs.readFile(path.join(dir, name), 'utf8')).replace(/\r\n/g, '\n');
  const body = await read(MODULE), contentSha256 = hash(body), current = definitions(body);
  if (current.length !== 2 || new Set(current.map(item => item.name)).size !== 2) throw Error('dashboard_function_inventory_changed');
  const matches = item => {
    const [schema, name] = item.name.split('.');
    return `(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='${schema}' and p.proname='${name}')=1
      and (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='${schema}' and p.proname='${name}'
        and p.prosecdef and p.provolatile='s' and p.proconfig @> array['search_path=""']
        and encode(sha256(convert_to(replace(p.prosrc,E'\\r\\n',E'\\n'),'UTF8')),'hex')='${hash(item.body)}')=1`;
  };
  const alreadyCurrent = current.map(item => `(${matches(item)})`).join(' and\n');
  const guards = current.map(item => {
    const [schema, name] = item.name.split('.');
    return `if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='${schema}' and p.proname='${name}')
        then raise exception 'dashboard_function_already_exists: ${item.name}'; end if;`;
  }).join('\n');
  const signatures = ['public.admin_list_editorlm_accounts(text,bigint,integer,uuid,text,boolean,text,integer,integer)', 'public.admin_get_editorlm_user_summary()'];
  const permissions = `if ${signatures.map(item => `not has_function_privilege('authenticated','${item}','execute')`).join(' or ')}
    or exists(select 1 from (values('anon'),('service_role'),('editorlm_account_web')) r(name), (values${signatures.map(item => `('${item}')`).join(',')}) f(signature)
      where has_function_privilege(r.name,f.signature,'execute'))
    then raise exception 'dashboard_permissions_changed'; end if;`;
  const sql = `-- Function-only change. Follow Docs/Billing/03 section 5.1 backup and restore rehearsal before production.
begin;
set local lock_timeout='5s'; set local statement_timeout='60s'; set local search_path=pg_catalog,public;
select pg_advisory_xact_lock(hashtext('editorlm:billing-schema'));
do $dashboard_update$
declare receipt text; already_current boolean;
begin
  if current_user<>session_user or current_user not in ('postgres','supabase_admin') then raise exception 'dashboard_operator_required'; end if;
  if to_regclass('editorlm_private.schema_updates') is null then raise exception 'dashboard_billing_schema_required'; end if;
  if not exists(select 1 from editorlm_private.schema_updates where id='billing-plans-001') then raise exception 'dashboard_billing_schema_required'; end if;
  select content_sha256 into receipt from editorlm_private.schema_updates where id='${UPDATE_ID}';
  already_current:= ${alreadyCurrent};
  if receipt is not null then
    if receipt<>'${contentSha256}' then raise exception 'dashboard_update_content_changed'; end if;
    if not already_current then raise exception 'dashboard_installed_functions_changed'; end if;
    ${permissions}
    return;
  end if;
  if not already_current then
    ${guards}
    ${body}
  end if;
  ${permissions}
  insert into editorlm_private.schema_updates(id,content_sha256,installed_by) values('${UPDATE_ID}','${contentSha256}',current_user);
end $dashboard_update$;
notify pgrst,'reload schema';
commit;
`;
  return { sql, manifest: { updateId: UPDATE_ID, contentSha256, sqlSha256: hash(sql), functionCount: current.length,
    mode: 'read-only-functions-no-record-conversion' } };
}
async function writeAdminUserDashboard(directory, root) {
  const result = await prepareAdminUserDashboard(root);
  await fs.mkdir(directory); // Never overwrite an already reviewed handoff.
  await fs.writeFile(path.join(directory, `${UPDATE_ID}.sql`), result.sql, { flag: 'wx' });
  await fs.writeFile(path.join(directory, `${UPDATE_ID}.json`), JSON.stringify(result.manifest, null, 2)+'\n', { flag: 'wx' });
  return result.manifest;
}
async function checkAdminUserDashboard(directory, root) {
  const expected = await prepareAdminUserDashboard(root);
  const manifest = JSON.parse(await fs.readFile(path.join(directory,`${UPDATE_ID}.json`),'utf8'));
  const sql = await fs.readFile(path.join(directory,`${UPDATE_ID}.sql`),'utf8');
  if (JSON.stringify(manifest)!==JSON.stringify(expected.manifest) || sql!==expected.sql) throw Error('dashboard_handoff_stale_or_modified');
  return expected.manifest;
}
if (require.main === module) {
  if (process.argv.length!==4 || !['--out','--check'].includes(process.argv[2])) { console.error('Usage: node scripts/prepare-admin-user-dashboard.cjs --out NEW_DIRECTORY | --check DIRECTORY'); process.exitCode=1; }
  else (process.argv[2]==='--out' ? writeAdminUserDashboard : checkAdminUserDashboard)(path.resolve(process.argv[3])).then(result => console.log(JSON.stringify(result)))
    .catch(error => { console.error(error.message); process.exitCode=1; });
}
module.exports = { prepareAdminUserDashboard, writeAdminUserDashboard, checkAdminUserDashboard, UPDATE_ID, MODULE };
