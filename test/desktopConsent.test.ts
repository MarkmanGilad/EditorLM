import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { agentHosts, copilotAgentHost } from "../src/core/agentHosts.js";
import * as panel from "../src/ui/panel.js";
import * as welcome from "../src/ui/welcome.js";
import * as homeMessages from "../src/ui/homeMessages.js";
import * as desktopMessages from "../src/ui/desktopMessages.js";
import * as interfaceLocale from "../src/ui/interfaceLocale.js";
import * as agentInstallation from "../src/ui/agentInstallation.js";
import { homePresentationScript, usageReviewHtml, usageReviewScript } from "../src/ui/usageReview.js";

const tick = () => new Promise(resolve => setImmediate(resolve));
const submit = (documentId: number) => ({
  command: "accept-usage-consent", documentId, localToolsAccepted: true, editorLmTokenCostsAccepted: true,
});

// Run the actual startup decision, Home provider and setup tab together. The
// account, editor surface and save counter exist only in this test context.
async function launch(options: {
  focus?: "reject" | "hang" | "no-view" | "render-error";
  keyboard?: "source" | "preview" | "picker" | "elsewhere";
  route?: "explicit" | "installer";
  locale?: string;
  installed?: boolean;
  secondaryInstalling?: boolean;
  desktop?: boolean;
  local?: boolean;
  account?: string;
  session?: string;
  epoch?: number;
  displayDelay?: Promise<void>;
  initialRead?: Promise<void>;
  stage?: string;
  accepted?: boolean;
  sharedBar?: "waiting" | "presenting";
  builtInChat?: boolean;
  lateActivation?: boolean;
  deliveryFailed?: boolean;
  preparationFailed?: "throw" | "recovery";
} = {}) {
  const source = await readFile("out/src/extension.js", "utf8");
  const section = (from: string, to: string) => {
    const start = source.indexOf(from), end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start, from);
    return source.slice(start, end);
  };
  const actions: string[] = [], home: string[] = [], setup: string[] = [];
  const posted: any[] = [];
  const timers = new Map<object, {delay: number; run(): void}>();
  let receive!: (m: unknown) => Promise<void>, center!: (m: unknown) => Promise<void>;
  let visibility!: () => void, dispose!: () => void;
  const view = {
    visible: true, show(preserveFocus?:boolean) { if (!preserveFocus) data.keyboard = "home"; },
    onDidDispose(callback: () => void) {dispose = callback;},
    onDidChangeVisibility(callback: () => void) {visibility = callback;},
    webview: {
      set html(value: string) { home.push(value); },
      postMessage: async (message: unknown) => {posted.push(message); return true;},
      onDidReceiveMessage(callback: typeof receive) { receive = callback; },
    },
  };
  const data = {local: options.local !== false, accepted: Boolean(options.accepted), saves: 0, used: 1, percent: 2,
    keyboard: options.keyboard as string | undefined, reads: 0, choices: [] as string[],
    account: options.account ?? "active", epoch: options.epoch ?? 1, read: async () => options.initialRead, failWrite: false,
    tab: {}, session: options.session ?? "session", project: false, chatVisible: false, presented: false,
    busy: true, available: "", check: async () => {}};
  let answer!: (ready: boolean) => void, present!: () => void, activate!: () => void, failPreparation!: () => void;
  const chat = new Promise<boolean>(resolve => {answer = resolve;});
  const presentation = new Promise<void>(resolve => {present = resolve;});
  const accountService = {
    get displaySessionRevision() { return data.epoch; },
    state: async () => { data.reads++; await data.read(); return data.account; },
    getDisplayState: async () => {
      data.reads++;
      if (options.focus === "render-error") throw Error("unavailable");
      if (options.displayDelay) await options.displayDelay;
      return { state: data.account, stale: Boolean(data.epoch && data.account === "unavailable"),
        snapshot: data.epoch === 0 ? undefined : {fetchedAt: "2027-01-01", allowanceTokens: 10,
        usedTokens: data.used, reservedTokens: 0} };
    },
  };
  const scope = {
    accountService, pendingInitializationPanel: undefined, activeWelcomePanel: undefined,
    welcomeRenderRevision: 0, welcomeRenderStates: new WeakMap(),
    desktopStartup_js_1: {hasVisibleDesktopDocument: () => data.local && !data.project,
      hasRestoredMarkdownSplit: () => Boolean(options.keyboard) && data.local && !data.project},
    panel_js_1: panel, welcome_js_1: welcome, homeMessages_js_1: homeMessages, desktopMessages_js_1: desktopMessages,
    interfaceLocale_js_1: interfaceLocale, agentInstallation_js_1: agentInstallation,
    setTimeout(run: () => void, delay: number) {
      const timer = {unref() {}}; timers.set(timer, {run, delay}); return timer;
    },
    clearTimeout: (id: object) => timers.delete(id), setInterval: () => ({}), clearInterval() {},
    desktopSession_js_1: {desktopSessionFile: () => data.session, desktopUpdateStatus: async () => ({
      currentVersion: "2.8.0", availableVersion: data.available || undefined,
      busy: data.busy, phase: data.busy ? "downloading" : undefined, percent: data.percent,
    })},
    checkForDesktopUpdates: async () => {await data.check(); return {state:"current", currentVersion:"2.8.0"};},
    schoolMcp_js_1: {schoolStatus: async () => undefined},
    projectWorkflow_js_1: {getPrimaryInitializationAction: () => undefined},
    getWorkspaceRoot: () => data.project ? {} : undefined, getInitializationSnapshot: async () => ({initialized: false}),
    usageConsent_js_1: {hasUsageConsent: async () => data.accepted, acceptUsageConsent: async () => {
      if (data.failWrite) throw Error("unavailable");
      data.saves++; data.accepted = true;
    }},
    process: {platform: "win32", env: {}}, setupFolder_js_1: {cloudDocumentsRoot: () => undefined},
    node_os_1: {homedir: () => ""}, handleEditorGuideCommand: async () => false,
    capabilityIntegration_js_1: {revealCapabilitySetup: () => false},
    vscode: {workspace: {isTrusted: true}, ViewColumn: {Active: -1}, commands: {executeCommand: async (cmd: string, arg?: {preserveFocus?:boolean}) => {
      actions.push(cmd);
      if (cmd === "workbench.action.focusActiveEditorGroup") data.keyboard = "group";
      if (cmd === "chatgpt.openSidebar") data.chatVisible = true;
      if (cmd === "workbench.action.chat.open") {data.chatVisible = true; return chat;}
      if (cmd === "_editorlm.waitForAssistantView") return chat;
      if (cmd !== "editorlm.home.focus") return;
      if (!arg?.preserveFocus) data.keyboard = "home";
      data.chatVisible = false;
      if (options.focus === "reject") throw Error("no view");
      if (options.focus === "hang") return new Promise(() => {});
      if (options.focus !== "no-view" && !receive) provider.resolveWebviewView(view);
    }}, window: {
      state: {focused: options.keyboard !== "elsewhere"},
      activeTextEditor: options.keyboard === "source" ? {} : undefined,
      tabGroups: {activeTabGroup: {get activeTab() {return data.tab;}}},
      showErrorMessage: () => actions.push("error"),
      showWarningMessage: () => actions.push("warning"),
      createWebviewPanel: (id: string) => {
        actions.push(id);
        return {visible: true, reveal: () => actions.push("reveal"), onDidDispose() {}, webview: {
          set html(value: string) { setup.push(value); },
          onDidReceiveMessage(callback: typeof center) { center = callback; },
        }};
      },
    }},
  };
  const {provider, automatic, explicit, installer, refresh} = runInNewContext(
    section("async function openWelcomeIfNeeded(", "function showInitializationWait(")
      + section("async function focusEntryNavigation(", "async function handleEditorGuideCommand(")
      + section("async function refreshWelcomePanel(", "class EditorLmPanelProvider")
      + "const provider = new (class { " + section("resolveWebviewView(view)", "\n}\n") + " })();"
      + `({provider, automatic: () => openWelcomeIfNeeded(accountService, provider, "startup"),
        explicit: () => openWelcome(accountService, provider), installer: () => openWelcomeIfNeeded(accountService, provider),
        refresh: () => refreshWelcomePanel(accountService, provider)})`, scope);
  Object.assign(provider, {
    accountService, renderRevision: 0, panelDocument: 0, signInForm: {state: {}, renderRevision: 0},
    hasSavedSetup: async () => false, locale: options.locale ?? "en", interfaceLocale: () => provider.locale,
    chooseLocale: async (locale: string) => { data.choices.push(locale); provider.locale = locale; provider.localeChanged(); },
    desktopStartup: options.desktop === false ? undefined : {stage: options.stage ?? "ready", ownsCurrent: async () => false},
    desktopInstallation: [{name: "Codex", primary:true, phase: options.installed === false ? "failed" : "ready"},
      ...(options.secondaryInstalling ? [{name:"Claude Code", phase:"queued"}] : [])],
    onStateChanged: () => void refresh(),
  });
  if (options.sharedBar) {
    if (options.lateActivation) provider.desktopActivation = new Promise<void>(resolve => {activate = resolve;});
    const api = {} as typeof import("../src/integrations/desktopStartup.js");
    const first = options.builtInChat ? copilotAgentHost : "codex";
    const modules: Record<string, unknown> = {
      vscode: scope.vscode,
      "../core/agentHosts.js": {desktopStarterHosts: () => [first], agentHosts, copilotAgentHost},
      "../gateway/desktopSession.js": {desktopSession: async (action: string) => {
        actions.push(action);
        if (action === "workspace-ready") {
          await presentation;
          if (options.deliveryFailed) throw Error("unavailable");
          data.presented = true;
        }
      }},
    };
    const process = {platform: "darwin", env: {EDITORLM_DESKTOP_WAIT_CHAT:"1",
      EDITORLM_DESKTOP_FIRST_AGENT:agentHosts[first].extensionId.toLowerCase(), EDITORLM_DESKTOP_SESSION_FILE:"session"}};
    Object.assign(scope.process, process);
    runInNewContext(await readFile("out/src/integrations/desktopStartup.js", "utf8"),
      {exports: api, process, require: (id:string) => modules[id] ?? {}, console: {error() {}}});
    provider.desktopStartup = new api.DesktopStartup({} as never, {} as never, "test", async () => "", () => {});
    runInNewContext(section("async function focusEntryNavigation(", "async function openWelcome(")
      + section("// Account/setup visibility", "context.subscriptions.push"),
      {...scope, provider});
    if (options.preparationFailed) {
      const prepared = new Promise<void>(resolve => {failPreparation = resolve;});
      const prepare = runInNewContext(
        "new (class { " + section("async prepareAgents(options)", "constructor(accountService,") + " })()", {
          ...scope, process: {env: {EDITORLM_DESKTOP_AGENT_RECOVERY:"1"}},
          desktopAgents_js_1: {prepareDesktopAgents: async () => {
            await prepared;
            if (options.preparationFailed === "throw") throw Error("provider failed");
            provider.desktopInstallation[0].phase = "failed";
          }, desktopAgentExtension: () => undefined},
          agentInstallation_js_1: {requiredDesktopAgentsReady: () => false},
          desktopSession_js_1: modules["../gateway/desktopSession.js"],
        });
      const initialAgents = prepare.prepareAgents.call(provider);
      runInNewContext(section("void initialAgents?.catch(", "const welcomeTimer = setTimeout("),
        {provider, initialAgents, desktopSession_js_1: modules["../gateway/desktopSession.js"]});
    } else void provider.desktopStartup.finish().then(() => actions.push("finished"));
    await tick();
    if (options.sharedBar === "presenting") {answer(data.chatVisible); await tick();}
  }
  const done = options.route === "explicit" ? explicit() : options.route === "installer" ? installer() : automatic();
  await tick();
  const id = () => provider.panelDocument;
  const ready = (documentId = id()) => receive({command: "usage-review-visible", documentId});
  const deadline = () => [...timers.values()].find(timer => timer.delay === 4_000);
  const failSignOut = () => runInNewContext("({" + section("signOut: () =>", "resetViews: async") + "}).signOut()", {
    provider, accountService: {signOut: async () => {throw Error("sign out failed");}},
  });
  return {actions, home, setup, posted, data, done, provider, id, ready, deadline, explicit, refresh, failSignOut,
    get receive() {return receive;}, center: (m: unknown) => center(m), present, activate, failPreparation,
    answer: () => answer(data.chatVisible), unavailable: () => answer(false),
    hide() {view.visible = false; visibility();}, dispose: () => dispose()};
}

