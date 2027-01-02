import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { createPendingCapabilitySetup } from "../src/capabilities/setupDraft.js";
import * as userSetup from "../src/capabilities/userSetup.js";
import * as language from "../src/ui/interfaceLocale.js";
import * as windowLocale from "../src/ui/windowLocale.js";
import { setupText } from "../src/ui/setupMessages.js";
import { desktopText } from "../src/ui/desktopMessages.js";
import { setupRecognitionLanguages, usesCloudOcr } from "../src/capabilities/setupDefaults.js";

test("the native folder picker cannot replace a newer draft, account choice or handoff", async () => {
  const source = await readFile(resolve("out/src/integrations/capabilityIntegration.js"), "utf8");
  const start = source.indexOf("async function openFolderWithSavedSetup(");
  const end = source.indexOf("async function hasPendingCapabilitySetup(", start);
  const saved = userSetup.createUserSetup({accountSubject:"owner", locale:"fr", ids:["provider.codex"],
    hosts:["codex"], conversation:"Arabic", artifact:"French"});
  const project = resolve("native-target");
  for (const change of ["none", "draft", "notice", "session", "choice"]) {
    const values = new Map<string, any>([[userSetup.userSetupKey("owner"), saved]]);
    const globalState = { get: (key: string) => values.get(key), update: async (key: string, value: any) => { values.set(key,value); } };
    const account = { displaySessionRevision: 1, getActiveAccessToken: async () => "fixture" };
    const open = runInNewContext(source.slice(start,end) + ";openFolderWithSavedSetup", {
      savedUserSetup: async () => saved, pendingSetupKey:"draft", existingProjectHandoffKey:"notice",
      accountIdentity_js_1:{accessTokenSubject:() => "owner"}, userSetup_js_1:userSetup,
      setupDraft_js_1:{createPendingCapabilitySetup}, setupFolder_js_1:{hasExistingEditorLmProject:async () => false}
    });
    const pick = () => open({globalState},account,async (beforeOpen: (project: string) => Promise<void>) => {
      if (change === "session") account.displaySessionRevision++;
      if (change === "choice") values.set(userSetup.userSetupKey("owner"),{...saved,artifact:"Arabic"});
      if (change === "draft" || change === "notice") values.set(change,{accountSubject:"other"});
      await beforeOpen(project);
      return true;
    });
    if (change === "none") {
      assert.equal(await pick(),true);
      assert.equal(values.get("draft").targetProject,project);
      assert.equal(values.get("draft").locale,"fr");
    } else {
      await assert.rejects(pick,/capability_(account|project)_changed/);
      assert.equal(values.get("draft")?.accountSubject,change === "draft" ? "other" : undefined);
      assert.equal(values.get("notice")?.accountSubject,change === "notice" ? "other" : undefined);
    }
  }
});

test("native folder opening restores unapproved choices for review only in a new account-matching project", async () => {
  const source = await readFile(resolve("out/src/integrations/capabilityIntegration.js"), "utf8");
  const start = source.indexOf("async function hasPendingCapabilitySetup(");
  const end = source.indexOf("async function consumeExistingProjectHandoff(", start);
  const project = resolve(".test-runtime/native-open-project");
  for (const scenario of ["new", "existing", "partial", "other-account", "multiple", "outside-root", "foreign-draft", "newer-draft"]) {
    const values = new Map<string, unknown>();
    values.set(userSetup.userSetupKey("account-1"), userSetup.createUserSetup({ accountSubject: scenario === "other-account" ? "account-2" : "account-1",
      locale: "he", ids: ["editorlm.core", "provider.codex"], hosts: ["codex"], conversation: "Hebrew", artifact: "French" }));
    const other = createPendingCapabilitySetup({accountSubject:"account-2", targetProject:project, locale:"ar", ids:["provider.codex"],
      hosts:["codex"], conversation:"Arabic",artifact:"Spanish"});
    if (scenario === "foreign-draft") values.set("pending",other);
    const folder = { uri: { scheme: "file", fsPath: project } };
    const resume = runInNewContext(source.slice(start, end) + ";hasPendingCapabilitySetup", {
      vscode: { workspace: { workspaceFolders: scenario === "multiple" ? [folder, folder] : [folder] } },
      process, pendingSetupKey: "pending", node_os_1: { homedir: () => resolve(".test-runtime") },
      accountIdentity_js_1: { accessTokenSubject: () => "account-1" }, userSetup_js_1: userSetup,
      setupDraft_js_1: { readPendingCapabilitySetup: () => undefined, createPendingCapabilitySetup },
      setupFolder_js_1: { cloudProjectRoot: () => resolve(".test-runtime"), cloudDocumentsRoot: () => resolve(".test-runtime"), prepareSetupFolder: async () => {
        if (scenario === "outside-root") throw Error("project_folder_invalid");
        if (scenario === "newer-draft") values.set("pending",other);
      } },
      setupDefaults_js_1: { readCapabilitySetupDefaults: async () => ({ firstRun: scenario !== "existing", incompleteSetup: scenario === "partial" }) },
    });
    const run = () => resume({ globalState: { get: (key: string) => values.get(key), update: async (key: string, value: unknown) => { values.set(key, value); } } },
      { state: async () => "active", getActiveAccessToken: async () => "fixture" });
    if (scenario === "outside-root") await assert.rejects(run, /project_folder_invalid/);
    else assert.equal(await run(), scenario === "new", scenario);
    const pending = values.get("pending") as ReturnType<typeof createPendingCapabilitySetup> | undefined;
    if (scenario === "foreign-draft" || scenario === "newer-draft") { assert.equal(pending, other); continue; }
    assert.equal(Boolean(pending), scenario === "new");
    if (pending) { assert.equal(pending.targetProject, project); assert.equal(pending.conversation, "Hebrew"); assert.equal("approval" in pending, false); }
  }
});

