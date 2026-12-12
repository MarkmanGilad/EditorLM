// Offline only: assemble reviewed modules and verified immutable capability bytes.
// No database connection, credentials, teardown, account creation or activation.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { historicalAccountSeed } = require('./prepare-capability-publication.cjs');
const { verifyReleaseFiles } = require('../out/src/capabilities/state.js');
const { billingPayload, UPDATE_ID } = require('./prepare-billing-schema.cjs');
const { verifyCapabilityRelease } = require('../out/src/capabilities/signatures.js');

const MODULES = Object.freeze([
  '001_accounts.sql', '002_requests.sql', '003_account_actions.sql',
  '004_managed_access.sql', '005_account_web.sql', '006_manual_retention.sql',
  '007_operations.sql', '008_direct_alerts.sql', '009_plans.sql', '010_free_allocations.sql', '011_trial_activation.sql', '012_website_signin.sql',
  '013_trial_access_requests.sql', '014_administrator_access.sql', '015_admin_user_dashboard.sql',
  '016_credit_rates.sql',
]);
const RELEASES = Object.freeze([
  'editorlm.core', 'medical.il-disability', 'ocr.fra', 'provider.claude-code', 'provider.codex',
]);
const VERSION = '1.4.0'; // Preserve the historical baseline and one-time reset contract.
const REVIEWED_VERSIONS = Object.freeze(['1.4.0', '2.1.0', '2.2.0', '2.3.1', '2.3.3']);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const json = value => `${JSON.stringify(value, null, 2)}\n`;
const same = (left, right) => JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());

const PREFLIGHT = `begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local search_path = pg_catalog, public;
select pg_advisory_xact_lock(hashtext('editorlm:fresh-accounts-baseline:v1'));
-- Hold Auth inserts/updates until the zero-user check and installation commit.
lock table auth.users in share row exclusive mode;
do $editorlm_preflight$
begin
  if exists (select 1 from auth.users) then
    raise exception 'baseline_requires_empty_auth_users';
  end if;
  if exists (select 1 from pg_namespace where nspname in ('editorlm_private', 'editorlm_web')) then
    raise exception 'baseline_requires_empty_editorlm_schemas';
  end if;
  -- Refuse other application objects too. Extension-owned objects may remain.
  if exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and not exists (select 1 from pg_depend d
      where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e'))
    or exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and not exists (select 1 from pg_depend d
        where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e'))
    or exists (select 1 from pg_type t join pg_namespace n on n.oid=t.typnamespace
      where n.nspname='public' and t.typtype in ('e', 'd') and not exists (select 1 from pg_depend d
        where d.classid='pg_type'::regclass and d.objid=t.oid and d.deptype='e')) then
    raise exception 'baseline_requires_empty_application_schema';
  end if;
  if exists (select 1 from pg_roles r where r.rolname='editorlm_account_web'
    and (r.rolcanlogin or r.rolsuper or r.rolcreatedb or r.rolcreaterole or r.rolreplication or r.rolbypassrls
      or exists(select 1 from pg_auth_members m where m.member=r.oid))) then
    raise exception 'baseline_account_web_role_unsafe';
  end if;
  if exists (select 1 from pg_roles where rolname='editorlm_account_web') then
    if has_table_privilege('editorlm_account_web', 'auth.users', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
      raise exception 'baseline_account_web_auth_access_unsafe';
    end if;
  end if;
end;
$editorlm_preflight$;
`;

