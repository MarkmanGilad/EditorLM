import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { getWelcomeHtml, shouldShowWelcome } from "../src/ui/welcome.js";
import * as homeMessages from "../src/ui/homeMessages.js";
import * as interfaceLocale from "../src/ui/interfaceLocale.js";
import * as desktopMessages from "../src/ui/desktopMessages.js";

test("a newly trusted empty folder replaces the setup action with progress in the same tab", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("function showInitializationWait(");
  const end = source.indexOf("async function focusEntryNavigation(", start);
  assert.ok(start >= 0 && end > start);
  let dispose = () => {};
  const panel = { webview: { html: "Continue setup" }, title: "Setup",
    onDidDispose: (listener: () => void) => { dispose = listener; } };
  const state = { activeWelcomePanel: panel, pendingInitializationPanel: undefined, welcomeRenderRevision: 4,
    homeMessages_js_1: homeMessages,
    capabilityIntegration_js_1: { revealCapabilitySetup: () => false },
    interfaceLocale_js_1: { getInterfaceLocale: () => "en" },
    initializationWait_js_1: { initializationWaitHtml: () => "Preparing" } };
  const show = runInNewContext(source.slice(start, end) + ";showInitializationWait", state);
  show();
  assert.equal(panel.webview.html, "Continue setup", "no automatic project was authorized");
  show(true);
  assert.equal(state.activeWelcomePanel, undefined);
  assert.equal(state.welcomeRenderRevision, 5);
  assert.equal(state.pendingInitializationPanel, panel);
  assert.equal(panel.webview.html, "Preparing");
  assert.match(panel.title, /Preparing project/);
  dispose();
  assert.equal(state.pendingInitializationPanel, undefined);
});

