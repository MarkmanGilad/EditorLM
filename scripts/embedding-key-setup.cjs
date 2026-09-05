// Owner-only Windows handoff. No network calls or plaintext secret files/output.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { windowsProtection } = require('./protected-signing-key.cjs');
const { externalPath, privateClipboard } = require('./account-service-setup.cjs');

const PROJECT = 'kggaqypblwbpttlovtns';
const FILE = 'embedding-input-keys.dpapi.json';
const KIND = 'editorlm-embedding-input-keys';
const FAULT = 'Embedding key setup failed; no secret diagnostics are displayed.';
const ACTIVE = 'EDITORLM_INPUT_HMAC_ACTIVE_KEY';
const KEYS = 'EDITORLM_INPUT_HMAC_KEYS';

function newPayload() {
  return { schemaVersion: 1, kind: KIND, projectRef: PROJECT,
    createdAt: new Date().toISOString(), activeKey: 'input-v1',
    keys: { 'input-v1': crypto.randomBytes(32).toString('hex') } };
}

function validate(payload) {
  // This helper provisions a first key only. Rotation needs a separately reviewed
  // procedure retaining historical keys required by retry/recovery requests.
  if (payload?.schemaVersion !== 1 || payload.kind !== KIND || payload.projectRef !== PROJECT
      || payload.activeKey !== 'input-v1' || !payload.keys || Array.isArray(payload.keys)
      || Object.keys(payload.keys).join() !== payload.activeKey
      || typeof payload.keys[payload.activeKey] !== 'string'
      || !/^[a-f0-9]{64}$/.test(payload.keys[payload.activeKey])) throw Error(FAULT);
  return payload;
}

function loadSetup(directory) {
  const file = path.join(externalPath(directory), FILE);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 30000) throw Error(FAULT);
  const envelope = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (envelope?.schemaVersion !== 1 || envelope.kind !== KIND
      || envelope.protection !== 'windows-dpapi-current-user'
      || typeof envelope.ciphertext !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.ciphertext)) throw Error(FAULT);
  const plaintext = windowsProtection('unprotect', Buffer.from(envelope.ciphertext, 'base64'));
  try { return validate(JSON.parse(plaintext.toString('utf8'))); }
  finally { plaintext.fill(0); }
}

function prepareSetup(directory) {
  const target = externalPath(directory);
  // Refuses existing directories and uses CurrentUser-only ACLs before writing.
  windowsProtection('secure-directory', undefined, target);
  const plaintext = Buffer.from(JSON.stringify(validate(newPayload())));
  try {
    const envelope = { schemaVersion: 1, kind: KIND, protection: 'windows-dpapi-current-user',
      ciphertext: windowsProtection('protect', plaintext).toString('base64') };
    const fd = fs.openSync(path.join(target, FILE), 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(envelope, null, 2) + '\n'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    const restored = Buffer.from(JSON.stringify(loadSetup(target)));
    try { if (!restored.equals(plaintext)) throw Error(FAULT); }
    finally { restored.fill(0); }
    return { path: path.join(target, FILE), projectRef: PROJECT, activeKey: 'input-v1', verified: true };
  } finally { plaintext.fill(0); }
}

function setting(payload, name) {
  validate(payload);
  if (name === ACTIVE) return payload.activeKey;
  if (name === KEYS) return JSON.stringify(payload.keys);
  throw Error(FAULT);
}

async function menu(directory) {
  if (process.platform !== 'win32' || !process.stdin.isTTY || !process.stdout.isTTY) throw Error(FAULT);
  const readline = require('node:readline/promises').createInterface({ input: process.stdin, output: process.stdout });
  let clipboardOwned = false;
  const clear = () => { if (clipboardOwned) { privateClipboard(''); clipboardOwned = false; } };
  readline.on('SIGINT', () => {
    try { clear(); } catch { /* Do not print private diagnostics. */ }
    readline.close();
    process.exit(130);
  });
  try {
    const payload = loadSetup(directory);
    console.log('EditorLM embedding security. Values are copied, never displayed.');
    console.log('Paste only into the Value field in EditorLM Supabase > Edge Functions > Secrets.');
    console.log('Do not paste into this command window or share screenshots after pasting.');
    console.log(`1  Copy ${ACTIVE}`);
    console.log(`2  Copy ${KEYS} (complete JSON)`);
    console.log('0  Exit');
    for (;;) {
      const choice = (await readline.question('Choose 0-2: ')).trim();
      if (choice === '0') return;
      if (choice !== '1' && choice !== '2') { console.log('Choose a listed number.'); continue; }
      clipboardOwned = true; // Attempt cleanup even if the clipboard operation fails.
      privateClipboard(setting(payload, choice === '1' ? ACTIVE : KEYS));
      console.log('Copied. Paste into the Supabase Value field, then return here.');
      await readline.question('After pasting, press Enter ONLY to clear the clipboard: ');
      clear();
      console.log('Clipboard cleared.');
    }
  } finally {
    try { clear(); } finally { readline.close(); }
  }
}

module.exports = { newPayload, validate, loadSetup, prepareSetup, setting };
if (require.main === module) (async () => {
  const [mode, directory] = process.argv.slice(2);
  if (process.argv.length !== 4 || !directory) throw Error(FAULT);
  if (mode === 'prepare') console.log(JSON.stringify(prepareSetup(directory)));
  else if (mode === 'check') {
    const payload = loadSetup(directory);
    console.log(JSON.stringify({ projectRef: payload.projectRef, activeKey: payload.activeKey, verified: true }));
  } else if (mode === 'menu') await menu(directory);
  else throw Error(FAULT);
})().catch(() => { console.error(FAULT); process.exitCode = 1; });