async function prepareBaseline(root = path.resolve(__dirname, '..'), { ledgerUnit = 'tokens' } = {}) {
  if (!['tokens', 'microcredits'].includes(ledgerUnit)) throw Error('baseline_ledger_unit_invalid');
  const moduleRoot = path.join(root, 'gateway/supabase/baseline');
  const names = (await fs.readdir(moduleRoot)).filter(name => name.endsWith('.sql'));
  if (!same(names, MODULES)) throw Error('baseline_module_inventory_changed');
  const modules = await Promise.all(MODULES.map(async name => {
    // Use the historical SQL modules for the token ledger.
    const creditOverride = ledgerUnit === 'microcredits' && ['001_accounts.sql','016_credit_rates.sql'].includes(name);
    const source = `gateway/supabase/${creditOverride ? 'credit-baseline-modules' : 'baseline'}/${name}`;
    const body = (await fs.readFile(path.join(root, source), 'utf8')).replace(/\r\n/g, '\n');
    if (!body.trim() || body.includes('\0')) throw Error('baseline_module_invalid');
    return { path: source, body, sha256: sha256(body) };
  }));
  if (ledgerUnit === 'microcredits') {
    for (const creditPath of ['gateway/supabase/credit-baseline.sql', 'gateway/supabase/credit-transcription.sql', 'gateway/supabase/credit-ocr.sql', 'gateway/supabase/credit-ocr-policy.sql', 'gateway/supabase/credit-ocr-consent.sql', 'gateway/supabase/credit-payments.sql', 'gateway/supabase/credit-paid-funding.sql', 'gateway/supabase/credit-sales-catalog.sql', 'gateway/supabase/credit-purchases.sql', 'gateway/supabase/credit-payment-settlement.sql', 'gateway/supabase/credit-subscription-lifecycle.sql', 'gateway/supabase/credit-admin-dashboard.sql', 'gateway/supabase/credit-account-closure.sql', 'gateway/supabase/credit-paddle-checkout.sql', 'gateway/supabase/credit-paddle-worker.sql', 'gateway/supabase/credit-payment-monitor.sql', 'gateway/supabase/credit-subscription-changes.sql', 'gateway/supabase/credit-refunds.sql', 'gateway/supabase/credit-payment-disputes.sql', 'gateway/supabase/credit-refund-reversals.sql', 'gateway/supabase/credit-dispute-resolution.sql', 'gateway/supabase/credit-refund-lifecycle.sql', 'gateway/supabase/credit-adjustment-reconciliation.sql', 'gateway/supabase/credit-adjustment-evidence.sql', 'gateway/supabase/credit-refund-corrections.sql', 'gateway/supabase/credit-renewal-changes.sql', 'gateway/supabase/credit-renewal-replacements.sql', 'gateway/supabase/credit-renewal-payment-resolution.sql', 'gateway/supabase/credit-renewal-terminal.sql', 'gateway/supabase/credit-addon-changes.sql', 'gateway/supabase/credit-addon-payments.sql', 'gateway/supabase/credit-addon-contracts.sql', 'gateway/supabase/credit-addon-worker.sql', 'gateway/supabase/credit-recurring-invoices.sql', 'gateway/supabase/credit-invoice-refunds.sql', 'gateway/supabase/credit-addon-purchases.sql', 'gateway/supabase/credit-addon-review.sql', 'gateway/supabase/credit-addon-nonpayment.sql', 'gateway/supabase/credit-deferred-items.sql', 'gateway/supabase/credit-deferred-restore.sql', 'gateway/supabase/credit-upgrade-items.sql', 'gateway/supabase/credit-upgrade-invoices.sql', 'gateway/supabase/credit-addon-website.sql', 'gateway/supabase/credit-closure-resource-delivery.sql', 'gateway/supabase/credit-closure-finalization.sql', 'gateway/supabase/credit-cloud-retention.sql', 'gateway/supabase/credit-storage-warnings.sql', 'gateway/supabase/credit-idle-policy.sql', 'gateway/supabase/credit-grace-policy.sql', 'gateway/supabase/credit-usage-warnings.sql', 'gateway/supabase/credit-trial-retention.sql', 'gateway/supabase/credit-trial-notifications.sql', 'gateway/supabase/credit-trial-removal.sql', 'gateway/supabase/credit-catalog-sync.sql', 'gateway/supabase/credit-checkout-control.sql', 'gateway/supabase/credit-managed-usage.sql', 'gateway/supabase/credit-cost-catalog.sql', 'gateway/supabase/credit-resource-costs.sql', 'gateway/supabase/credit-project-transfers.sql', 'gateway/supabase/credit-desktop-trials.sql', 'gateway/supabase/credit-cloud-availability.sql', 'gateway/supabase/credit-transcription-access.sql']) {
      const body = (await fs.readFile(path.join(root, creditPath), 'utf8')).replace(/\r\n/g, '\n');
      modules.push({ path: creditPath, body, sha256: sha256(body) });
    }
  }
  const trustPath = 'resources/capability-trust.json';
  const trust = JSON.parse(await fs.readFile(path.join(root, trustPath), 'utf8'));
  if (trust.schemaVersion !== 1 || !Array.isArray(trust.keys) || !trust.keys.length
    || new Set(trust.keys.map(key => key.id)).size !== trust.keys.length) throw Error('baseline_trust_invalid');
  const keys = new Map(trust.keys.map(key => [key.id, key.publicKey]));
  const releaseRoot = path.join(root, 'gateway/skill-service/capability-releases');
  const supplementalId = 'provider.github-copilot';
  if (!same(await fs.readdir(releaseRoot), [...RELEASES, supplementalId])) throw Error('baseline_release_inventory_changed');
  const inputs = [], reviewedInputs = [], releases = [];
  // Verify the new provider as retained inventory only; never add it to the historical baseline/reset.
  if (!same(await fs.readdir(path.join(releaseRoot, supplementalId)), ['2.3.2', '2.3.3', '2.3.5', '2.3.7'])) throw Error('baseline_release_inventory_changed');
  // Pin retained provider envelopes; neither enters the historical publication SQL.
  for (const [version, expected] of Object.entries({
    '2.3.2': '57a24d1906f83761804c9f4f68156946550e40fd9ee5156e84d05a0d1f85e5ef',
    '2.3.3': 'f0c9827bec8858d80a998f869beeef77ac6760679a69407967b572d066631c18',
    '2.3.5': '587f6a33408bb4f433d9cd6163ba84348fec4bb2ac006d6f4b4bf2f76a6d8a3b',
    '2.3.7': '1b992cd96950851d56ba9975ec8e809db8fb9536e0d06d1717803441af943b1c',
  })) {
    const directory = path.join(releaseRoot, supplementalId, version);
    const envelope = JSON.parse(await fs.readFile(path.join(directory, 'envelope.json'), 'utf8'));
    if (sha256(JSON.stringify(envelope)) !== expected) throw Error('baseline_supplemental_release_changed');
    if (version === '2.3.5' || version === '2.3.7') {
      const release = verifyCapabilityRelease(envelope, keys);
      if (release.id !== supplementalId || release.version !== version) throw Error('baseline_release_identity_mismatch');
      reviewedInputs.push({ envelope, assetDirectory: directory });
    }
  }
  for (const id of RELEASES) {
    // Verify the newly published optional templates without changing historical reset SQL.
    const reviewedVersions = [...REVIEWED_VERSIONS, ...(id === "medical.il-disability" ? ["2.3.4"] : []), "2.3.5",
      ...(["editorlm.core", "provider.codex", "provider.claude-code", "medical.il-disability"].includes(id) ? ["2.3.7"] : [])];
    if (!same(await fs.readdir(path.join(releaseRoot, id)), reviewedVersions)) throw Error('baseline_release_inventory_changed');
    for (const version of reviewedVersions.filter(item => item !== VERSION)) {
      const assetDirectory = path.join(releaseRoot, id, version);
      const envelope = JSON.parse(await fs.readFile(path.join(assetDirectory, 'envelope.json'), 'utf8'));
      const release = verifyCapabilityRelease(envelope, keys);
      if (release.id !== id || release.version !== version) throw Error('baseline_release_identity_mismatch');
      reviewedInputs.push({ envelope, assetDirectory });
    }
    const assetDirectory = path.join(releaseRoot, id, VERSION);
    const envelope = JSON.parse(await fs.readFile(path.join(assetDirectory, 'envelope.json'), 'utf8'));
    const release = verifyCapabilityRelease(envelope, keys);
    if (release.id !== id || release.version !== VERSION) throw Error('baseline_release_identity_mismatch');
    inputs.push({ envelope, assetDirectory });
    releases.push({ id, version: VERSION, payloadSha256: envelope.sha256,
      envelopeSha256: sha256(JSON.stringify(envelope)), assetCount: release.assets.length });
  }
  // Retained historical inventory must remain verifiable offline, including
  // releases which cannot be published under today's shared-core policy.
  for (const {envelope,assetDirectory} of reviewedInputs)
    await verifyReleaseFiles(assetDirectory, verifyCapabilityRelease(envelope, keys));
  const publication = await historicalAccountSeed(inputs, keys);
  if (!publication.startsWith('begin;\n') || !publication.endsWith('commit;\n')) throw Error('baseline_publication_format_changed');
  const publicationBody = publication.slice('begin;\n'.length, -'commit;\n'.length);
  const source = { schemaVersion: 1, kind: ledgerUnit === 'microcredits' ? 'editorlm-fresh-credit-accounts' : 'editorlm-fresh-accounts-beta',
    generatorSha256: sha256((await fs.readFile(__filename, 'utf8')).replace(/\r\n/g, '\n')),
    billingGeneratorSha256: sha256((await fs.readFile(path.join(__dirname, 'prepare-billing-schema.cjs'), 'utf8')).replace(/\r\n/g, '\n')),
    publicationGeneratorSha256: sha256((await fs.readFile(path.join(__dirname, 'prepare-capability-publication.cjs'), 'utf8')).replace(/\r\n/g, '\n')),
    modules: modules.map(({ path, sha256 }) => ({ path, sha256 })),
    trust: { path: trustPath, sha256: sha256(JSON.stringify(trust)) }, releases };
  const sourceSha256 = sha256(JSON.stringify(source));
  const billing = await billingPayload(root);
  const footer = `
create table editorlm_private.baseline_installation (
  singleton boolean primary key default true check (singleton),
  source_sha256 text not null check (source_sha256 ~ '^[a-f0-9]{64}$'),
  installed_at timestamptz not null default now()
);
revoke all on editorlm_private.baseline_installation from public, anon, authenticated, service_role, editorlm_account_web;
insert into editorlm_private.baseline_installation(singleton, source_sha256) values (true, '${sourceSha256}');
insert into editorlm_private.schema_updates(id,content_sha256,installed_by) values('${UPDATE_ID}','${billing.sha256}',current_user);
do $editorlm_postflight$
begin
  if not exists(select 1 from public.embedding_service_config where not signup_enabled and not grants_enabled
    and not checkout_enabled and not provider_paused and signup_grant_tokens=${ledgerUnit === 'microcredits' ? 0 : 2000000}
    and absorbed_weekly_limit_microusd is null and provider_daily_limit_microusd is null)
    or exists(select 1 from public.editorlm_accounts) or exists(select 1 from public.credit_ledger)
    or exists(select 1 from public.editorlm_admins) then
    raise exception 'baseline_initial_state_invalid';
  end if;
  if (select count(*) from public.capability_releases) <> ${releases.length}
    or exists(select 1 from public.capability_releases where status <> 'published') then
    raise exception 'baseline_publication_invalid';
  end if;
end;
$editorlm_postflight$;
notify pgrst, 'reload schema';
commit;
`;
  const sql = `-- GENERATED: scripts/prepare-accounts-baseline.cjs; review before applying.
-- Fresh installation only. Nothing is dropped, reset, activated or backfilled.
-- Source fingerprint: ${sourceSha256}
${PREFLIGHT}\n${modules.map(module => `-- Module: ${module.path}\n${module.body.trim()}\n`).join('\n')}
-- Verified existing signed capability publications (no replacement or re-signing).
${publicationBody}${footer}`;
  return { sql, manifest: { ...source, sourceSha256, sqlSha256: sha256(sql) } };
}

