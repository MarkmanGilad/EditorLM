import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { posix, resolve } from "node:path";
import test from "node:test";
import { projectLanguage } from "../src/core/languages.js";
import * as languages from "../src/ui/interfaceLocale.js";
import * as windowLocale from "../src/ui/windowLocale.js";
import * as userSetup from "../src/capabilities/userSetup.js";
import * as setupDraft from "../src/capabilities/setupDraft.js";
import type { CapabilitySetupSelection } from "../src/capabilities/manager.js";

const project = resolve(".test-runtime/automatic-project");
const providerIds = { codex: { providerId: "provider.codex" }, "claude-code": { providerId: "provider.claude-code" } };
const basePlan = { totalBytes: 0, releases: [
  { id: "editorlm.core", version: "1.0.0", assets: [], components: [{ type: "managed-skills" }, { type: "project-assets" }] },
  { id: "provider.codex", version: "1.0.0", assets: [], components: [{ type: "provider", config: { host: "codex" } }] },
  { id: "provider.claude-code", version: "1.0.0", assets: [], components: [{ type: "provider", config: { host: "claude-code" } }] },
] };

async function runStarter(options: {
  owner?: string; owned?: boolean; locale?: string; saved?: userSetup.UserSetup; display?: string;
  prior?: CapabilitySetupSelection["settings"]; retry?: CapabilitySetupSelection["settings"]; bytes?: number;
} = {}) {
  const source = await readFile(resolve("out/src/integrations/capabilityIntegration.js"), "utf8");
  const helpers = source.slice(source.indexOf("async function rememberInitialLocale("), source.indexOf("async function autoInitializeDesktopProject("));
  const starter = source.slice(source.indexOf("async function installDesktopStarter("), source.indexOf("async function startApprovedCloudStarter("));
  const preferences = new Map<string, unknown>();
  if (options.display) preferences.set(languages.interfaceLocaleKey, options.display);
  if (options.saved) preferences.set(userSetup.userSetupKey("owner"), options.saved);
  if (options.retry) preferences.set("editorlm.capabilityOperation", "original");
  const store = { get: (key: string) => preferences.get(key), update: async (key: string, value: unknown) => { preferences.set(key, value); } };
  let submitted!: CapabilitySetupSelection, chosen: string | undefined, approvals = 0, lookups = 0;
  const service = {
    failedStarterSettings: async (id: string, key: string) => {
      assert.equal(id, "original");
      assert.equal(key, "desktop-first-project-v1");
      lookups++;
      return options.retry;
    },
    installSetup: async (ids: string[], selection: CapabilitySetupSelection, key: string, replace: boolean,
      confirm: (plan: typeof basePlan) => Promise<boolean>, recover: boolean) => {
      assert.deepEqual(Array.from(ids), basePlan.releases.map(release => release.id));
      assert.deepEqual(Array.from(selection.hosts), ["codex", "claude-code"]);
      assert.equal(key, "desktop-first-project-v1");
      assert.equal(replace, false);
      assert.equal(recover, true);
      submitted = selection;
      const accepted = await confirm({ ...basePlan, totalBytes: options.bytes ?? 0 });
      if (!accepted) throw Error("not-approved");
      return { operationId: "operation" };
    },
    verifySetupWhenSettled: async () => {},
  };
  const run = runInNewContext(helpers + starter + ";installDesktopStarter", {
    process: { env: { EDITORLM_DESKTOP_SESSION_FILE: "fixture" } },
    vscode: { workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: project } }] } },
    interfaceLocale_js_1: { ...languages, getInterfaceLocale: () => options.locale ?? "en", setInterfaceLocale: (value: string) => { chosen = value; } },
    windowLocale_js_1: windowLocale, languages_js_1: { projectLanguage }, userSetup_js_1: userSetup,
    projectSettings_js_1: { readProjectSettings: async () => options.prior },
    agentHosts_js_1: { desktopStarterHosts: () => ["codex", "claude-code"], copilotAgentHost: "github-copilot" },
    agentHosts_js_2: { agentHosts: providerIds }, accountIdentity_js_1: { accessTokenSubject: () => options.owner ?? "owner" },
    usageConsent_js_1: { hasUsageConsent: async () => true, missingHostConsent: async () => [], acceptHostConsent: async () => { approvals++; } },
    capabilityService: async () => service,
  });
  await run({ globalState: store, workspaceState: store }, { getActiveAccessToken: async () => "token" },
    project, "registry", "owner", async () => options.owned !== false);
  return { preferences, settings: structuredClone(submitted.settings), chosen, approvals, lookups };
}

