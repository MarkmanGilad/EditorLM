import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm, readFile, writeFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { claudeMcpRegistration, updateClaudeMcpConfig, removeClaudeMcpConfig } from "../src/integrations/claudeMcpConfig.js";
import { persistClaudeMcpRegistration } from "../src/integrations/claudeMcpRegistration.js";

test("Claude persisted ownership preserves unrelated configuration and rejects user edits", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-claude-receipt-"));
  try {
    const path = join(root, ".mcp.json");
    const original = { custom: true, mcpServers: { other: { command: "other" } } };
    await writeFile(path, JSON.stringify(original));
    const registration = claudeMcpRegistration("/node", "/server", "/registry", root);
    assert.equal((await persistClaudeMcpRegistration(root, registration)).status, "awaiting-native-connection");
    const installed = await readFile(path, "utf8");
    const receiptPath = join(root, ".editorlm", "state", "claude-mcp.json");
    const receiptBefore = await stat(receiptPath);
    const configBefore = await stat(path);
    await new Promise(resolve => setTimeout(resolve, 25));
    await persistClaudeMcpRegistration(root, registration);
    assert.equal((await stat(receiptPath)).mtimeMs, receiptBefore.mtimeMs);
    assert.equal((await stat(path)).mtimeMs, configBefore.mtimeMs);
    assert.equal(await readFile(path, "utf8"), installed);
    const edited = JSON.parse(installed);
    edited.mcpServers.editorlm.command = "/user-node";
    await writeFile(path, JSON.stringify(edited));
    await assert.rejects(persistClaudeMcpRegistration(root, registration), /collision.*Local diagnostic:/);
    const diagnostic = JSON.parse((await readFile(join(root, ".editorlm", ".logs", "errors.log"), "utf8")).trim().split("\n").at(-1)!);
    assert.equal(diagnostic.operation, "claude_mcp_registration");
    assert.match(diagnostic.error.message, /collision/);
    await assert.rejects(persistClaudeMcpRegistration(root), /collision/);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), edited);
    await writeFile(path, installed);
    assert.equal((await persistClaudeMcpRegistration(root)).status, "removed");
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), original);
    assert.equal((await persistClaudeMcpRegistration(root)).status, "removed");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Claude cleanup without a receipt succeeds only when the registration is absent", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-claude-absent-"));
  try {
    const path = join(root, ".mcp.json");
    assert.equal((await persistClaudeMcpRegistration(root)).status, "removed");
    await assert.rejects(stat(path), { code: "ENOENT" });
    for (const content of ['{}', '{"mcpServers":{"other":{"command":"keep"}},"custom":true}']) {
      await writeFile(path, content);
      assert.equal((await persistClaudeMcpRegistration(root)).status, "removed");
      assert.equal(await readFile(path, "utf8"), content);
    }
    for (const entry of [{ command: "user-server" }, null]) {
      const content = JSON.stringify({ mcpServers: { editorlm: entry } });
      await writeFile(path, content);
      assert.equal((await persistClaudeMcpRegistration(root)).status, "not-owned");
      assert.equal(await readFile(path, "utf8"), content);
    }
    for (const content of ['{broken', '{"mcpServers":[]}', '[]']) {
      await writeFile(path, content);
      await assert.rejects(persistClaudeMcpRegistration(root));
      assert.equal(await readFile(path, "utf8"), content);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Claude registration recovers a config-written receipt and fails closed on unknown state or lock", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-claude-recovery-"));
  try {
    const registration = claudeMcpRegistration("/node", "/server", "/registry", root);
    await persistClaudeMcpRegistration(root, registration);
    const receiptPath = join(root, ".editorlm", "state", "claude-mcp.json");
    const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
    const content = await readFile(join(root, ".mcp.json"), "utf8");
    await writeFile(receiptPath, JSON.stringify({ schemaVersion: 1, pending: {
      before: "0".repeat(64), after: createHash("sha256").update(`present:${content}`).digest("hex"), ownedHash: receipt.ownedHash
    } }));
    await persistClaudeMcpRegistration(root, registration);
    assert.equal(JSON.parse(await readFile(receiptPath, "utf8")).ownedHash, receipt.ownedHash);
    await writeFile(receiptPath, JSON.stringify({ schemaVersion: 2 }));
    await assert.rejects(persistClaudeMcpRegistration(root, registration), /receipt_invalid/);
    assert.equal(await readFile(join(root, ".mcp.json"), "utf8"), content);
    await writeFile(receiptPath, JSON.stringify(receipt));
    await writeFile(join(root, ".editorlm", "state", "claude-mcp.lock"), JSON.stringify({ pid: process.pid, operation: "test", createdAt: new Date().toISOString() }));
    await assert.rejects(persistClaudeMcpRegistration(root, registration), /editorlm_registration_busy/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Claude project registration uses absolute stdio arguments without standalone CLI", () => {
  for (const root of ["C:\\Projects\\תיק לדוגמה", "/Users/test/Project with spaces"]) {
    const registration = claudeMcpRegistration("C:\\runtime\\node.exe", "C:\\runtime\\server.js", "C:\\runtime\\bridges", root);
    assert.deepEqual(registration.args.slice(-2), ["--project-root", root]);
    assert.equal(registration.type, "stdio");
    assert.doesNotMatch(JSON.stringify(registration), /claude\.exe|claude mcp|access.token/);
  }
  assert.throws(() => claudeMcpRegistration("node", "/server", "/bridges", "/project"), /path_invalid/);
  assert.throws(() => claudeMcpRegistration("/${UNTRUSTED}/node", "/server", "/bridges", "/project"), /path_invalid/);
});

