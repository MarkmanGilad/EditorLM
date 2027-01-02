import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { createPendingCapabilitySetup } from "../src/capabilities/setupDraft.js";
import * as userSetup from "../src/capabilities/userSetup.js";

test("native folder opening restores unapproved choices for review only in a new account-matching project", async () => {
  const source = await readFile(resolve("out/src/integrations/capabilityIntegration.js"), "utf8");
  const start = source.indexOf("async function hasPendingCapabilitySetup(");
  const end = source.indexOf("async function consumeExistingProjectHandoff(", start);
  const project = resolve(".test-runtime/native-open-project");
  for (const scenario of ["new", "existing", "partial", "other-account", "multiple", "outside-root"]) {
    const values = new Map<string, unknown>();
    values.set(userSetup.userSetupKey("account-1"), userSetup.createUserSetup({ accountSubject: scenario === "other-account" ? "account-2" : "account-1",
      locale: "he", ids: ["editorlm.core", "provider.codex"], hosts: ["codex"], conversation: "Hebrew", artifact: "French" }));
    const folder = { uri: { scheme: "file", fsPath: project } };
    const resume = runInNewContext(source.slice(start, end) + ";hasPendingCapabilitySetup", {
      vscode: { workspace: { workspaceFolders: scenario === "multiple" ? [folder, folder] : [folder] } },
      process, pendingSetupKey: "pending", node_os_1: { homedir: () => resolve(".test-runtime") },
      accountIdentity_js_1: { accessTokenSubject: () => "account-1" }, userSetup_js_1: userSetup,
      setupDraft_js_1: { readPendingCapabilitySetup: () => undefined, createPendingCapabilitySetup },
      setupFolder_js_1: { cloudProjectRoot: () => resolve(".test-runtime"), cloudDocumentsRoot: () => resolve(".test-runtime"), prepareSetupFolder: async () => {
        if (scenario === "outside-root") throw Error("project_folder_invalid");
      } },
      setupDefaults_js_1: { readCapabilitySetupDefaults: async () => ({ firstRun: scenario !== "existing", incompleteSetup: scenario === "partial" }) },
    });
    const run = () => resume({ globalState: { get: (key: string) => values.get(key), update: async (key: string, value: unknown) => { values.set(key, value); } } },
      { state: async () => "active", getActiveAccessToken: async () => "fixture" });
    if (scenario === "outside-root") await assert.rejects(run, /project_folder_invalid/);
    else assert.equal(await run(), scenario === "new", scenario);
    const pending = values.get("pending") as ReturnType<typeof createPendingCapabilitySetup> | undefined;
    assert.equal(Boolean(pending), scenario === "new");
    if (pending) { assert.equal(pending.targetProject, project); assert.equal(pending.conversation, "Hebrew"); assert.equal("approval" in pending, false); }
  }
});