test("a display choice replaces only the current review without checking the account or approving anything", async () => {
  const f = await launch();
  await f.ready(); await f.done;
  const old = f.id(), before = f.data.reads;
  await f.receive({command: "interface-language", language:"ar", documentId:old});
  const next = f.id();
  assert.notEqual(next, old);
  assert.match(f.home.at(-1)!, /lang="ar" dir="rtl"/);
  await f.receive({command: "interface-language", language:"fr", documentId:old});
  await f.receive({command: "interface-language", language:"invalid", documentId:next});
  await f.receive(submit(old));
  await f.receive(submit(next)); // New document has not acknowledged visibility.
  assert.deepEqual(f.data.choices, ["ar"]);
  assert.equal(f.data.reads, before);
  assert.equal(f.data.saves, 0);
  await f.ready(next);
  await f.receive(submit(next));
  assert.equal(f.data.saves, 1);
});

test("changing the setup tab language retires the old form and ignores messages from another session", async () => {
  const f = await launch({route:"explicit"});
  await f.done;
  const before = f.data.reads;
  await f.center({command:"interface-language", language:"fr", documentId:1});
  assert.match(f.setup.at(-1)!, /lang="fr" dir="ltr"/);
  await f.center(submit(1));
  f.data.epoch++;
  await f.center({command:"interface-language", language:"he", documentId:2});
  assert.deepEqual(f.data.choices, ["fr"]);
  assert.equal(f.data.reads, before);
  assert.equal(f.data.saves, 0);
});