test("the native starter defaults to English, keeps explicit choices and uses only the approved free base tools", async () => {
  const fresh = await runStarter();
  assert.equal(fresh.chosen, "en");
  assert.equal(fresh.approvals, 1);
  assert.deepEqual(fresh.settings, { conversation: "English", artifact: "English", ocrLanguages: ["auto"] });
  assert.equal(fresh.preferences.has(languages.interfaceLocaleKey), false);
  assert.equal(fresh.preferences.get(languages.initialInterfaceLocaleKey), "en");
  for (const display of languages.locales) {
    const starter = await runStarter({ display });
    assert.equal(starter.chosen, display);
    assert.equal(starter.preferences.has(languages.initialInterfaceLocaleKey), false);
    assert.deepEqual(starter.settings, { conversation: projectLanguage(display), artifact: projectLanguage(display), ocrLanguages: ["auto"] });
  }
  await assert.rejects(runStarter({ owner: "another" }), /capability_consent_required/);
  await assert.rejects(runStarter({ owned: false }), /capability_consent_required/);
  await assert.rejects(runStarter({ bytes: 1 }), /not-approved/);
});

test("desktop starter retry uses its failed language defaults unless the project or account already has choices", async () => {
  const retry: CapabilitySetupSelection["settings"] = { conversation: "French", artifact: "Arabic", ocrLanguages: ["auto"] };
  const recovered = await runStarter({ display: "es", retry });
  assert.equal(recovered.lookups, 1);
  assert.equal(recovered.chosen, "es");
  assert.deepEqual(recovered.settings, retry);
  const saved = userSetup.createUserSetup({ accountSubject: "owner", locale: "ar", ids: ["editorlm.core"],
    hosts: [], conversation: "Hebrew", artifact: "English" });
  const personal = await runStarter({ saved, retry: recovered.settings });
  assert.equal(personal.lookups, 0);
  assert.equal(personal.chosen, "ar");
  assert.deepEqual(personal.settings, { conversation: "Hebrew", artifact: "English", ocrLanguages: ["auto"] });
  const prior: CapabilitySetupSelection["settings"] = { conversation: "Spanish", artifact: "Arabic", ocrLanguages: ["fra"] };
  const existing = await runStarter({ saved, display: "fr", prior, retry: recovered.settings });
  assert.equal(existing.lookups, 0);
  assert.equal(existing.chosen, "fr");
  assert.deepEqual(existing.settings, prior);
});

async function run(options: { saved?: Record<string, unknown>; approved?: boolean; files?: string[]; missingConsent?: boolean;
  entry?: string; local?: string; accountLocale?: string; displayDuringSetup?: string; pending?: setupDraft.PendingCapabilitySetup;
  beforeApproval?: (state: Map<string, unknown>) => void;
  plan?: typeof basePlan; priorOperation?: boolean; selectedHosts?: string[]; incompleteShell?: boolean; accountState?: string; disconnected?: boolean } = {}) {
  const source = await readFile(resolve("out/src/integrations/capabilityIntegration.js"), "utf8");
  const start = source.indexOf("async function rememberInitialLocale("), end = source.indexOf("async function openFolderWithSavedSetup(", start);
  assert.ok(start >= 0 && end > start);
  const actions: string[] = [];
  let selection: any, requested: string[] = [], accepted = false;
  const plan = options.plan ?? basePlan;
  const service = {
    installSetup: async (ids: string[], setup: unknown, _key: string, _replace: boolean, confirm: (plan: typeof basePlan) => Promise<boolean>) => {
      requested = ids; selection = setup;
      options.beforeApproval?.(values);
      accepted = await confirm(plan); return { operationId: "operation" };
    },
    verifySetupWhenSettled: async () => {
      if (!accepted) throw Error("cancelled");
      if (options.displayDuringSetup) values.set(languages.interfaceLocaleKey, options.displayDuringSetup);
    },
  };
  const values = new Map<string, unknown>();
  if (options.pending) values.set("pending", options.pending);
  if (options.accountLocale) values.set(userSetup.userSetupKey("owner") + ".display", options.accountLocale);
  if (options.local) values.set(languages.interfaceLocaleKey, options.local);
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
    languages_js_1: { projectLanguage }, windowLocale_js_1: windowLocale,
    setupDraft_js_1: setupDraft,
    interfaceLocale_js_1: { ...languages, getInterfaceLocale: () => options.entry ?? "en", setInterfaceLocale: (locale: string) => actions.push(`locale:${locale}`) },
    userSetup_js_1: { ...userSetup, readAccountLocale: () => options.accountLocale, canReuseUserSetupApproval: () => options.approved === true },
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
  assert.deepEqual(Array.from(result.selection.settings.ocrLanguages), ["auto"]);
  assert.ok(result.accepted);
  assert.deepEqual(result.actions, ["locale:en", "sidebar", "agents", "workbench.view.explorer", "workbench.files.action.focusFilesExplorer"]);
});

