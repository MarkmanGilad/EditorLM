// Offline release handoff. Verify signatures and every byte before preparing SQL.
const fs = require("node:fs/promises");
const path = require("node:path");
const { verifyCapabilityRelease } = require("../out/src/capabilities/signatures.js");
const { verifyReleaseFiles } = require("../out/src/capabilities/state.js");
const { compareVersions, isSharedCoreRelease, lastPlatformCoreVersion } = require("../out/src/capabilities/contracts.js");
const { createHash } = require("node:crypto");
const quote = value => "'" + value.replace(/'/g, "''") + "'";

async function preparePublication(inputs, keys) {
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 1000) throw Error("publication_inputs_invalid");
  const rows = [];
  const seen = new Set();
  for (const { envelope, assetDirectory } of inputs) {
    const release = verifyCapabilityRelease(envelope, keys);
    if (release.id === "editorlm.core" && (!isSharedCoreRelease(release)
      || compareVersions(release.version, lastPlatformCoreVersion) <= 0)) throw Error("publication_shared_core_required");
    if (release.dependencies.some(dependency => dependency.id === "editorlm.core"
      && compareVersions(dependency.version, lastPlatformCoreVersion) <= 0)) throw Error("publication_shared_core_dependency_required");
    const identity = `${release.id}@${release.version}`;
    if (seen.has(identity)) throw Error("publication_duplicate_release");
    seen.add(identity);
    await verifyReleaseFiles(assetDirectory, release);
    rows.push({ release, envelope });
  }
  return renderSql(rows);
}

// Only the historical empty-database fixture needs to reproduce the original
// five signed 1.4.0 envelopes. The live publication entry point above never
// accepts these platform-specific releases. No other inventory can enter here.
async function historicalAccountSeed(inputs, keys) {
  const hash = createHash("sha256").update(JSON.stringify(inputs.map(input => input.envelope))).digest("hex");
  if (hash !== "4f851acb90d142b3f90f967a0cce62665daf4257b0ac8184aed5f6fce3a1113e")
    throw Error("baseline_release_inventory_changed");
  const rows = [];
  for (const {envelope, assetDirectory} of inputs) {
    const release = verifyCapabilityRelease(envelope, keys);
    await verifyReleaseFiles(assetDirectory, release);
    rows.push({release, envelope});
  }
  return renderSql(rows);
}

function renderSql(rows) {
  const sql = ["begin;"];
  for (const { release, envelope } of rows) {
    sql.push(`insert into public.capability_catalog (capability_id, category) values (${quote(release.id)}, ${quote(release.category)}) on conflict (capability_id) do nothing;`);
    sql.push(`insert into public.account_capability_entitlements (account_id, capability_id) select account.id, ${quote(release.id)} from public.editorlm_accounts account where account.status = 'active' and exists (select 1 from public.capability_catalog where capability_id = ${quote(release.id)} and active) on conflict (account_id, capability_id) do nothing;`);
    // A retry never rewrites immutable bytes or changes release status.
    sql.push(`insert into public.capability_releases (capability_id, version, status, signed_envelope) values (${quote(release.id)}, ${quote(release.version)}, 'published', ${quote(JSON.stringify(envelope))}::jsonb) on conflict (capability_id, version) do nothing;`);
  }
  sql.push("commit;", "");
  return sql.join("\n");
}
module.exports = { preparePublication, historicalAccountSeed };
if (require.main === module) {
  (async () => {
    const [inputPath, trustPath, outputPath] = process.argv.slice(2);
    if (process.argv.length !== 5) throw Error("Usage: node scripts/prepare-capability-publication.cjs INPUTS_JSON TRUST_JSON NEW_SQL");
    const trust = JSON.parse(await fs.readFile(trustPath, "utf8"));
    if (trust.schemaVersion !== 1 || !Array.isArray(trust.keys) || !trust.keys.length || new Set(trust.keys.map(key => key.id)).size !== trust.keys.length) throw Error("publication_trust_invalid");
    const entries = JSON.parse(await fs.readFile(inputPath, "utf8"));
    const inputs = await Promise.all(entries.map(async entry => ({ envelope: JSON.parse(await fs.readFile(path.resolve(path.dirname(inputPath), entry.envelopePath), "utf8")), assetDirectory: path.resolve(path.dirname(inputPath), entry.assetDirectory) })));
    const sql = await preparePublication(inputs, new Map(trust.keys.map(key => [key.id, key.publicKey])));
    await fs.writeFile(outputPath, sql, { flag: "wx", mode: 0o600 });
    console.log("Verified publication SQL prepared. Upload assets before applying it; nothing deployed.");
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}