test("the shared sidebar stays with the chat until the desktop has presented the editor", async () => {
  for (const sharedBar of ["waiting","presenting"] as const) {
    const f = await launch({sharedBar});
    assert.equal(f.data.chatVisible, true, "Home replaced the chat before native readiness");
    assert.equal(f.deadline(), undefined);
    f.answer(); await tick();
    assert.equal(f.provider.desktopStartup.stage, "ready");
    assert.equal(f.data.presented, false);
    assert.deepEqual(f.actions, ["chatgpt.openSidebar","_editorlm.waitForAssistantView","workspace-ready","finished"]);
    assert.equal(f.home.length + f.setup.length, 0);
    f.present(); await tick();
    assert.equal(f.data.presented, true);
    assert.equal(f.actions.at(-1), "editorlm.home.focus");
    assert.match(f.home.at(-1)!, /id="usage-review"/);
    await f.ready(); await f.done;
    await f.receive(submit(f.id())); await tick();
    assert.equal(f.data.saves, 1);
    assert.equal(f.setup.length, 0);
    assert.equal(f.actions.length, 5, "no second agent action, focus or setup");
  }
});

test("the built-in Copilot panel finishes its own open command before Home, without a webview probe", async () => {
  const f = await launch({sharedBar:"waiting", builtInChat:true});
  assert.deepEqual(f.actions, ["workbench.action.chat.open"]);
  assert.equal(f.data.chatVisible, true);
  assert.equal(f.deadline(), undefined);
  f.answer(); await tick();
  assert.deepEqual(f.actions, ["workbench.action.chat.open", "workspace-ready", "finished"]);
  assert.equal(f.home.length + f.setup.length, 0);
  f.present(); await tick();
  assert.equal(f.actions.at(-1), "editorlm.home.focus");
  await f.ready(); await f.done;
  assert.equal(f.setup.length, 0);
  assert.equal(f.data.saves, 0);
});

test("a slow extension activation cannot consume the Home visibility deadline or block workspace readiness", async () => {
  const f = await launch({sharedBar: "presenting", lateActivation: true});
  f.present(); await tick();
  assert.equal(f.data.presented, true);
  assert.equal(f.data.chatVisible, true);
  assert.equal(f.deadline(), undefined);
  f.activate(); await tick();
  assert.equal(f.actions.at(-1), "editorlm.home.focus");
  assert.ok(f.deadline());
  f.deadline()!.run(); await f.done;
  assert.equal(f.setup.length, 1, "a missing visibility response still requires the original tab");
  assert.match(f.setup[0], /data-command="accept-usage-consent" disabled/);
  assert.equal(f.data.saves, 0);
});

test("deferred review rechecks the active document, session and decision without overriding a user action", async () => {
  for (const cause of ["folder", "tab", "no-document", "session", "explicit", "signed-out", "accepted", "late-folder", "late-tab"]) {
    const f = await launch({sharedBar: "presenting"});
    assert.equal(f.home.length + f.setup.length, 0);
    if (cause === "folder") f.data.project = true;
    if (cause === "tab") f.data.tab = {};
    if (cause === "no-document") f.data.local = false;
    if (cause === "session") f.data.session = "another";
    if (cause === "signed-out") f.data.account = "signed-out";
    if (cause === "accepted") f.data.accepted = true;
    if (cause === "explicit") await f.explicit();
    const count = f.actions.length;
    let finish!: () => void;
    if (cause.startsWith("late-")) f.data.read = () => new Promise(resolve => {finish = resolve;});
    f.present(); await tick();
    if (cause.startsWith("late-")) {
      if (cause === "late-tab") f.data.tab = {};
      else f.data.project = true;
      finish();
    }
    await f.done;
    assert.equal(f.actions.length, count, cause);
    assert.equal(f.setup.length, cause === "explicit" ? 1 : 0, cause);
    assert.equal(f.data.saves, 0);
    assert.equal(f.home.some(html => html.includes('id="usage-review"')), false);
  }
});

test("an account refresh binds only the new review, and an unavailable chat never triggers deferred Home", async () => {
  const f = await launch({sharedBar: "waiting"});
  f.data.epoch++;
  f.answer(); f.present(); await tick();
  await f.ready(); await f.done;
  assert.equal(f.provider.homeReview.document.sessionRevision, f.data.epoch);
  f.data.epoch++;
  await f.receive(submit(f.id()));
  assert.equal(f.data.saves, 0);
  const failed = await launch({sharedBar:"waiting"});
  failed.unavailable(); await failed.done;
  assert.equal(failed.actions.includes("workspace-failed"), true);
  assert.equal(failed.actions.includes("editorlm.home.focus"), false);
  assert.equal(failed.data.saves, 0);
});

test("a rejected presentation or failed preparation releases the wait without requesting Home", async () => {
  for (const failure of ["delivery", "throw", "recovery"] as const) {
    const f = await launch({sharedBar: "waiting", deliveryFailed: failure === "delivery",
      preparationFailed: failure === "delivery" ? undefined : failure});
    const waiting = f.provider.desktopStartup.pendingPresentation;
    if (failure === "delivery") {f.answer(); f.present();}
    else f.failPreparation();
    await tick();
    assert.equal(f.data.presented, false);
    assert.equal(f.actions.includes(failure === "delivery" ? "workspace-ready" :
      failure === "throw" ? "workspace-failed" : "workspace-agent-recovery"), true);
    assert.equal(f.actions.includes("editorlm.home.focus"), false);
    assert.equal(await waiting, false);
    await f.done;
    assert.equal(f.home.length + f.setup.length + f.data.saves, 0);
    assert.equal(f.deadline(), undefined);
  }
});

test("mandatory usage review keeps the restored source and preview selected", async () => {
  for (const locale of ["en", "he"]) {
    const f = await launch({locale});
    assert.equal(f.actions.includes("editorlm.welcome"), false, "a setup tab covers the visible source");
    assert.deepEqual(f.actions, ["editorlm.home.focus"]);
    const html = f.home.at(-1)!;
    assert.ok(html.includes(usageReviewHtml(locale === "he")));
    assert.equal(html.match(/type="checkbox"/g)?.length, 2);
    assert.match(html, /data-command="accept-usage-consent" disabled/);
    assert.match(html, /data-command="account-menu"/);
    assert.match(html, /data-command="show-desktop-update"/);
    assert.doesNotMatch(html, /data-command="open-welcome"|type="checkbox" checked/);
    assert.match(html, /<button data-review-installation hidden disabled>/);
    assert.ok(html.includes(locale === "he" ? 'dir="rtl"' : 'dir="ltr"'));
    assert.ok(welcome.getWelcomeHtml({workspaceOpen: false, initialized: false, accountState: "active",
      usageConsentAccepted: false, interfaceLocale: locale}).includes(usageReviewHtml(locale === "he")));
    const oldTimer = f.deadline()!;
    await f.receive({command: "panel-ready", documentId: f.id()});
    await f.ready(f.id() - 1);
    assert.equal(f.deadline(), oldTimer);
    await f.ready();
    await f.done;
    assert.equal(f.deadline(), undefined);
    f.data.used++; f.data.percent++;
    await f.provider.render();
    oldTimer.run();
    assert.equal(f.home.length, 1, "balance and progress refreshes preserve the same controls");
    assert.equal(f.setup.length + f.data.saves, 0);
  }
});

