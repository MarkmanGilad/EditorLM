import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { posix, resolve } from "node:path";
import test from "node:test";
import { projectLanguage, setupOcrLanguages } from "../src/core/languages.js";

const project = resolve(".test-runtime/automatic-project");
const providerIds = { codex: { providerId: "provider.codex" }, "claude-code": { providerId: "provider.claude-code" } };
const basePlan = { totalBytes: 0, releases: [
  { id: "editorlm.core", version: "1.0.0", assets: [], components: [{ type: "managed-skills" }, { type: "project-assets" }] },
  { id: "provider.codex", version: "1.0.0", assets: [], components: [{ type: "provider", config: { host: "codex" } }] },
  { id: "provider.claude-code", version: "1.0.0", assets: [], components: [{ type: "provider", config: { host: "claude-code" } }] },
] };

async function run(options: { saved?: Record<string, unknown>; approved?: boolean; files?: string[]; missingConsent?: boolean;
  plan?: typeof basePlan; priorOperation?: boolean; selectedHosts?: string[]; incompleteShell?: boolean; accountState?: string; disconnected?: boolean } = {}) {
  const source = await readFile(resolve("out/src/integrations/capabilityIntegration.js"), "utf8");
  const start = source.indexOf("async function autoInitializeDesktopProject("), end = source.indexOf("async function openFolderWithSavedSetup(", start);
  assert.ok(start >= 0 && end > start);
  const actions: string[] = [];
  let selection: any, requested: string[] = [], accepted = false;
  const plan = options.plan ?? basePlan;
  const service = {
    installSetup: async (ids: string[], setup: unknown, _key: string, _replace: boolean, confirm: (plan: typeof basePlan) => Promise<boolean>) => {
      requested = ids; selection = setup; accepted = await confirm(plan); return { operationId: "operation" };
    },
    verifySetupWhenSettled: async () => { if (!accepted) throw Error("cancelled"); },
  };
  const values = new Map<string, unknown>();
  if (options.priorOperation) values.set("editorlm.capabilityOperation", "previous-operation");
  const store = { get: (key: string) => values.get(key), update: async (key: string, value: unknown) => { values.set(key, value); } };
  const vscode = { workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: project } }] },
    commands: { executeCommand: async (command: string) => { actions.push(command); } } };
  const runAutomatic = runInNewContext(source.slice(start, end) + ";autoInitializeDesktopProject", {
    fs: { readdir: async () => (options.files ?? []).map(name => ({name,isFile:()=>true})) }, vscode, process: { platform: "win32", env: { EDITORLM_DESKTOP_SESSION_FILE: "desktop-session" } }, console,
    activeCapabilityPanel: undefined, pendingSetupKey: "pending", node_os_1: { homedir: () => "/srv/editorlm/user" },
    node_crypto_1: { randomUUID: () => "unique-operation" },
    setupFolder_js_1: { prepareSetupFolder: async () => project,
      hasExistingEditorLmProject: async () => false, hasDesktopProjectShell: async () => !options.incompleteShell },
    desktopSession_js_1: { noteDesktopIssue: (code:string) => actions.push(code) },
    accountIdentity_js_1: { accessTokenSubject: () => "owner" },
    agentHosts_js_1: { desktopStarterHosts: () => ["codex", "claude-code"], desktopAgentSelected: (host: string) => !options.selectedHosts || options.selectedHosts.includes(host) },
    agentHosts_js_2: { agentHosts: providerIds },
    usageConsent_js_1: { hasUsageConsent: async () => true, missingHostConsent: async () => options.missingConsent ? ["codex"] : [] },
    languages_js_1: { projectLanguage, setupOcrLanguages },
    setupDraft_js_1: { readPendingCapabilitySetup: () => undefined },
    interfaceLocale_js_1: { setInterfaceLocale: (locale: string) => actions.push(`locale:${locale}`) },
    userSetup_js_1: { canReuseUserSetupApproval: () => options.approved === true },
    savedUserSetupForSubject: async (_context: unknown, subject: string) => {
      assert.equal(subject, "owner");
      return options.saved;
    },
    capabilityService: async () => service,
    capabilityGateway: async () => ({ catalog: async () => [] }),
    revealEditorLmSidebar: async () => { actions.push("sidebar"); },
    showInstalledAgents: async () => { actions.push("agents"); },
  });
  let preparationCount = 0;
  const result = await runAutomatic({ globalState: store, workspaceState: store },
    { state: async () => options.accountState ?? "active", getActiveAccessToken: async () => {
      if (options.disconnected) throw Error("editorlm_desktop_session_unavailable");
      return "owner-token";
    } }, project, "registry", () => { preparationCount++; });
  return { result, requested, selection, actions, accepted, values, preparationCount };
}

