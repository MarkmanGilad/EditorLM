import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import * as fs from "node:fs/promises";
import { sign, verify, createPublicKey } from "node:crypto";

test("Windows signing key is DPAPI protected, round-trips and cannot be overwritten", { skip: process.platform !== "win32" }, async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-protected-key-test-"));
  try {
    const { createProtectedKey, loadProtectedKey } = createRequire(resolve("package.json"))("./scripts/protected-signing-key.cjs");
    const directory = join(root, "key");
    const publicEntry = createProtectedKey(directory, "test-only");
    const encoded = await fs.readFile(join(directory, "signing-key.dpapi.json"), "utf8");
    assert.doesNotMatch(encoded, /BEGIN PRIVATE KEY/);
    const record = JSON.parse(encoded);
    const key = loadProtectedKey(record);
    const challenge = Buffer.from("isolated test, not a release signature");
    assert.equal(verify(null, challenge, createPublicKey(publicEntry.publicKey), sign(null, challenge, key)), true);
    assert.throws(() => createProtectedKey(directory, "replacement"));
    assert.equal(await fs.readFile(join(directory, "signing-key.dpapi.json"), "utf8"), encoded);
    assert.throws(() => loadProtectedKey({ ...record, publicKey: "wrong" }), /identity mismatch/);
    assert.throws(() => createProtectedKey(resolve("forbidden-key"), "test-only"), /outside the repository/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
