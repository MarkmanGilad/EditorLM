import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { cleanupInstallation, trackRegistration, removeTrackedRegistration, listTrackedRegistrations, type RegistrationEntry } from "../src/integrations/registrationInventory.js";
import { updateOwnedCodexRegistration } from "../src/integrations/codexMcpOwnership.js";
import { persistClaudeMcpRegistration } from "../src/integrations/claudeMcpRegistration.js";
import { claudeMcpRegistration } from "../src/integrations/claudeMcpConfig.js";
import { recordAgentReadiness, readAgentReadiness } from "../src/core/agentReadiness.js";
import { acquireOwnedFileLock, removeOwnedFileLock } from "../src/shared/ownedFileLock.js";

test("1.4.0 inventory can be read and upgraded without losing old registrations or touching their files", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-legacy-inventory-"));
  try {
    const entry = { host: "codex", owner: "old-owner", extensionPath: join(root, "editorlm.editorlm-1.4.0"), project: join(root, "old-project"), configPath: join(root, "old-config.toml") };
    const id = createHash("sha256").update(JSON.stringify([entry.host, entry.owner])).digest("hex");
    const file = join(root, "inventory.json");
    const legacy = JSON.stringify({ schemaVersion: 1, entries: { [id]: entry } });
    await fs.writeFile(file, legacy);
    await fs.writeFile(entry.configPath, "keep unrelated and owned settings");
    const loaded = await listTrackedRegistrations(root);
    assert.deepEqual(loaded.map(({ installationId, ...value }) => value), [entry]);
    assert.match(loaded[0].installationId!, /^[a-f0-9]{64}$/);
    assert.equal(await fs.readFile(file, "utf8"), legacy, "Listing never rewrites the legacy file");
    let applied = false;
    await trackRegistration({ host: "claude-code", owner: "new-owner", extensionPath: join(root, "editorlm.editorlm-2.0.5"), project: join(root, "new-project") }, async () => { applied = true; }, root);
    assert.equal(applied, true);
    const saved = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(saved.schemaVersion, 2);
    assert.equal(Object.keys(saved.entries).length, 2);
    assert.deepEqual(saved.entries[id], loaded[0]);
    assert.equal(await fs.readFile(entry.configPath, "utf8"), "keep unrelated and owned settings");
    for (const entries of [{ wrongIdentity: entry }, { [id]: { ...entry, project: "relative" } }]) {
      const invalid = JSON.stringify({ schemaVersion: 1, entries });
      await fs.writeFile(file, invalid);
      await assert.rejects(listTrackedRegistrations(root), /registration_inventory_invalid/);
      assert.equal(await fs.readFile(file, "utf8"), invalid);
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("concurrent host readiness observations retain both hosts independently", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-readiness-"));
  try {
    const project = join(root, "project"), observations = join(root, "observations");
    await Promise.all([recordAgentReadiness(observations, project, "codex", "core", "operation-1"), recordAgentReadiness(observations, project, "claude-code", "core", "operation-1")]);
    assert.equal((await readAgentReadiness(observations, project, "codex"))?.name, "core");
    assert.equal((await readAgentReadiness(observations, project, "claude-code"))?.operationId, "operation-1");
    await fs.writeFile(join(observations, createHash("sha256").update(project).digest("hex"), "codex.json"), "truncated");
    assert.equal(await readAgentReadiness(observations, project, "codex"), undefined);
    await assert.rejects(fs.access(join(project, ".editorlm", "state", "agent-readiness-codex.json")));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("registration locks recover dead owners but never steal a live lock", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-owned-lock-"));
  const target = join(root, "registration.lock");
  try {
    await fs.writeFile(target, JSON.stringify({ pid: 2147483647, operation: "dead" }));
    const recovered = await acquireOwnedFileLock(target, "test");
    const owner = JSON.parse(await fs.readFile(target, "utf8"));
    assert.equal(owner.pid, process.pid);
    await recovered.release();
    await fs.writeFile(target, JSON.stringify({ pid: process.pid, operation: "live" }));
    await assert.rejects(acquireOwnedFileLock(target, "test"), /editorlm_registration_busy/);
    await fs.writeFile(`${target}.recovery`, JSON.stringify({ pid: 2147483647, operation: "dead-guard", createdAt: new Date(0).toISOString() }));
    await fs.writeFile(target, JSON.stringify({ pid: 2147483647, operation: "dead", createdAt: new Date(0).toISOString() }));
    const recoveredGuard = await acquireOwnedFileLock(target, "test-guard");
    await recoveredGuard.release();
    await fs.writeFile(target, "");
    await assert.rejects(acquireOwnedFileLock(target, "fresh-ownerless"), /editorlm_registration_busy/);
    const old = new Date(Date.now() - 3_000);
    await fs.utimes(target, old, old);
    const recoveredOwnerless = await acquireOwnedFileLock(target, "stale-ownerless");
    await recoveredOwnerless.release();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("registration lock cleanup retries transient sharing violations", async () => {
  let attempts = 0;
  const waits: number[] = [];
  await removeOwnedFileLock("locked", async () => {
    attempts++;
    if (attempts < 3) throw Object.assign(new Error("temporarily busy"), { code: "EBUSY" });
  }, async milliseconds => { waits.push(milliseconds); });
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [25, 50]);

  await removeOwnedFileLock("already-gone", async () => {
    throw Object.assign(new Error("missing"), { code: "ENOENT" });
  }, async () => {});
  await assert.rejects(removeOwnedFileLock("denied", async () => {
    throw Object.assign(new Error("not retryable"), { code: "EINVAL" });
  }, async () => {}), /not retryable/);
});

test("uninstall identity survives an extension version path change", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-versioned-cleanup-"));
  try {
    const inventory = join(root, "inventory"), project = join(root, "project"), configPath = join(root, "config.toml");
    await fs.writeFile(configPath, "");
    await trackRegistration({ host: "codex", owner: "profile", extensionPath: join(root, "editorlm.editorlm-1.4.1"), project, configPath },
      () => updateOwnedCodexRegistration(configPath, "profile", { command: "node", serverPath: "/server", registryPath: "/registry", medical: false }), inventory);
    assert.equal((await cleanupInstallation(join(root, "editorlm.editorlm-1.4.2"), inventory)).removed, 1);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("Claude registration adopts only an identical entry and reports missing ownership on removal", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-claude-adopt-"));
  try {
    const registration = claudeMcpRegistration("C:\\node.exe", "C:\\server.js", "C:\\registry", "C:\\project");
    await persistClaudeMcpRegistration(root, registration);
    await fs.unlink(join(root, ".editorlm", "state", "claude-mcp.json"));
    assert.equal((await persistClaudeMcpRegistration(root, registration)).status, "awaiting-native-connection");
    await fs.unlink(join(root, ".editorlm", "state", "claude-mcp.json"));
    assert.equal((await persistClaudeMcpRegistration(root)).status, "not-owned");
    assert.match(await fs.readFile(join(root, ".mcp.json"), "utf8"), /editorlm/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("Claude recovery clears interrupted pre-MCP intents and permits registration retry", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-claude-interrupted-"));
  try {
    const inventory = join(root, "inventory"), project = join(root, "project");
    await fs.mkdir(project);
    const entry: RegistrationEntry = { host: "claude-code", owner: "profile", project, extensionPath: join(root, "extension") };
    const registration = claudeMcpRegistration(process.execPath, join(root, "server.js"), join(root, "bridges"), project);
    await assert.rejects(trackRegistration(entry, async () => { throw Error("guidance interrupted before MCP"); }, inventory));
    assert.equal((await listTrackedRegistrations(inventory)).length, 1);
    await removeTrackedRegistration(entry.host, entry.owner, inventory);
    assert.equal((await listTrackedRegistrations(inventory)).length, 0);
    await assert.rejects(fs.access(join(project, ".mcp.json")), { code: "ENOENT" });
    await trackRegistration(entry, () => persistClaudeMcpRegistration(project, registration), inventory);
    // Simulate cleanup completing before the inventory commit, then retry it.
    await persistClaudeMcpRegistration(project);
    await removeTrackedRegistration(entry.host, entry.owner, inventory);
    assert.equal((await listTrackedRegistrations(inventory)).length, 0);
    await trackRegistration(entry, async () => {}, inventory);
    const foreign = '{"mcpServers":{"editorlm":{"command":"user-server"}}}';
    await fs.writeFile(join(project, ".mcp.json"), foreign);
    await assert.rejects(removeTrackedRegistration(entry.host, entry.owner, inventory), /claude_mcp_not_owned/);
    assert.equal((await listTrackedRegistrations(inventory)).length, 1);
    assert.equal(await fs.readFile(join(project, ".mcp.json"), "utf8"), foreign);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("standalone cleanup preserves another installation's leases and unrelated configuration", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-uninstall-"));
  try {
    const inventory = join(root, "inventory");
    const configPath = join(root, "config.toml");
    await fs.writeFile(configPath, 'model = "user-choice"\n');
    const project = join(root, "project");
    const first: RegistrationEntry = { host: "codex", owner: "profile-a", project, configPath, extensionPath: join(root, "extension-a") };
    const second = { ...first, owner: "profile-b", extensionPath: join(root, "extension-b") };
    const config = { command: process.execPath, serverPath: join(root, "server.js"), registryPath: join(root, "bridges"), medical: false };
    for (const entry of [first, second]) await trackRegistration(entry, () => updateOwnedCodexRegistration(configPath, entry.owner, config), inventory);
    assert.equal((await cleanupInstallation(first.extensionPath, inventory)).removed, 1);
    assert.match(await fs.readFile(configPath, "utf8"), /mcp_servers.editorlm/);
    assert.equal((await cleanupInstallation(second.extensionPath, inventory)).removed, 1);
    assert.equal(await fs.readFile(configPath, "utf8"), 'model = "user-choice"\n');
    assert.equal((await cleanupInstallation(second.extensionPath, inventory)).removed, 0);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("standalone Claude cleanup retains shared projects until the last installation leaves", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-uninstall-claude-"));
  try {
    const inventory = join(root, "inventory");
    const project = join(root, "project");
    const first: RegistrationEntry = { host: "claude-code", owner: "profile-a", project, extensionPath: join(root, "extension-a") };
    const second = { ...first, owner: "profile-b", extensionPath: join(root, "extension-b") };
    const registration = claudeMcpRegistration(process.execPath, join(root, "server.js"), join(root, "bridges"), project);
    for (const entry of [first, second]) await trackRegistration(entry, () => persistClaudeMcpRegistration(project, registration), inventory);
    await cleanupInstallation(first.extensionPath, inventory);
    assert.ok(JSON.parse(await fs.readFile(join(project, ".mcp.json"), "utf8")).mcpServers.editorlm);
    const result = await cleanupInstallation(second.extensionPath, inventory);
    assert.deepEqual(result.failures, []);
    assert.equal(JSON.parse(await fs.readFile(join(project, ".mcp.json"), "utf8")).mcpServers.editorlm, undefined);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("cleanup refuses edited owned config and records a retryable failure without losing the intent", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-uninstall-conflict-"));
  try {
    const inventory = join(root, "inventory");
    const configPath = join(root, "config.toml");
    const entry: RegistrationEntry = { host: "codex", owner: "profile", project: join(root, "project"), configPath, extensionPath: join(root, "extension") };
    await trackRegistration(entry, () => updateOwnedCodexRegistration(configPath, entry.owner, { command: process.execPath, serverPath: join(root, "server.js"), registryPath: join(root, "bridges"), medical: false }), inventory);
    const original = await fs.readFile(configPath, "utf8");
    const edited = original.replace("server.js", "user-server.js");
    await fs.writeFile(configPath, edited);
    const result = await cleanupInstallation(entry.extensionPath, inventory);
    assert.equal(result.failures.length, 1);
    assert.equal(await fs.readFile(configPath, "utf8"), edited);
    assert.equal(JSON.parse(await fs.readFile(join(inventory, "cleanup-result.json"), "utf8")).failures.length, 1);
    await fs.writeFile(configPath, original);
    assert.equal((await cleanupInstallation(entry.extensionPath, inventory)).removed, 1);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("failed registration keeps cleanup intent and an unknown installation never removes other entries", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-uninstall-intent-"));
  try {
    const inventory = join(root, "inventory");
    const entry: RegistrationEntry = { host: "claude-code", owner: "profile", project: join(root, "absent"), extensionPath: join(root, "extension") };
    await assert.rejects(trackRegistration(entry, async () => { throw Error("interrupted"); }, inventory), /interrupted/);
    assert.equal((await cleanupInstallation(join(root, "other"), inventory)).removed, 0);
    assert.equal((await cleanupInstallation(entry.extensionPath, inventory)).removed, 1);
    await assert.rejects(fs.stat(entry.project), { code: "ENOENT" });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("Copilot uninstall cleans only unchanged owned image settings after the final lease", async () => {
  const { copilotImageTransportBlock } = await import("../src/integrations/copilotImageTransport.js");
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-copilot-cleanup-"));
  try {
    const project = join(root, "project"), inventory = join(root, "inventory");
    await fs.mkdir(join(project, ".vscode"), { recursive: true });
    const file = join(project, ".vscode", "settings.json");
    const original = '{\r\n  // user preference\r\n  "editor.fontSize": 17\r\n}\r\n';
    const owned = original.replace('{', '{' + copilotImageTransportBlock);
    const first: RegistrationEntry = { host: "github-copilot", owner: "first", project, extensionPath: join(root, "extension-a") };
    const second = { ...first, owner: "second", extensionPath: join(root, "extension-b") };
    await fs.writeFile(file, owned);
    await trackRegistration(first, async () => {}, inventory);
    await removeTrackedRegistration(first.host, first.owner, inventory);
    assert.equal(await fs.readFile(file, "utf8"), owned, "Normal disable leaves file editing to the VS Code adapter");
    for (const entry of [first, second]) await trackRegistration(entry, async () => {}, inventory);
    assert.equal((await cleanupInstallation(first.extensionPath, inventory)).removed, 1);
    assert.equal(await fs.readFile(file, "utf8"), owned);
    assert.equal((await cleanupInstallation(second.extensionPath, inventory)).removed, 1);
    assert.equal(await fs.readFile(file, "utf8"), original);
    for (const changed of [owned.replace(': false,', ': true,'), '{"github.copilot.chat.imageUpload.enabled": false}']) {
      await fs.writeFile(file, changed);
      await trackRegistration(first, async () => {}, inventory);
      assert.equal((await cleanupInstallation(first.extensionPath, inventory)).removed, 1);
      assert.equal(await fs.readFile(file, "utf8"), changed, "User choices must survive uninstall");
    }
    await fs.writeFile(file, owned);
    await trackRegistration(first, async () => {}, inventory);
    const lock = await acquireOwnedFileLock(join(project, ".vscode/editorlm-image-transport.lock"), "test");
    try {
      const result = await cleanupInstallation(first.extensionPath, inventory);
      assert.equal(result.removed, 0);
      assert.equal(result.failures.length, 1);
      assert.equal((await listTrackedRegistrations(inventory)).length, 1);
      assert.equal(await fs.readFile(file, "utf8"), owned);
    } finally { await lock.release(); }
    assert.equal((await cleanupInstallation(first.extensionPath, inventory)).removed, 1);
    assert.equal(await fs.readFile(file, "utf8"), original);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