async function harness(options: { previous?: boolean; expired?: boolean; firstRun?: boolean; missing?: boolean; preProject?: boolean; existingTarget?: boolean; newProject?: boolean; desktop?: boolean; changedPlan?: boolean; missingHostConsent?: boolean; initialDisplay?: string; ocrLanguages?: string[];
  changedDuringLoad?: boolean; changedDuringHandoff?: boolean; accountLocale?: string; initialWorkspace?: string;
  beforeState?: () => Promise<void>; beforeOrderRead?: () => Promise<void>; beforeOrderWrite?: () => Promise<void>; afterOrderWrite?: () => void;
  delayConfirmation?: boolean; blockWrite?: (key: string) => Promise<void>; startup?: boolean } = {}) {
  const file = resolve("out/src/integrations/capabilityIntegration.js");
  const require = createRequire(file);
  const source = await readFile(file, "utf8");
  const project = resolve(".test-runtime/review-project");
  let subject = "account-1", receive!: (message: any) => Promise<void>, defaults: any;
  const messages: any[] = [];
  let current = options.initialDisplay ?? "he", changed = () => {}, tokenCalls = 0, catalogLoads = 0, session = 1;
  const display = (locale: string) => { current = locale; changed(); };
  let rendered: string | undefined, submittedSettings: any;
  const globalState = new Map<string, any>();
  const workspaceState = new Map<string, any>();
  if (options.initialWorkspace) workspaceState.set(language.initialInterfaceLocaleKey, options.initialWorkspace);
  const draft = createPendingCapabilitySetup({ accountSubject: subject, targetProject: project, locale: "he", ids: ["provider.codex"], hosts: ["codex"], conversation: "Hebrew", artifact: "French" }, options.expired ? Date.now() - 3 * 60 * 60 * 1000 : Date.now());
  globalState.set("editorlm.pendingCapabilitySetup",options.preProject ? {...draft,targetProject:undefined} : draft);
  if (options.accountLocale) globalState.set(userSetup.userSetupKey(subject) + ".display", options.accountLocale);
  let created = 0, resumed = 0, accepted = 0, sessionReads = 0, preferenceReads = 0;
  const operation = { operationId: "existing", state: "awaiting_confirmation", requested: [{ id: "provider.codex" }], setup: { hosts: ["codex"], settings: { conversation: "Hebrew", artifact: "French" } } };
  if (options.previous) workspaceState.set("editorlm.capabilityOperation", "existing");
  const catalog = options.missing ? [] : [...(options.desktop ? [{ id: "editorlm.core", version: "2.3.5", category: "core", components: [] }] : []),
    ...(options.startup ? [{ id: "provider.claude-code", version: "1.2.0", category:"provider", components:[] }] : []),
    { id: "provider.codex", version: "1.4.0", category: "provider", components: [] }];
  const plan = options.desktop ? { releases: [{ id: "editorlm.core", version: options.changedPlan ? "2.3.6" : "2.3.5" },
    { id: "provider.codex", version: "1.4.0" }] } : {};
  const waiting: (() => Promise<void>)[] = [];
  const scheduleConfirmation = (ask: any, setup = operation.setup) => {
    const run = async () => { if (await ask(plan, setup)) accepted++; };
    if (options.delayConfirmation) waiting.push(run);
    else void run();
    return operation;
  };
  const service = {
    installSetup: async (_ids: string[], setup: any, _key: string, _replace: boolean, ask?: any) => {
      created++; submittedSettings = setup; return scheduleConfirmation(ask, setup);
    },
    resumeSetup: async (_id: string, ask: any) => { resumed++; return scheduleConfirmation(ask); },
    dispatch: async (request: any) => { assert.notEqual(request.action, "resume"); return operation; } };
  const state = (map: Map<string, any>) => ({ get: (key: string) => map.get(key), update: async (key: string, value: any) => {
    if (options.blockWrite) await options.blockWrite(key);
    map.set(key, value);
  } });
  const startupSaves: string[][] = [];
  let first = "azure", visible = true, reopenCount = 0, disposed = () => {};
  let launch!: () => Promise<void>;
  const writes: string[] = [];
  const vscode = { env: { uiKind: 1 }, UIKind: { Web: 2 }, ViewColumn: { Active: 1 }, workspace: { isTrusted: true, workspaceFolders: options.preProject ? [] : [{ uri: { scheme: "file", fsPath: project } }] },
    commands: { executeCommand: async (command: string, ...args: unknown[]) => {
      assert.equal(command, "editorlm.manageCapabilities");
      assert.equal(args.length, 0);
      reopenCount++;
      await launch();
    } },
    window: { createWebviewPanel: () => ({ title: "", get visible() { return visible; }, get active() { return visible; }, webview: { html: "", postMessage: async (message: any) => { messages.push(message); }, onDidReceiveMessage: (fn: any) => { receive = fn; } }, onDidDispose(fn: () => void) { disposed = fn; }, dispose() { disposed(); } }) } };
  const pureModules = ["transcription/transcriptModel", "core/agentHosts", "core/languages", "capabilities/setupDraft", "capabilities/userSetup", "capabilities/contracts", "gateway/accountIdentity"];
  const env: Record<string, any> = { vscode, Buffer, process: options.desktop ? { ...process, env: { ...process.env, EDITORLM_DESKTOP_SESSION_FILE: "test-session", EDITORLM_DESKTOP_AGENT_PREFERENCES: options.startup ? "1" : undefined } } : process, console, Error, Set, activeCapabilityPanel: undefined, pendingSetupKey: "editorlm.pendingCapabilitySetup", existingProjectHandoffKey: "editorlm.existingProjectHandoff", capabilityGateway: async () => ({ catalog: async () => catalog }), capabilityService: async () => service,
    savedUserSetupForSubject: async () => options.newProject ? {locale: "he", ids: ["provider.codex"], conversation: "Hebrew", artifact: "French"} : undefined, revealCapabilitySetup: () => false, setInterval: () => 1, clearInterval() {}, activeSetupStates: [],
    node_crypto_1: require("node:crypto"), node_os_1: require("node:os"), partialSetup_js_1: { readPartialSetup: async () => undefined }, projectMigrationGate_js_1: { assertProjectMigrationReady: async () => {} },
    transcriptionSettings_js_1: {
      readTranscriptionSettings: async (root: string) => {
        assert.equal(root, project);
        const defaultProvider = first;
        if (preferenceReads++) await options.beforeOrderRead?.();
        return { defaultProvider };
      },
      setDefaultTranscriptionProvider: async (root: string, provider: string, previous: string, current: () => boolean) => {
        assert.equal(root, project);
        if (options.beforeOrderWrite) await options.beforeOrderWrite();
        if (first !== previous || !current()) throw Error("transcription_preference_changed");
        first = provider;
        writes.push(first);
        options.afterOrderWrite?.();
      },
    },
    interfaceLocale_js_1: { ...language, getInterfaceLocale: () => current, setInterfaceLocale: display,
      onInterfaceLocaleChanged: (listener: () => void) => { changed = listener; return { dispose() {} }; } },
    desktopSession_js_1: { desktopSessionFile: () => { sessionReads++; return options.desktop ? "test-session" : undefined; }, desktopStartupAgents: async () => ({current:"A", hosts:["codex"]}),
      saveDesktopStartupAgents: async (_before: string, hosts: string[]) => { startupSaves.push(hosts); return {current:"B",hosts}; } },
    setupMessages_js_1: { setupText }, windowLocale_js_1: windowLocale,
    usageConsent_js_1: { hasUsageConsent: async () => true, missingHostConsent: async () => options.missingHostConsent ? ["codex"] : [], acceptHostConsent: async () => {} },
    setupDefaults_js_1: { setupRecognitionLanguages, usesCloudOcr, loadCapabilitySetupModel: async () => {
      catalogLoads++;
      if (options.changedDuringLoad) { subject = "account-2"; session++; }
      return { defaults: { ids: [], firstRun: options.firstRun !== false, maintenance: options.firstRun === false, revision: "current" }, catalog };
    }, readCapabilitySetupDefaults: async () => ({ maintenance: options.firstRun === false, revision: "current" }) },
    directSetupApproval_js_1: { matchesDisplayedReleases: (shown: any[], actual: any[]) => shown.length === actual.length && shown.every(item => actual.some(other => item.id === other.id && item.version === other.version)) },
    resolver_js_1: { resolveCapabilityReleases: (requested: any[]) => requested },
    capabilitySetup_js_1: { capabilitySetupHtml: (_catalog: any, error: any, locale: string, input: any) => { rendered = locale; defaults = input; return error; } },
    capabilityMessages_js_1: { capabilityMessage: (error: any) => error.code || error.message, setupConfirmationText: () => ({ summary: "resolved" }) },
    setupFolder_js_1: { cloudProjectRoot: () => resolve(".test-runtime"), cloudDocumentsRoot: () => undefined, hasExistingEditorLmProject: async () => Boolean(options.existingTarget) },
    projectSettings_js_1: { readProjectSettings: async () => options.ocrLanguages ? { ocrLanguages: options.ocrLanguages } : undefined },
    setupProgress_js_1: { readSetupProgress: async () => ({ state: "awaiting_confirmation", hosts: [] }) },
  };
  for (const name of pureModules) env[name.split("/").at(-1) + "_js_1"] = require("../" + name + ".js");
  env.agentHosts_js_2 = env.agentHosts_js_1;
  env.saveDesktopLocalePreference = runInNewContext(source.slice(source.indexOf("async function saveDesktopLocalePreference("), source.indexOf("async function rememberInitialLocale(")) + ";saveDesktopLocalePreference", env);
  const open = runInNewContext(source.slice(source.indexOf("async function openCapabilitySetup(")) + ";openCapabilitySetup", env);
  launch = () => open({ globalState: state(globalState), workspaceState: state(workspaceState), extension: { packageJSON: { version: "2.7.19" } } },
    { state: async () => { if (defaults && options.beforeState) await options.beforeState(); return "active"; },
      get displaySessionRevision() { return session; }, get displayPreferenceSubject() { return subject; },
      get transcriptionAccountRevision() { return 1; },
      getTranscriptionAccessToken: async () => "x." + Buffer.from(JSON.stringify({ sub: subject })).toString("base64url") + ".x",
      getActiveAccessToken: async () => { tokenCalls++; return "x." + Buffer.from(JSON.stringify({ sub: subject })).toString("base64url") + ".x"; } },
    "registry", async (beforeOpen: (project: string) => Promise<void>) => {
      if (options.changedDuringHandoff) display("fr");
      await beforeOpen(project);
      return true;
    }, undefined, options.newProject);
  await launch();
  const flush = () => new Promise(resolve => setImmediate(resolve));
  return { defaults: () => defaults, receive: async (message: any) => {
      await receive({documentId:defaults.documentId, ...message}); await flush();
    }, messages, globalState, startupSaves, confirmNext: async () => { await waiting.shift()!(); await flush(); },
    writes, external: (value: string) => { first = value; }, reopened: () => reopenCount, show: (value: boolean) => { visible = value; }, owner: (next: string) => { subject = next; session++; },
    display, workspaceState, rendered: () => rendered, submitted: () => submittedSettings, calls: () => ({ tokenCalls, catalogLoads }),
    preferenceAccess: () => ({ sessionReads, preferenceReads }), stats: () => ({ created, resumed, accepted }), sessionChange: () => { session++; }, accountChange: () => { subject = "account-2"; session++; } };
}

