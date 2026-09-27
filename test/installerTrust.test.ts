import * as agentHostRegistry from "../src/core/agentHosts.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";

test("blue installer guidance waits for native Trust, not its button or panel closure", async () => {
  let granted = () => {}, receive = (_data: unknown) => Promise.resolve();
  let disposed = false, finished = false, html = "";
  const commands: string[] = [];
  const workspace = { isTrusted: false, onDidGrantWorkspaceTrust: (listener: () => void) => { granted = listener; return { dispose() {} }; } };
  const panel = { webview: { set html(value: string) { html = value; },
    onDidReceiveMessage: (listener: typeof receive) => { receive = listener; return { dispose() {} }; } }, dispose: () => { disposed = true; } };
  const module = { exports: {} as { waitForInstallerTrust(): Promise<void> } };
  const vscode = { workspace, ViewColumn: { Active: 1 }, window: { createWebviewPanel: () => panel },
    commands: { executeCommand: async (command: string) => { commands.push(command); } } };
  runInNewContext(await readFile("out/src/ui/installerTrust.js", "utf8"), { module, exports: module.exports, require: () => vscode });
  const waiting = module.exports.waitForInstallerTrust().then(() => { finished = true; });
  assert.match(html, /Restricted Mode/);
  assert.match(html, /background:#78d4ff/);
  assert.match(html, /font-size:32px/);
  await receive({ action: "trust" });
  assert.deepEqual(commands, ["workbench.trust.manage"]);
  assert.equal(finished, false);
  assert.equal(disposed, false);
  workspace.isTrusted = true;
  granted();
  await waiting;
  assert.equal(disposed, true);
  await module.exports.waitForInstallerTrust();
  assert.equal(commands.length, 1);
});

for (const hasHost of [false, true]) test(`installer activation gates Trust and preserves selected host (${hasHost})`, async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async function handlePendingInstallerActivation(");
  const end = source.indexOf("async function reloadCodexForChangedMcpRegistration(", start);
  let approve = () => {}, receipts = 0;
  const commands: string[] = [];
  const approval = new Promise<void>(resolve => { approve = resolve; });
  const handle = runInNewContext(source.slice(start, end) + ";handlePendingInstallerActivation", {
    agentHosts_js_1: agentHostRegistry,
    installerActivation_js_1: { readPendingInstallerActivationRequest: async () => ({}), writeInstallerActivationReceipt: async () => { receipts++; }, removePendingInstallerActivationRequest: async () => {} },
    installerTrust_js_1: { waitForInstallerTrust: () => approval },
    codexSidebar_js_1: { codexExtensionId: "openai.chatgpt" },
    vscode: { extensions: { getExtension: () => hasHost ? {} : undefined }, commands: { executeCommand: async (command: string) => { commands.push(command); } }, window: { showErrorMessage: (error: string) => assert.fail(error) } },
    openWelcome: async () => {}, closeInstallerTabs: async () => {}, setTimeout: (fn: () => void) => { fn(); },
  });
  const activation = handle({ state: async () => "inactive" }, {}, Promise.resolve());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(receipts, 0);
  assert.deepEqual(commands, hasHost ? [] : ["workbench.action.closeAuxiliaryBar"]);
  approve();
  await activation;
  assert.equal(receipts, 1);
});


test("delayed registration startup cannot cover a pending installer Trust instruction", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("const welcomeTimer = setTimeout(");
  const end = source.indexOf("context.subscriptions.push", start);
  assert.ok(start >= 0 && end > start);
  let approve = () => {}, opened = 0;
  const pending = new Promise<void>(resolve => { approve = resolve; });
  runInNewContext(source.slice(start, end), {
    installerActivationPromise: pending,
    setTimeout: (fn: () => void) => { fn(); return 0; },
    welcome_js_1: { welcomeStartupDelayMs: 0 },
    getWorkspaceRoot: () => undefined,
    setupResume: { start: async () => "none" },
    accountService: {}, provider: {},
    openWelcomeIfNeeded: async () => { opened++; },
    vscode: { window: { showErrorMessage: (error: string) => assert.fail(error) } },
    capabilityMessages_js_1: { capabilityMessage: (error: unknown) => String(error) },
    interfaceLocale_js_1: { getInterfaceLocale: () => "en" },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(opened, 0);
  approve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(opened, 1);
});
