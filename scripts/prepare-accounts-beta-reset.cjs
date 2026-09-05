// ONE-TIME, OFFLINE handoff for the inspected, unreleased EditorLM beta database.
// Never connects to a database. Hosted execution needs separate owner approval.
// Not a customer migration tool; no arbitrary targets or dynamic teardown SQL.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { prepareBaseline, RELEASES } = require('./prepare-accounts-baseline.cjs');
const hash = value => createHash('sha256').update(value).digest('hex');
const quote = value => "'" + value.replaceAll("'", "''") + "'";
const json = value => JSON.stringify(value, null, 2) + '\n';

// Owner-supplied read-only inventory on 2026-09-05; independently compared with
// a verified local baseline using PostgreSQL's entire-envelope JSONB hash.
const PUBLICATION_TIME = '2026-09-04T14:47:37.910502+00:00';
const OBSERVED_HASHES = Object.freeze({
  'editorlm.core': '605309885eedc64bab99c0890048d28f1322dd9dfe330a4f70c29a318889f0d2',
  'medical.il-disability': '17f8eaf17fdf3693df3d0af05b0a87e62abb3c143aef72f719307a6822c71f91',
  'ocr.fra': 'eb301ab6d49507036839d04be4a0422a8ef790589a36c8cc13e5cb4b2bcf4c18',
  'provider.claude-code': 'e9fba99c07b2f0d6d1e4fe2604b74482cc4fda0793fceb99391c0d13f4e5c22b',
  'provider.codex': 'bb9d05c4f1da01ce095a48561f21a418be4457fa7c189c489685431cc59ced21',
});
const OLD_TABLES = Object.freeze([
  'account_capability_entitlements', 'capability_catalog', 'capability_releases',
  'editorlm_accounts', 'editorlm_invites', 'embedding_entitlements',
  'embedding_rate_limits', 'embedding_requests', 'embedding_service_config',
  'skill_entitlements', 'skill_rate_limits',
]);
const EMPTY_TABLES = OLD_TABLES.filter(name => !['capability_catalog', 'capability_releases', 'editorlm_invites', 'embedding_service_config'].includes(name));
const OLD_FUNCTIONS = Object.freeze([
  'authorize_capability_request(text, text)', 'authorize_skill_request()',
  'complete_embedding_request(uuid, integer)', 'consume_embedding_rate_limit()',
  'create_editorlm_account_for_user()', 'get_current_editorlm_account()',
  'guard_editorlm_capability_release()', 'list_capability_releases()',
  'provision_editorlm_capability_entitlements()', 'release_embedding_request(uuid)',
  'reserve_embedding_recovery(uuid, uuid, integer, integer)',
  'reserve_embedding_request(uuid, integer, integer)',
]);
const OLD_TYPES = Object.freeze(['editorlm_account_status', 'embedding_request_state']);
const OLD_CATALOG = Object.freeze([
  ['editorlm.core', 'core'], ['medical.il-disability', 'expertise'],
  ['ocr.eng', 'ocr-language'], ['ocr.fra', 'ocr-language'], ['ocr.heb', 'ocr-language'],
  ['provider.claude-code', 'provider'], ['provider.codex', 'provider'],
]);
const array = values => 'array[' + [...values].sort().map(quote).join(', ') + ']::text[]';

