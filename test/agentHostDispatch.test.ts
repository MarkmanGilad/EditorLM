import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as registry from "../src/core/agentHosts.js";

function findExpression(source: string, name: string): string {
  const file = ts.createSourceFile("fixture.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let result: string | undefined;
  function walk(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(file) === name && ts.isArrowFunction(node.initializer)) result = node.initializer.getText(file);
    ts.forEachChild(node, walk);
  }
  walk(file); assert.ok(result, name); return result;
}
function desktopQueueCheck(source: string, context: object): (id: string) => Promise<boolean> {
  const file = ts.createSourceFile("fixture.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const fn = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "preparingDesktopExtension");
  assert.ok(fn);
  return runInNewContext(`(${fn.getText(file)})`, context);
}

test("desktop registration honors broker state and a declared audio dependency", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const id = "openai.chatgpt", audio = "openai.codex-audio";
  const env: Record<string, string> = {EDITORLM_DESKTOP_FIRST_AGENT:"anthropic.claude-code", EDITORLM_DESKTOP_BACKGROUND_AGENTS:id};
  let manifest: {extensionDependencies?: string[]} | undefined;
  let phase = "queued", checks = 0;
  const inspect = desktopQueueCheck(source, {
    process:{env},
    vscode:{extensions:{getExtension:(key: string) => key === id && manifest ? {packageJSON:manifest} : undefined}},
    desktopSession_js_1:{desktopAgentStatus: async () => { checks++; return [{id, phase}]; }}
  });
  assert.equal(await inspect(id), false);
  env.EDITORLM_DESKTOP_SESSION_FILE = "fixture";
  assert.equal(await inspect("anthropic.claude-code"), false);
  assert.equal(checks, 0);
  assert.equal(await inspect(id), true);
  phase = "failed"; assert.equal(await inspect(id), false);
  phase = "ready"; assert.equal(await inspect(id), false);
  phase = "extracting"; assert.equal(await inspect(id), true);
  manifest = {};
  assert.equal(await inspect(id), false);
  assert.equal(await inspect(audio), true);
  manifest.extensionDependencies = [audio];
  assert.equal(await inspect(audio), false);
  assert.equal(checks, 4);
});

test("installation and disable dispatch invoke only the selected native adapter", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const calls: string[] = [];
  const context = {
    projectMigrationGate_js_1: { assertProjectMigrationReady: async () => {} },
    agentHosts_js_1: registry,
    agentHosts_js_2: registry,
    process: { platform: "win32", env:{} },
    copilotMcpProvider_js_1: { applyCopilotMcpRegistration: async () => { calls.push("install:github-copilot"); }, disableCopilotMcp: async () => { calls.push("disable:github-copilot"); } },
    context: { globalStorageUri: { fsPath: "fixture" }, globalState: { get: () => undefined, update: async () => undefined } }, project: "fixture", registry: "fixture",
    registrationInventory_js_1: { removeTrackedRegistration: async (host: string) => { calls.push(`disable:${host}`); } },
    codexMcpRegistration_js_1: { disableEditorLmMcp: async () => { calls.push("disable:codex"); }, enableEditorLmMcp: async () => { calls.push("install:codex"); } },
    applyClaudeMcpRegistration: async () => { calls.push("install:claude-code"); },
    usageConsent_js_1: { missingHostConsent: async () => [] },
    installationDiagnostics_js_1: { installationStep: async (_step: string, run: () => Promise<unknown>) => run() },
    setupFolder_js_1: { cloudDocumentsRoot: () => undefined },
    node_os_1: { homedir: () => "/desktop-user" },
    vscode: { env: { uiKind: 1 }, UIKind: { Web: 2 }, extensions: { getExtension: () => ({}) }, workspace: { getConfiguration: () => ({ inspect: () => ({}), get: () => false }) } },
    copilotDefault_js_1: { enableChatForSelectedCopilot: async () => true },
    chatSettingOwnerKey: "owner",
    extensionRegistration_js_1: { waitForExtensionRegistration: async () => true, ensureExtensionRegistration: async () => true },
    vscodeExtensionRegistry: {},
  };
  for (const action of ["disable", "install"]) {
    const run = runInNewContext(`(${findExpression(source, `${action}Host`)})`, {
      ...context, preparingDesktopExtension: desktopQueueCheck(source, context)
    });
    for (const host of registry.agentHostIds) { calls.length = 0; await run(host); assert.deepEqual(calls, [`${action}:${host}`]); }
    calls.length = 0; await assert.rejects(run("unknown")); assert.deepEqual(calls, []);
  }
});
test("workflow bridge forwards the validated host unchanged to the authenticated service client", async () => {
  const source = await readFile("out/src/integrations/editorLmBridge.js", "utf8");
  const file = ts.createSourceFile("bridge.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declaration = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "handleWorkspaceBridgeRequest");
  assert.ok(declaration);
  const observed: string[] = [];
  const context = {
    projectMigrationGate_js_1: { assertProjectMigrationReady: async () => {} },
    agentHosts_js_1: registry,
    usageConsent_js_1: { hasUsageConsent: async () => true },
    vscode: { workspace: { getConfiguration: () => ({ get: () => "https://fixture.invalid" }) } },
    projectWorkflowGatewayClient_js_1: { ProjectWorkflowGatewayClient: class { async getProjectWorkflow(request: { host: string }) { observed.push(request.host); return {}; } } },
    projectState_js_1: { readProjectCapabilities: async () => ({ enabled: {} }) },
    requiredBridgeString: (value: unknown) => { assert.equal(typeof value, "string"); return value; },
  };
  const run = runInNewContext(`${declaration.getText(file)}; handleWorkspaceBridgeRequest`, context);
  for (const host of registry.agentHostIds) await run({ method: "get_project_workflow", host, params: { clientVersion: "1.0.0", requestId: "fixture" } }, "fixture", {}, {});
  assert.deepEqual(observed, registry.agentHostIds);
  await assert.rejects(run({ method: "get_project_workflow", host: "unknown", params: {} }, "fixture", {}, {}), /capability_provider_not_enabled/);
});