test("checking, an offer, progress and completion update only the updater while one box is checked", async () => {
  const f = await launch();
  await f.ready(); await f.done;
  const id = f.id(), input = {checked: true};
  const button = {dataset: {command: ""}, disabled: false, setAttribute() {}};
  const fields = ["base", "offer", "warning", "progress", "result"].map(update => ({dataset:{update}, textContent:""}));
  const box = {hidden:false, classList:{toggle(){}}, querySelector: () => button, querySelectorAll: () => fields};
  let update!: (event:any) => void;
  const script = [...f.home.at(-1)!.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)][1][1];
  runInNewContext(script, {
    document:{querySelector: (selector:string) => {
      assert.equal(selector, ".desktop-update", "the updater must not read or replace the review");
      return box;
    }, querySelectorAll: () => []},
    window:{addEventListener: (_:string, fn:typeof update) => { update = fn; }},
    vscode:{postMessage() {}},
  });
  const apply = () => {
    const data = f.posted.at(-1);
    assert.equal(data.documentId, id);
    assert.doesNotMatch(JSON.stringify(data), /[Cc]onsent|[Aa]ccepted|checked/);
    update({data});
    assert.equal(f.home.length, 1, "no replacement document");
    assert.equal(input.checked, true);
    assert.equal(f.setup.length + f.data.saves, 0);
  };
  f.data.busy = false;
  let complete!: () => void;
  f.data.check = () => new Promise(resolve => {complete = resolve;});
  const checking = f.receive({command:"check-desktop-update"});
  await tick(); apply();
  assert.equal(button.disabled, true);
  complete(); await checking; await tick(); apply();
  assert.equal(button.disabled, false);
  assert.match(fields[4].textContent, /up to date/);
  f.data.available = "2.8.1";
  await f.provider.render(); apply();
  assert.equal(button.dataset.command, "download-desktop-update");
  assert.match(fields[1].textContent, /2\.8\.1/);
  f.data.busy = true; f.data.percent = 37;
  await f.provider.render(); apply();
  assert.equal(button.dataset.command, "show-desktop-update");
  assert.match(fields[3].textContent, /37%/);
  f.data.busy = false; f.data.available = "";
  await f.provider.render(); apply();
  assert.equal(button.dataset.command, "check-desktop-update");
  assert.equal(fields[3].textContent, "");
  update({data: {...f.posted.at(-1), reviewUpdate:{command:"accept-usage-consent"}}});
  assert.equal(button.dataset.command, "check-desktop-update");
});

test("registering a secondary assistant leaves a partially checked review in the same document", async () => {
  for (const locale of ["he", "en"]) {
    const f = await launch({locale, secondaryInstalling:true});
    await f.ready(); await f.done;
    const id = f.id(), html = f.home[0];
    assert.match(html, /<button data-review-installation data-command="open-welcome">/);
    assert.ok(html.includes(locale === "he" ? "התקנת הסוכנים" : "Assistant installation"));
    // A full webview HTML assignment creates fresh inputs, even for identical
    // markup. Live updates run only the document's own panel-data listener.
    let generation = 0, update!: (event:any)=>void;
    const inputs = new Map<string, {checked:boolean; addEventListener():void}>();
    const getElementById = (key:string) => {
      if (generation !== f.home.length) {
        inputs.clear();
        generation = f.home.length;
        for (const match of f.home.at(-1)!.matchAll(/<input id="([^"]+)" type="checkbox"[^>]*>/g))
          inputs.set(match[1], {checked:/\bchecked\b/.test(match[0]), addEventListener() {}});
      }
      return inputs.get(key);
    };
    const local = getElementById("local-tools-consent")!, costs = getElementById("editorlm-token-consent")!;
    assert.equal(inputs.size, 2);
    const accept = {disabled:/data-command="accept-usage-consent" disabled/.test(html), addEventListener() {}};
    const install = {hidden:false, disabled:false, dataset:{command:"open-welcome"}, addEventListener() {}};
    const box = {hidden:false, classList:{toggle(){}}, querySelector:()=>({dataset:{}, setAttribute(){}}), querySelectorAll:()=>[]};
    const messages: unknown[] = [];
    const scripts = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map(match => match[1]);
    runInNewContext(scripts.join("\n"), {
      document:{
        getElementById,
        querySelector:(selector:string)=>selector === ".desktop-update" ? box : accept,
        querySelectorAll:(selector:string)=>selector.includes("[data-review-installation]") ? [install] : [],
        addEventListener() {},
      },
      window:{addEventListener:(name:string, fn:typeof update)=>{if (name === "message") update=fn;}},
      requestAnimationFrame() {},
      acquireVsCodeApi:()=>({getState:()=>undefined, postMessage:(message:unknown)=>messages.push(message)}),
    });
    assert.deepEqual([local.checked, costs.checked, accept.disabled], [false, false, true]);
    local.checked = true;
    for (const phase of ["extracting", "ready", "queued", "ready"]) {
      f.provider.desktopInstallation[1].phase = phase;
      f.provider.refresh(); await tick();
      assert.equal(f.home.length, 1, phase + " replaced the form");
      assert.equal(f.id(), id);
      const data = f.posted.at(-1);
      assert.equal(data.documentId, id);
      assert.doesNotMatch(JSON.stringify(data), /[Cc]onsent|[Aa]ccepted|checked/);
      update({data});
      assert.equal(getElementById("local-tools-consent"), local);
      assert.equal(getElementById("editorlm-token-consent"), costs);
      assert.equal(install.hidden, phase === "ready");
      assert.equal(install.disabled, phase === "ready");
      assert.equal(install.dataset.command, phase === "ready" ? undefined : "open-welcome");
      assert.deepEqual([local.checked, costs.checked, accept.disabled], [true, false, true]);
      assert.equal(f.data.saves + f.setup.length, 0);
      assert.equal(JSON.stringify(messages), JSON.stringify([{command:"panel-ready", documentId:id}]));
    }
    update({data:{type:"panel-data", documentId:id-1, reviewInstalling:true}});
    update({data:{type:"panel-data", documentId:id, reviewInstalling:"true"}});
    assert.equal(install.hidden, true);
    assert.equal(install.disabled, true);
    assert.deepEqual(f.actions, ["editorlm.home.focus"]);
    assert.equal(f.data.saves, 0);
  }
});

test("a session change while the secondary assistant finishes retires the old form", async () => {
  const f = await launch({secondaryInstalling:true});
  await f.ready(); await f.done;
  const id = f.id();
  f.provider.desktopInstallation[1].phase = "ready";
  f.data.epoch++;
  f.provider.refresh(); await tick();
  assert.notEqual(f.id(), id);
  assert.doesNotMatch(f.home.at(-1)!, /id="usage-review"/);
  await f.ready(id); await f.receive(submit(id));
  assert.equal(f.data.saves + f.setup.length, 0);
});

test("an identity change or hidden view during update checking retires the review without opening another tab", async () => {
  for (const cause of ["identity", "hidden"]) {
    const f = await launch();
    await f.ready(); await f.done;
    const previous = f.id();
    let complete!: () => void;
    f.data.check = () => new Promise(resolve => {complete = resolve;});
    const checking = f.receive({command:"check-desktop-update"});
    await tick();
    if (cause === "hidden") f.hide();
    else f.data.epoch++;
    complete(); await checking; await tick();
    await f.receive(submit(previous));
    assert.equal(f.setup.length + f.data.saves, 0);
    assert.doesNotMatch(f.home.at(-1)!, /id="usage-review"/);
  }
});