test("New Project from an initialized workspace shows the shared form with saved personal choices", async () => {
  const h = await harness({newProject: true, firstRun: false, previous: true, desktop: true});
  assert.equal(h.defaults().preProject, true);
  assert.equal(h.defaults().maintenance, false);
  assert.equal(h.defaults().reviewToken, undefined);
  assert.equal(h.defaults().conversation, "Hebrew");
  assert.equal(h.defaults().artifact, "French");
  assert.deepEqual(Array.from(h.defaults().ids), ["provider.codex"]);
  await h.receive({action: "ready"});
  assert.deepEqual(h.stats(), {created: 0, resumed: 0, accepted: 0});
});

test("a review cannot reapprove superseded personal choices or a previous session", async () => {
  for (const stale of ["session", "personal"]) {
    const h = await harness({desktop:true});
    await h.receive({action:"ready",reviewToken:h.defaults().reviewToken});
    const request = h.messages.find(item => item.confirmationId);
    const key = userSetup.userSetupKey("account-1");
    const personal = userSetup.createUserSetup({accountSubject:"account-1",locale:"fr",ids:["provider.codex"],
      hosts:["codex"],conversation:"French",artifact:"Spanish"});
    if (stale === "personal") h.globalState.set(key,personal);
    else h.sessionChange();
    await h.receive({action:"confirmSetup",confirmationId:request.confirmationId,accepted:true});
    assert.equal(h.stats().accepted,0,stale);
    assert.equal(h.globalState.get(key),stale === "personal" ? personal : undefined);
    assert.ok(h.globalState.get("editorlm.pendingCapabilitySetup"));
  }
});

