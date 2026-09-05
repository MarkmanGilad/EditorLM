import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, writeFile, rm, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const setup = createRequire(resolve("package.json"))("./scripts/account-service-setup.cjs");
const fingerprint = "a".repeat(64);

test("account setup generates distinct 256-bit secrets and a valid SCRAM verifier", () => {
  const first = setup.newPayload(fingerprint), second = setup.newPayload(fingerprint);
  assert.equal(setup.validate(first), first);
  assert.notEqual(first.databasePassword, second.databasePassword);
  assert.notEqual(first.rateKey, second.rateKey);
  assert.notEqual(first.encryptionKeys[first.activeKey], second.encryptionKeys[second.activeKey]);
  assert.match(first.databasePassword, /^[a-f0-9]{64}$/);
  assert.match(first.databaseVerifier, /^SCRAM-SHA-256\$4096:/);
  const salt = Buffer.alloc(16, 7);
  assert.equal(setup.scramVerifier(first.databasePassword, salt), setup.scramVerifier(first.databasePassword, salt));
  assert.notEqual(setup.scramVerifier(first.databasePassword, salt), setup.scramVerifier(second.databasePassword, salt));
});

test("setup rejects altered identity, password, key lengths and reused keys", () => {
  const valid = setup.newPayload(fingerprint);
  for (const change of [
    { projectRef: "wrong" }, { role: "postgres" }, { baselineSha256: "wrong" },
    { databasePassword: "0".repeat(64) }, { databaseVerifier: "wrong" },
    { activeKey: "wrong" }, { encryptionKeys: {} },
    { encryptionKeys: { "account-v1": Buffer.alloc(31).toString("base64") } },
    { rateKey: "wrong" }, { rateKey: valid.encryptionKeys[valid.activeKey] },
  ]) assert.throws(() => setup.validate({ ...valid, ...change }), /no secret diagnostics/);
});

test("login handoff contains only a verifier, one transaction and restricted fixed-role creation", () => {
  const payload = setup.newPayload(fingerprint);
  const sql = setup.loginSql(payload);
  assert.ok(sql.includes(payload.databaseVerifier));
  for (const secret of [payload.databasePassword, payload.rateKey, payload.encryptionKeys[payload.activeKey]]) assert.ok(!sql.includes(secret));
  assert.ok(sql.includes(fingerprint));
  assert.doesNotMatch(sql, /__[A-Z_]+__|^\s*(?:drop\s+(?:role|table|schema)|alter\s+role|truncate\s|delete\s+from)/gmi);
  assert.equal(sql.match(/^begin;$/gm)?.length, 1);
  assert.equal(sql.match(/^commit;$/gm)?.length, 1);
  assert.ok(sql.indexOf("account_setup_login_already_exists") < sql.indexOf("create role"));
  assert.ok(sql.indexOf("account_setup_permissions_unsafe") < sql.indexOf("commit;"));
  assert.match(sql, /login inherit nosuperuser nocreatedb\s+nocreaterole noreplication nobypassrls/);
});

test("settings build only the restricted TLS session-pooler URL", () => {
  const payload = setup.newPayload(fingerprint);
  const url = new URL(setup.setting(payload, "EDITORLM_ACCOUNT_DATABASE_URL", "aws-0-eu-central-1.pooler.supabase.com"));
  assert.equal(url.username, "editorlm_account_web_login.kggaqypblwbpttlovtns");
  assert.equal(url.password, payload.databasePassword);
  assert.equal(url.port, "5432");
  assert.equal(url.search, "?sslmode=require");
  assert.equal(setup.setting(payload, "EDITORLM_ACCOUNT_ACTIVE_KEY"), payload.activeKey);
  assert.deepEqual(JSON.parse(setup.setting(payload, "EDITORLM_ACCOUNT_ENCRYPTION_KEYS")), payload.encryptionKeys);
  for (const host of ["", "localhost", "aws-0-x.pooler.supabase.com.attacker.invalid", "https://aws-0-x.pooler.supabase.com",
    "aws-0-x.pooler.supabase.com:6543", "aws-0-x.pooler.supabase.com/", "aws-0-x.pooler.supabase.com\n"]) {
    assert.throws(() => setup.setting(payload, "EDITORLM_ACCOUNT_DATABASE_URL", host));
  }
  assert.throws(() => setup.setting(payload, "SUPABASE_SERVICE_ROLE_KEY"));
});

test("CLI errors do not echo input and private menu cannot run through captured pipes", () => {
  for (const mode of ["unrecognized-private-input", "menu", "check"]) {
    const result = spawnSync(process.execPath, ["scripts/account-service-setup.cjs", mode, "synthetic-secret-path"], { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim(), "Account setup failed; no secret diagnostics are displayed.");
  }
});

test("setup DPAPI survives reload, refuses overwrite, and rejects repository and junction paths", { skip: process.platform !== "win32" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-account-setup-test-"));
  try {
    const directory = join(root, "private");
    const result = setup.prepareSetup(directory, fingerprint);
    assert.deepEqual(Object.keys(result).sort(), ["path", "projectRef", "role", "verified"]);
    const plaintext = setup.loadSetup(directory);
    const encoded = await readFile(result.path, "utf8");
    for (const secret of [plaintext.databasePassword, plaintext.databaseVerifier, plaintext.rateKey, plaintext.encryptionKeys[plaintext.activeKey]]) assert.ok(!encoded.includes(secret));
    assert.throws(() => setup.prepareSetup(directory, fingerprint));
    assert.equal(await readFile(result.path, "utf8"), encoded);
    assert.throws(() => setup.prepareSetup(resolve("forbidden-account-setup"), fingerprint), /outside the repository/);
    await mkdir(join(root, "another-repository", ".git"), { recursive: true });
    assert.throws(() => setup.prepareSetup(join(root, "another-repository", "private"), fingerprint), /outside Git/);
    await symlink(directory, join(root, "linked"), "junction");
    assert.throws(() => setup.loadSetup(join(root, "linked")), /Linked/);
    const changed = JSON.parse(encoded);
    const bytes = Buffer.from(changed.ciphertext, "base64");
    bytes[Math.floor(bytes.length / 2)] ^= 1;
    changed.ciphertext = bytes.toString("base64");
    await writeFile(result.path, JSON.stringify(changed));
    assert.throws(() => setup.loadSetup(directory));
  } finally { await rm(root, { recursive: true, force: true }); }
});