async function prepareBetaReset(root = path.resolve(__dirname, '..')) {
  const baseline = await prepareBaseline(root); // Real signature and every-asset verification.
  if (JSON.stringify(Object.keys(OBSERVED_HASHES).sort()) !== JSON.stringify([...RELEASES].sort())) throw Error('beta_reset_release_scope_changed');
  const inputs = await Promise.all(baseline.manifest.releases.map(async release => {
    const envelope = JSON.parse(await fs.readFile(path.join(root, 'gateway/skill-service/capability-releases', release.id, release.version, 'envelope.json'), 'utf8'));
    return { ...release, envelope, observedHash: OBSERVED_HASHES[release.id] };
  }));
  const source = { schemaVersion: 1, kind: 'editorlm-unreleased-beta-replacement',
    projectRef: 'kggaqypblwbpttlovtns', observedAt: '2026-09-05', expectedInvites: 3,
    publicTables: OLD_TABLES, publicFunctions: OLD_FUNCTIONS, publicEnums: OLD_TYPES,
    originalPublicationTime: PUBLICATION_TIME, observedReleaseHashes: OBSERVED_HASHES,
    baseline: baseline.manifest,
    generatorSha256: hash((await fs.readFile(__filename, 'utf8')).replace(/\r\n/g, '\n')) };
  const sourceSha256 = hash(JSON.stringify(source));
  let baselineBody = baseline.sql;
  if ((baselineBody.match(/^begin;$/gm) ?? []).length !== 1 || !baselineBody.endsWith('commit;\n')) throw Error('beta_reset_baseline_transaction_changed');
  baselineBody = baselineBody.replace(/^begin;\n/m, '').slice(0, -'commit;\n'.length);
  // Replace only the five known publication INSERTs. All other baseline SQL and
  // its receipt remain verbatim. Never disable the immutable-release trigger.
  const publications = baselineBody.split('\n').filter(line => line.startsWith('insert into public.capability_releases '));
  if (publications.length !== inputs.length) throw Error('beta_reset_publication_format_changed');
  for (const input of inputs) {
    const original = `insert into public.capability_releases (capability_id, version, status, signed_envelope) values (${quote(input.id)}, ${quote(input.version)}, 'published', ${quote(JSON.stringify(input.envelope))}::jsonb) on conflict (capability_id, version) do nothing;`;
    if (!publications.includes(original)) throw Error('beta_reset_publication_format_changed');
    baselineBody = baselineBody.replace(original, `insert into public.capability_releases (capability_id, version, status, signed_envelope, published_at, revoked_at)
select capability_id, version, status, signed_envelope, published_at, revoked_at
from pg_temp.editorlm_reset_releases where capability_id=${quote(input.id)} and version=${quote(input.version)};`);
  }
  const sql = `-- GENERATED OFFLINE. DESTRUCTIVE after the guards; owner approval is required.
-- Target: EditorLM Supabase project kggaqypblwbpttlovtns, unreleased beta only.
-- Discards exactly the three currently unneeded invitations and old app structure.
-- Auth/Storage/provider schemas and SMTP configuration are NOT reset.
-- Source fingerprint: ${sourceSha256}
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local search_path = pg_catalog, public;
select pg_advisory_xact_lock(hashtext('editorlm:fresh-accounts-baseline:v1'));
lock table auth.users in share row exclusive mode;
do $reset_identity$
begin
  if exists(select 1 from auth.users) then raise exception 'beta_reset_requires_empty_auth'; end if;
  if exists(select 1 from pg_namespace where nspname in ('editorlm_private', 'editorlm_web')) then
    raise exception 'beta_reset_already_installed_or_wrong_schema';
  end if;
  if (select array_agg(c.relname::text order by c.relname::text) from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind <> 'i' and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e'))
    is distinct from ${array(OLD_TABLES)} then raise exception 'beta_reset_relation_inventory_changed'; end if;
  if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname::text=any(${array(OLD_TABLES)}) and c.relkind <> 'r') then
    raise exception 'beta_reset_relation_kind_changed';
  end if;
  if (select array_agg(p.proname::text || '(' || oidvectortypes(p.proargtypes) || ')' order by p.proname::text || '(' || oidvectortypes(p.proargtypes) || ')')
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
    and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e'))
    is distinct from ${array(OLD_FUNCTIONS)} then raise exception 'beta_reset_function_inventory_changed'; end if;
  if (select array_agg(t.typname::text order by t.typname::text) from pg_type t join pg_namespace n on n.oid=t.typnamespace
    where n.nspname='public' and t.typtype in ('e','d') and not exists(select 1 from pg_depend d where d.classid='pg_type'::regclass and d.objid=t.oid and d.deptype='e'))
    is distinct from ${array(OLD_TYPES)} then raise exception 'beta_reset_type_inventory_changed'; end if;
  if (select count(*) from pg_trigger where tgrelid='auth.users'::regclass and not tgisinternal) <> 1
    or not exists(select 1 from pg_trigger where tgrelid='auth.users'::regclass and not tgisinternal
      and tgname='on_auth_user_created' and tgenabled='O' and tgfoid='public.create_editorlm_account_for_user()'::regprocedure) then
    raise exception 'beta_reset_auth_trigger_changed';
  end if;
end;
$reset_identity$;
lock table ${OLD_TABLES.map(name => 'public.' + name).join(', ')} in access exclusive mode;
create temporary table editorlm_reset_expected (
  capability_id text primary key, version text not null, signed_envelope jsonb not null, observed_hash text not null
) on commit drop;
insert into pg_temp.editorlm_reset_expected values
${inputs.map(input => `(${quote(input.id)}, ${quote(input.version)}, ${quote(JSON.stringify(input.envelope))}::jsonb, ${quote(input.observedHash)})`).join(',\n')};
do $reset_data$
begin
  if ${EMPTY_TABLES.map(name => `exists(select 1 from public.${name})`).join('\n    or ')} then raise exception 'beta_reset_account_data_present'; end if;
  if (select count(*) from public.editorlm_invites) <> 3 then raise exception 'beta_reset_invitation_count_changed'; end if;
  if (select count(*) from public.embedding_service_config) <> 1 or not exists(select 1 from public.embedding_service_config
    where singleton and model='text-embedding-3-large' and pricing_version='openai-2026-08' and input_microusd_per_million_tokens=130000) then
    raise exception 'beta_reset_configuration_changed';
  end if;
  if (select count(*) from public.capability_catalog) <> 7 or exists (
    select 1 from (values ${OLD_CATALOG.map(([id, category]) => `(${quote(id)}, ${quote(category)})`).join(', ')}) expected(id, category)
    left join public.capability_catalog c on c.capability_id=expected.id
    where c.capability_id is null or c.category <> expected.category or not c.active
  ) then raise exception 'beta_reset_catalog_changed'; end if;
  if (select count(*) from public.capability_releases) <> 5 or exists (
    select 1 from pg_temp.editorlm_reset_expected e left join public.capability_releases r using (capability_id, version)
    where r.capability_id is null or r.status <> 'published' or r.revoked_at is not null
      or r.published_at <> ${quote(PUBLICATION_TIME)}::timestamptz
      or r.signed_envelope <> e.signed_envelope
      or encode(sha256(convert_to(r.signed_envelope::text, 'UTF8')), 'hex') <> e.observed_hash
  ) then raise exception 'beta_reset_publication_changed'; end if;
end;
$reset_data$;
-- Only verified public release metadata is retained, never old invitation emails.
create temporary table editorlm_reset_releases on commit drop as
select capability_id, version, status, signed_envelope, published_at, revoked_at from public.capability_releases;

-- Exact owned targets, no broad schema drop and no cascading deletion.
drop trigger on_auth_user_created on auth.users;
drop table ${OLD_TABLES.map(name => 'public.' + name).join(', ')};
${OLD_FUNCTIONS.map(name => `drop function public.${name};`).join('\n')}
drop type public.editorlm_account_status, public.embedding_request_state;

-- The ordinary baseline guards, modules, disabled-state checks and receipt follow.
${baselineBody}
do $reset_preservation$
begin
  if exists(select capability_id, version, status, signed_envelope, published_at, revoked_at from pg_temp.editorlm_reset_releases
      except select capability_id, version, status, signed_envelope, published_at, revoked_at from public.capability_releases)
    or (select count(*) from public.capability_releases) <> 5 then raise exception 'beta_reset_publication_not_preserved'; end if;
end;
$reset_preservation$;
create table editorlm_private.beta_reset_installation (
  singleton boolean primary key default true check(singleton),
  source_sha256 text not null check(source_sha256 ~ '^[a-f0-9]{64}$'),
  discarded_invitation_count integer not null check(discarded_invitation_count=3),
  installed_at timestamptz not null default now()
);
revoke all on editorlm_private.beta_reset_installation from public, anon, authenticated, service_role, editorlm_account_web;
insert into editorlm_private.beta_reset_installation(singleton, source_sha256, discarded_invitation_count) values (true, '${sourceSha256}', 3);
commit;
-- A small non-sensitive result for the SQL Editor, emitted only after commit.
select 'editorlm_beta_replaced'::text as status, source_sha256,
  (select count(*) from auth.users) as auth_users,
  (select count(*) from public.editorlm_accounts) as accounts,
  (select count(*) from public.editorlm_invites) as invitations,
  (select count(*) from public.capability_releases) as signed_packages,
  (select signup_enabled from public.embedding_service_config) as signup_enabled
from editorlm_private.beta_reset_installation where singleton;
`;
  return { sql, manifest: { ...source, sourceSha256, sqlSha256: hash(sql) } };
}