async function harness(options: { previous?: boolean; expired?: boolean; firstRun?: boolean; missing?: boolean; preProject?: boolean; existingTarget?: boolean; newProject?: boolean; desktop?: boolean; changedPlan?: boolean; missingHostConsent?: boolean } = {}) {
  const file = resolve("out/src/integrations/capabilityIntegration.js");
  const require = createRequire(file);
  const source = await readFile(file, "utf8");
  const project = resolve(".test-runtime/review-project");
  let subject = "account-1", receive!: (message: any) => Promise<void>, defaults: any, confirm: any;
  const messages: any[] = [];
  const globalState = new Map<string, any>();
  const workspaceState = new Map<string, any>();
  const draft = createPendingCapabilitySetup({ accountSubject: subject, targetProject: project, locale: "he", ids: ["provider.codex"], hosts: ["codex"], conversation: "Hebrew", artifact: "French" }, options.expired ? Date.now() - 3 * 60 * 60 * 1000 : Date.now());
  globalState.set("editorlm.pendingCapabilitySetup", draft);
  let created = 0, resumed = 0, accepted = 0, sessionReads = 0, preferenceReads = 0;
  const operation = { operationId: "existing", state: "awaiting_confirmation", requested: [{ id: "provider.codex" }], setup: { hosts: ["codex"], settings: { conversation: "Hebrew", artifact: "French" } } };
  if (options.previous) workspaceState.set("editorlm.capabilityOperation", "existing");
  const catalog = options.missing ? [] : [...(options.desktop ? [{ id: "editorlm.core", version: "2.3.5", category: "core", components: [] }] : []),
    { id: "provider.codex", version: "1.4.0", category: "provider", components: [] }];
  const plan = options.desktop ? { releases: [{ id: "editorlm.core", version: options.changedPlan ? "2.3.6" : "2.3.5" },
    { id: "provider.codex", version: "1.4.0" }] } : {};
  const scheduleConfirmation = () => { void confirm(plan, operation.setup).then((yes: boolean) => { if (yes) accepted++; }); return operation; };
  const service = { setSetupConfirmation: (fn: any) => { confirm = fn; },
    installSetup: async () => { created++; return scheduleConfirmation(); },
    dispatch: async (request: any) => { if (request.action === "resume") { resumed++; return scheduleConfirmation(); } return operation; } };
  const state = (map: Map<string, any>) => ({ get: (key: string) => map.get(key), update: async (key: string, value: any) => { map.set(key, value); } });
  const vscode = { env: { uiKind: 1 }, UIKind: { Web: 2 }, ViewColumn: { Active: 1 }, workspace: { isTrusted: true, workspaceFolders: options.preProject ? [] : [{ uri: { scheme: "file", fsPath: project } }] },
    window: { createWebviewPanel: () => ({ title: "", webview: { html: "", postMessage: async (message: any) => { messages.push(message); }, onDidReceiveMessage: (fn: any) => { receive = fn; } }, onDidDispose() {} }) } };
  const pureModules = ["core/agentHosts", "core/languages", "capabilities/setupDraft", "capabilities/userSetup", "capabilities/contracts", "gateway/accountIdentity"];
  const env: Record<string, any> = { vscode, Buffer, process: options.desktop ? { ...process, env: { ...process.env, EDITORLM_DESKTOP_SESSION_FILE: "test-session" } } : process, console, Error, Set, activeCapabilityPanel: undefined, pendingSetupKey: "editorlm.pendingCapabilitySetup", existingProjectHandoffKey: "editorlm.existingProjectHandoff", capabilityGateway: async () => ({ catalog: async () => catalog }), capabilityService: async () => service,
    savedUserSetup: async () => options.newProject ? {locale: "he", ids: ["provider.codex"], conversation: "Hebrew", artifact: "French"} : undefined, revealCapabilitySetup: () => false, setInterval: () => 1, clearInterval() {}, activeSetupStates: [],
    node_crypto_1: require("node:crypto"), node_os_1: require("node:os"), partialSetup_js_1: { readPartialSetup: async () => undefined }, projectMigrationGate_js_1: { assertProjectMigrationReady: async () => {} },
    desktopSession_js_1: { desktopSessionFile: () => { sessionReads++; return options.desktop ? "test-session" : undefined; } },
    transcriptionSettings_js_1: { readTranscriptionSettings: async () => { preferenceReads++; return { defaultProvider: "azure" }; } },
    interfaceLocale_js_1: { getInterfaceLocale: () => "he", setInterfaceLocale() {} },
    usageConsent_js_1: { hasUsageConsent: async () => true, missingHostConsent: async () => options.missingHostConsent ? ["codex"] : [], acceptHostConsent: async () => {} },
    setupDefaults_js_1: { loadCapabilitySetupModel: async () => ({ defaults: { ids: [], firstRun: options.firstRun !== false, maintenance: options.firstRun === false, revision: "current" }, catalog }), readCapabilitySetupDefaults: async () => ({ revision: "current" }) },
    directSetupApproval_js_1: { matchesDisplayedReleases: (shown: any[], actual: any[]) => shown.length === actual.length && shown.every(item => actual.some(other => item.id === other.id && item.version === other.version)) },
    resolver_js_1: { resolveCapabilityReleases: (requested: any[]) => requested },
    capabilitySetup_js_1: { capabilitySetupHtml: (_catalog: any, error: any, _locale: any, input: any) => { defaults = input; return error; } },
    capabilityMessages_js_1: { capabilityMessage: (error: any) => error.code || error.message, setupConfirmationText: () => ({ summary: "resolved" }) },
    setupFolder_js_1: { cloudProjectRoot: () => resolve(".test-runtime"), cloudDocumentsRoot: () => undefined, hasExistingEditorLmProject: async () => Boolean(options.existingTarget) },
    projectSettings_js_1: { readProjectSettings: async () => undefined },
    setupProgress_js_1: { readSetupProgress: async () => ({ state: "awaiting_confirmation", hosts: [] }) },
  };
  for (const name of pureModules) env[name.split("/").at(-1) + "_js_1"] = require("../" + name + ".js");
  env.agentHosts_js_2 = env.agentHosts_js_1;
  const open = runInNewContext(source.slice(source.indexOf("async function openCapabilitySetup(")) + ";openCapabilitySetup", env);
  await open({ globalState: state(globalState), workspaceState: state(workspaceState), extension: { packageJSON: { version: "2.7.19" } } }, { state: async () => "active", getActiveAccessToken: async () => "x." + Buffer.from(JSON.stringify({ sub: subject })).toString("base64url") + ".x" }, "registry", async (beforeOpen: (project: string) => Promise<void>) => { await beforeOpen(project); return true; }, undefined, options.newProject);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  return { defaults: () => defaults, receive: async (message: any) => { await receive(message); await flush(); }, messages, globalState,
    preferenceAccess: () => ({ sessionReads, preferenceReads }), stats: () => ({ created, resumed, accepted }), accountChange: () => { subject = "account-2"; } };
}