test("a saved multi-agent setup cannot silently expand a narrower desktop selection", async () => {
  const saved = { accountSubject: "owner", hosts: ["codex", "claude-code"], ids: basePlan.releases.map(item => item.id) };
  const result = await run({ saved, approved: true, selectedHosts: ["codex"] });
  assert.equal(result.result, "needs_settings");
  assert.equal(result.preparationCount, 0);
  assert.deepEqual(saved.hosts, ["codex", "claude-code"]);
});

test("only an eligible empty desktop folder takes over the trust tab for automatic preparation", async () => {
  assert.equal((await run({})).preparationCount, 1);
  assert.equal((await run({ files: ["notes.md"] })).preparationCount, 0);
  assert.equal((await run({ disconnected: true })).preparationCount, 0);
});

test("a desktop session still connecting at the second check retries without installing or resetting choices", async () => {
  for (const accountState of ["unavailable", "signed-out", "suspended"]) {
    const setup = await run({ accountState });
    assert.equal(setup.result, accountState === "suspended" ? "needs_settings" : "retry");
    assert.deepEqual(setup.requested, []);
    assert.deepEqual(setup.actions, []);
    assert.equal(setup.values.size, 0);
  }
  const interrupted = await run({ disconnected: true });
  assert.equal(interrupted.result, "retry");
  assert.deepEqual(interrupted.requested, []);
  assert.deepEqual(interrupted.actions, []);
  assert.equal(interrupted.values.size, 0);
});

test("a completed operation with missing project folders never closes the setup surface as ready", async () => {
  const runResult = await run({incompleteShell:true});
  assert.equal(runResult.result,"needs_settings");
  assert.deepEqual(runResult.actions, ["project_setup_failed"]);
});

test("an empty new desktop project initializes in English without opening Settings", async () => {
  const result = await run();
  assert.equal(result.result, "completed");
  assert.deepEqual(Array.from(result.requested), ["editorlm.core", "provider.codex", "provider.claude-code"]);
  assert.equal(result.selection.settings.conversation, "English");
  assert.equal(result.selection.settings.artifact, "English");
  assert.ok(result.accepted);
  assert.deepEqual(result.actions, ["locale:en", "sidebar", "agents", "workbench.view.explorer", "workbench.files.action.focusFilesExplorer"]);
});

test("saved languages and approved packages apply automatically; changed approval returns to Settings", async () => {
  const languagesOnly = await run({ saved: { accountSubject: "owner", locale: "he",
    ids: ["editorlm.core", "provider.codex", "provider.claude-code"], hosts: ["codex", "claude-code"],
    conversation: "Hebrew", artifact: "French" } });
  assert.equal(languagesOnly.result, "completed");
  assert.equal(languagesOnly.selection.settings.conversation, "Hebrew");
  assert.equal(languagesOnly.selection.settings.artifact, "French");
  const saved = { accountSubject: "owner", locale: "he", ids: ["editorlm.core", "provider.codex", "medical.il-disability"],
    hosts: ["codex"], conversation: "Hebrew", artifact: "French" };
  const plan = { totalBytes: 100, releases: [basePlan.releases[0], basePlan.releases[1],
    { id: "medical.il-disability", version: "1.0.0", assets: [{ size: 100 }], components: [{ type: "managed-data" }] }] } as typeof basePlan;
  const allowed = await run({ saved, approved: true, plan });
  assert.equal(allowed.result, "completed");
  assert.equal(allowed.selection.settings.conversation, "Hebrew");
  assert.equal(allowed.selection.settings.artifact, "French");
  const changed = await run({ saved, approved: false, plan });
  assert.equal(changed.result, "needs_settings");
  assert.equal(changed.accepted, false);
  assert.ok(!changed.actions.includes("agents"));
});

test("a populated folder or missing host consent never starts automatic setup", async () => {
  assert.equal((await run({files:["desktop.ini","Thumbs.db",".DS_Store"]})).result,"completed");
  assert.equal((await run({ files: ["notes.txt"] })).result, "needs_settings");
  const blocked = await run({ missingConsent: true });
  assert.equal(blocked.result, "needs_settings");
  assert.deepEqual(blocked.requested, []);
  const interrupted = await run({ priorOperation: true });
  assert.equal(interrupted.result, "needs_settings");
  assert.deepEqual(interrupted.requested, []);
  const changedPlan = { ...basePlan, releases: [
    { ...basePlan.releases[0], components: [{ type: "managed-data" }] }, ...basePlan.releases.slice(1),
  ] };
  const changed = await run({ plan: changedPlan });
  assert.equal(changed.result, "needs_settings");
  assert.equal(changed.accepted, false);
});

test("New Project routes desktop to the native folder picker and retains cloud setup", async () => {
  const source = await readFile(resolve("out/src/extension.js"), "utf8");
  const start = source.indexOf('registerCommand("editorlm.newProject"'), end = source.indexOf('registerCommand("editorlm.manageCapabilities"', start);
  assert.ok(start >= 0 && end > start);
  const command = source.slice(start, end);
  assert.match(command, /EDITORLM_DESKTOP_SESSION_FILE[\s\S]*openFolderWithSavedSetup[\s\S]*openEditorLmProjectFolder/);
  assert.match(command, /else\s+await [\s\S]*openCapabilitySetup/);
});

