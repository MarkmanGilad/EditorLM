// Operator-only Windows setup. No network calls, plaintext files or secret stdout.
// The owner runs the generated SQL and pastes each setting into the hosting UI.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { windowsProtection } = require('./protected-signing-key.cjs');

const PROJECT = 'kggaqypblwbpttlovtns';
const ROLE = 'editorlm_account_web_login';
const FILE = 'account-service.dpapi.json';
const FAULT = 'Account setup failed; no secret diagnostics are displayed.';

function scramVerifier(password, salt = crypto.randomBytes(16)) {
  // Passwords generated here are ASCII hex, so SASLprep leaves them unchanged.
  if (!/^[a-f0-9]{64}$/.test(password) || !Buffer.isBuffer(salt) || salt.length !== 16) throw Error(FAULT);
  const salted = crypto.pbkdf2Sync(password, salt, 4096, 32, 'sha256');
  const client = crypto.createHmac('sha256', salted).update('Client Key').digest();
  try {
    const stored = crypto.createHash('sha256').update(client).digest('base64');
    const server = crypto.createHmac('sha256', salted).update('Server Key').digest('base64');
    return `SCRAM-SHA-256$4096:${salt.toString('base64')}$${stored}:${server}`;
  } finally { salted.fill(0); client.fill(0); }
}

function newPayload(baselineSha256) {
  const password = crypto.randomBytes(32).toString('hex');
  const keyId = 'account-v1';
  return {
    schemaVersion: 1, projectRef: PROJECT, role: ROLE, baselineSha256,
    createdAt: new Date().toISOString(), databasePassword: password,
    databaseVerifier: scramVerifier(password),
    activeKey: keyId,
    encryptionKeys: { [keyId]: crypto.randomBytes(32).toString('base64') },
    rateKey: crypto.randomBytes(32).toString('base64'),
  };
}

function validate(payload) {
  const b64key = value => typeof value === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(value)
    && Buffer.from(value, 'base64').length === 32 && Buffer.from(value, 'base64').toString('base64') === value;
  if (payload?.schemaVersion !== 1 || payload.projectRef !== PROJECT || payload.role !== ROLE
      || !/^[a-f0-9]{64}$/.test(payload.baselineSha256) || !/^[a-f0-9]{64}$/.test(payload.databasePassword)
      || payload.activeKey !== 'account-v1' || !payload.encryptionKeys
      || Object.keys(payload.encryptionKeys).join() !== payload.activeKey
      || !b64key(payload.encryptionKeys[payload.activeKey]) || !b64key(payload.rateKey)
      || payload.rateKey === payload.encryptionKeys[payload.activeKey]
      || !/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/.test(payload.databaseVerifier)) throw Error(FAULT);
  const salt = Buffer.from(payload.databaseVerifier.split('$')[1].split(':')[1], 'base64');
  if (scramVerifier(payload.databasePassword, salt) !== payload.databaseVerifier) throw Error(FAULT);
  return payload;
}

function externalPath(directory) {
  const target = path.resolve(directory);
  const relative = path.relative(path.resolve(__dirname, '..'), target);
  if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) throw Error('Setup secrets must be outside the repository.');
  for (let current = target; ; current = path.dirname(current)) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw Error('Linked setup directories are not allowed.');
    if (fs.existsSync(path.join(current, '.git'))) throw Error('Setup secrets must be outside Git workspaces.');
    if (path.dirname(current) === current) break;
  }
  return target;
}

function loadSetup(directory) {
  const file = path.join(externalPath(directory), FILE);
  if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > 30000) throw Error(FAULT);
  const envelope = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (envelope?.schemaVersion !== 1 || envelope.kind !== 'editorlm-account-setup'
      || envelope.protection !== 'windows-dpapi-current-user'
      || typeof envelope.ciphertext !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.ciphertext)) throw Error(FAULT);
  const plaintext = windowsProtection('unprotect', Buffer.from(envelope.ciphertext, 'base64'));
  try { return validate(JSON.parse(plaintext.toString('utf8'))); }
  finally { plaintext.fill(0); }
}