test("New Project from an initialized workspace shows the shared form with saved personal choices", async () => {
  const h = await harness({newProject: true, firstRun: false, previous: true});
  assert.equal(h.defaults().preProject, true);
  assert.equal(h.defaults().maintenance, false);
  assert.equal(h.defaults().reviewToken, undefined);
  assert.equal(h.defaults().conversation, "Hebrew");
  assert.equal(h.defaults().artifact, "French");
  assert.deepEqual(Array.from(h.defaults().ids), ["provider.codex"]);
  await h.receive({action: "ready"});
  assert.deepEqual(h.stats(), {created: 0, resumed: 0, accepted: 0});
});

test("desktop Apply settings executes without a second summary approval for the displayed releases", async () => {
  const selection = { action: "install", ids: ["provider.codex"], hosts: ["provider.codex"],
    conversation: "Hebrew", artifact: "French", revision: "current" };
  const direct = await harness({ firstRun: false, desktop: true });
  await direct.receive(selection);
  assert.equal(direct.stats().accepted, 1);
  assert.equal(direct.messages.some(message => message.confirmationId), false);
  for (const caseOptions of [{ changedPlan: true }, { missingHostConsent: true }]) {
    const review = await harness({ firstRun: false, desktop: true, ...caseOptions });
    await review.receive(selection);
    assert.equal(review.stats().accepted, 0);
    assert.equal(review.messages.some(message => message.confirmationId), true);
  }
});

test("Opening setup reads the transcription order only for an existing Desktop project in maintenance", async () => {
  for (const options of [{}, { desktop: true }, { desktop: true, previous: true }, { newProject: true, desktop: true, firstRun: false }]) {
    const setup = await harness(options);
    assert.deepEqual(setup.preferenceAccess(), { sessionReads: 0, preferenceReads: 0 });
    assert.equal(setup.defaults().transcriptionFirst, undefined);
  }
  const cloud = await harness({ firstRun: false });
  assert.deepEqual(cloud.preferenceAccess(), { sessionReads: 1, preferenceReads: 0 });
  assert.equal(cloud.defaults().transcriptionFirst, undefined);
  const maintenance = await harness({ desktop: true, firstRun: false });
  assert.deepEqual(maintenance.preferenceAccess(), { sessionReads: 1, preferenceReads: 1 });
  assert.equal(maintenance.defaults().transcriptionFirst, "azure");
});