test("a restored desktop document shows an unavailable account in Home without a consent form", async () => {
  for (const locale of ["en", "he"]) for (const accepted of [false, true]) {
    const f = await launch({account: "unavailable", accepted, locale, sharedBar: "waiting", lateActivation: true});
    assert.equal(f.home.length + f.setup.length, 0);
    f.answer(); f.present(); await tick();
    assert.equal(f.actions.includes("editorlm.home.focus"), false);
    f.activate(); await tick();
    assert.equal(f.setup.length, 0);
    assert.equal(f.actions.filter(x => x === "editorlm.home.focus").length, 1);
    const html = f.home.at(-1)!;
    assert.match(html, locale === "he" ? /לא הצליח לבדוק את מצב החשבון/ : /could not verify your account status/);
    assert.match(html, /id="account-retry"[^>]*role="alert"/);
    assert.match(html, /data-command="refresh-account"/);
    assert.doesNotMatch(html, /id="usage-review"|data-command="(accept-usage-consent|open-welcome|open-setup)"/);
    const old = f.id();
    await f.receive({command: "panel-ready", documentId: old});
    await f.ready();
    await f.receive({command: "account-retry-visible", documentId: old + 1});
    assert.ok(f.deadline());
    await f.receive(submit(old));
    assert.equal(f.data.saves, 0);
    await f.receive({command: "account-retry-visible", documentId: old}); await f.done;
    assert.equal(f.deadline(), undefined);
    await f.receive(submit(old));
    await f.receive({command: "refresh-account"}); await tick();
    assert.match(f.home.at(-1)!, /id="account-retry"/);
    assert.equal(f.data.accepted, accepted);
    assert.equal(f.data.saves, 0);
    f.data.account = "active";
    await f.receive({command: "refresh-account"}); await tick();
    assert.equal(f.setup.length, 0);
    assert.doesNotMatch(f.home.at(-1)!, /id="account-retry"/);
    await f.receive(submit(old));
    assert.equal(f.data.saves, 0);
    if (accepted) assert.doesNotMatch(f.home.at(-1)!, /id="usage-review"/);
    else {
      assert.match(f.home.at(-1)!, /id="usage-review"/);
      await f.receive({command: "account-retry-visible", documentId: f.id()});
      await f.receive(submit(f.id()));
      assert.equal(f.data.saves, 0);
      await f.ready(); await f.receive(submit(f.id())); await tick();
      assert.equal(f.data.saves, 1);
    }
  }
});

test("a missing first Desktop session read preserves restored work and offers Retry until verified", async () => {
  for (const locale of ["en", "he"]) for (const accepted of [false, true]) {
    const f = await launch({account:"signed-out", epoch:0, accepted, locale, sharedBar:"waiting", lateActivation:true});
    assert.equal(f.setup.length + f.home.length, 0);
    f.answer(); f.present(); await tick();
    assert.equal(f.actions.includes("editorlm.home.focus"), false);
    f.activate(); await tick();
    const html = f.home.at(-1)!;
    assert.match(html, /id="account-retry"[^>]*role="alert"/);
    assert.match(html, locale === "he" ? /לא הצליח לבדוק את מצב החשבון/ : /could not verify your account status/);
    assert.match(html, locale === "he" ? /נסה להתחבר שוב/ : /Retry connection/);
    assert.match(html, /data-command="refresh-account"/);
    assert.doesNotMatch(html, /data-sign-in-command=|id="usage-review"|data-command="(open-setup|accept-usage-consent|open-welcome)"/);
    const old = f.id();
    await f.receive({command:"account-retry-visible", documentId:old + 1});
    await f.ready(); await f.receive(submit(old));
    assert.ok(f.deadline());
    await f.receive({command:"account-retry-visible", documentId:old}); await f.done;
    await f.receive({command:"refresh-account"}); await tick();
    assert.match(f.home.at(-1)!, /id="account-retry"/);
    assert.equal(f.data.account, "signed-out");
    f.data.account = "active"; f.data.epoch++;
    await f.receive({command:"refresh-account"}); await tick();
    assert.notEqual(f.id(), old);
    assert.doesNotMatch(f.home.at(-1)!, /id="account-retry"|data-sign-in-command=/);
    await f.receive({command:"account-retry-visible", documentId:old});
    await f.ready(old); await f.receive(submit(old)); await f.receive(submit(f.id()));
    assert.equal(f.setup.length + f.data.saves, 0);
    assert.equal(f.data.accepted, accepted);
    if (accepted) assert.doesNotMatch(f.home.at(-1)!, /id="usage-review"/);
    else {
      assert.match(f.home.at(-1)!, /data-command="accept-usage-consent" disabled/);
      assert.equal((f.home.at(-1)!.match(/type="checkbox"/g) ?? []).length, 2);
      assert.doesNotMatch(f.home.at(-1)!, /<input[^>]*\bchecked\b/);
      await f.ready(); await f.receive(submit(f.id())); await tick();
      assert.equal(f.data.saves, 1);
    }
  }
});

test("a signed-out startup retry retires on sign-out or a changed session, even without a billing snapshot", async () => {
  for (const cause of ["sign-out", "replacement", "revoked", "prior-snapshot"]) {
    const f = await launch({account:"signed-out", epoch:0, accepted:true});
    const old = f.id();
    assert.match(f.home.at(-1)!, /id="account-retry"/);
    if (cause === "sign-out") await assert.rejects(f.failSignOut(), /sign out failed/);
    if (cause === "replacement") f.data.session = "other";
    if (cause === "revoked") f.data.account = "suspended";
    if (cause === "prior-snapshot") f.data.epoch = 2;
    if (cause !== "sign-out") f.provider.refresh();
    await tick(); await f.done;
    assert.notEqual(f.id(), old, cause);
    assert.doesNotMatch(f.home.at(-1)!, /id="(account-retry|usage-review)"/, cause);
    if (cause !== "revoked") assert.match(f.home.at(-1)!, /data-sign-in-command="start-sign-in"/);
    await f.receive({command:"account-retry-visible", documentId:old}); await f.receive(submit(old));
    assert.equal(f.setup.length + f.data.saves, 0);
  }
  const pending = await launch({account:"signed-out", epoch:0, sharedBar:"presenting"});
  await assert.rejects(pending.failSignOut(), /sign out failed/);
  pending.present(); await pending.done;
  assert.equal(pending.home.length + pending.setup.length + pending.data.saves, 0);
});