function prepareSetup(directory, baselineSha256) {
  const target = externalPath(directory);
  const payload = validate(newPayload(baselineSha256));
  // The shared helper refuses any existing directory and applies CurrentUser-only ACLs.
  windowsProtection('secure-directory', undefined, target);
  const plaintext = Buffer.from(JSON.stringify(payload));
  try {
    const envelope = { schemaVersion: 1, kind: 'editorlm-account-setup', protection: 'windows-dpapi-current-user',
      ciphertext: windowsProtection('protect', plaintext).toString('base64') };
    const restored = windowsProtection('unprotect', Buffer.from(envelope.ciphertext, 'base64'));
    try { if (!restored.equals(plaintext)) throw Error(FAULT); }
    finally { restored.fill(0); }
    const fd = fs.openSync(path.join(target, FILE), 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(envelope, null, 2) + '\n'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    loadSetup(target); // Verify persisted bytes, not just the in-memory envelope.
    return { path: path.join(target, FILE), projectRef: PROJECT, role: ROLE, verified: true };
  } finally { plaintext.fill(0); }
}

function loginSql(payload) {
  validate(payload);
  const template = fs.readFileSync(path.join(__dirname, 'account-service-login.sql'), 'utf8');
  return template.replaceAll('__BASELINE_SHA256__', payload.baselineSha256)
    .replaceAll('__SCRAM_VERIFIER__', payload.databaseVerifier);
}

function setting(payload, name, poolerHost) {
  validate(payload);
  if (name === 'EDITORLM_ACCOUNT_ACTIVE_KEY') return payload.activeKey;
  if (name === 'EDITORLM_ACCOUNT_ENCRYPTION_KEYS') return JSON.stringify(payload.encryptionKeys);
  if (name === 'EDITORLM_ACCOUNT_RATE_KEY') return payload.rateKey;
  if (name === 'EDITORLM_ACCOUNT_DATABASE_URL') {
    // Use the exact host from Supabase Connect > Session pooler, never a guessed
    // region or the transaction pooler (prepared statements need session mode).
    if (typeof poolerHost !== 'string' || !/^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(poolerHost)) throw Error('Enter only the Session pooler hostname shown by Supabase.');
    return `postgresql://${ROLE}.${PROJECT}:${payload.databasePassword}@${poolerHost}:5432/postgres?sslmode=require`;
  }
  throw Error('Unknown setup setting.');
}

function privateClipboard(value) {
  const bytes = Buffer.from(value, 'utf8');
  try {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const result = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-STA', '-File',
      path.join(__dirname, 'account-setup-clipboard.ps1')], {
      input: bytes.toString('base64'), encoding: 'utf8', windowsHide: true, timeout: 15000,
      maxBuffer: 1024 * 1024,
    });
    if (result.error || result.status !== 0) throw Error(FAULT);
  } finally { bytes.fill(0); }
}

async function menu(directory) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.platform !== 'win32') throw Error('Run this menu yourself in a Windows command window.');
  const readline = require('node:readline/promises').createInterface({ input: process.stdin, output: process.stdout });
  let clipboardOwned = false;
  const clearClipboard = () => {
    if (clipboardOwned) { privateClipboard(''); clipboardOwned = false; }
  };
  const interrupt = () => {
    try { clearClipboard(); } catch { /* Never print private diagnostics. */ }
    readline.close();
    process.exit(130);
  };
  readline.on('SIGINT', interrupt);
  try {
    const payload = loadSetup(directory);
    console.log('Private EditorLM account setup. Values are copied, never printed.');
    console.log('Paste only into your EditorLM Supabase/Render dashboards. Do not share screenshots after pasting.');
    console.log('1  Copy restricted-login SQL for Supabase (run the WHOLE script once)');
    console.log('2  Copy EDITORLM_ACCOUNT_ACTIVE_KEY');
    console.log('3  Copy EDITORLM_ACCOUNT_ENCRYPTION_KEYS');
    console.log('4  Copy EDITORLM_ACCOUNT_RATE_KEY');
    console.log('5  Copy EDITORLM_ACCOUNT_DATABASE_URL');
    console.log('0  Exit');
    for (;;) {
      const choice = (await readline.question('Choose 0-5: ')).trim();
      if (choice === '0') return;
      let value;
      if (choice === '1') value = loginSql(payload);
      else if (choice === '2') value = setting(payload, 'EDITORLM_ACCOUNT_ACTIVE_KEY');
      else if (choice === '3') value = setting(payload, 'EDITORLM_ACCOUNT_ENCRYPTION_KEYS');
      else if (choice === '4') value = setting(payload, 'EDITORLM_ACCOUNT_RATE_KEY');
      else if (choice === '5') value = setting(payload, 'EDITORLM_ACCOUNT_DATABASE_URL',
        (await readline.question('Session pooler hostname only (no password or URL): ')).trim());
      else { console.log('Choose a listed number.'); continue; }
      privateClipboard(value);
      clipboardOwned = true;
      console.log('Copied. Paste into the intended dashboard now, then return here.');
      await readline.question('Press Enter after pasting to clear the clipboard: ');
      clearClipboard();
      value = undefined;
      console.log('Clipboard cleared.');
    }
  } finally {
    try { clearClipboard(); } finally { readline.close(); }
  }
}

// Shared filesystem/clipboard primitives do not load or create an account bundle.
module.exports = { scramVerifier, newPayload, validate, prepareSetup, loadSetup, loginSql, setting, externalPath, privateClipboard };
if (require.main === module) (async () => {
  const [mode, directory] = process.argv.slice(2);
  if (process.argv.length !== 4 || !directory) throw Error(FAULT);
  if (mode === 'prepare') {
    const { manifest } = await require('./prepare-accounts-baseline.cjs').prepareBaseline();
    console.log(JSON.stringify(prepareSetup(directory, manifest.sourceSha256)));
  } else if (mode === 'menu') await menu(directory);
  else if (mode === 'check') {
    const payload = loadSetup(directory);
    console.log(JSON.stringify({ projectRef: payload.projectRef, role: payload.role, verified: true }));
  } else throw Error(FAULT);
})().catch(() => { console.error(FAULT); process.exitCode = 1; });