test("new desktop projects keep the selected display independent of saved chat, writing and scan choices", async () => {
  for (const entry of languages.locales) {
    const initial = await run({ entry });
    assert.equal(initial.result, "completed");
    assert.equal(initial.values.get(languages.initialInterfaceLocaleKey), entry);
    assert.equal(initial.values.has(languages.interfaceLocaleKey), false);
    assert.equal(initial.selection.settings.conversation, projectLanguage(entry));
    assert.equal(initial.selection.settings.artifact, projectLanguage(entry));
    assert.deepEqual(Array.from(initial.selection.settings.ocrLanguages), ["auto"]);
    const refused = await run({ entry, missingConsent: true });
    assert.equal(refused.values.has(languages.initialInterfaceLocaleKey), false);
  }
  const saved = { accountSubject: "owner", locale: "he", ids: basePlan.releases.map(r => r.id),
    hosts: ["codex", "claude-code"], conversation: "Arabic", artifact: "French" };
  const personal = await run({ saved, accountLocale: "es", entry: "he" });
  assert.equal(personal.values.get(languages.initialInterfaceLocaleKey), "es");
  assert.equal(personal.selection.settings.conversation, "Arabic");
  assert.equal(personal.selection.settings.artifact, "French");
  const projectChoice = await run({ saved, local: "fr", accountLocale: "es", entry: "he" });
  assert.equal(projectChoice.values.has(languages.initialInterfaceLocaleKey), false);
  assert.equal(projectChoice.values.get(languages.interfaceLocaleKey), "fr");
  assert.equal(projectChoice.actions[0], "locale:fr");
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

test("a targeted edited draft cannot be replaced by old account defaults or treated as approval", async () => {
  const saved = userSetup.createUserSetup({ accountSubject: "owner", locale: "he", ids: basePlan.releases.map(r => r.id),
    hosts: ["codex", "claude-code"], conversation: "English", artifact: "Hebrew" });
  const handoff = { ...saved, targetProject: project };
  const matching = await run({ saved: { ...saved }, pending: setupDraft.createPendingCapabilitySetup(handoff) });
  assert.equal(matching.result, "completed");
  assert.equal(matching.values.get("pending"), undefined);
  const switched = await run({ saved: { ...saved }, accountLocale: "fr",
    pending: setupDraft.createPendingCapabilitySetup({ ...handoff, locale: "fr" }) });
  assert.equal(switched.result, "completed");
  assert.equal(switched.actions[0], "locale:fr");
  assert.equal(switched.values.get("pending"), undefined);
  for (const fields of [{ conversation: "Arabic" }, { artifact: "Spanish" }, { locale: "fr" }] as const) {
    const pending = setupDraft.createPendingCapabilitySetup({ ...handoff, ...fields });
    const fresh = await run({ saved: { ...saved }, pending });
    assert.equal(fresh.result, "needs_settings");
    assert.equal(fresh.values.get("pending"), pending);
    assert.equal(fresh.preparationCount, 0);
    const noDefaults = await run({ pending });
    assert.equal(noDefaults.result, "needs_settings");
    assert.equal(noDefaults.preparationCount, 0);
    const elsewhere = setupDraft.createPendingCapabilitySetup({ ...pending, targetProject: resolve("another-folder") });
    const unrelated = await run({ saved: { ...saved }, pending: elsewhere });
    assert.equal(unrelated.result, "completed");
    assert.equal(unrelated.values.get("pending"), elsewhere);
  }
});

test("a changed targeted draft, approval or workspace preference halts stale automatic setup before approval", async () => {
  const saved = userSetup.createUserSetup({ accountSubject: "owner", locale: "he", ids: basePlan.releases.map(r => r.id),
    hosts: ["codex", "claude-code"], conversation: "English", artifact: "Hebrew" });
  const pending = setupDraft.createPendingCapabilitySetup({ ...saved, targetProject: project });
  for (const field of ["draft","account","local","personal"]) {
    const result = await run({saved:{...saved}, pending, beforeApproval: state => {
      if (field === "draft") state.set("pending", {...pending, artifact:"Arabic"});
      if (field === "account") state.set(userSetup.userSetupKey("owner") + ".display","fr");
      if (field === "local") state.set(languages.interfaceLocaleKey,"ar");
      if (field === "personal") state.set(userSetup.userSetupKey("owner"), {...saved, artifact:"Arabic"});
    }});
    assert.equal(result.result,"needs_settings",field);
    assert.equal(result.accepted,false,field);
    assert.ok(result.values.has("pending"));
    assert.equal(result.actions.includes("agents"),false);
  }
});

test("a deliberate display change while preparing an empty project survives completion", async () => {
  const result = await run({ entry: "es", displayDuringSetup: "ar" });
  assert.equal(result.result, "completed");
  assert.equal(result.actions[0], "locale:ar");
  assert.equal(result.values.has(languages.initialInterfaceLocaleKey), false);
  assert.equal(result.selection.settings.conversation, "Spanish");
  assert.equal(result.selection.settings.artifact, "Spanish");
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
      createUserSetup: userSetup.createUserSetup,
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
  assert.equal(stored.size, 0, "Reading an existing project cannot establish a durable default");
});

test("display preferences are local and account-bound, without re-signing package approval", async () => {
  const source = await readFile(resolve("out/src/integrations/capabilityIntegration.js"), "utf8");
  const start = source.indexOf("async function saveDesktopLocalePreference("), end = source.indexOf("async function autoInitializeDesktopProject(", start);
  assert.ok(start >= 0 && end > start);
  const saved = { accountSubject: "owner", locale: "en" as const, ids: ["editorlm.core", "provider.codex"],
    hosts: ["codex" as const], conversation: "English", artifact: "English" };
  const releases = saved.ids.map(id => ({ id, version: "1.0.0" }));
  const values = new Map<string, unknown>();
  const store = { get: <T>(key: string) => values.get(key) as T | undefined,
    update: async (key: string, value: unknown) => { values.set(key, value); } };
  await userSetup.approveUserSetup(store, saved, releases);
  const original = structuredClone(values.get(userSetup.userSetupKey("owner")));
  const update = runInNewContext(source.slice(start, end) + ";saveDesktopLocalePreference", {
    process: { env: { EDITORLM_DESKTOP_SESSION_FILE: "desktop-session" } },
    userSetup_js_1: userSetup,
  });
  assert.equal(userSetup.readAccountLocale(store, "owner"), "en");
  await update({ globalState: store }, "owner", "ar");
  assert.equal(userSetup.readAccountLocale(store, "owner"), "ar");
  assert.equal(userSetup.readAccountLocale(store, "other"), undefined);
  assert.deepEqual(values.get(userSetup.userSetupKey("owner")), original);
  const previous = userSetup.readUserSetup(original, "owner");
  assert.equal(userSetup.canReuseUserSetupApproval(previous, saved, releases), true);
  assert.equal(userSetup.canReuseUserSetupApproval(previous, { ...saved, locale: "ar" }, releases), false);
});