test("the initial account read uses the restored document at decision time without suppressing required setup", async () => {
  for (const transition of ["arrives", "closes", "active-empty", "active-tab", "active-replaced", "failed", "revoked",
    "sign-out", "session", "tab", "explicit"]) {
    let finish!: () => void;
    const initialRead = new Promise<void>(resolve => {finish = resolve;});
    const f = await launch({account:"signed-out", epoch:0, local:transition !== "arrives", initialRead});
    if (transition === "arrives") f.data.local = true;
    if (["closes", "active-empty", "failed", "revoked"].includes(transition)) f.data.local = false;
    if (transition.startsWith("active-")) {
      f.data.account = "active"; f.data.epoch = transition === "active-replaced" ? 2 : 1; f.data.tab = {};
    }
    if (transition === "failed") f.provider.desktopInstallation[0].phase = "failed";
    if (transition === "revoked") f.data.account = "suspended";
    if (transition === "sign-out") await assert.rejects(f.failSignOut(), /sign out failed/);
    if (transition === "session") f.data.session = "other";
    if (transition === "tab") f.data.tab = {};
    if (transition === "explicit") { f.data.read = async () => {}; await f.explicit(); }
    const count = f.actions.length;
    finish(); await tick();
    if (transition === "arrives") {
      assert.match(f.home.at(-1)!, /id="account-retry"/);
      await f.receive({command:"account-retry-visible", documentId:f.id()});
    } else if (transition === "active-tab" || transition === "active-replaced") {
      assert.match(f.home.at(-1)!, /id="usage-review"/);
      await f.ready();
    } else if (["session", "sign-out", "tab", "explicit"].includes(transition)) assert.equal(f.actions.length, count, transition);
    else assert.equal(f.setup.length, 1, transition);
    await f.done;
    assert.equal(f.data.saves, 0);
  }
});

test("the second account read discards a late answer for an obsolete window or session", async () => {
  for (const cause of ["tab", "session", "sign-out", "another-account", "explicit"]) {
    const f = await launch({account:"signed-out", epoch:0, sharedBar:"presenting", keyboard:"preview"});
    let finish!: () => void;
    const read = new Promise<void>(resolve => {finish = resolve;});
    f.data.read = () => read;
    f.present(); await tick();
    if (cause === "session") f.data.session = "other";
    if (cause === "tab") f.data.tab = {};
    if (cause === "another-account") {f.data.account = "active"; f.data.epoch = 2;}
    if (cause === "sign-out") await assert.rejects(f.failSignOut(), /sign out failed/);
    if (cause === "explicit") {f.data.read = async () => {}; await f.explicit();}
    const count = f.actions.length;
    finish(); await tick();
    assert.equal(f.actions.length, count, cause);
    await f.done;
    assert.equal(f.setup.length, cause === "explicit" ? 1 : 0);
    if (cause !== "explicit") assert.equal(f.data.keyboard, "preview", cause);
    assert.equal(f.data.saves, 0);
  }
});

test("a first verified restriction during presentation still shows regular account setup", async () => {
  // The CSP nonces are fresh on every render. Compare the complete visible markup.
  const main = (html: string) => {
    const content = html.match(/<main>[\s\S]*?<\/main>/)?.[0];
    assert.ok(content);
    return content;
  };
  for (const account of ["suspended", "invited", "closing", "deleted", "missing", "unconfigured"]) {
    const f = await launch({account:"signed-out", epoch:0, sharedBar:"presenting", accepted:true});
    f.data.account = account;
    if (!["missing", "unconfigured"].includes(account)) f.data.epoch = 1;
    f.present(); await f.done;
    const direct = await launch({account, epoch:f.data.epoch, accepted:true});
    await direct.done;
    assert.equal(f.setup.length, 1, account);
    assert.equal(f.home.length, 1, account);
    assert.equal(main(f.home[0]), main(direct.home[0]), account);
    assert.equal(main(f.setup[0]), main(direct.setup[0]), account);
    assert.doesNotMatch(f.home[0], /id="(account-retry|usage-review)"/);
    assert.equal(f.data.saves, 0, account);
  }
});

test("a first verified recovery uses only the latest terms decision", async () => {
  for (const account of ["signed-out", "unavailable"]) for (const accepted of [false, true]) {
    const f = await launch({account, epoch:0, sharedBar:"presenting", accepted:!accepted});
    f.data.account = "active"; f.data.epoch = 1; f.data.accepted = accepted;
    f.present(); await tick();
    if (accepted) assert.equal(f.home.length, 0);
    else {
      assert.match(f.home.at(-1)!, /data-command="accept-usage-consent" disabled/);
      assert.doesNotMatch(f.home.at(-1)!, /<input[^>]*\bchecked\b/);
      await f.ready();
    }
    await f.done;
    assert.equal(f.setup.length + f.data.saves, 0);
  }
});

test("a changed layout requires the new retry notice to be visible even when the account state is unchanged", async () => {
  const f = await launch({account:"signed-out", epoch:0});
  const old = f.id();
  f.data.available = "2.8.1";
  await f.receive({command:"refresh-account"}); await tick();
  assert.notEqual(f.id(), old);
  assert.match(f.home.at(-1)!, /id="account-retry"/);
  await f.receive({command:"account-retry-visible", documentId:old});
  await f.ready(); await f.receive(submit(old)); await f.receive(submit(f.id()));
  assert.ok(f.deadline());
  await f.receive({command:"account-retry-visible", documentId:f.id()}); await f.done;
  assert.equal(f.setup.length + f.data.saves, 0);
});

test("the first billing snapshot replaces only the notice, in Home, without accepting terms", async () => {
  for (const acknowledged of [false, true]) {
    const f = await launch({account:"unavailable", epoch:0});
    const old = f.id();
    assert.match(f.home.at(-1)!, /id="account-retry"/);
    if (acknowledged) await f.receive({command:"account-retry-visible", documentId:old});
    f.data.account = "active"; f.data.epoch++;
    await f.receive({command:"refresh-account"}); await tick();
    assert.equal(f.setup.length, 0);
    assert.equal(f.actions.includes("warning"), false);
    assert.doesNotMatch(f.home.at(-1)!, /id="account-retry"/);
    assert.match(f.home.at(-1)!, /id="usage-review"/);
    const current = f.id();
    assert.notEqual(current, old);
    await f.receive({command:"account-retry-visible", documentId:old});
    await f.ready(old); await f.receive(submit(old)); await f.receive(submit(current));
    assert.equal(f.data.saves, 0);
    await f.ready(current); await f.done;
    await f.receive(submit(old));
    assert.equal(f.data.saves, 0);
    await f.receive(submit(current)); await tick();
    assert.equal(f.data.saves, 1);
    assert.equal(f.setup.length, 0);
  }
});

test("a slow Home read can still display Retry after the status warning timed out", async () => {
  let finish!: () => void;
  const delay = new Promise<void>(resolve => {finish = resolve;});
  const f = await launch({account:"unavailable", epoch:0, displayDelay:delay});
  assert.equal(f.home.length, 0);
  f.deadline()!.run(); await f.done;
  assert.equal(f.actions.includes("warning"), true);
  finish(); await tick();
  assert.match(f.home.at(-1)!, /id="account-retry"/);
  await f.ready(); await f.receive(submit(f.id()));
  assert.equal(f.data.saves + f.setup.length, 0);
});

test("a visible connection notice cannot acknowledge or submit terms, even after a stale session refresh", async () => {
  const f = await launch({account:"unavailable"});
  const old = f.id();
  await f.receive({command:"account-retry-visible", documentId:old}); await f.done;
  f.data.session = "replacement"; f.data.epoch++; f.data.account = "signed-out";
  await f.receive({command:"refresh-account"}); await tick();
  assert.match(f.home.at(-1)!, /Sign in to your EditorLM account/);
  assert.doesNotMatch(f.home.at(-1)!, /id="(account-retry|usage-review)"/);
  await f.receive({command:"account-retry-visible", documentId:old});
  await f.ready(); await f.receive(submit(old));
  assert.equal(f.data.saves + f.setup.length, 0);
});

