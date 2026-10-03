import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
const { encryptBackup, decryptBackup, validatePayload } = createRequire(resolve('package.json'))('./scripts/backup-trial-identity.cjs');
const password = Buffer.from('test-only-long-password-for-recovery');
function payload() {
  return Buffer.from(JSON.stringify({ EDITORLM_TRIAL_ACTIVE_KEY: 'current', EDITORLM_TRIAL_IDENTITY_KEYS: JSON.stringify({ previous: randomBytes(32).toString('base64'), current: randomBytes(32).toString('base64') }) }));
}
test('portable trial backup retains every identity digest without DPAPI or original bytes', () => {
  const plain = payload();
  const keys = JSON.parse(JSON.parse(plain.toString()).EDITORLM_TRIAL_IDENTITY_KEYS);
  const expected = Object.fromEntries(Object.entries(keys).map(([id, value]) => [id, createHmac('sha256', Buffer.from(value as string, 'base64')).update('editorlm-trial-email-v1\0test@example.invalid').digest('hex')]));
  const backup = JSON.parse(JSON.stringify(encryptBackup(plain, password)));
  plain.fill(0);
  const recovered = decryptBackup(backup, password);
  try {
    assert.deepEqual(validatePayload(recovered), { activeKey: 'current', keyIds: ['current', 'previous'] });
    const restored = JSON.parse(JSON.parse(recovered.toString()).EDITORLM_TRIAL_IDENTITY_KEYS);
    for (const [id, value] of Object.entries(restored)) assert.equal(createHmac('sha256', Buffer.from(value as string, 'base64')).update('editorlm-trial-email-v1\0test@example.invalid').digest('hex'), expected[id]);
  } finally { recovered.fill(0); }
});
test('wrong password, ciphertext tampering and cross-purpose backup are rejected', () => {
  const plain = payload();
  try {
    const backup = encryptBackup(plain, password);
    assert.throws(() => decryptBackup(backup, Buffer.from('different-long-test-password')));
    const changed = Buffer.from(backup.ciphertextBase64, 'base64'); changed[0] ^= 1;
    assert.throws(() => decryptBackup({ ...backup, ciphertextBase64: changed.toString('base64') }, password));
    assert.throws(() => decryptBackup({ ...backup, purpose: 'another-key-kind' }, password));
    assert.throws(() => decryptBackup({ ...backup, nonceBase64: 'invalid' }, password));
  } finally { plain.fill(0); }
});
test('incomplete rings, unrelated secrets and short passwords cannot become accepted backups', () => {
  const plain = payload();
  try {
    const record = JSON.parse(plain.toString());
    assert.throws(() => encryptBackup(plain, Buffer.from('short')));
    assert.throws(() => validatePayload(Buffer.from(JSON.stringify({ ...record, EDITORLM_TRIAL_ACTIVE_KEY: 'missing' }))));
    assert.throws(() => validatePayload(Buffer.from(JSON.stringify({ ...record, OTHER_SECRET: 'unrelated' }))));
    assert.throws(() => validatePayload(Buffer.from(JSON.stringify({ ...record, EDITORLM_TRIAL_IDENTITY_KEYS: '{"current":"AA=="}' }))));
  } finally { plain.fill(0); }
});

test('Windows create, portable verify and protected restore preserve keys and refuse overwrite', { skip: process.platform !== 'win32' }, () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { windowsProtection } = createRequire(resolve('package.json'))('./scripts/protected-signing-key.cjs');
  const { recover } = createRequire(resolve('package.json'))('./scripts/backup-trial-identity.cjs');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'editorlm-trial-backup-test-'));
  const plain = payload();
  try {
    const source = path.join(directory, 'test.dpapi');
    fs.writeFileSync(source, windowsProtection('protect', plain));
    const created = recover('create', source, path.join(directory, 'backup'), password);
    assert.equal(created.portableDecryptionVerified, true);
    fs.unlinkSync(source); // Verifying/restoring cannot depend on the original DPAPI file.
    assert.equal(recover('verify', created.path, undefined, password).portableDecryptionVerified, true);
    const restored = recover('restore', created.path, path.join(directory, 'restored'), password);
    const check = windowsProtection('unprotect', fs.readFileSync(restored.path));
    try { assert.deepEqual(check, plain); } finally { check.fill(0); }
    const protectedBefore = fs.readFileSync(restored.path);
    assert.throws(() => recover('restore', created.path, path.join(directory, 'restored'), password));
    assert.deepEqual(fs.readFileSync(restored.path), protectedBefore);
    const rejected = path.join(directory, 'wrong-password');
    assert.throws(() => recover('restore', created.path, rejected, Buffer.from('incorrect-test-password')));
    assert.equal(fs.existsSync(rejected), false);
  } finally {
    plain.fill(0);
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.match(path.basename(directory), /^editorlm-trial-backup-test-/);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
