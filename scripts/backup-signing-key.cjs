const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const readline = require("node:readline");
const { Writable } = require("node:stream");
const { loadProtectedKey } = require("./protected-signing-key.cjs");
const parameters = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
function header(record) {
  return Buffer.from(JSON.stringify({ schemaVersion: record.schemaVersion, protection: record.protection, keyId: record.keyId, publicKey: record.publicKey }));
}
function decode(value, size) {
  if (typeof value !== "string" || value.length > 4096) throw Error("Invalid backup encoding");
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value || size !== undefined && bytes.length !== size) throw Error("Invalid backup encoding");
  return bytes;
}
function decryptBackup(record, password) {
  if (record?.schemaVersion !== 1 || record.protection !== "scrypt-131072-8-1-aes-256-gcm" || typeof record.keyId !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(record.keyId) || typeof record.publicKey !== "string" || record.publicKey.length > 1000) throw Error("Unsupported signing backup");
  const key = crypto.scryptSync(password, decode(record.saltBase64, 32), 32, parameters);
  let plain;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, decode(record.nonceBase64, 12));
    decipher.setAAD(header(record));
    decipher.setAuthTag(decode(record.tagBase64, 16));
    plain = Buffer.concat([decipher.update(decode(record.ciphertextBase64)), decipher.final()]);
    const restored = crypto.createPrivateKey({ key: plain, type: "pkcs8", format: "der" });
    if (restored.asymmetricKeyType !== "ed25519" || crypto.createPublicKey(restored).export({ type: "spki", format: "pem" }) !== record.publicKey) throw Error("Backup identity mismatch");
    return restored;
  } finally { key.fill(0); plain?.fill(0); }
}
function encryptBackup(privateKey, keyId, password) {
  if (!Buffer.isBuffer(password) || password.toString("utf8").length < 16) throw Error("A strong password of at least 16 characters is required");
  const salt = crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32, parameters);
  const plain = privateKey.export({ type: "pkcs8", format: "der" });
  try {
    const record = { schemaVersion: 1, protection: "scrypt-131072-8-1-aes-256-gcm", keyId, publicKey: crypto.createPublicKey(privateKey).export({ type: "spki", format: "pem" }) };
    const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(header(record));
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    return { ...record, saltBase64: salt.toString("base64"), nonceBase64: nonce.toString("base64"), ciphertextBase64: encrypted.toString("base64"), tagBase64: cipher.getAuthTag().toString("base64") };
  } finally { key.fill(0); plain.fill(0); }
}
function askPassword() {
  if (process.platform !== "win32") throw Error("Use the Windows local password dialog to create this backup");
  const executable = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const response = spawnSync(executable, ["-NoProfile", "-STA", "-File", path.join(__dirname, "backup-password-dialog.ps1")], { encoding: "utf8", windowsHide: true, timeout: 300000, maxBuffer: 16384 });
  if (response.status !== 0 || response.error) throw Error("Password dialog cancelled or unavailable; no backup created");
  return Buffer.from(response.stdout.trim(), "base64");
}
function readHiddenLine(prompt, input = process.stdin, output = process.stdout) {
  if (!input.isTTY) return Promise.reject(Error("Open this script in an interactive Windows command window"));
  output.write(prompt);
  return new Promise((resolve, reject) => {
    const muted = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
    const reader = readline.createInterface({ input, output: muted, terminal: true, historySize: 0 });
    let finished = false;
    const timer = setTimeout(() => { reader.close(); }, 300000);
    reader.once("SIGINT", () => reader.close());
    reader.once("close", () => {
      clearTimeout(timer);
      muted.destroy();
      if (!finished) reject(Error("Password entry cancelled"));
    });
    reader.question("", answer => {
      finished = true;
      reader.close();
      output.write("\n");
      resolve(Buffer.from(answer, "utf8"));
    });
  });
}
async function askConsolePassword() {
  const first = await readHiddenLine("Backup password (16+ characters; typing is hidden): ");
  try {
    const second = await readHiddenLine("Repeat password: ");
    try {
      if (first.toString("utf8").length < 16 || first.length !== second.length || !crypto.timingSafeEqual(first, second)) throw Error("Password entries must match and contain at least 16 characters");
      return Buffer.from(first);
    } finally { second.fill(0); }
  } finally { first.fill(0); }
}
async function createBackup(protectedPath, output, consoleMode = false) {
  const target = path.resolve(output);
  const relative = path.relative(path.resolve(__dirname, ".."), target);
  if (!relative || !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative)) throw Error("Backup must be outside the repository");
  if (fs.existsSync(target)) throw Error("Backup already exists; refusing overwrite");
  for (let current = path.dirname(target); ; current = path.dirname(current)) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw Error("Linked backup directory rejected");
    if (path.dirname(current) === current) break;
  }
  const password = consoleMode ? await askConsolePassword() : askPassword();
  try {
    const original = JSON.parse(fs.readFileSync(protectedPath, "utf8"));
    const record = encryptBackup(loadProtectedKey(original), original.keyId, password);
    // Check portability without using DPAPI or the original key record.
    const challenge = crypto.randomBytes(32);
    const check = value => {
      const restored = decryptBackup(value, password);
      if (!crypto.verify(null, challenge, original.publicKey, crypto.sign(null, challenge, restored))) throw Error("Backup verification failed");
    };
    check(record);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const fd = fs.openSync(target, "wx", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(record, null, 2) + "\n"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    check(JSON.parse(fs.readFileSync(target, "utf8")));
    return { path: target, keyId: original.keyId, verified: true, sha256: crypto.createHash("sha256").update(fs.readFileSync(target)).digest("hex") };
  } finally { password.fill(0); }
}
module.exports = { encryptBackup, decryptBackup, readHiddenLine };
if (require.main === module) {
  (async () => {
    if (process.argv.length !== 4 && !(process.argv.length === 5 && process.argv[4] === "--console")) throw Error("Usage: node scripts/backup-signing-key.cjs PROTECTED_KEY NEW_BACKUP_PATH [--console]");
    console.log(JSON.stringify(await createBackup(process.argv[2], process.argv[3], process.argv[4] === "--console")));
  })().catch(() => { console.error("Backup not completed. Check password confirmation, permissions and unused output path; no secret diagnostics are displayed."); process.exitCode = 1; });
}