test("Retry reveals Home without moving input from either document pane, a picker or another window", async () => {
  for (const locale of interfaceLocale.locales) {
    for (const keyboard of ["source", "preview", "picker", "elsewhere"] as const) {
      const f = await launch({account:"signed-out", epoch:0, keyboard, locale});
      const html = f.home.at(-1)!;
      assert.ok(html.includes('<html lang="' + locale + '" dir="' + interfaceLocale.direction(locale) + '">'));
      assert.match(html, /id="account-retry"[^>]*role="alert"/);
      assert.match(html, /data-command="refresh-account"/);
      assert.deepEqual(f.actions, ["editorlm.home.focus"]);
      assert.equal(f.data.keyboard, keyboard);
      await f.receive({command:"account-retry-visible", documentId:f.id()});
      await f.done;
      assert.equal(f.data.saves + f.setup.length, 0);
    }
  }
  const stale = await launch({account:"unavailable", epoch:1, keyboard:"source"});
  assert.equal(stale.data.keyboard, "source");
  await stale.receive({command:"account-retry-visible", documentId:stale.id()}); await stale.done;
  const terms = await launch({account:"active", epoch:1, keyboard:"source"});
  assert.equal(terms.data.keyboard, "home");
  assert.match(terms.home.at(-1)!, /id="usage-review"/);
  await terms.ready(); await terms.done;
  assert.equal(terms.data.saves, 0);
});

test("switching Retry between RTL languages keeps the selector and requires the new visible notice", async () => {
  const f = await launch({account:"signed-out", epoch:0, locale:"he", keyboard:"picker"});
  const old = f.id();
  assert.match(f.home.at(-1)!, /lang="he" dir="rtl"/);
  await f.receive({command:"interface-language", language:"ar", documentId:old});
  const next = f.id();
  assert.notEqual(next, old);
  assert.match(f.home.at(-1)!, /lang="ar" dir="rtl"/);
  assert.match(f.home.at(-1)!, /id="account-retry"[^>]*role="alert"/);
  await f.receive({command:"account-retry-visible", documentId:old});
  assert.ok(f.deadline());
  await f.receive({command:"account-retry-visible", documentId:next}); await f.done;
  assert.equal(f.data.keyboard, "picker");
  assert.equal(f.setup.length + f.data.saves, 0);
});

test("a retry notice acknowledges only its own visible warning and usable retry control", () => {
  const messages: any[] = [], listeners: Record<string, () => void> = {};
  const box = () => ({width:165, height:42, left:0, right:165, top:5, bottom:47});
  let top = 55, covered = false;
  const button = {disabled:true, getBoundingClientRect:() => ({...box(), top, bottom:top+42}),
    contains:(element:unknown) => element === button};
  let focused = 0;
  const body = {};
  const heading = {querySelector:() => button, getBoundingClientRect:box, focus() {focused++;}};
  const document = {body, activeElement:body, visibilityState:"hidden", documentElement:{scrollWidth:180, scrollHeight:900},
    elementFromPoint:() => covered ? heading : button,
    getElementById:(id:string) => id === "account-retry" ? heading : undefined,
    addEventListener:(name:string, callback:()=>void) => {listeners[name] = callback;}, removeEventListener() {}};
  runInNewContext(homePresentationScript(14, true), {
    document, window:{addEventListener:(name:string, callback:()=>void) => {listeners[name] = callback;},
      removeEventListener() {}}, innerWidth:180, innerHeight:100,
    getComputedStyle:() => ({visibility:"visible"}), requestAnimationFrame:(cb:()=>void) => cb(),
    vscode:{postMessage:(message:unknown) => messages.push(message)},
  });
  assert.equal(messages.length, 0);
  document.visibilityState = "visible"; listeners.visibilitychange();
  assert.equal(messages.length, 0);
  button.disabled = false; top = 115; listeners.visibilitychange();
  assert.equal(messages.length, 0);
  top = 75; listeners.visibilitychange();
  assert.equal(messages.length, 0);
  top = 55; covered = true; listeners.visibilitychange();
  assert.equal(messages.length, 0);
  covered = false; listeners.scroll(); listeners.visibilitychange();
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), [{command:"account-retry-visible", documentId:14}]);
  assert.equal(focused, 0);
});

test("an interrupted account check retires a visible consent document and cannot approve it on recovery", async () => {
  const f = await launch();
  await f.ready(); await f.done;
  const old = submit(f.id());
  f.data.account = "unavailable";
  await f.receive(old); await tick();
  assert.match(f.home.at(-1)!, /id="account-retry"/);
  assert.doesNotMatch(f.home.at(-1)!, /id="usage-review"/);
  await f.receive(old);
  assert.equal(f.data.saves, 0);
  f.data.account = "active"; f.data.epoch++;
  await f.receive({command:"refresh-account"}); await tick();
  assert.match(f.home.at(-1)!, /data-command="open-welcome"/);
  await f.receive(old); await f.ready(); await f.receive(submit(f.id()));
  assert.equal(f.data.saves, 0);
  assert.equal(f.setup.length, 0);
});

test("a service interruption during presentation cannot cover the restored document", async () => {
  const f = await launch({sharedBar: "presenting"});
  f.data.account = "unavailable"; f.present(); await tick();
  assert.match(f.home.at(-1)!, /id="account-retry"/);
  await f.receive({command:"account-retry-visible", documentId:f.id()}); await f.done;
  f.data.account = "suspended";
  await f.receive({command:"refresh-account"}); await tick();
  assert.match(f.home.at(-1)!, /account is paused/i);
  assert.doesNotMatch(f.home.at(-1)!, /id="(usage-review|account-retry)"/);
  assert.equal(f.data.saves + f.setup.length, 0);
});

test("an unconfirmed account warning falls back to a notification without covering the source", async () => {
  for (const account of ["unavailable", "signed-out"]) for (const focus of ["reject", "hang", "no-view", "render-error", "silence"] as const) {
    const f = await launch({account, epoch:account === "signed-out" ? 0 : 1, focus:focus === "silence" ? undefined : focus});
    f.deadline()?.run(); await f.done; await tick();
    assert.equal(f.actions.filter(x => x === "warning").length, 1, focus);
    assert.equal(f.setup.length + f.data.saves, 0);
  }
});

test("offline account handling is exclusive to automatic, trusted, restored documents", async () => {
  for (const account of ["unavailable", "signed-out"]) for (const options of [{route:"explicit"}, {route:"installer"}, {local:false}, {installed:false}, {desktop:false},
    {stage:"trust"}, {stage:"consent"}, {stage:"failed"}, {session:""}] as const) {
    const f = await launch({account, epoch:account === "signed-out" ? 0 : 1, ...options});
    await f.done;
    assert.equal(f.setup.length, 1, JSON.stringify(options));
    assert.equal(f.home.some(html => html.includes('id="account-retry"')), false);
    assert.equal(f.data.saves, 0);
  }
});

