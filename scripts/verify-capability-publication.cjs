// Release gate: development tests may run before publication; distribution must not.
const fs = require("node:fs");
const crypto = require("node:crypto");
const trust = JSON.parse(fs.readFileSync("resources/capability-trust.json", "utf8"));
if (trust.schemaVersion !== 1 || !Array.isArray(trust.keys) || !trust.keys.length) {
  throw new Error("Release blocked: embed approved capability publication public keys.");
}
for (const key of trust.keys) {
  if (!key.id || crypto.createPublicKey(key.publicKey).asymmetricKeyType !== "ed25519") throw new Error("Release blocked: invalid capability signing key.");
}
const node = JSON.parse(fs.readFileSync("installer/node-runtime-manifest.json", "utf8"));
for (const [os, arch] of [["win32", "x64"]]) {
  const release = node.releases?.find(item => item.os === os && item.arch === arch);
  if (!release || !/^[a-f0-9]{64}$/.test(release.sha256) || !release.executableMember || !release.version) {
    throw new Error("Release blocked: missing verified private Node release for " + os + "/" + arch);
  }
}
console.log("Capability trust and required private Node release metadata present.");
