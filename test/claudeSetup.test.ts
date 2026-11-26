import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import { runClaudeSetup, type ClaudeSetupDependencies } from "../src/integrations/claudeSetup.js";
import { installMcpRuntime } from "../src/integrations/mcpRuntime.js";
import { findSqliteCapableNodeRuntime } from "../src/integrations/nodeRuntime.js";

test("Claude setup requires trust, initialized project, consent, extension and native approval before effects", async () => {
  let effects = 0;
  let confirmations = 0;
  const dependencies: ClaudeSetupDependencies = {
    trusted: true, initialized: true, consented: true, extensionInstalled: true,
    confirm: async () => { confirmations++; return true; },
    apply: async () => { effects++; },
  };
  for (const key of ["trusted", "initialized", "consented", "extensionInstalled"] as const) {
    await assert.rejects(runClaudeSetup({ ...dependencies, [key]: false }));
  }
  assert.equal(confirmations, 0);
  assert.equal(effects, 0);
  assert.equal(await runClaudeSetup({ ...dependencies, confirm: async () => false }), "cancelled");
  assert.equal(effects, 0);
  assert.equal(await runClaudeSetup(dependencies), "awaiting-native-connection");
  assert.equal(confirmations, 1);
  assert.equal(effects, 1);
  await assert.rejects(runClaudeSetup({ ...dependencies, apply: async () => { throw new Error("registration failed"); } }), /registration failed/);
});

test("retained MCP runtime publishes once across hosts and preserves earlier versions", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-runtime-"));
  try {
    const extensionPath = join(root, "extension");
    for (const folder of ["mcp", "embedding", "gateway", "shared", "core", "impairmentSchedule", "tools", "sources"]) {
      await fs.mkdir(join(extensionPath, "out", "src", folder), { recursive: true });
    }
    await fs.mkdir(join(extensionPath, "out", "src", "project"), { recursive: true });
    for (const file of ["projectMigrationGate", "projectMigrationInspection", "coreSkillDeclaration", "workDocuments"]) await fs.writeFile(join(extensionPath, "out", "src", "project", `${file}.js`), "// fixture");
    await fs.mkdir(join(extensionPath, "resources", "project-shell", "skills", "stubs"), { recursive: true });
    await fs.writeFile(join(extensionPath, "out", "src", "mcp", "server.js"), "// fixture runtime");
    await fs.mkdir(join(extensionPath, "out", "src", "integrations"));
    for (const file of ["uninstall", "registrationInventory", "copilotImageCleanup", "copilotImageTransport", "codexMcpOwnership", "codexMcpConfig", "claudeMcpRegistration", "claudeMcpConfig", "claudeGuidanceRegistration", "claudePortableLauncher"]) {
      await fs.writeFile(join(extensionPath, "out", "src", "integrations", `${file}.js`), "// fixture helper");
    }
    await fs.mkdir(join(extensionPath, "resources", "runtime-dependencies", "tiktoken"), { recursive: true });
    await fs.writeFile(join(extensionPath, "resources", "runtime-dependencies", "tiktoken", "fixture"), "data");
    const context = { extensionPath, globalStorageUri: { fsPath: join(root, "storage") }, extension: { packageJSON: { version: "1.4.0" } } };
    const [first, concurrent] = await Promise.all([installMcpRuntime(context), installMcpRuntime(context)]);
    assert.equal(first.serverPath, concurrent.serverPath);
    assert.equal((await installMcpRuntime(context)).changed, false);
    context.extension.packageJSON.version = "1.4.1";
    const newer = await installMcpRuntime(context);
    assert.notEqual(newer.serverPath, first.serverPath);
    assert.equal(await fs.readFile(first.serverPath, "utf8"), "// fixture runtime");
    assert.deepEqual((await fs.readdir(join(root, "storage", "mcp-runtimes"))).sort(), ["1.4.0", "1.4.1"]);
    context.extension.packageJSON.version = "../unsafe";
    await assert.rejects(installMcpRuntime(context), /version_invalid/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("failed retained-runtime preparation never publishes incomplete assets", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-runtime-failure-"));
  try {
    const context = { extensionPath: join(root, "missing-extension"), globalStorageUri: { fsPath: join(root, "storage") }, extension: { packageJSON: { version: "1.4.0" } } };
    await assert.rejects(installMcpRuntime(context));
    assert.deepEqual(await fs.readdir(join(root, "storage", "mcp-runtimes")), []);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("provider-independent Node discovery returns an absolute executable without installing a host", async () => {
  assert.equal(isAbsolute(await findSqliteCapableNodeRuntime({ includeCodexRuntime: false })), true);
});
