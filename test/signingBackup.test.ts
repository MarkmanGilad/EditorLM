import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { PassThrough, Writable } from "node:stream";

test("console password entry never echoes characters and restores input after completion", async () => {
  const { readHiddenLine } = createRequire(resolve("package.json"))("./scripts/backup-signing-key.cjs");
  const input = new PassThrough() as PassThrough & { isTTY: boolean; setRawMode(value: boolean): void };
  input.isTTY = true;
  let raw = false;
  input.setRawMode = value => { raw = value; };
  let shown = "";
  const output = new Writable({ write(chunk, _encoding, done) { shown += chunk.toString(); done(); } });
  const result = readHiddenLine("Password: ", input, output);
  input.write("test-secret-do-not-echo\r");
  const password = await result;
  assert.equal(password.toString(), "test-secret-do-not-echo");
  password.fill(0);
  assert.equal(shown, "Password: \n");
  assert.equal(raw, false);
  input.destroy();
  output.destroy();
  await assert.rejects(readHiddenLine("Password: ", new PassThrough()), /interactive/);
});

test("portable signing backup restores independently and rejects wrong passwords or modified metadata", () => {
  const { encryptBackup, decryptBackup } = createRequire(resolve("package.json"))("./scripts/backup-signing-key.cjs");
  const keys = generateKeyPairSync("ed25519");
  const password = Buffer.from("isolated-test-password-not-production");
  const record = encryptBackup(keys.privateKey, "test-key", password);
  const message = Buffer.from("portable recovery check");
  assert.equal(verify(null, message, keys.publicKey, sign(null, message, decryptBackup(record, password))), true);
  assert.throws(() => decryptBackup(record, Buffer.from("different-password")));
  assert.throws(() => decryptBackup({ ...record, keyId: "changed" }, password));
  assert.throws(() => decryptBackup({ ...record, ciphertextBase64: Buffer.from("tampered").toString("base64") }, password));
  assert.throws(() => encryptBackup(keys.privateKey, "test-key", Buffer.from("short")), /16 characters/);
  assert.doesNotMatch(JSON.stringify(record), /BEGIN PRIVATE KEY|isolated-test-password/);
});