test("project readiness stays closed until the core capability finishes", async () => {
  const source = await readFile(resolve("out/src/extension.js"), "utf8");
  const start = source.indexOf("async function getInitializationSnapshot("), end = source.indexOf("async function pathExists(", start);
  assert.ok(start >= 0 && end > start);
  for (const [state, ready] of [
    [undefined, false],
    [{ enabled: {}, pendingReload: false }, false],
    [{ enabled: { "editorlm.core": { version: "1.0.0" } }, pendingReload: true }, false],
    [{ enabled: { "editorlm.core": { version: "1.0.0" } }, pendingReload: false }, true],
  ] as const) {
    const snapshot = runInNewContext(source.slice(start, end) + ";getInitializationSnapshot", {
      getWorkspaceRoot: () => ({ fsPath: project }), path: { join: posix.join }, pathExists: async () => true,
      setupFolder_js_1: { hasDesktopProjectShell: async () => true },
      projectState_js_1: { readProjectCapabilitiesOptional: async () => state },
      process: { env: { EDITORLM_DESKTOP_SESSION_FILE: "desktop-session" } },
    });
    assert.equal((await snapshot()).initialized, ready);
  }
});

test("desktop New Project reads the current account's changed language choices", async () => {
  const source = await readFile(resolve("out/src/integrations/capabilityIntegration.js"), "utf8");
  const start = source.indexOf("async function savedUserSetup("), end = source.indexOf("async function autoInitializeDesktopProject(", start);
  assert.ok(start >= 0 && end > start);
  const stored = new Map<string, unknown>();
  const read = runInNewContext(source.slice(start, end) + ";savedUserSetup", {
    process: { platform: "win32", env: { EDITORLM_DESKTOP_SESSION_FILE: "desktop-session" } },
    node_os_1: { homedir: () => "C:/Users/test" },
    setupFolder_js_1: { cloudDocumentsRoot: () => undefined },
    pendingSetupKey: "pending",
    accountIdentity_js_1: { accessTokenSubject: () => "owner" },
    userSetup_js_1: {
      userSetupKey: (subject: string) => `preferences:${subject}`,
      readUserSetup: (value: unknown) => value,
      saveUserSetup: async (_store: unknown, value: unknown) => { stored.set("preferences:owner", value); return value; },
    },
    setupDraft_js_1: { readPendingCapabilitySetup: () => undefined },
    vscode: { workspace: { workspaceFolders: [{ uri: { scheme: "file", fsPath: project } }] } },
    setupDefaults_js_1: { readCapabilitySetupDefaults: async () => ({ maintenance: true,
      ids: ["editorlm.core", "provider.codex"], conversation: "Hebrew", artifact: "French" }) },
    agentHosts_js_2: { agentHostIds: ["codex"], agentHosts: { codex: { providerId: "provider.codex" } } },
    interfaceLocale_js_1: { getInterfaceLocale: () => "he" },
  });
  const choice = await read({ globalState: { get: (key: string) => stored.get(key) } },
    { state: async () => "active", getActiveAccessToken: async () => "token" });
  assert.equal(choice.conversation, "Hebrew");
  assert.equal(choice.artifact, "French");
  assert.equal(choice.locale, "he");
  assert.deepEqual(Array.from(choice.hosts), ["codex"]);
});

test("desktop interface language becomes the next project default without changing package approval", async () => {
  const source = await readFile(resolve("out/src/integrations/capabilityIntegration.js"), "utf8");
  const start = source.indexOf("async function saveDesktopLocalePreference("), end = source.indexOf("async function autoInitializeDesktopProject(", start);
  assert.ok(start >= 0 && end > start);
  const saved = { accountSubject: "owner", locale: "en", ids: ["editorlm.core", "provider.codex"],
    hosts: ["codex"], conversation: "English", artifact: "English",
    approval: { releases: [{ id: "editorlm.core", version: "1.0.0" }, { id: "provider.codex", version: "1.0.0" }] } };
  let written: any, releases: any;
  const update = runInNewContext(source.slice(start, end) + ";saveDesktopLocalePreference", {
    process: { env: { EDITORLM_DESKTOP_SESSION_FILE: "desktop-session" } },
    savedUserSetup: async () => saved,
    userSetup_js_1: { approveUserSetup: async (_store: unknown, choice: unknown, approved: unknown) => { written = choice; releases = approved; },
      saveUserSetup: async () => assert.fail("Existing approval must remain tied to the same releases") },
  });
  await update({ globalState: {} }, {}, "he");
  assert.equal(written.locale, "he");
  assert.equal(written.accountSubject, "owner");
  assert.deepEqual(JSON.parse(JSON.stringify(releases)), saved.approval.releases);
});
