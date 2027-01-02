import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as desktopFolders from "../src/project/desktopFolders.js";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { agentHosts } from "../src/core/agentHosts.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";
import { shouldShowWelcome } from "../src/ui/welcome.js";
import * as homeMessages from "../src/ui/homeMessages.js";

class TabInputText {
  constructor(readonly uri = { scheme: "file" }) {}
}
class TabInputCustom {
  constructor(readonly uri = { scheme: "file" }, readonly viewType = "vscode.markdown.preview.editor") {}
}

const text = new TabInputText(), preview = new TabInputCustom();
const draft = new TabInputText({ scheme: "untitled" });
const group = (input: unknown, ...background: unknown[]) => ({
  activeTab: { input }, tabs: [input, ...background].map(input => ({ input })),
});

const fileUri = (id = "same") => ({scheme:"file", toString:() => "file:///Office%20notes/" + id + ".md"});
const mdText = new TabInputText(fileUri()), mdPreview = new TabInputCustom(fileUri());
const split = [group(mdPreview), group(mdText)];

async function desktopHost(vscode: unknown, overrides: Record<string, unknown> = {}, session = true, documents = "documents") {
  const api = {} as typeof import("../src/integrations/desktopStartup.js");
  const env = { EDITORLM_DESKTOP_SESSION_FILE: session ? "fixture" : undefined, EDITORLM_DESKTOP_DOCUMENTS: documents };
  runInNewContext(await readFile("out/src/integrations/desktopStartup.js", "utf8"), {
    process: { env }, exports: api, require: (id: string) => id === "vscode" ? vscode : overrides[id] ?? {},
  });
  return api;
}

interface WindowCase {
  groups?: ReturnType<typeof group>[];
  lateSplit?: ReturnType<typeof group>[];
  activeText?: boolean;
  route?: "startup" | "installer" | "explicit" | "early";
  waitForChat?: boolean;
  firstAgent?: string;
  evidence?: boolean;
  account?: string;
  consent?: boolean;
  desktop?: boolean;
  trusted?: boolean;
  folders?: number;
  workspaceFile?: boolean;
  stage?: string;
  during?: "account" | "activity" | "home";
  restore?: unknown;
}

