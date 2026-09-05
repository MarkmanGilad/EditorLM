import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, writeFile, rm, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, relative, isAbsolute, sep } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const setup = createRequire(resolve("package.json"))("./scripts/embedding-key-setup.cjs");

test("embedding setup produces independent 256-bit hex keys and the exact Edge settings", () => {
  const first = setup.newPayload(), second = setup.newPayload();
  assert.equal(setup.validate(first), first);
  assert.notEqual(first.keys[first.activeKey], second.keys[second.activeKey]);
  assert.match(first.keys[first.activeKey], /^[a-f0-9]{64}$/);
  assert.equal(setup.setting(first, "EDITORLM_INPUT_HMAC_ACTIVE_KEY"), "input-v1");
  assert.deepEqual(JSON.parse(setup.setting(first, "EDITORLM_INPUT_HMAC_KEYS")), first.keys);
  assert.throws(() => setup.setting(first, "OPENAI_API_KEY"));
  assert.throws(() => setup.setting(first, "EDITORLM_ACCOUNT_ENCRYPTION_KEYS"));
});

test("embedding setup rejects foreign payloads, account-key Base64, and unexpected keyring entries", () => {
  const valid = setup.newPayload();
  for (const change of [
    { schemaVersion: 2 }, { kind: "editorlm-account-setup" }, { projectRef: "wrong" },
    { activeKey: "account-v1" }, { keys: {} }, { keys: [] },
    { keys: { "input-v1": Buffer.alloc(32).toString("base64") } },
    { keys: { "input-v1": "a".repeat(63) } },
    { keys: { "input-v1": "a".repeat(64), extra: "b".repeat(64) } },
  ]) assert.throws(() => setup.validate({ ...valid, ...change }), /no secret diagnostics/);
});

test("embedding CLI never echoes errors or opens the private menu through captured pipes", () => {
  for (const mode of ["private-unrecognized", "menu", "check"]) {
    const result = spawnSync(process.execPath, ["scripts/embedding-key-setup.cjs", mode, "synthetic-private-path"],
      { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim(), "Embedding key setup failed; no secret diagnostics are displayed.");
  }
});

test("embedding setup verifies persisted DPAPI, refuses overwrite/linked/Git targets, and detects tampering", { skip: process.platform !== "win32" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-embedding-key-test-"));
  try {
    const directory = join(root, "private");
    const result = setup.prepareSetup(directory);
    assert.deepEqual(Object.keys(result).sort(), ["activeKey", "path", "projectRef", "verified"]);
    const payload = setup.loadSetup(directory);
    const saved = await readFile(result.path, "utf8");
    assert.ok(!saved.includes(payload.keys[payload.activeKey]));
    assert.ok(!JSON.stringify(result).includes(payload.keys[payload.activeKey]));
    const checked = spawnSync(process.execPath, ["scripts/embedding-key-setup.cjs", "check", directory],
      { encoding: "utf8", windowsHide: true });
    assert.equal(checked.status, 0);
    assert.deepEqual(JSON.parse(checked.stdout), { projectRef: payload.projectRef, activeKey: "input-v1", verified: true });
    assert.equal(checked.stderr, "");
    assert.throws(() => setup.prepareSetup(directory));
    assert.equal(await readFile(result.path, "utf8"), saved);
    assert.throws(() => setup.prepareSetup(resolve("forbidden-embedding-key")), /outside the repository/);
    await mkdir(join(root, "git-workspace", ".git"), { recursive: true });
    assert.throws(() => setup.prepareSetup(join(root, "git-workspace", "private")), /outside Git/);
    await symlink(directory, join(root, "linked"), "junction");
    assert.throws(() => setup.loadSetup(join(root, "linked")), /Linked/);
    const changed = JSON.parse(saved);
    const bytes = Buffer.from(changed.ciphertext, "base64");
    bytes[Math.floor(bytes.length / 2)] ^= 1;
    changed.ciphertext = bytes.toString("base64");
    await writeFile(result.path, JSON.stringify(changed));
    assert.throws(() => setup.loadSetup(directory));
  } finally {
    const withinTemp = relative(resolve(tmpdir()), resolve(root));
    assert.ok(withinTemp.startsWith("editorlm-embedding-key-test-") && !withinTemp.includes(sep) && !isAbsolute(withinTemp));
    await rm(root, { recursive: true, force: true });
  }
});