test("missing, blocked, unconfirmed or discarded Home returns to exactly one setup tab", async () => {
  for (const focus of ["reject", "hang", "no-view", "render-error", "silence", "hide", "dispose"] as const) {
    const f = await launch({focus: focus === "silence" || focus === "hide" || focus === "dispose" ? undefined : focus});
    const old = f.id();
    if (focus === "hide") f.hide();
    if (focus === "dispose") f.dispose();
    f.deadline()?.run();
    await f.done;
    await tick();
    assert.equal(f.actions.filter(x => x === "editorlm.welcome").length, 1, focus);
    assert.equal(f.setup.length, 1, focus);
    assert.match(f.setup[0], /data-command="accept-usage-consent" disabled/);
    if (f.receive) { await f.ready(old); await f.receive(submit(old)); }
    assert.equal(f.data.saves, 0);
  }
});

test("explicit, installer, account, recovery and non-document cases stay on their normal route", async () => {
  for (const options of [{route:"explicit"}, {route:"installer"}, {local:false}, {installed:false}, {stage:"consent"},
    {stage:"trust"}, {stage:"failed"}, {account:"signed-out"}, {account:"suspended"}] as const) {
    const f = await launch(options);
    await f.done;
    assert.equal(f.actions.at(-1), "editorlm.welcome", JSON.stringify(options));
    assert.equal(f.home.some(html => html.includes('id="usage-review"')), false);
    assert.equal(f.data.saves, 0);
  }
  const optional = await launch({accepted:true});
  await optional.done;
  assert.deepEqual(optional.actions, []);
});

test("only the current visible review accepts both explicit booleans once", async () => {
  const f = await launch();
  const message = submit(f.id());
  await f.receive(message);
  await f.ready(); await f.done;
  for (const invalid of [{documentId: 0}, {localToolsAccepted: 1}, {editorLmTokenCostsAccepted: "true"},
    {editorLmTokenCostsAccepted: false}, {localToolsAccepted: undefined}]) await f.receive({...message, ...invalid});
  assert.equal(f.data.saves, 0);
  await Promise.all([f.receive(message), f.receive(message)]);
  await tick(); await f.receive(message);
  assert.equal(f.data.saves, 1);
  assert.equal(f.setup.length, 0);
  assert.doesNotMatch(f.home.at(-1)!, /id="usage-review"/);
});

test("a changed account, host, editor or superseded review invalidates an outstanding decision", async () => {
  for (const cause of ["identity", "account", "document", "stage", "hidden", "explicit", "accepted-elsewhere"]) {
    const f = await launch();
    const old = submit(f.id());
    await f.ready(); await f.done;
    let resume!: () => void;
    f.data.read = () => new Promise<void>(resolve => { resume = resolve; });
    const pending = f.receive(old);
    await tick();
    f.data.read = async () => {};
    if (cause === "identity") f.data.epoch++;
    if (cause === "account") f.data.account = "signed-out";
    if (cause === "document") f.data.local = false;
    if (cause === "stage") f.provider.desktopStartup.stage = "failed";
    if (cause === "hidden") f.hide();
    if (cause === "explicit") await f.explicit();
    if (cause === "accepted-elsewhere") f.data.accepted = true;
    resume(); await pending; await tick();
    await f.receive(old);
    assert.equal(f.data.saves, 0, cause);
    assert.equal(f.setup.length, cause === "explicit" ? 1 : 0, cause);
    assert.doesNotMatch(f.home.at(-1)!, /id="usage-review"/, cause);
  }
});

test("explicit setup preempts the unconfirmed Home, invalidates stale IDs and preserves unrelated host consent", async () => {
  const f = await launch();
  const timer = f.deadline()!, old = submit(f.id());
  await f.explicit(); await f.done;
  timer.run(); await f.receive(old);
  assert.equal(f.setup.length, 1);
  const centerId = () => Number(/const documentId = (\d+);/.exec(f.setup.at(-1)!)?.[1]);
  const first = centerId();
  f.data.epoch++; await f.refresh();
  assert.notEqual(centerId(), first);
  await f.center(submit(first));
  assert.equal(f.data.saves, 0);
  f.data.accepted = true;
  await f.center(submit(centerId()));
  assert.equal(f.data.saves, 0, "do not overwrite an existing record");
});

test("a single explicit decision on the original tab still advances to setup", async () => {
  const f = await launch({route:"explicit"});
  await f.done;
  const first = Number(/const documentId = (\d+);/.exec(f.setup[0])?.[1]);
  await f.center(submit(first)); await tick();
  assert.equal(f.data.saves, 1);
  assert.doesNotMatch(f.setup.at(-1)!, /id="usage-review"/);
  assert.match(f.setup.at(-1)!, /data-command="open-setup"/);
  await f.center(submit(first));
  assert.equal(f.data.saves, 1);
});

test("a failed write keeps the visible decision available for an explicit retry", async () => {
  const f = await launch();
  await f.ready(); await f.done;
  f.data.failWrite = true;
  await f.receive(submit(f.id())); await tick();
  assert.equal(f.data.saves, 0);
  assert.equal(f.actions.at(-1), "error");
  f.data.failWrite = false;
  await f.receive(submit(f.id()));
  assert.equal(f.data.saves, 1);
});

for (const picker of [false, true])
test("keyboard-accessible native inputs require two choices, a trusted click and a visible frame" +
    (picker ? " without taking focus from the language selector" : ""), () => {
  const messages: any[] = [], listeners: Record<string, () => void> = {};
  const control = () => ({
    checked: false, disabled: false, handlers: {} as Record<string, (event?: unknown) => void>,
    addEventListener(name: string, callback: () => void) { this.handlers[name] = callback; },
    getBoundingClientRect: () => ({width: 20, height: 20, left: 4, right: 24, top: 5, bottom: 25}),
  });
  const local = control(), costs = control(), accept = control();
  accept.disabled = true;
  let focused = false;
  const heading = {...control(), focus() {focused = true;}};
  const body = {};
  const document = { body, activeElement: picker ? control() : body, visibilityState:"hidden", documentElement: {scrollWidth:180, scrollHeight:900},
    getElementById: (id:string) => id === "usage-heading" ? heading : id === "local-tools-consent" ? local : costs,
    querySelector: () => accept,
    addEventListener: (name:string, callback:()=>void) => {listeners[name] = callback;}, removeEventListener() {},
  };
  runInNewContext(usageReviewScript(41, true), {
    document, window: {addEventListener() {}, removeEventListener() {}},
    innerWidth: 180, innerHeight: 300, getComputedStyle: () => ({visibility:"visible"}),
    requestAnimationFrame: (cb:()=>void) => cb(), vscode: {postMessage: (message:unknown) => messages.push(message)},
  });
  assert.equal(messages.length, 0);
  document.visibilityState = "visible"; document.documentElement.scrollWidth = 182;
  listeners.visibilitychange();
  assert.equal(messages.length, 0);
  document.documentElement.scrollWidth = 180; listeners.visibilitychange();
  assert.equal(focused, !picker);
  assert.equal(messages[0].command, "usage-review-visible");
  local.checked = true; local.handlers.change(); assert.equal(accept.disabled, true);
  costs.checked = true; costs.handlers.change(); assert.equal(accept.disabled, false);
  accept.handlers.click({isTrusted:false}); assert.equal(messages.length, 1);
  costs.checked = false; costs.handlers.change();
  accept.handlers.click({isTrusted:true}); assert.equal(messages.length, 1);
  costs.checked = true; costs.handlers.change();
  accept.handlers.click({isTrusted:true});
  assert.deepEqual(JSON.parse(JSON.stringify(messages[1])), submit(41));
});