test("automatic review creates one operation, retains draft until approval and rejects old confirmation messages", async () => {
  const h = await harness();
  const ready = { action: "ready", reviewToken: h.defaults().reviewToken };
  assert.ok(ready.reviewToken);
  await Promise.all([h.receive(ready), h.receive(ready)]);
  assert.deepEqual(h.stats(), { created: 1, resumed: 0, accepted: 0 }, JSON.stringify(h.messages));
  assert.ok(h.globalState.get("editorlm.pendingCapabilitySetup"));
  const confirmation = h.messages.find(message => message.confirmationId);
  assert.ok(confirmation);
  await h.receive({ action: "locale", locale: "en" });
  await h.receive({ action: "confirmSetup", confirmationId: "stale", accepted: true });
  assert.equal(h.stats().accepted, 0);
  await h.receive({ action: "confirmSetup", confirmationId: confirmation.confirmationId, accepted: true });
  assert.equal(h.stats().accepted, 1);
  assert.equal(h.globalState.get("editorlm.pendingCapabilitySetup"), undefined);
  await h.receive(ready);
  assert.equal(h.stats().created, 1);
});

test("Back and account changes do not approve a review or discard its draft", async () => {
  for (const changed of [false, true]) {
    const h = await harness();
    await h.receive({ action: "ready", reviewToken: h.defaults().reviewToken });
    if (changed) h.accountChange();
    await h.receive({ action: "confirmSetup", confirmationId: h.messages.find(message => message.confirmationId).confirmationId, accepted: changed });
    assert.equal(h.stats().accepted, 0);
    assert.ok(h.globalState.get("editorlm.pendingCapabilitySetup"));
  }
});

test("a saved unapproved operation resumes review without creating another transaction", async () => {
  const h = await harness({ previous: true, firstRun: false });
  await h.receive({ action: "ready", reviewToken: h.defaults().reviewToken });
  assert.deepEqual(h.stats(), { created: 0, resumed: 1, accepted: 0 });
  assert.ok(h.messages.some(message => message.confirmationId));
});

test("expired drafts, initialized projects and unavailable selections never auto-start review", async () => {
  for (const options of [{ expired: true }, { firstRun: false }, { missing: true }]) {
    const h = await harness(options);
    assert.equal(h.defaults().reviewToken, undefined);
    await h.receive({ action: "ready" });
    assert.deepEqual(h.stats(), { created: 0, resumed: 0, accepted: 0 });
  }
});


test("selecting an existing project drops new choices before reload; a new folder retains them", async () => {
  for (const existingTarget of [false, true]) {
    const h = await harness({ preProject: true, existingTarget });
    await h.receive({ action: "chooseProject", ids: ["provider.codex"], hosts: ["provider.codex"], conversation: "Hebrew", artifact: "French" });
    assert.equal(Boolean(h.globalState.get("editorlm.pendingCapabilitySetup")), !existingTarget);
    assert.equal(Boolean(h.globalState.get("editorlm.existingProjectHandoff")), existingTarget);
    assert.deepEqual(h.stats(), { created: 0, resumed: 0, accepted: 0 });
  }
});