test("replaced pages cannot change startup preferences or submit an older installation after switching back", async () => {
  const h = await harness({desktop:true,firstRun:false,startup:true,initialDisplay:"fr"});
  const documentId = h.defaults().documentId;
  h.display("ar");
  h.display("fr");
  await h.receive({action:"saveStartupAgents",confirmed:true,hosts:["provider.codex"],revision:"current",documentId});
  assert.deepEqual(h.startupSaves, []);
  await h.receive({action:"install",ids:["provider.codex"],hosts:["provider.codex"],conversation:"English",
    artifact:"French",revision:"current",interface:"French",documentId});
  assert.deepEqual(h.stats(),{created:0,resumed:0,accepted:0});
  await h.receive({action:"saveStartupAgents",confirmed:true,hosts:["provider.claude-code"],revision:"current"});
  assert.equal(h.startupSaves.length,1);
  h.display("he");
  assert.deepEqual(Array.from(h.defaults().startupAgentIds),["provider.claude-code"]);
  assert.deepEqual(Array.from(h.defaults().ids),[],"launch preferences never edit project providers");
});

test("only the unchanged, previously approved selection and releases skip a first-run confirmation", async () => {
  for (const changed of ["none","locale","conversation","version","consent"]) {
    const h = await harness({ desktop:true, accountLocale:changed === "locale" ? "ar" : undefined,
      changedPlan:changed === "version", missingHostConsent:changed === "consent" });
    await userSetup.approveUserSetup({get:key=>h.globalState.get(key),update:async(key,value)=>{ h.globalState.set(key,value); }}, {
      accountSubject:"account-1",locale:"he",ids:["editorlm.core","provider.codex"],hosts:["codex"],
      conversation:changed === "conversation" ? "Arabic" : "Hebrew",artifact:"French"
    },[{id:"editorlm.core",version:"2.3.5"},{id:"provider.codex",version:"1.4.0"}]);
    const key = userSetup.userSetupKey("account-1");
    const approval = structuredClone(h.globalState.get(key));
    await h.receive({action:"ready",reviewToken:h.defaults().reviewToken});
    const request = h.messages.find(item=>item.confirmationId);
    assert.equal(Boolean(request),changed!=="none",changed);
    if (request) await h.receive({action:"confirmSetup",confirmationId:request.confirmationId,accepted:false});
    assert.equal(h.stats().accepted,changed === "none" ? 1 : 0,changed);
    assert.deepEqual(structuredClone(h.globalState.get(key)),approval);
  }
});

test("an install still resolving its plan cannot use a later page's approval", async () => {
  const h = await harness({desktop:true,firstRun:false,delayConfirmation:true});
  const submit = {action:"install",ids:["provider.codex"],hosts:["provider.codex"],conversation:"Arabic",
    artifact:"French",revision:"current"};
  await h.receive(submit);
  h.display("es");
  await h.receive({...submit, conversation:"Spanish"});
  await h.confirmNext();
  assert.equal(h.stats().accepted,0);
  assert.equal(h.messages.some(item => item.confirmationId),false);
});