test("Claude configuration merges unrelated servers and removes only receipt-owned registration", () => {
  const original = { mcpServers: { other: { command: "other" } }, custom: "preserved" };
  const registration = claudeMcpRegistration("/node", "/server", "/bridges", "/project");
  const updated = updateClaudeMcpConfig(JSON.stringify(original), registration);
  assert.deepEqual(JSON.parse(updated.content).mcpServers.other, original.mcpServers.other);
  assert.equal(updateClaudeMcpConfig(updated.content, registration, updated.ownedHash).content, updated.content);
  assert.deepEqual(JSON.parse(removeClaudeMcpConfig(updated.content, updated.ownedHash)), original);
});

test("Claude registration adopts only an identical entry and never overwrites an edited owned entry", () => {
  const registration = claudeMcpRegistration("/node", "/server", "/bridges", "/project");
  const updated = updateClaudeMcpConfig(undefined, registration);
  assert.equal(updateClaudeMcpConfig(updated.content, registration).content, updated.content);
  const edited = JSON.parse(updated.content);
  edited.mcpServers.editorlm.args.push("--user-change");
  assert.throws(() => updateClaudeMcpConfig(JSON.stringify(edited), registration, updated.ownedHash), /collision/);
  assert.throws(() => removeClaudeMcpConfig(JSON.stringify(edited), updated.ownedHash), /collision/);
  assert.throws(() => updateClaudeMcpConfig("{broken", registration));
});

test("project-bound MCP starts independently of cwd and rejects cross-project calls", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-claude-mcp-"));
  const child = spawn(process.execPath, [resolve("out/src/mcp/server.js"), "--bridge-registry", join(root, "bridges"), "--project-root", root], { stdio: ["pipe", "pipe", "pipe"] });
  try {
    const result = await new Promise<Record<string, any>>((resolveResult, reject) => {
      const timer = setTimeout(() => reject(Error("MCP test timed out")), 5000);
      let output = "";
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.stdout.on("data", data => {
        output += data;
        const line = output.indexOf("\n");
        if (line >= 0) { clearTimeout(timer); resolveResult(JSON.parse(output.slice(0, line))); }
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "editorlm_project_status", arguments: { workspace_root: join(root, "other") } } }) + "\n");
    });
    assert.equal(result.error.data.editorlmCode, "workspace_mismatch");
  } finally {
    child.kill();
    await new Promise<void>(resolveExit => { if (child.exitCode !== null || child.signalCode !== null) resolveExit(); else child.once("exit", () => resolveExit()); });
    await rm(root, { recursive: true, force: true });
  }
});


test("Claude receipt replacement retries transient Windows denial and preserves live state on persistent denial", async t => {
  if (process.platform !== "win32") return t.skip("Windows replacement behavior");
  const root = await mkdtemp(join(tmpdir(), "editorlm-claude-retry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registration = claudeMcpRegistration("/node", "/server", "/registry", root);
  await persistClaudeMcpRegistration(root, registration);
  const receiptPath = join(root, ".editorlm", "state", "claude-mcp.json");
  const nativeFs = require("node:fs/promises") as typeof import("node:fs/promises");
  const rename = nativeFs.rename;
  let attempts = 0, persistent = false;
  t.mock.method(nativeFs, "rename", async (source: string, target: string) => {
    if (target === receiptPath && (persistent || attempts++ < 2)) throw Object.assign(new Error("simulated Windows sharing denial"), { code: "EPERM" });
    return rename(source, target);
  });
  const updated = { ...registration, command: "/updated-node" };
  await persistClaudeMcpRegistration(root, updated);
  assert.ok(attempts >= 3);
  assert.equal(JSON.parse(await readFile(join(root, ".mcp.json"), "utf8")).mcpServers.editorlm.command, "/updated-node");
  const receipt = await readFile(receiptPath, "utf8"), config = await readFile(join(root, ".mcp.json"), "utf8");
  persistent = true;
  await assert.rejects(persistClaudeMcpRegistration(root, registration), error => {
    assert.equal((error as NodeJS.ErrnoException).code, "EPERM");
    assert.match((error as Error).message, /Local diagnostic:/);
    return true;
  });
  assert.equal(await readFile(receiptPath, "utf8"), receipt);
  assert.equal(await readFile(join(root, ".mcp.json"), "utf8"), config);
});
