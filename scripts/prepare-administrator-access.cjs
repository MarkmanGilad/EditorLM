// Offline function-only update for the owner's approved permanent admin access.
// No account conversion, data backfill, role assignment or credential handling.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const UPDATE_ID = 'billing-administrator-access-001';
const MODULE = '014_administrator_access.sql';
const hash = value => createHash('sha256').update(value).digest('hex');
function definitions(source) {
  return [...source.matchAll(/create (?:or replace )?function ([a-z_]+\.[a-z_][a-z_0-9]*)\([\s\S]*?\$\$;/g)].map(match => {
    const definition = match[0], start = definition.indexOf('as $$');
    if (start < 0) throw Error('administrator_function_format_changed');
    return { name: match[1], body: definition.slice(start + 5, -3), definition };
  });
}
async function prepareAdministratorAccess(root = path.resolve(__dirname, '..')) {
  const dir = path.join(root, 'gateway/supabase/baseline');
  const read = async name => (await fs.readFile(path.join(dir, name), 'utf8')).replace(/\r\n/g, '\n');
  const body = await read(MODULE), contentSha256 = hash(body), current = definitions(body);
  if (current.length !== 8 || new Set(current.map(item => item.name)).size !== 8) throw Error('administrator_function_inventory_changed');
  const previous = new Map((await Promise.all(['009_plans.sql', '010_free_allocations.sql', '011_trial_activation.sql'].map(read)))
    .flatMap(definitions).map(item => [item.name, item]));
  const matches = item => {
    const [schema, name] = item.name.split('.');
    return `(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='${schema}' and p.proname='${name}')=1
      and (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='${schema}' and p.proname='${name}'
        and p.prosecdef and p.provolatile='${item.definition.includes(' stable as $$') ? 's' : 'v'}' and p.proconfig @> array['search_path=""']
        and encode(sha256(convert_to(replace(p.prosrc,E'\\r\\n',E'\\n'),'UTF8')),'hex')='${hash(item.body)}')=1`;
  };
  const alreadyCurrent = current.map(item => `(${matches(item)})`).join(' and\n');
  const guards = current.map(item => {
    const old = previous.get(item.name), [schema, name] = item.name.split('.');
    return old ? `if not (${matches(old)}) then raise exception 'administrator_source_changed: ${item.name}'; end if;`
      : `if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='${schema}' and p.proname='${name}')
        then raise exception 'administrator_function_already_exists: ${item.name}'; end if;`;
  }).join('\n');
  const permissions = `if not has_function_privilege('authenticated','public.get_current_editorlm_billing_v2()','execute')
    or exists(select 1 from (values('anon'),('service_role'),('editorlm_account_web')) r(name)
      where has_function_privilege(r.name,'public.get_current_editorlm_billing_v2()','execute'))
    or exists(select 1 from (values('anon'),('authenticated'),('service_role'),('editorlm_account_web')) r(name)
      where has_function_privilege(r.name,'editorlm_private.administrator_access(uuid)','execute'))
    then raise exception 'administrator_permissions_changed'; end if;`;
  const sql = `-- Function-only change. Follow Docs/Billing/03 section 5.1 backup and restore rehearsal before production.
begin;
set local lock_timeout='5s'; set local statement_timeout='60s'; set local search_path=pg_catalog,public;
select pg_advisory_xact_lock(hashtext('editorlm:billing-schema'));
do $administrator_update$
declare receipt text; already_current boolean;
begin
  if current_user<>session_user or current_user not in ('postgres','supabase_admin') then raise exception 'administrator_operator_required'; end if;
  if to_regclass('editorlm_private.schema_updates') is null then raise exception 'administrator_billing_schema_required'; end if;
  if not exists(select 1 from editorlm_private.schema_updates where id='billing-plans-001') then raise exception 'administrator_billing_schema_required'; end if;
  select content_sha256 into receipt from editorlm_private.schema_updates where id='${UPDATE_ID}';
  already_current:= ${alreadyCurrent};
  if receipt is not null then
    if receipt<>'${contentSha256}' then raise exception 'administrator_update_content_changed'; end if;
    if not already_current then raise exception 'administrator_installed_functions_changed'; end if;
    ${permissions}
    return;
  end if;
  if not already_current then
    ${guards}
    ${body}
  end if;
  ${permissions}
  insert into editorlm_private.schema_updates(id,content_sha256,installed_by) values('${UPDATE_ID}','${contentSha256}',current_user);
end $administrator_update$;
notify pgrst,'reload schema';
commit;
`;
  return { sql, manifest: { updateId: UPDATE_ID, contentSha256, sqlSha256: hash(sql), functionCount: current.length,
    mode: 'function-only-no-record-conversion' } };
}
async function writeAdministratorAccess(directory, root) {
  const result = await prepareAdministratorAccess(root);
  await fs.mkdir(directory); // Never overwrite an already reviewed handoff.
  await fs.writeFile(path.join(directory, `${UPDATE_ID}.sql`), result.sql, { flag: 'wx' });
  await fs.writeFile(path.join(directory, `${UPDATE_ID}.json`), JSON.stringify(result.manifest, null, 2)+'\n', { flag: 'wx' });
  return result.manifest;
}
async function checkAdministratorAccess(directory, root) {
  const expected = await prepareAdministratorAccess(root);
  const manifest = JSON.parse(await fs.readFile(path.join(directory,`${UPDATE_ID}.json`),'utf8'));
  const sql = await fs.readFile(path.join(directory,`${UPDATE_ID}.sql`),'utf8');
  if (JSON.stringify(manifest)!==JSON.stringify(expected.manifest) || sql!==expected.sql) throw Error('administrator_handoff_stale_or_modified');
  return expected.manifest;
}
if (require.main === module) {
  if (process.argv.length!==4 || !['--out','--check'].includes(process.argv[2])) { console.error('Usage: node scripts/prepare-administrator-access.cjs --out NEW_DIRECTORY | --check DIRECTORY'); process.exitCode=1; }
  else (process.argv[2]==='--out' ? writeAdministratorAccess : checkAdministratorAccess)(path.resolve(process.argv[3])).then(result => console.log(JSON.stringify(result)))
    .catch(error => { console.error(error.message); process.exitCode=1; });
}
module.exports = { prepareAdministratorAccess, writeAdministratorAccess, checkAdministratorAccess, UPDATE_ID, MODULE };