test("a pending language write cannot overtake a more recent change from Home", async () => {
  let release!: () => void, started!: () => void;
  const block = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { started = resolve; });
  const h = await harness({desktop:true,preProject:true,initialDisplay:"en",blockWrite: async key => {
    if (key === "editorlm.pendingCapabilitySetup") { started(); await block; }
  }});
  const save = h.receive({action:"saveDraft",displayChanged:true,locale:"ar",revision:h.defaults().revision,
    hosts:["provider.codex"],ids:["provider.codex"],conversation:"French",artifact:"Spanish"});
  await entered;
  h.display("es");
  release();
  await save;
  assert.equal(h.rendered(),"es");
  assert.equal(h.globalState.has(userSetup.userSetupKey("account-1") + ".display"),false);
});

test("reviewing an obsolete handoff cannot discard the next draft, even for the same target", async () => {
  const h = await harness();
  await h.receive({action:"ready",reviewToken:h.defaults().reviewToken});
  const request = h.messages.find(item => item.confirmationId);
  const key = "editorlm.pendingCapabilitySetup";
  const replacement = {...h.globalState.get(key), artifact:"Arabic"};
  h.globalState.set(key,replacement);
  await h.receive({action:"confirmSetup",confirmationId:request.confirmationId,accepted:true});
  assert.equal(h.globalState.get(key),replacement);
  assert.equal(h.stats().accepted,0);
});

test("setup display changes use cached choices without a token, catalog reload, install or approval", async () => {
  const h = await harness({ firstRun: false, desktop: true, initialDisplay: "es" });
  assert.equal(h.rendered(), "es", "A prior account draft cannot override an initialized project");
  const before = h.calls();
  for (const next of language.locales) {
    await h.receive({ action: "locale", locale: next, revision: "current" });
    assert.equal(h.rendered(), next);
    assert.equal(h.workspaceState.get(language.interfaceLocaleKey), next);
    assert.equal(h.globalState.has(userSetup.userSetupKey("account-1") + ".display"), false);
    assert.equal(h.defaults().localeRefresh, true);
    assert.equal(h.defaults().focusLanguage, true);
    assert.deepEqual(h.calls(), before);
    assert.deepEqual(h.stats(), {created: 0, resumed: 0, accepted: 0});
  }
  await h.receive({ action: "locale", locale: "ar", revision: "old" });
  await h.receive({ action: "locale", locale: "unknown", revision: "current" });
  h.accountChange();
  await h.receive({ action: "locale", locale: "ar", revision: "current" });
  assert.equal(h.rendered(), "he");
  assert.equal(h.globalState.has(userSetup.userSetupKey("account-2") + ".display"), false);
});

test("changing the display from Home cancels a pending review and invalidates its approval", async () => {
  const h = await harness();
  await h.receive({action: "ready", reviewToken: h.defaults().reviewToken});
  const oldConfirmation = h.messages.find(message => message.confirmationId);
  assert.ok(oldConfirmation);
  const calls = h.calls();
  h.display("ar");
  assert.equal(h.rendered(), "ar");
  assert.equal(h.defaults().reviewToken, undefined);
  await h.receive({ action: "confirmSetup", confirmationId: oldConfirmation.confirmationId, accepted: true });
  await h.receive({ action: "localeReady" });
  assert.deepEqual(h.calls(), calls);
  assert.deepEqual(h.stats(), { created: 1, resumed: 0, accepted: 0 });
  assert.equal(h.globalState.get("editorlm.pendingCapabilitySetup").artifact, "French");
});

test("workspace settings retain their own display across account changes without copying its choice", async () => {
  for (const firstRun of [true, false]) {
    const h = await harness({ firstRun, desktop: true, initialDisplay: "ar", accountLocale: "ar", initialWorkspace: "fr" });
    assert.equal(h.rendered(), "fr");
    assert.equal(h.workspaceState.has(language.interfaceLocaleKey), false);
    if (!firstRun) {
      await h.receive({ action: "locale", locale: "es", revision: "current" });
      assert.equal(h.rendered(), "es");
      assert.equal(h.workspaceState.get(language.interfaceLocaleKey), "es");
      assert.equal(h.workspaceState.get(language.initialInterfaceLocaleKey), "fr");
      assert.equal(h.globalState.get(userSetup.userSetupKey("account-1") + ".display"), "ar");
    }
  }
  const existing = await harness({ firstRun: false, desktop: true, accountLocale: "fr", initialDisplay: "en" });
  assert.equal(existing.rendered(), "en");
});

test("an account change during catalog loading cannot bind an old form or display choice to the new session", async () => {
  const h = await harness({ desktop: true, changedDuringLoad: true, initialDisplay: "es" });
  assert.equal(h.defaults().reviewToken, undefined);
  assert.equal(h.defaults().ids, undefined);
  await h.receive({ action: "locale", locale: "fr", revision: h.defaults().revision });
  assert.equal(h.rendered(), "es");
  assert.equal(h.workspaceState.has(language.interfaceLocaleKey), false);
  for (const owner of ["account-1", "account-2"]) assert.equal(h.globalState.has(userSetup.userSetupKey(owner) + ".display"), false);
  assert.deepEqual(h.stats(), { created: 0, resumed: 0, accepted: 0 });
});

test("a newer display choice takes priority over a targeted draft without changing its conversation or writing", async () => {
  const h = await harness({ desktop: true, initialDisplay: "en", accountLocale: "ar" });
  assert.equal(h.rendered(), "ar");
  assert.equal(h.defaults().conversation, "Hebrew");
  assert.equal(h.defaults().artifact, "French");
  assert.equal(h.workspaceState.has(language.interfaceLocaleKey), false);
});

