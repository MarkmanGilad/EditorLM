// Verify a signed local identity before emitting operator-reviewed SQL.
// This prepares a file only; it never connects to a database.
const fs = require("node:fs/promises");
const { verifyCapabilityRelease } = require("../out/src/capabilities/signatures.js");
const quote = value => "'" + value.replace(/'/g, "''") + "'";

function prepareStatusSql(action, envelope, keys) {
  if (action !== "revoke" && action !== "supersede") throw Error("capability_status_action_invalid");
  const release = verifyCapabilityRelease(envelope, keys);
  const status = action === "revoke" ? "revoked" : "superseded";
  const timestamp = action === "revoke" ? "now()" : "null";
  const allowed = action === "revoke" ? "('published', 'superseded', 'restricted')" : "('published')";
  return `begin;\ndo $editorlm$ begin\n`+
    `  update public.capability_releases set status = ${quote(status)}, revoked_at = ${timestamp}`+
    ` where capability_id = ${quote(release.id)} and version = ${quote(release.version)} and status in ${allowed};\n`+
    `  if not found then raise exception 'capability_release_status_transition_refused'; end if;\n`+
    `end $editorlm$;\ncommit;\n`;
}
module.exports = { prepareStatusSql };

if (require.main === module) {
  (async () => {
    const [action, envelopePath, trustPath, outputPath] = process.argv.slice(2);
    if (process.argv.length !== 6) throw Error("Usage: node scripts/prepare-capability-status.cjs revoke|supersede ENVELOPE_JSON TRUST_JSON NEW_SQL");
    const trust = JSON.parse(await fs.readFile(trustPath, "utf8"));
    if (trust.schemaVersion !== 1 || !Array.isArray(trust.keys) || !trust.keys.length) throw Error("publication_trust_invalid");
    const envelope = JSON.parse(await fs.readFile(envelopePath, "utf8"));
    const sql = prepareStatusSql(action, envelope, new Map(trust.keys.map(key => [key.id, key.publicKey])));
    await fs.writeFile(outputPath, sql, { flag: "wx", mode: 0o600 });
    console.log("Verified capability status SQL prepared; nothing deployed.");
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}
