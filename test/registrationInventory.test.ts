import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cleanupInstallation, trackRegistration, type RegistrationEntry } from "../src/integrations/registrationInventory.js";
import { updateOwnedCodexRegistration } from "../src/integrations/codexMcpOwnership.js";
import { persistClaudeMcpRegistration } from "../src/integrations/claudeMcpRegistration.js";
import { claudeMcpRegistration } from "../src/integrations/claudeMcpConfig.js";
import { recordAgentReadiness, readAgentReadiness } from "../src/core/agentReadiness.js";

test("concurrent host readiness observations retain both hosts independently", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-readiness-"));
  try {
    await Promise.all([recordAgentReadiness(root, "codex", "core"), recordAgentReadiness(root, "claude-code", "core")]);
    assert.equal((await readAgentReadiness(root, "codex"))?.name, "core");
    assert.equal((await readAgentReadiness(root, "claude-code"))?.name, "core");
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