test("a display edit preserves another folder's and another user's unpublished selection", async () => {
  for (const owner of ["account-1", "other"]) {
    const h = await harness({ desktop:true,preProject:true });
    const pending = createPendingCapabilitySetup({accountSubject:owner,targetProject:resolve("other-project"),locale:"fr",
      ids:["provider.codex"],hosts:["codex"],conversation:"Arabic",artifact:"Hebrew"});
    h.globalState.set("editorlm.pendingCapabilitySetup",pending);
    await h.receive({action:"saveDraft",displayChanged:true,locale:"ar",revision:h.defaults().revision,
      hosts:["provider.codex"],ids:["provider.codex"],conversation:"French",artifact:"Spanish"});
    assert.equal(h.globalState.get("editorlm.pendingCapabilitySetup"),pending);
    assert.equal(h.rendered(),"ar");
    assert.equal(h.globalState.get(userSetup.userSetupKey("account-1")+".display"),"ar");
    assert.equal(h.globalState.has(userSetup.userSetupKey("other")+".display"),false);
  }
});

test("a pre-project display edit is local, account-bound and never a folder or installation approval", async () => {
  const h = await harness({ desktop: true, preProject: true, initialDisplay: "en" });
  const choices = { action: "saveDraft", displayChanged: true, locale: "ar", revision: h.defaults().revision,
    hosts: ["provider.codex"], ids: ["provider.codex"], conversation: "French", artifact: "Spanish", approved: true };
  const before = h.calls();
  await h.receive(choices);
  assert.equal(h.rendered(), "ar");
  const draft = h.globalState.get("editorlm.pendingCapabilitySetup");
  assert.equal(draft.locale, "ar");
  assert.equal(draft.conversation, "French");
  assert.equal(draft.artifact, "Spanish");
  assert.equal(draft.targetProject, undefined);
  assert.equal(draft.approval, undefined);
  assert.equal(h.globalState.get(userSetup.userSetupKey("account-1") + ".display"), "ar");
  assert.equal(h.globalState.has(userSetup.userSetupKey("account-1")), false);
  assert.equal(h.workspaceState.has(language.interfaceLocaleKey), false);
  h.accountChange();
  await h.receive({ ...choices, locale: "es" });
  assert.equal(h.globalState.has(userSetup.userSetupKey("account-2") + ".display"), false);
  assert.deepEqual(h.calls(), before);
  assert.deepEqual(h.stats(), { created: 0, resumed: 0, accepted: 0 });
});

test("a display change during folder selection cannot apply the replaced form", async () => {
  const h = await harness({ desktop: true, preProject: true, initialDisplay: "es", changedDuringHandoff: true });
  const before = h.globalState.get("editorlm.pendingCapabilitySetup");
  await h.receive({ action: "chooseProject", ids: ["provider.codex"], hosts: ["provider.codex"], conversation: "Arabic", artifact: "Spanish" });
  assert.equal(h.rendered(), "fr");
  assert.equal(h.globalState.get("editorlm.pendingCapabilitySetup"), before);
  assert.equal(h.messages.at(-1).folderError, "capability_project_changed");
});

test("applying unrelated settings keeps explicit, automatic and mixed scan hints intact", async () => {
  for (const ocrLanguages of [["ara"], ["auto"], ["eng", "heb", "spa"]]) {
    const h = await harness({ firstRun: false, desktop: true, ocrLanguages });
    await h.receive({ action: "install", ids: ["provider.codex"], hosts: ["provider.codex"],
      conversation: "Arabic", artifact: "Spanish", revision: "current" });
    assert.deepEqual(Array.from(h.submitted().settings.ocrLanguages), ocrLanguages);
    assert.equal(h.stats().accepted, 1);
  }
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
  for (const kind of ["notice", "replaced-notice", "replaced-draft", "draft", "partial-draft", "other-account", "other-folder", "expired", "ordinary", "new-folder"]) {
    const values = new Map<string, any>();
    if (["draft", "replaced-draft", "partial-draft", "new-folder"].includes(kind)) values.set("draft", createPendingCapabilitySetup({ accountSubject: "a", targetProject: project, locale: "he", ids: ["provider.codex"], hosts: ["codex"], conversation: "Hebrew", artifact: "English" }));
    else if (kind !== "ordinary") values.set("notice", { accountSubject: kind === "other-account" ? "b" : "a", targetProject: kind === "other-folder" ? resolve("elsewhere") : project,
      locale: "he", createdAt: Date.now() - (kind === "expired" ? 3 * 60 * 60 * 1000 : 0) });
    let tokens = 0;
    const consume = runInNewContext(source.slice(start, end) + ";consumeExistingProjectHandoff", {
      vscode: { workspace: { workspaceFolders: [{ uri: { scheme: "file", fsPath: project } }] } },
      pendingSetupKey: "draft", existingProjectHandoffKey: "notice", node_path_1: require("node:path"),
      setupDraft_js_1: require("../capabilities/setupDraft.js"), accountIdentity_js_1: require("../gateway/accountIdentity.js"),
      setupFolder_js_1: { cloudProjectRoot: () => resolve(".test-runtime"), cloudDocumentsRoot: () => undefined, hasExistingEditorLmProject: async () => kind !== "new-folder" },
      interfaceLocale_js_1: { isLocale: language.isLocale, setInterfaceLocale() { assert.fail("Existing project must retain its own display language"); } },
      partialSetup_js_1: { readPartialSetup: async () => {
        if (kind === "replaced-notice" || kind === "replaced-draft") {
          const key = kind === "replaced-notice" ? "notice" : "draft";
          values.set(key, {...values.get(key), accountSubject:"new-owner"});
        }
        return kind === "partial-draft" ? {} : undefined;
      } },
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
    if (kind.startsWith("replaced-")) assert.equal(values.get(kind.slice("replaced-".length)).accountSubject,"new-owner");
    if (kind === "ordinary") assert.equal(tokens, 0, "Ordinary opening does not introduce an account request");
  }
});

test("existing-folder startup preserves settings in all five languages and shows only the existing prompt when needed", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("const welcomeTimer = setTimeout("), end = source.indexOf("context.subscriptions.push", start);
  for (const locale of language.locales) for (const newCloud of [false, true]) for (const upgrade of [false, true]) {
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
      vscode: { commands: { executeCommand: async () => {} }, window: { showInformationMessage: (message: string) => {
        assert.equal(message, desktopText(locale, "existingProject"));
        notices++;
      }, showErrorMessage: (e: unknown) => assert.fail(String(e)) } },
      interfaceLocale_js_1: { getInterfaceLocale: () => locale }, capabilityMessages_js_1: { capabilityMessage: String },
      desktopMessages_js_1: { desktopText },
      welcome_js_1: { welcomeStartupDelayMs: 0 }, setTimeout: (fn: () => void) => { fn(); startup = new Promise(resolve => setImmediate(resolve)); },
    });
    await startup;
    assert.equal(setup, 0);
    assert.equal(notices, upgrade || newCloud ? 0 : 1);
  }
});