test("blue installer guidance waits for native Trust, not its button or panel closure", async () => {
  let granted = () => {}, receive = (_data: unknown) => Promise.resolve();
  let disposed = false, finished = false, html = "";
  const commands: string[] = [];
  const workspace = { isTrusted: false, onDidGrantWorkspaceTrust: (listener: () => void) => { granted = listener; return { dispose() {} }; } };
  const panel = { onDidDispose: () => ({dispose(){}}), webview: { set html(value: string) { html = value; },
    onDidReceiveMessage: (listener: typeof receive) => { receive = listener; return { dispose() {} }; } }, dispose: () => { disposed = true; } };
  const module = { exports: {} as { waitForInstallerTrust(): Promise<void> } };
  const vscode = { workspace, ViewColumn: { Active: 1 }, window: { createWebviewPanel: () => panel },
    commands: { executeCommand: async (command: string) => { commands.push(command); } } };
  runInNewContext(await readFile("out/src/ui/installerTrust.js", "utf8"), { module, exports: module.exports,
    require: (name: string) => name === "vscode" ? vscode : name.includes("homeMessages") ? homeMessages : interfaceLocale });
  const waiting = module.exports.waitForInstallerTrust().then(() => { finished = true; });
  assert.match(html, /Restricted Mode/);
  assert.match(html, /background:#78d4ff/);
  assert.match(html, /font-size:32px/);
  for (const locale of interfaceLocale.locales) {
    interfaceLocale.setInterfaceLocale(locale);
    assert.ok(html.includes(`lang="${locale}" dir="${interfaceLocale.direction(locale)}"`));
    assert.ok(html.includes(homeMessages.homeText(locale, "trustedInstaller")));
    assert.equal(finished, false);
    assert.deepEqual(commands, []);
  }
  interfaceLocale.setInterfaceLocale("en");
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

test("installer activation gates Trust without changing the assistant sidebar", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  assert.doesNotMatch(source, /closeAuxiliaryBar/);
  const start = source.indexOf("async function handlePendingInstallerActivation(");
  const end = source.indexOf("async function reloadCodexForChangedMcpRegistration(", start);
  let approve = () => {}, receipts = 0;
  const commands: string[] = [];
  const approval = new Promise<void>(resolve => { approve = resolve; });
  const handle = runInNewContext(source.slice(start, end) + ";handlePendingInstallerActivation", {
    installerActivation_js_1: { readPendingInstallerActivationRequest: async () => ({}), writeInstallerActivationReceipt: async () => { receipts++; }, removePendingInstallerActivationRequest: async () => {}, writeInstallerActivationState: async () => {} },
    installerTrust_js_1: { waitForInstallerTrust: () => approval },
    copilotDefault_js_1: { isEditorLmOwnedProfile: async () => true, installationProfileSetting: "editorlm.installationProfileId" },
    codexSidebar_js_1: { codexExtensionId: "openai.chatgpt" },
    vscode: { workspace: { isTrusted: false, getConfiguration: () => ({ inspect: () => ({ globalValue: "profile" }), get: () => [] }) }, commands: { executeCommand: async (command: string) => { commands.push(command); } }, window: { showErrorMessage: (error: string) => assert.fail(error) } },
    openWelcome: async () => {}, closeInstallerTabs: async () => {}, setTimeout: (fn: () => void) => { fn(); },
  });
  const activation = handle({ state: async () => "inactive" }, {}, Promise.resolve(), { extension: { packageJSON: { version: "2.6.18" } }, globalStorageUri: { fsPath: "profile" } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(receipts, 0);
  assert.deepEqual(commands, []);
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
    installerActivationPromise: pending, context: {}, pendingInitializationPanel: undefined,
    process: { env: {} },
    capabilityIntegration_js_1: { consumeExistingProjectHandoff: async () => false },
    setTimeout: (fn: () => void) => { fn(); return 0; },
    welcome_js_1: { welcomeStartupDelayMs: 0 },
    getWorkspaceRoot: () => undefined,
    setupResume: { start: async () => "none" },
    showProjectUpgradeIfNeeded: async () => false,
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

test("a cancelled trust prompt in the desktop starter leaves a way to continue instead of an indefinite spinner", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("const welcomeTimer = setTimeout("), end = source.indexOf("context.subscriptions.push", start);
  assert.ok(start >= 0 && end > start);
  for (const trusted of [false, true]) {
    const shown: string[] = [];
    const workspace = { isTrusted: trusted };
    runInNewContext(source.slice(start, end), {
      installerActivationPromise: Promise.resolve(), initialAgents: Promise.resolve(), accountService: {},
      getWorkspaceRoot: () => ({ fsPath: "My Project" }), getInitializationSnapshot: async () => ({ initialized: false }),
      provider: { desktopStartup: { ownsCurrent: async () => true, stage: "preparing" } },
      process: { env: { EDITORLM_DESKTOP_SESSION_FILE: "test" } }, pendingInitializationPanel: undefined,
      setTimeout: (fn: () => void) => { fn(); return 0; }, welcome_js_1: { welcomeStartupDelayMs: 0 },
      vscode: { workspace, window: { showErrorMessage: (message: string) => assert.fail(message) } },
      capabilityMessages_js_1: { capabilityMessage: String }, interfaceLocale_js_1: { getInterfaceLocale: () => "en" },
      showInitializationWait: () => shown.push("wait"), openWelcome: async () => shown.push("trust"),
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(shown, [trusted ? "wait" : "trust"]);
    assert.equal(workspace.isTrusted, trusted);
  }
});

test("new desktop folders retry transient account reads at both stages without showing settings or accepting a suspended account", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("let setupTrustNoticeShown = false;"), end = source.indexOf("const setupResume =", start);
  let n = 0;
  const states = ["signed-out", "unavailable", "suspended", "active", "active"];
  const attempt = runInNewContext(source.slice(start, end) + ";resumePendingSetup", {
    getWorkspaceRoot: () => ({ fsPath: "test-project" }),
    projectMigrationGate_js_1: { projectMigrationReady: async () => true },
    provider: { desktopStartup: {}, refresh() {} }, pendingInitializationPanel: undefined,
    accountService: { state: async () => states.shift() }, usageConsent_js_1: { hasUsageConsent: async () => true },
    capabilityIntegration_js_1: { autoInitializeDesktopProject: async () => ++n === 1 ? "retry" : "completed" },
    vscode: { workspace: { isTrusted: true } }, context: {}, bridgePromise: Promise.resolve({ registryPath: "registry" }),
  });
  for (const expected of ["retry", "retry", "blocked", "retry", "opened"]) assert.equal(await attempt(), expected);
  assert.equal(n, 2);
});

test("a map alone never dismisses desktop setup while the shell or core registration is incomplete", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const section = (from: string, to: string) => {
    const start = source.indexOf(from), end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start);
    return source.slice(start, end);
  };
  let shell = true, core = false, pendingReload = false, desktop = true;
  const actions: string[] = [];
  const attempt = runInNewContext(section("async function openWelcomeIfNeeded(", "function showInitializationWait(") +
    section("async function getInitializationSnapshot(", "async function pathExists(") + ";openWelcomeIfNeeded", {
    getWorkspaceRoot: () => ({ fsPath: "test-project" }), path: { join: () => "map" }, pathExists: async () => true,
    process: { env: { get EDITORLM_DESKTOP_SESSION_FILE() { return desktop ? "desktop" : undefined; } } },
    setupFolder_js_1: { hasDesktopProjectShell: async () => shell },
    projectState_js_1: { readProjectCapabilitiesOptional: async () => ({enabled: {"editorlm.core": core}, pendingReload}) },
    usageConsent_js_1: { hasUsageConsent: async () => true }, welcome_js_1: { shouldShowWelcome },
    pendingInitializationPanel: {dispose: () => actions.push("dismiss")}, openWelcome: async () => actions.push("setup"),
  });
  const account = {state: async () => "active"};
  await attempt(account, {});
  core = true; shell = false;
  await attempt(account, {});
  shell = true; pendingReload = true;
  await attempt(account, {});
  pendingReload = false;
  await attempt(account, {});
  desktop = false; core = false; shell = false;
  await attempt(account, {});
  assert.deepEqual(actions, ["setup", "setup", "setup", "dismiss", "dismiss"]);
});

test("a pending project explains Trust once and resumes only after the native grant", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("let setupTrustNoticeShown = false;");
  const end = source.indexOf("const setupResume =", start);
  let notices = 0, opened = 0;
  const commands: string[] = [];
  const workspace = { isTrusted: false };
  const attempt = runInNewContext(source.slice(start, end) + ";resumePendingSetup", {
    getWorkspaceRoot: () => ({ fsPath: "test-project" }),
    projectMigrationGate_js_1: { projectMigrationReady: async () => true },
    accountService: { state: async () => "active" }, usageConsent_js_1: { hasUsageConsent: async () => true },
    capabilityIntegration_js_1: { autoInitializeDesktopProject: async () => "not_new", hasPendingCapabilitySetup: async () => true, openCapabilitySetup: async () => { opened++; } },
    interfaceLocale_js_1: { getInterfaceLocale: () => "he" },
    homeMessages_js_1: homeMessages,
    vscode: { workspace, window: { showInformationMessage: async (_message: string, action: string) => { notices++; return action; } },
      commands: { executeCommand: async (command: string) => { commands.push(command); } } },
    context: {}, bridgePromise: Promise.resolve({ registryPath: "registry" }), openEditorLmProjectFolder() {}, pendingInitializationPanel: undefined,
  });
  assert.equal(await attempt(), "blocked");
  assert.equal(await attempt(), "blocked");
  assert.equal(notices, 1);
  assert.equal(opened, 0);
  assert.deepEqual(commands, ["workbench.trust.manage"]);
  workspace.isTrusted = true;
  assert.equal(await attempt(), "opened");
  assert.equal(opened, 1);
});


test("restricted project welcome explains the disabled action and offers native Trust in both languages", () => {
  for (const locale of ["en", "he"]) {
    const state = { workspaceOpen: true, workspaceTrusted: false, initialized: false, accountState: "active" as const, interfaceLocale: locale };
    const blocked = getWelcomeHtml(state);
    assert.match(blocked, /role="alert" aria-labelledby="trust-heading"/);
    assert.match(blocked, /data-command="manage-trust"/);
    assert.match(blocked, /data-command="open-setup" disabled aria-describedby="trust-heading"/);
    assert.doesNotMatch(blocked, /data-command="open-setup">/);
    assert.match(blocked, locale === "he" ? /מושבת עד לאישור אמון/ : /disabled until you approve trust/);
    for (const ready of [{ ...state, workspaceTrusted: true }, { ...state, workspaceOpen: false }]) {
      const html = getWelcomeHtml(ready);
      assert.doesNotMatch(html, /data-command="manage-trust"|data-command="open-setup" disabled/);
      assert.match(html, /data-command="open-setup"/);
    }
  }
});

test("settings cannot transfer the welcome panel or start setup before native folder Trust", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async startSetup()");
  const end = source.indexOf("async startSignIn(", start);
  assert.ok(start >= 0 && end > start);
  let refreshes = 0;
  const commands: string[] = [];
  const panel = {};
  const workspace = { isTrusted: false };
  const context = { activeWelcomePanel: panel, welcomeRenderRevision: 0,
    homeMessages_js_1: homeMessages, interfaceLocale_js_1: interfaceLocale,
    desktopMessages_js_1: desktopMessages,
    getWorkspaceRoot: () => ({ fsPath: "test-project" }),
    refreshWelcomePanel: async () => { refreshes++; },
    vscode: { workspace, window: { showWarningMessage: async (_message: string, action: string) => action },
      commands: { executeCommand: async (command: string) => { commands.push(command); } } } };
  const provider = runInNewContext(`({ locale: "en", accountService: {}, ${source.slice(start, end)} })`, context);
  await provider.startSetup();
  assert.equal(context.activeWelcomePanel, panel);
  assert.equal(refreshes, 1);
  assert.deepEqual(commands, ["workbench.trust.manage"]);
  assert.equal(workspace.isTrusted, false, "Opening Trust must not approve it");
  workspace.isTrusted = true;
  await provider.startSetup();
  assert.deepEqual(commands, ["workbench.trust.manage", "editorlm.manageCapabilities"]);
});
