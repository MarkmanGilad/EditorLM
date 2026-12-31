import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as registry from "../src/core/agentHosts.js";
import { enableChatForSelectedCopilot } from "../src/ui/copilotDefault.js";

for (const platform of ["win32", "darwin", "linux"]) test(`native ${platform} provider rechecks selection, consent, trust, platform and definition integrity`, async () => {
  let selected = true, consent = true, enabled = true, disabled = false, chosen = false;
  let provider: any, installs = 0;
  const project = resolve("synthetic-project");
  const workspace: any = { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: project } }],
    getConfiguration: () => ({ get: () => disabled }), createFileSystemWatcher: () => ({ dispose() {}, onDidChange() {}, onDidCreate() {}, onDidDelete() {} }) };
  class Definition {
    cwd: any;
    constructor(public label: string, public command: string, public args: string[], public env: any, public version: string) {}
  }
  const vscode = { workspace, extensions: { getExtension: () => ({}) },
    EventEmitter: class { event() {} fire() {} dispose() {} }, Uri: { file: (fsPath: string) => ({ fsPath }) },
    McpStdioServerDefinition: Definition, lm: { registerMcpServerDefinitionProvider: (_id: string, value: any) => { provider = value; return { dispose() {} }; } } };
  const exports: any = {};
  const processStub = { platform };
  const dependencies: Record<string, any> = {
    vscode, "node:path": { resolve }, "../core/agentHosts.js": { ...registry, desktopAgentSelected: () => chosen },
    "../core/usageConsent.js": { hasUsageConsent: async () => consent, missingHostConsent: async () => consent ? [] : ["github-copilot"] },
    "../capabilities/projectState.js": { readProjectCapabilitiesOptional: async () => ({ hosts: selected ? ["github-copilot"] : ["codex"], enabled: enabled ? { "provider.github-copilot": {} } : {} }) },
    "./nodeRuntime.js": { findSqliteCapableNodeRuntime: async () => "node" },
    "./mcpRuntime.js": { installMcpRuntime: async () => { installs++; return { serverPath: "server.js", changed: true }; } },
    "./copilotImageSettings.js": { configureCopilotImageTransport: async () => {} },
    "./registrationInventory.js": { trackRegistration: async (_entry: any, apply: any) => apply(), removeTrackedRegistration: async () => {} },
  };
  runInNewContext(await readFile("out/src/integrations/copilotMcpProvider.js", "utf8"), { exports, process: processStub, require: (name: string) => { assert.ok(dependencies[name], name); return dependencies[name]; } });
  const context = { subscriptions: [], globalStorageUri: { fsPath: "storage" }, extensionPath: "extension", extension: { packageJSON: { version: "2.5.26" } } };
  exports.registerCopilotMcpProvider(context);
  assert.equal(await exports.applyCopilotMcpRegistration(context, "registry", project), false);
  assert.equal(Boolean(provider), false);
  assert.equal(installs, 0);
  chosen = true;
  await exports.applyCopilotMcpRegistration(context, "registry", project, true);
  assert.equal(installs, 1);
  const [definition] = await provider.provideMcpServerDefinitions();
  assert.ok(definition instanceof Definition);
  assert.deepEqual(Array.from(definition.args), ["server.js", "--bridge-registry", "registry", "--agent-host", "github-copilot", "--project-root", project]);
  assert.equal(Object.keys(definition.env).length, 0);
  assert.equal(await exports.verifyCopilotDefinition(project, "node", "server.js", "registry"), true);
  const copy = Object.assign(new Definition("", "", [], {}, ""), definition);
  assert.equal(await provider.resolveMcpServerDefinition(copy), definition);
  copy.command = "untrusted-command";
  await assert.rejects(provider.resolveMcpServerDefinition(copy), /capability_provider_not_enabled/);
  for (const change of [() => selected = false, () => chosen = false, () => consent = false, () => enabled = false, () => disabled = true,
    () => workspace.isTrusted = false, () => processStub.platform = "freebsd"]) {
    change();
    assert.equal((await provider.provideMcpServerDefinitions()).length, 0);
    await assert.rejects(provider.resolveMcpServerDefinition(definition), /capability_provider_not_enabled/);
    selected = chosen = consent = enabled = workspace.isTrusted = true; disabled = false; processStub.platform = platform;
  }
  await exports.disableCopilotMcp(context, project);
  assert.equal((await provider.provideMcpServerDefinitions()).length, 0);
});

test("Copilot restores only EditorLM-owned chat settings and respects policy", async () => {
  for (const owned of [false, true]) for (const policyBlocked of [false, true]) {
    let value = true, writes = 0;
    const result = await enableChatForSelectedCopilot({ globalValue: true, effectiveDisabled: true,
      owner: { owned, value: true }, recordOwner: async () => {}, update: async () => { value = false; writes++; },
      isDisabled: () => policyBlocked || value });
    assert.equal(result, owned && !policyBlocked);
    assert.equal(writes, owned ? 1 : 0);
  }
});
