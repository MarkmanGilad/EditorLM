// Portable recovery of the trial identity key ring. Never prints plaintext keys.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { windowsProtection } = require('./protected-signing-key.cjs');
const { readHiddenLine } = require('./backup-signing-key.cjs');
const format = { schemaVersion: 1, purpose: 'editorlm-trial-identity', protection: 'scrypt-131072-8-1-aes-256-gcm' };
const aad = Buffer.from(JSON.stringify(format));
const parameters = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
function validatePayload(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 16384) throw Error('Invalid trial key payload');
  const payload = JSON.parse(bytes.toString('utf8'));
  if (!payload || Object.keys(payload).sort().join(',') !== 'EDITORLM_TRIAL_ACTIVE_KEY,EDITORLM_TRIAL_IDENTITY_KEYS'
      || typeof payload.EDITORLM_TRIAL_ACTIVE_KEY !== 'string' || typeof payload.EDITORLM_TRIAL_IDENTITY_KEYS !== 'string') throw Error('Invalid trial key payload');
  const keys = JSON.parse(payload.EDITORLM_TRIAL_IDENTITY_KEYS);
  if (!keys || Array.isArray(keys) || typeof keys !== 'object' || Object.keys(keys).length < 1 || Object.keys(keys).length > 10
      || !Object.hasOwn(keys, payload.EDITORLM_TRIAL_ACTIVE_KEY)) throw Error('Invalid trial key ring');
  for (const [id, value] of Object.entries(keys)) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id) || typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) throw Error('Invalid trial key');
    const decoded = Buffer.from(value, 'base64');
    try { if (decoded.length !== 32 || decoded.toString('base64') !== value) throw Error('Invalid trial key'); }
    finally { decoded.fill(0); }
  }
  return { activeKey: payload.EDITORLM_TRIAL_ACTIVE_KEY, keyIds: Object.keys(keys).sort() };
}
function decode(value, length) {
  if (typeof value !== 'string' || value.length > 32768) throw Error('Invalid backup encoding');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value || (length !== undefined && bytes.length !== length)) throw Error('Invalid backup encoding');
  return bytes;
}
function encryptBackup(plain, password) {
  validatePayload(plain);
  if (!Buffer.isBuffer(password) || password.toString('utf8').length < 16) throw Error('Strong password required');
  const salt = crypto.randomBytes(32), nonce = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32, parameters);
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
    return { ...format, saltBase64: salt.toString('base64'), nonceBase64: nonce.toString('base64'), ciphertextBase64: ciphertext.toString('base64'), tagBase64: cipher.getAuthTag().toString('base64') };
  } finally { key.fill(0); }
}
function decryptBackup(record, password) {
  if (!record || Object.entries(format).some(([name, value]) => record[name] !== value)) throw Error('Unsupported trial backup');
  const salt = decode(record.saltBase64, 32), nonce = decode(record.nonceBase64, 12);
  const tag = decode(record.tagBase64, 16), ciphertext = decode(record.ciphertextBase64);
  const key = crypto.scryptSync(password, salt, 32, parameters);
  let partial, plain;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(aad); decipher.setAuthTag(tag);
    partial = decipher.update(ciphertext);
    plain = Buffer.concat([partial, decipher.final()]);
    validatePayload(plain);
    return plain;
  } catch (error) { plain?.fill(0); throw error; }
  finally { key.fill(0); partial?.fill(0); }
}
function readBounded(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 65536) throw Error('Invalid input file');
  return fs.readFileSync(file);
}
function newExternalDirectory(directory) {
  const target = path.resolve(directory), repository = path.resolve(__dirname, '..');
  const relative = path.relative(repository, target);
  if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) throw Error('Output must be outside repository');
  if (fs.existsSync(target)) throw Error('Output directory already exists');
  for (let current = path.dirname(target); ; current = path.dirname(current)) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw Error('Linked output rejected');
    if (path.dirname(current) === current) break;
  }
  windowsProtection('secure-directory', undefined, target);
  return target;
}
function writeNew(file, bytes) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function recover(mode, input, output, password) {
  let plain, check;
  try {
    if (mode === 'create') {
      plain = windowsProtection('unprotect', readBounded(input));
      const record = encryptBackup(plain, password);
      check = decryptBackup(record, password);
      if (!plain.equals(check)) throw Error('Backup verification failed');
      const file = path.join(newExternalDirectory(output), 'trial-identity.backup.json');
      writeNew(file, JSON.stringify(record, null, 2) + '\n');
      check.fill(0); check = decryptBackup(JSON.parse(readBounded(file).toString('utf8')), password);
      if (!plain.equals(check)) throw Error('Backup readback failed');
      return { path: file, ...validatePayload(check), portableDecryptionVerified: true };
    }
    plain = decryptBackup(JSON.parse(readBounded(input).toString('utf8')), password);
    const identity = validatePayload(plain);
    if (mode === 'verify') return { ...identity, portableDecryptionVerified: true };
    if (mode !== 'restore') throw Error('Invalid recovery mode');
    const file = path.join(newExternalDirectory(output), 'trial-identity.dpapi');
    writeNew(file, windowsProtection('protect', plain));
    check = windowsProtection('unprotect', readBounded(file));
    if (!plain.equals(check)) throw Error('Restore verification failed');
    return { path: file, ...identity, protectedRestoreVerified: true };
  } finally { plain?.fill(0); check?.fill(0); }
}
module.exports = { encryptBackup, decryptBackup, validatePayload, recover };
if (require.main === module) {
  (async () => {
    const [mode, input, output, ...extra] = process.argv.slice(2);
    if (!['create', 'verify', 'restore'].includes(mode) || !input || extra.length || (mode === 'verify' ? output : !output)) throw Error('Invalid arguments');
    const password = await readHiddenLine('Recovery password (local input only; typing hidden): ');
    try {
      if (mode === 'create') {
        const confirmation = await readHiddenLine('Repeat recovery password: ');
        try { if (password.length !== confirmation.length || !crypto.timingSafeEqual(password, confirmation)) throw Error('Passwords differ'); }
        finally { confirmation.fill(0); }
      }
      console.log(JSON.stringify(recover(mode, input, output, password)));
    } finally { password.fill(0); }
  })().catch(() => { console.error('Trial backup operation failed. Check arguments, password, source and unused external output directory. No secret diagnostics are displayed.'); process.exitCode = 1; });
}