// Exercise the compiled startup timer, setup decision and tab creation together.
// No file, account, network, editor window or stored approval is used here.
async function launch(options: WindowCase = {}) {
  const source = await readFile("out/src/extension.js", "utf8");
  const section = (from: string, to: string) => {
    const start = source.indexOf(from), end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start, from);
    return source.slice(start, end);
  };
  const calls: string[] = [], errors: string[] = [];
  const desktop = options.desktop !== false;
  const workspaceFolders = Array.from({ length: options.folders ?? 0 }, () => ({ uri: { scheme: "file", fsPath: "fixture" } }));
  const tabGroups = { all: options.groups ?? [], get activeTabGroup() { return this.all[0]; } };
  const change = (step: string) => {
    if (step === options.during) tabGroups.all = options.lateSplit ?? [group(options.restore)];
  };
  const scope = {
    process: { platform: "win32", env: desktop ? { EDITORLM_DESKTOP_SESSION_FILE: "fixture", EDITORLM_DESKTOP_OWNER: "fixture",
      EDITORLM_DESKTOP_STARTER_OWNER: "fixture", EDITORLM_DESKTOP_WAIT_CHAT: options.waitForChat ? "1" : undefined,
      EDITORLM_DESKTOP_OPENING_EVIDENCE: options.evidence ? "1" : undefined,
      EDITORLM_DESKTOP_FIRST_AGENT: options.firstAgent ?? agentHosts.codex.extensionId } : {} },
    vscode: {
      TabInputText, TabInputCustom, ViewColumn: { Active: -1 },
      workspace: { isTrusted: options.trusted !== false, workspaceFolders, workspaceFile: options.workspaceFile ? {} : undefined },
      window: {
        tabGroups, activeTextEditor: options.activeText ? { document: { uri: text.uri } } : undefined,
        showErrorMessage: (error: string) => errors.push(error),
        createWebviewPanel: (id: string) => {
          calls.push(id);
          return { onDidDispose() {}, webview: { onDidReceiveMessage() {} } };
        },
      },
      commands: { executeCommand: async (id: string) => {
        calls.push(id);
        change(id === "editorlm.home.focus" ? "home" : "activity");
      } },
    },
    installerActivationPromise: Promise.resolve(), context: {}, pendingInitializationPanel: undefined, activeWelcomePanel: undefined,
    returningCloudProject: false, setTimeout: (run: () => void) => run(),
    getWorkspaceRoot: () => workspaceFolders.length === 1 ? workspaceFolders[0].uri : undefined,
    getInitializationSnapshot: async () => ({ initialized: false }), showInitializationWait: () => calls.push("preparing"),
    accountService: { state: async () => { change("account"); return options.account ?? "active"; } },
    provider: { desktopStartup: desktop ? { stage: options.stage ?? "ready", ownsCurrent: async () => false } : undefined },
    desktopSession_js_1: { desktopSessionFile: () => desktop ? "fixture" : undefined },
    usageConsent_js_1: { hasUsageConsent: async () => options.consent !== false },
    welcome_js_1: { welcomeStartupDelayMs: 0, shouldShowWelcome },
    homeMessages_js_1: homeMessages,
    setupFolder_js_1: { cloudDocumentsRoot: () => undefined }, node_os_1: { homedir: () => "fixture" },
    capabilityIntegration_js_1: { consumeExistingProjectHandoff: async () => false, revealCapabilitySetup: () => false },
    capabilityMessages_js_1: { capabilityMessage: String }, interfaceLocale_js_1: { getInterfaceLocale: () => "en" },
    setupResume: { start: async () => "none" }, showProjectUpgradeIfNeeded: async () => false, refreshWelcomePanel: async () => {},
  };
  const run = options.route === "early" ? section("// Account/setup visibility", "context.subscriptions.push")
    : options.route === "installer" ? "openWelcomeIfNeeded(accountService, provider)"
    : options.route === "explicit" ? "openWelcome(accountService, provider)"
    : section("const welcomeTimer = setTimeout(", "context.subscriptions.push");
  await runInNewContext(section("async function openWelcomeIfNeeded(", "function showInitializationWait(")
    + section("async function focusEntryNavigation(", "async function handleEditorGuideCommand(") + run, { ...scope, desktopStartup_js_1: await desktopHost(scope.vscode) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, []);
  return calls;
}

const firstAgents = Object.values(agentHosts).map(host => host.extensionId.toLowerCase());
test("early navigation leaves a restored source or preview with the native chat during startup", async () => {
  for (const firstAgent of firstAgents)
    for (const groups of [[group(text)], [group(preview)], [group(text),group(preview)]])
      assert.deepEqual(await launch({route:"early", waitForChat:true, firstAgent, groups}), []);
});

test("a matching Markdown split in either order preserves early navigation even without a chat wait", async () => {
  const home = ["workbench.view.extension.editorlm-activitybar", "editorlm.home.focus"];
  for (const pair of [split, [...split].reverse()]) {
    assert.deepEqual(await launch({route:"early", groups:pair}), []);
    assert.deepEqual(await launch({route:"early", during:"activity", lateSplit:pair}), home.slice(0, 1));
    for (const override of [{desktop:false}, {evidence:true}, {trusted:false}, {workspaceFile:true}])
      assert.deepEqual(await launch({route:"early", groups:pair, ...override}), home);
  }
});

test("a document restored while the activity bar opens prevents a late Home focus", async () => {
  for (const firstAgent of firstAgents)
    for (const restore of [text,preview])
      assert.deepEqual(await launch({route:"early", waitForChat:true, firstAgent, during:"activity", restore}),
        ["workbench.view.extension.editorlm-activitybar"]);
});

test("empty, untrusted, non-waiting and explicit entries keep their normal navigation", async () => {
  const home = ["workbench.view.extension.editorlm-activitybar", "editorlm.home.focus"];
  for (const override of [{groups:[]}, {groups:[group(draft)]}, {trusted:false}, {waitForChat:false},
    {evidence:true}, {desktop:false}])
    assert.deepEqual(await launch({route:"early", waitForChat:true, groups:[group(text)], ...override}), home);
  for (const route of ["explicit","installer"] as const)
    assert.deepEqual(await launch({route, waitForChat:true, groups:[group(text)]}), [...home,"editorlm.welcome"]);
});