const orderMessage = (previous = "azure", provider = "openai") => ({
  action: "saveTranscriptionOrder", revision: "current", previous, provider,
});

test("restored settings receive the last committed order after hiding and can reverse the edit", async () => {
  let hidden = false;
  const h = await harness({ firstRun: false, desktop: true, afterOrderWrite() { if (!hidden) h.show(false); hidden = true; } });
  const id = h.defaults().documentId;
  await h.receive({ action: "ready" });
  assert.equal(h.messages.at(-1).transcriptionFirst, "azure");
  await h.receive(orderMessage());
  assert.deepEqual(h.writes, ["openai"]);
  h.show(true);
  await h.receive({ action: "ready" });
  assert.equal(h.messages.at(-1).documentId, id);
  assert.equal(h.messages.at(-1).transcriptionFirst, "openai");
  await h.receive(orderMessage("openai", "azure"));
  assert.deepEqual(h.writes, ["openai", "azure"]);
  h.display("ar");
  await h.receive({ action: "localeReady" });
  assert.equal(h.defaults().transcriptionFirst, "azure");
  assert.equal(h.messages.at(-1).transcriptionFirst, "azure");
  assert.deepEqual(h.stats(), { created: 0, resumed: 0, accepted: 0 });
});

test("provider order refuses replaced documents, owner changes and display or session A-B-A during commit", async () => {
  for (const scenario of ["session", "owner", "language", "owner-back", "language-back", "hidden"]) {
    const h = await harness({ firstRun: false, desktop: true, beforeOrderWrite: async () => {
      if (scenario === "session") h.sessionChange();
      if (scenario.startsWith("owner")) h.owner("account-2");
      if (scenario === "owner-back") h.owner("account-1");
      if (scenario.startsWith("language")) h.display("fr");
      if (scenario === "language-back") h.display("he");
      if (scenario === "hidden") h.show(false);
    } });
    const id = h.defaults().documentId;
    await h.receive(orderMessage());
    assert.deepEqual(h.writes, [], scenario);
    if (scenario.startsWith("language")) {
      assert.notEqual(h.defaults().documentId, id);
      const count = h.messages.length;
      await h.receive({ ...orderMessage(), documentId: id });
      assert.equal(h.messages.length, count);
      assert.deepEqual(h.writes, []);
      await h.receive({ action: "localeReady" });
      assert.equal(h.messages.at(-1)?.transcriptionSaving, false);
    } else if (scenario === "hidden") assert.equal(h.messages.at(-1)?.transcriptionSaved, false);
    else {
      assert.equal(h.messages.at(-1)?.transcriptionInvalidated, true);
      assert.equal(h.messages.at(-1)?.transcriptionFirst, undefined);
    }
  }
});

test("same-owner token rotation invalidates the existing decision before or during state lookup, just like switching accounts", async () => {
  for (const timing of ["before", "during"]) for (const owner of ["account-1", "account-2"]) {
    const h = await harness({ firstRun: false, desktop: true, beforeState: async () => {
      if (timing === "during") h.owner(owner);
    } });
    const id = h.defaults().documentId;
    if (timing === "before") h.owner(owner);
    await h.receive(orderMessage());
    const result = h.messages.at(-1);
    assert.equal(result?.documentId, id);
    assert.equal(result?.transcriptionInvalidated, true);
    assert.equal(result?.transcriptionFirst, undefined);
    await h.receive({ action: "ready" });
    assert.equal(h.messages.at(-1)?.transcriptionInvalidated, true);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.stats(), { created: 0, resumed: 0, accepted: 0 });
  }
});

test("an order save cannot overlap another change or carry an approval field", async () => {
  let enter!: () => void, finish!: () => void;
  const waiting = new Promise<void>(resolve => { enter = resolve; });
  const slow = new Promise<void>(resolve => { finish = resolve; });
  const h = await harness({ firstRun: false, desktop: true, beforeState: () => { enter(); return slow; } });
  await h.receive({ ...orderMessage(), approved: true });
  assert.equal(h.messages.at(-1).transcriptionSaved, false);
  const saving = h.receive(orderMessage());
  await waiting;
  try {
    await h.receive({ action: "ready" });
    assert.equal(h.messages.at(-1).transcriptionSaving, true);
    await h.receive({ action: "locale", revision: "current", locale: "fr" });
    assert.equal(h.rendered(), "he");
  } finally { finish(); }
  await saving;
  await h.receive({ action: "locale", revision: "current", locale: "fr" });
  assert.equal(h.rendered(), "fr");
  assert.equal(h.defaults().transcriptionFirst, "openai");
  assert.deepEqual(h.writes, ["openai"]);
  assert.deepEqual(h.stats(), { created: 0, resumed: 0, accepted: 0 });
});

