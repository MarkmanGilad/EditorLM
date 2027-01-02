// Run after npm run compile. Keys are supplied by the release operator/pipeline;
// this command never creates, uploads or stores a production private key.
const fs = require("node:fs");
const { createHash, createPrivateKey, createPublicKey, sign } = require("node:crypto");
const { TextDecoder } = require("node:util");
const { validateRelease } = require("../out/src/capabilities/contracts.js");

function signRelease(payload, privateKeyPem) {
  if (!Buffer.isBuffer(payload) || payload.length > 2 * 1024 * 1024) throw new Error("capability_manifest_invalid");
  const release = validateRelease(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload)));
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("capability_signing_key_invalid");
  return {
    envelope: { schemaVersion: 1, keyId: release.keyId, payloadBase64: payload.toString("base64"),
      sha256: createHash("sha256").update(payload).digest("hex"), signatureBase64: sign(null, payload, key).toString("base64") },
    publicKey: createPublicKey(key).export({ type: "spki", format: "pem" }),
  };
}

module.exports = { signRelease };
if (require.main === module) {
  const [payloadPath, privateKeyPath, outputPath] = process.argv.slice(2);
  if (!payloadPath || !privateKeyPath || !outputPath || process.argv.length !== 5) {
    process.stderr.write("Usage: node scripts/sign-capability-release.cjs payload.json private-key.pem envelope.json\n");
    process.exitCode = 1;
  } else {
    try {
      const payload = fs.readFileSync(payloadPath);
      const release = validateRelease(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload)));
      require('./desktop-service-costs.cjs').enforce('release', release.version, createHash('sha256').update(payload).digest('hex'));
      const keyBytes = fs.readFileSync(privateKeyPath);
      let key = keyBytes;
      if (keyBytes.toString("utf8").trimStart().startsWith("{")) {
        const record = JSON.parse(keyBytes.toString("utf8"));
        if (release.keyId !== record.keyId) throw Error("Key identifier mismatch");
        key = require("./protected-signing-key.cjs").loadProtectedKey(record).export({ type: "pkcs8", format: "pem" });
      }
      const result = signRelease(payload, key);
      fs.writeFileSync(outputPath, JSON.stringify(result.envelope, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      process.stdout.write("Signed envelope written. No release was published.\n");
    } catch (error) {
      if (/^service_costs_\w+$/.test(error.message)) process.stderr.write(error.message + "\n");
      process.stderr.write("Signing failed: check the payload, Ed25519 key and unused output path.\n");
      process.exitCode = 1;
    }
  }
}