for (const [kind, groups] of [["source", [group(text)]], ["custom preview", [group(preview)]],
  ["secondary group", [group(draft), group(text)]], ["split view", [group(text), group(preview)]]] as const) {
  test("automatic Desktop setup preserves visible local " + kind, async () => {
    assert.deepEqual(await launch({ groups: [...groups] }), []);
  });
}

test("a restored editor can be active before its group has supplied a tab", async () => {
  assert.deepEqual(await launch({ activeText: true, stage: "preparing" }), []);
});

test("empty and Untitled windows, remote documents and background tabs still get setup", async () => {
  for (const groups of [[], [group(draft)], [group(draft, text, preview)], [group({})],
    [group(new TabInputText({ scheme: "vscode-remote" }))], [group(new TabInputCustom({ scheme: "untitled" }))]])
    assert.equal((await launch({ groups })).at(-1), "editorlm.welcome");
});

test("setup rechecks visible work after account lookup and asynchronous navigation", async () => {
  const activity = "workbench.view.extension.editorlm-activitybar";
  assert.deepEqual(await launch({ during: "account", restore: text }), []);
  assert.deepEqual(await launch({ during: "activity", restore: preview }), [activity]);
  assert.deepEqual(await launch({ during: "home", restore: text }), [activity, "editorlm.home.focus"]);
  assert.equal((await launch({ groups: [group(text)], during: "account", restore: draft })).at(-1), "editorlm.welcome");
});

test("explicit setup, installer, trust, unresolved consent, account and project gates keep their original setup", async () => {
  const cases: WindowCase[] = [{ route: "installer" }, { route: "explicit" }, { trusted: false }, { consent: false },
    { desktop: false }, { folders: 1 }, { folders: 2 }, { workspaceFile: true }, { stage: "consent" },
    { stage: "trust" }, { stage: "failed" }, { account: "signed-out" }, { account: "suspended" }, { account: "unavailable" }];
  for (const c of cases) assert.equal((await launch({ ...c, groups: [group(text)] })).at(-1), "editorlm.welcome", JSON.stringify(c));
});

test("settings stay accessible in the panel and unaccepted terms still require explicit review", () => {
  for (const interfaceLocale of ["en", "he"]) {
    const state = { initialized: false, accountState: "active", interfaceLocale, primaryAction: "open-setup" } as const;
    assert.match(getEditorLmPanelHtml({ ...state, usageConsentAccepted: true }), /<button class="primary" data-command="open-setup">/);
    assert.match(getEditorLmPanelHtml({ ...state, usageConsentAccepted: false }), /<button class="primary" data-command="open-welcome">/);
  }
});

interface FolderCase {
  groups?: ReturnType<typeof group>[];
  lateSplit?: ReturnType<typeof group>[];
  fresh?: boolean;
  complete?: boolean;
  trusted?: boolean;
  consent?: boolean;
  shell?: boolean;
  core?: boolean;
  pending?: boolean;
  unreadable?: boolean;
  session?: boolean;
  restoreDuringChoice?: boolean;
  leaveDuringCheck?: boolean;
}

async function selectFolder(options: FolderCase) {
  const events: string[] = [];
  const tabGroups = { all: options.groups ?? [group(preview)], get activeTabGroup() { return this.all[0]; } };
  const saved = options.fresh ? {} : { starterComplete: options.complete !== false, last: "previous" };
  const vscode = {
    TabInputText, TabInputCustom, workspace: { isTrusted: options.trusted !== false }, window: { tabGroups },
    Uri: { file: (path: string) => path },
    commands: { executeCommand: async (name: string, path: string) => events.push(name + ":" + path) },
  };
  const { DesktopStartup } = await desktopHost(vscode, {
    "../project/desktopFolders.js": { chooseDesktopFolder: async () => {
      if (options.restoreDuringChoice) tabGroups.all = [group(preview)];
      if (options.lateSplit) tabGroups.all = options.lateSplit;
      return options.fresh ? { starter: "new", open: "new" } : { ...saved, open: saved.last };
    } },
    "../core/usageConsent.js": { hasUsageConsent: async () => options.consent !== false },
    "../capabilities/projectState.js": { readProjectCapabilitiesOptional: async () => {
      if (options.unreadable) throw Error("unreadable project state");
      return { enabled: { "editorlm.core": options.core !== false }, pendingReload: options.pending === true };
    } },
    "../project/setupFolder.js": { hasDesktopProjectShell: async () => {
      if (options.leaveDuringCheck) tabGroups.all = [group(draft, preview)];
      return options.shell !== false;
    } },
  }, options.session);
  const globalState = { get: () => saved, update: async () => events.push("save") };
  const startup = new DesktopStartup({ globalState } as never, {} as never, "fixture", async () => "", () => {});
  return { opened: await startup.selectFolder(), events };
}