test("restoration and translation re-read the project order changed by the agent without an account request", async () => {
  const h = await harness({ firstRun: false, desktop: true });
  const initial = h.calls();
  for (const action of ["ready", "localeReady"]) {
    for (const provider of ["openai", "azure"]) {
      h.show(false);
      h.external(provider);
      if (action === "localeReady") h.display(provider === "openai" ? "es" : "ar");
      h.show(true);
      await h.receive({ action });
      assert.equal(h.messages.at(-1).transcriptionFirst, provider);
      assert.equal(h.messages.at(-1).documentId, h.defaults().documentId);
      assert.deepEqual(h.calls(), initial);
    }
  }
  await h.receive(orderMessage());
  assert.deepEqual(h.writes, ["openai"]);
  assert.deepEqual(h.stats(), { created: 0, resumed: 0, accepted: 0 });
});

test("an older order read cannot replace a newer read, a committed save or the document owner", async () => {
  for (const change of ["read", "save", "language-back", "account-back", "session"]) {
    let unblock!: () => void;
    const slow = new Promise<void>(resolve => { unblock = resolve; });
    let first = true;
    const h = await harness({ firstRun: false, desktop: true, beforeOrderRead: async () => {
      if (first) { first = false; await slow; }
    } });
    const request = h.receive({ action: "ready" });
    if (change === "account-back") { h.owner("account-2"); h.owner("account-1"); }
    if (change === "session") h.sessionChange();
    if (change === "language-back") { h.display("fr"); h.display("he"); }
    if (change === "read" || change === "language-back") {
      h.external("openai");
      await h.receive({ action: "localeReady" });
    }
    if (change === "save") await h.receive(orderMessage());
    unblock();
    await request;
    assert.equal(h.messages.length, 1, change);
    const reply = h.messages[0];
    assert.equal(reply.documentId, h.defaults().documentId);
    if (change === "session" || change === "account-back") {
      assert.equal(reply.transcriptionInvalidated, true);
      assert.equal(reply.transcriptionFirst, undefined);
    } else assert.equal(reply.transcriptionFirst, "openai");
  }
});

test("a retired form rejects every former action and a current click opens independently authorized settings", async () => {
  for (const action of ["install", "locale", "saveTranscriptionOrder", "ready"]) {
    const h = await harness({ firstRun: false, desktop: true });
    const old = h.defaults().documentId;
    if (action === "locale") h.accountChange(); else h.sessionChange();
    const calls = h.calls();
    await h.receive({ ...orderMessage(), action, locale: "ar" });
    assert.equal(h.messages.at(-1)?.transcriptionInvalidated, true, action);
    await h.receive({ action: "install", approved: true });
    await h.receive({ action: "locale", locale: "es", revision: "current" });
    await h.receive({ action: "reopenSettings", approved: true });
    h.show(false);
    await h.receive({ action: "reopenSettings" });
    assert.equal(h.reopened(), 0);
    assert.equal(h.rendered(), "he");
    assert.deepEqual(h.calls(), calls);
    h.show(true);
    h.external("openai");
    await h.receive({ action: "reopenSettings" });
    assert.equal(h.reopened(), 1);
    assert.notEqual(h.defaults().documentId, old);
    await h.receive({ action: "ready" });
    assert.equal(h.messages.at(-1).transcriptionFirst, "openai");
    await h.receive({ action: "reopenSettings", documentId: old });
    await h.receive(orderMessage("openai", "azure"));
    assert.equal(h.reopened(), 1);
    assert.deepEqual(h.writes, ["azure"]);
    assert.deepEqual(h.stats(), { created: 0, resumed: 0, accepted: 0 });
  }
});

test("a preference changed after showing the form rejects the old write and returns the current value", async () => {
  let once = true;
  const h = await harness({ firstRun: false, desktop: true, beforeOrderWrite: async () => {
    if (once) { once = false; h.external("openai"); }
  } });
  await h.receive(orderMessage());
  assert.deepEqual(h.writes, []);
  assert.equal(h.messages.at(-1).transcriptionSaved, false);
  assert.equal(h.messages.at(-1).transcriptionFirst, "openai");
  await h.receive(orderMessage("openai", "azure"));
  assert.deepEqual(h.writes, ["azure"]);
});

test("a local read failure never falls back to the cached provider and visible settings can recover", async () => {
  let unreadable = true;
  const h = await harness({ firstRun: false, desktop: true, beforeOrderRead: async () => {
    if (unreadable) throw Error("file_unavailable");
  } });
  const initial = h.calls();
  await h.receive({ action: "ready" });
  assert.equal(h.messages.at(-1).transcriptionUnavailable, true);
  assert.equal(h.messages.at(-1).transcriptionFirst, undefined);
  unreadable = false;
  h.external("openai");
  await h.receive({ action: "refreshTranscriptionOrder" });
  assert.equal(h.messages.at(-1).transcriptionFirst, "openai");
  assert.deepEqual(h.calls(), initial);
  assert.deepEqual(h.writes, []);
});
