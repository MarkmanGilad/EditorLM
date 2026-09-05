// Windows CurrentUser DPAPI. Plain private bytes stay in process memory/pipes,
// never in command arguments, logs, the repository or a temporary plaintext file.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

function windowsProtection(action, input, directory) {
  if (process.platform !== "win32") throw Error("Windows DPAPI is required");
  const executable = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const args = ["-NoProfile", "-NonInteractive", "-File", path.join(__dirname, "windows-key-protection.ps1"), "-Action", action];
  if (directory) args.push("-Directory", directory);
  const result = spawnSync(executable, args, { input: input?.toString("base64") || "", encoding: "utf8", windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) throw Error("Windows key protection failed; no secret diagnostics are displayed");
  return Buffer.from(result.stdout.trim(), "base64");
}
function loadProtectedKey(record) {
  if (record?.schemaVersion !== 1 || record.protection !== "windows-dpapi-current-user" || typeof record.protectedPrivateKeyBase64 !== "string") throw Error("Protected key format invalid");
  const bytes = windowsProtection("unprotect", Buffer.from(record.protectedPrivateKeyBase64, "base64"));
  try {
    const key = crypto.createPrivateKey({ key: bytes, type: "pkcs8", format: "der" });
    if (key.asymmetricKeyType !== "ed25519" || crypto.createPublicKey(key).export({ type: "spki", format: "pem" }) !== record.publicKey) throw Error("Protected key identity mismatch");
    return key;
  } finally { bytes.fill(0); }
}
function createProtectedKey(directory, keyId) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(keyId)) throw Error("Invalid key identifier");
  const target = path.resolve(directory);
  const repository = path.resolve(__dirname, "..");
  const relative = path.relative(repository, target);
  if (!relative || !relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative)) throw Error("Signing keys must be outside the repository");
  // Refuse linked ancestors and pre-existing targets; never overwrite a key.
  for (let current = path.dirname(target); ; current = path.dirname(current)) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw Error("Linked key directory rejected");
    if (path.dirname(current) === current) break;
  }
  windowsProtection("secure-directory", undefined, target);
  const keys = crypto.generateKeyPairSync("ed25519");
  const bytes = keys.privateKey.export({ type: "pkcs8", format: "der" });
  try {
    const record = { schemaVersion: 1, keyId, protection: "windows-dpapi-current-user", createdAt: new Date().toISOString(), publicKey: keys.publicKey.export({ type: "spki", format: "pem" }), protectedPrivateKeyBase64: windowsProtection("protect", bytes).toString("base64") };
    const restored = loadProtectedKey(record);
    const challenge = crypto.randomBytes(32);
    if (!crypto.verify(null, challenge, keys.publicKey, crypto.sign(null, challenge, restored))) throw Error("Signing key self-test failed");
    const file = fs.openSync(path.join(target, "signing-key.dpapi.json"), "wx", 0o600);
    try {
      fs.writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
      fs.fsyncSync(file);
    } finally { fs.closeSync(file); }
    return { id: keyId, publicKey: record.publicKey };
  } finally { bytes.fill(0); }
}
module.exports = { createProtectedKey, loadProtectedKey, windowsProtection };
if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw Error("Usage: node scripts/protected-signing-key.cjs NEW_EXTERNAL_DIRECTORY KEY_ID");
    console.log(JSON.stringify(createProtectedKey(process.argv[2], process.argv[3])));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