async function writeBaseline(outputDirectory, root, options) {
  const result = await prepareBaseline(root, options);
  // Refuse overwrite, including an existing symlink. The parent must exist.
  await fs.mkdir(outputDirectory);
  await fs.writeFile(path.join(outputDirectory, 'accounts-baseline.sql'), result.sql, { flag: 'wx', mode: 0o600 });
  await fs.writeFile(path.join(outputDirectory, 'accounts-baseline.manifest.json'), json(result.manifest), { flag: 'wx', mode: 0o600 });
  return result.manifest;
}

async function checkBaseline(outputDirectory, root, options) {
  const expected = await prepareBaseline(root, options);
  if (await fs.readFile(path.join(outputDirectory, 'accounts-baseline.sql'), 'utf8') !== expected.sql
    || await fs.readFile(path.join(outputDirectory, 'accounts-baseline.manifest.json'), 'utf8') !== json(expected.manifest)) {
    throw Error('baseline_artifact_stale_or_modified');
  }
  return expected.manifest;
}

module.exports = { prepareBaseline, writeBaseline, checkBaseline, MODULES, RELEASES };
if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2);
    const check = args[0] === '--check';
    if (check) args.shift();
    const credits = args[0] === '--credits';
    if (credits) args.shift();
    if (args.length !== 1 || args[0].startsWith('--')) throw Error('Usage: prepare-accounts-baseline.cjs [--check] [--credits] DIRECTORY');
    const manifest = await (check ? checkBaseline : writeBaseline)(path.resolve(args[0]), undefined,
      { ledgerUnit: credits ? 'microcredits' : 'tokens' });
    console.log(JSON.stringify({ action: check ? 'verified' : 'prepared', sourceSha256: manifest.sourceSha256,
      sqlSha256: manifest.sqlSha256, kind: manifest.kind, modules: manifest.modules.length, releases: manifest.releases.length, deployed: false }));
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}