test("existing handoffs are consumed once, keep account/folder boundaries and clear a saved draft", async () => {
  const file = resolve("out/src/integrations/capabilityIntegration.js"), require = createRequire(file);
  const source = await readFile(file, "utf8"), start = source.indexOf("async function consumeExistingProjectHandoff("), end = source.indexOf("async function hasIncompleteCapabilitySetup", start);
  const project = resolve("handoff-existing");
  for (const kind of ["notice", "draft", "partial-draft", "other-account", "other-folder", "expired", "ordinary", "new-folder"]) {
    const values = new Map<string, any>();
    if (["draft", "partial-draft", "new-folder"].includes(kind)) values.set("draft", createPendingCapabilitySetup({ accountSubject: "a", targetProject: project, locale: "he", ids: ["provider.codex"], hosts: ["codex"], conversation: "Hebrew", artifact: "English" }));
    else if (kind !== "ordinary") values.set("notice", { accountSubject: kind === "other-account" ? "b" : "a", targetProject: kind === "other-folder" ? resolve("elsewhere") : project,
      locale: "he", createdAt: Date.now() - (kind === "expired" ? 3 * 60 * 60 * 1000 : 0) });
    let tokens = 0;
    const consume = runInNewContext(source.slice(start, end) + ";consumeExistingProjectHandoff", {
      vscode: { workspace: { workspaceFolders: [{ uri: { scheme: "file", fsPath: project } }] } },
      pendingSetupKey: "draft", existingProjectHandoffKey: "notice", node_path_1: require("node:path"),
      setupDraft_js_1: require("../capabilities/setupDraft.js"), accountIdentity_js_1: require("../gateway/accountIdentity.js"),
      setupFolder_js_1: { cloudProjectRoot: () => resolve(".test-runtime"), cloudDocumentsRoot: () => undefined, hasExistingEditorLmProject: async () => kind !== "new-folder" }, interfaceLocale_js_1: { setInterfaceLocale() {} },
      partialSetup_js_1: { readPartialSetup: async () => kind === "partial-draft" ? {} : undefined },
    });
    const context = { globalState: { get: (key: string) => values.get(key), update: async (key: string, value: any) => { values.set(key, value); } } };
    const account = { state: async () => {
      assert.notEqual(kind, "new-folder", "An empty folder must reach the retryable setup before contacting the account");
      return "active";
    }, getActiveAccessToken: async () => { tokens++; return "x." + Buffer.from('{"sub":"a"}').toString("base64url") + ".x"; } };
    assert.equal(await consume(context, account), ["notice", "draft"].includes(kind), kind);
    assert.equal(await consume(context, account), false, "No repeated notification");
    if (["notice", "draft"].includes(kind)) assert.ok(!values.get("notice") && !values.get("draft"));
    if (kind === "partial-draft" || kind === "new-folder") assert.ok(values.get("draft"), "Incomplete setup keeps its choices");
    if (kind === "ordinary") assert.equal(tokens, 0, "Ordinary opening does not introduce an account request");
  }
});

test("existing-folder startup suppresses setup; an upgrade keeps only its existing prompt", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("const welcomeTimer = setTimeout("), end = source.indexOf("context.subscriptions.push", start);
  for (const newCloud of [false, true]) for (const upgrade of [false, true]) {
    let notices = 0, setup = 0, consumed = 0;
    let startup!: Promise<void>;
    runInNewContext(source.slice(start, end), {
      installerActivationPromise: Promise.resolve(), context: {}, accountService: {}, provider: { refresh() {} }, pendingInitializationPanel: undefined,
      returningCloudProject: false, getWorkspaceRoot: () => ({fsPath:"/srv/editorlm/user/Documents/Last project"}),
      path: require("node:path"), pathExists: async () => true,
      serviceDeployment_js_1: {serviceDeployment: () => ({name:newCloud ? "credits-new-azure" : "legacy"})},
      setupFolder_js_1: { cloudProjectRoot: () => resolve(".test-runtime"), cloudDocumentsRoot: () => undefined }, process: { platform: "win32", env: {} }, node_os_1: { homedir: () => "/desktop-user" },
      capabilityIntegration_js_1: { consumeExistingProjectHandoff: async () => { consumed++; return true; } },
      showProjectUpgradeIfNeeded: async () => { assert.equal(consumed, 1, "Clear choices before the upgrade gate"); return upgrade; },
      setupResume: { start: async () => { setup++; return "none"; } }, openWelcomeIfNeeded: async () => { setup++; },
      vscode: { commands: { executeCommand: async () => {} }, window: { showInformationMessage: () => { notices++; }, showErrorMessage: (e: unknown) => assert.fail(String(e)) } },
      interfaceLocale_js_1: { getInterfaceLocale: () => "he" }, capabilityMessages_js_1: { capabilityMessage: String },
      welcome_js_1: { welcomeStartupDelayMs: 0 }, setTimeout: (fn: () => void) => { fn(); startup = new Promise(resolve => setImmediate(resolve)); },
    });
    await startup;
    assert.equal(setup, 0);
    assert.equal(notices, upgrade || newCloud ? 0 : 1);
  }
});