async function writeBetaReset(outputDirectory, root) {
  const result = await prepareBetaReset(root);
  await fs.mkdir(outputDirectory); // Refuse overwrite, including an existing symlink.
  await fs.writeFile(path.join(outputDirectory, 'accounts-beta-reset.sql'), result.sql, { flag: 'wx', mode: 0o600 });
  await fs.writeFile(path.join(outputDirectory, 'accounts-beta-reset.manifest.json'), json(result.manifest), { flag: 'wx', mode: 0o600 });
  return result.manifest;
}
async function checkBetaReset(outputDirectory, root) {
  const expected = await prepareBetaReset(root);
  if (await fs.readFile(path.join(outputDirectory, 'accounts-beta-reset.sql'), 'utf8') !== expected.sql
    || await fs.readFile(path.join(outputDirectory, 'accounts-beta-reset.manifest.json'), 'utf8') !== json(expected.manifest)) throw Error('beta_reset_artifact_stale_or_modified');
  return expected.manifest;
}
module.exports = { prepareBetaReset, writeBetaReset, checkBetaReset, PUBLICATION_TIME, OLD_TABLES, OLD_FUNCTIONS, OLD_TYPES, OLD_CATALOG };
if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2), check = args[0] === '--check';
    if (check) args.shift();
    if (args.length !== 1 || args[0].startsWith('--')) throw Error('Usage: prepare-accounts-beta-reset.cjs [--check] NEW_DIRECTORY');
    const manifest = await (check ? checkBetaReset : writeBetaReset)(path.resolve(args[0]));
    console.log(JSON.stringify({ action: check ? 'verified' : 'prepared', sourceSha256: manifest.sourceSha256,
      sqlSha256: manifest.sqlSha256, destructiveSql: true, ownerApprovalRequired: true, deployed: false }));
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}