test("only a visible pair for the same file in the selected group can prevent a fresh starter", async () => {
  for (const groups of [split, [...split].reverse()]) {
    assert.deepEqual(await selectFolder({groups, fresh:true}), {opened:false, events:[]});
    assert.equal((await selectFolder({groups:[], fresh:true, lateSplit:groups})).opened, false);
  }
  for (const options of [
    {groups:[group(mdPreview)]}, {groups:[group(mdPreview), group(draft, mdText)]},
    {groups:[group(mdText), group(draft, mdPreview)]}, {groups:[group(draft), ...split]},
    {groups:[group(mdPreview), group(new TabInputText(fileUri("other")))]},
    {groups:[group(mdText), group(new TabInputCustom(fileUri(), "unrelated.editor"))]},
    {groups:[group(new TabInputCustom({...fileUri(), scheme:"vscode-remote"})), group(mdText)]},
    {groups:[group(mdPreview), group(new TabInputText({...fileUri(), scheme:"untitled"}))]},
    {groups:split, trusted:false}, {groups:split, session:false},
  ]) {
    const result = await selectFolder({...options, fresh:true});
    assert.deepEqual(result, {opened:true, events:["save", "vscode.openFolder:new"]});
  }
});

test("the real Desktop folder chooser creates one owned My Project when closing the split leaves an empty window", async t => {
  const documents = await mkdtemp(join(tmpdir(), "elm-split-"));
  t.after(() => rm(documents, {recursive:true, force:true}));
  const tabGroups = {all:split, get activeTabGroup() { return this.all[0]; }};
  const opened: string[] = [];
  const vscode = {TabInputText, TabInputCustom, workspace:{isTrusted:true}, window:{tabGroups},
    Uri:{file:(file:string) => file},
    commands:{executeCommand: async (name:string, file:string) => { assert.equal(name, "vscode.openFolder"); opened.push(file); }}};
  const { DesktopStartup } = await desktopHost(vscode, {"../project/desktopFolders.js": desktopFolders}, true, documents);
  let saved = {};
  const globalState = {get:() => saved, update:async (_key:string, value:object) => { saved = value; }};
  const startup = new DesktopStartup({globalState} as never, {} as never, "test", async () => "", () => {});
  assert.equal(await startup.selectFolder(), false);
  assert.deepEqual(await readdir(documents), []);
  tabGroups.all = [];
  assert.equal(await startup.selectFolder(), true);
  assert.deepEqual(opened, [join(documents, "EditorLM", "My Project")]);
  assert.deepEqual(await readdir(join(documents, "EditorLM")), ["My Project"]);
  assert.ok(await desktopFolders.ownsDesktopStarter(opened[0], saved));
});

test("a completed Desktop return does not replace a visible preview, including one restored while choosing", async () => {
  for (const c of [{}, { groups: [group(draft), group(preview)] }, { groups: [], restoreDuringChoice: true }])
    assert.deepEqual(await selectFolder(c), { opened: false, events: [] });
});

test("initial setup and uncertain returns retain folder selection, as do background-only previews", async () => {
  assert.deepEqual(await selectFolder({ fresh: true }), { opened: true, events: ["save", "vscode.openFolder:new"] });
  for (const c of [{ complete: false }, { trusted: false }, { consent: false }, { shell: false },
    { core: false }, { pending: true }, { unreadable: true }, { groups: [group(draft, preview)] }, { leaveDuringCheck: true }, { groups: [] }]) {
    const result = await selectFolder(c);
    assert.equal(result.opened, true, JSON.stringify(c));
    assert.equal(result.events.at(-1), "vscode.openFolder:previous");
  }
});
