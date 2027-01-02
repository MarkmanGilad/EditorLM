import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as panel from "../src/ui/panel.js";
import { summarizeSourceFeedback, type SourceFeedback } from "../src/sources/sourceReadinessFeedback.js";
import { parseAccountSnapshot } from "../src/gateway/accountSnapshot.js";
import * as path from "node:path";
import { isReservedSourceMaterialPath } from "../src/core/projectLayout.js";

function fixture(): panel.EditorLmPanelState {
  return { initialized: true, interfaceLocale: "en", accountState: "active", usageConsentAccepted: true,
    accountDisplay: { state: "active", stale: false, snapshot: parseAccountSnapshot([{
      status: "active", allowance_tokens: 2000000, used_tokens: 100, reserved_tokens: 50,
      model: "text-embedding-3-large", pricing_version: "fixture", input_microusd_per_million_tokens: 130000,
    }]) }, sourceInventory: { unprocessed: [{ path: "sources/test.pdf" }], unsupported: [],
      needsPlacementReview: [], pathCollisions: [], excludedCount: 0 },
    basicProcessing: { registered: 0, failed: 0, pendingRegistration: 1 } };
}

test("a damaged file has one actionable notice, then a repair clears it without replacing the panel", () => {
  const state = fixture();
  const source: SourceFeedback = { path:"sources/private.docx", color:"red", extraction:"failed", embedding:"pending",
    system:false, embedded:false, textAvailable:false, visualReview:false, checksComplete:false, automaticPending:false,
    ocrPages:null, visualItems:null, errors:[{domain:"extraction", code:"source_file_unstable"}] };
  state.sourceFeedback = summarizeSourceFeedback([source]);
  state.basicProcessing = {registered:0, pendingRegistration:0, failed:1};
  assert.doesNotMatch(panel.getEditorLmPanelHtml(state), /show-source-failures/);
  state.sourceFailureAction = true;
  const key = panel.getPanelLayoutKey(state, 0);
  const english = panel.getEditorLmPanelHtml(state);
  assert.match(english, /data-command="show-source-failures"[^>]*>Show affected files/);
  assert.doesNotMatch(english, /could not be registered|private\.docx|source_file_unstable|Registration failures/);
  assert.equal(panel.getPanelData(state).texts.sourceNext, "One document needs attention");
  assert.equal(panel.getPanelData(state).texts.sourceIssues, "");
  const he = panel.getPanelData({...state, interfaceLocale:"he"}).texts;
  assert.equal(he.sourceFailureAction, "הצגת קבצים לטיפול");
  assert.equal(he.sourceNext, "מסמך אחד דורש טיפול");
  const blocked = {...source, color:"blue", textAvailable:true, extraction:"finished",
    errors:[{domain:"embedding", code:"insufficient_credits"}]} as const;
  state.sourceFeedback = summarizeSourceFeedback([{...blocked, errors:[...blocked.errors]}]);
  assert.equal(panel.getPanelData(state).texts.sourceNext, "One document needs attention");
  state.sourceFeedback = summarizeSourceFeedback([{...blocked, errors:[{...blocked.errors[0], automaticRetry:true}]}]);
  assert.match(panel.getPanelData(state).texts.sourceNext, /Semantic search is being prepared/);
  state.sourceFeedback.unavailable = true;
  assert.equal(panel.getPanelData(state).texts.sourceFailureAction, "");
  // Search readiness alone does not complete the source checks.
  const indexed = {...source, textAvailable:true, embedded:true,
    extraction:"finished" as const, embedding:"finished" as const, errors:undefined};
  state.sourceFeedback = summarizeSourceFeedback([{...indexed, color:"gray", checksComplete:false}]);
  assert.equal(panel.getPanelData(state).texts.sourceNext, "Additional checks are pending.");
  state.sourceFeedback = summarizeSourceFeedback([{...indexed, color:"green", checksComplete:true}]);
  state.sourceFailureAction = false;
  state.basicProcessing = {registered:1, pendingRegistration:0, failed:0};
  assert.equal(panel.getPanelLayoutKey(state, 0), key);
  assert.equal(panel.getPanelData(state).texts.sourceFailureAction, "");
  assert.equal(panel.getPanelData(state).texts.sourceNext, "All sources are ready.");
});

test("routine source/balance data changes keep the layout; real transitions still replace it", () => {
  const state = fixture(), key = panel.getPanelLayoutKey(state, 0);
  tokenSnapshot(state).usedTokens = 500;
  state.accountDisplay!.snapshot!.fetchedAt = new Date().toISOString();
  state.basicProcessing!.registered = 1;
  state.sourceInventory!.unprocessed.push({ path: "sources/another.pdf" });
  assert.equal(panel.getPanelLayoutKey(state, 0), key);
  for (const transition of [ { initialized: false }, { interfaceLocale: "he" },
    { accountState: "signed-out" as const }, { usageConsentAccepted: false },
    { sourceInventory: undefined }, { primaryAction: "open-setup" as const },
    { accountDisplay: { ...state.accountDisplay!, stale: true } } ]) {
    assert.notEqual(panel.getPanelLayoutKey({ ...state, ...transition }, 0), key);
  }
  assert.notEqual(panel.getPanelLayoutKey(state, 1), key, "Sign-in form transitions still render");
  tokenSnapshot(state).usedTokens = 1999950;
  assert.notEqual(panel.getPanelLayoutKey(state, 0), key, "Empty-balance guidance must appear");
});

test("live text updates use current counters/localized labels without leaking source paths", () => {
  const state = fixture();
  assert.deepEqual(panel.getPanelData(state).metrics, ["1", "0", "1", "0", "0", "0", "0", "0"]);
  assert.equal(panel.getPanelData(state).texts.available, "1,999,850");
  assert.equal(panel.getPanelData(state).texts.used, "Used: 100");
  state.interfaceLocale = "he";
  assert.equal(panel.getPanelData(state).texts.used, "נוצלו: 100");
  assert.doesNotMatch(JSON.stringify(panel.getPanelData(state)), /sources\/test.pdf/);
  state.accountDisplay!.stale = true;
  assert.equal(panel.getPanelData(state).expiresAt, null);
});

test("webview patches only text, rejects old documents, and rearms one expiry timer", () => {
  const state = fixture(), messages: any[] = [], timers = new Map<number, () => void>();
  let receive!: (event: any) => void, timerId = 0;
  const nodes = Object.keys(panel.getPanelData(state).texts).map(key => ({ dataset: { panelText: key }, textContent: "old" }));
  const metrics = Array.from({ length: 8 }, () => ({ textContent: "old" }));
  const script = [...panel.getEditorLmPanelHtml(state, 7).matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)][1][1];
  runInNewContext(script, { vscode: { postMessage: (m: any) => messages.push(m) },
    window: { addEventListener: (event: string, callback: any) => { assert.equal(event, "message"); receive = callback; } },
    document: { querySelectorAll: (selector: string) => {
      assert.ok(["[data-panel-text]", ".metrics .metric strong"].includes(selector), "Never touch buttons or disclosures");
      return selector === "[data-panel-text]" ? nodes : metrics;
    } }, setTimeout: (callback: () => void) => { timers.set(++timerId, callback); return timerId; },
    clearTimeout: (id: number) => { timers.delete(id); } });
  assert.equal(messages[0].command, "panel-ready");
  assert.equal(messages[0].documentId, 7);
  receive({ data: { type: "panel-data", documentId: 6, ...panel.getPanelData(state) } });
  assert.equal(nodes[0].textContent, "old");
  for (let i = 0; i < 20; i++) {
    tokenSnapshot(state).usedTokens = i;
    receive({ data: { type: "panel-data", documentId: 7, ...panel.getPanelData(state) } });
  }
  assert.equal(nodes.find(n => n.dataset.panelText === "used")!.textContent, "Used: 19");
  assert.equal(metrics[0].textContent, "1");
  assert.equal(timers.size, 1);
  [...timers.values()][0]();
  assert.equal(messages.at(-1).command, "refresh-account");
});

test("provider posts live data without assigning html and recovers latest data on readiness", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("resolveWebviewView(view)"), end = source.indexOf("\n}\n", start);
  assert.ok(start > 0 && end > start);
  const state = fixture();
  const provider = runInNewContext(`new (class { ${source.slice(start, end)} })()`, {
    schoolMcp_js_1: {schoolStatus: async () => undefined}, desktopSession_js_1: {desktopSessionFile: () => undefined, desktopUpdateStatus: async () => undefined},
    setTimeout, clearTimeout, process, node_os_1: { homedir: () => "desktop-home" }, setupFolder_js_1: { cloudDocumentsRoot: () => undefined },
      projectMigrationInspection_js_1: { inspectProjectMigration: async () => ({ state: "current" }) },
    projectMigrationGate_js_1: { isMigrationRunning: () => false },
    panel_js_1: panel, getInitializationSnapshot: async () => ({ initialized: state.initialized }),
    usageConsent_js_1: { hasUsageConsent: async () => true }, getWorkspaceRoot: () => ({ fsPath: "fixture" }),
    discoverSourceInventory: async () => state.sourceInventory,
    basicProcessing_js_1: { getBasicProcessingSummary: async () => state.basicProcessing },
    projectWorkflow_js_1: { getPrimaryInitializationAction: () => undefined },
  });
  Object.assign(provider, { renderRevision: 0, panelDocument: 0, signInForm: { state: {}, renderRevision: 0 },
    accountService: { getDisplayState: async () => state.accountDisplay }, interfaceLocale: () => state.interfaceLocale,
    refresh() {}, onStateChanged() {} });
  let writes = 0, receive!: (m: any) => Promise<void>;
  const messages: any[] = [];
  const view = { show() {}, onDidDispose() {}, onDidChangeVisibility() {}, webview: {
    set html(value: string) { assert.match(value, /<!DOCTYPE html>/); writes++; },
    postMessage: (m: any) => { messages.push(m); return Promise.resolve(true); },
    onDidReceiveMessage: (callback: any) => { receive = callback; } } };
  provider.resolveWebviewView(view);
  await provider.render();
  assert.equal(writes, 1);
  tokenSnapshot(state).usedTokens = 400;
  state.basicProcessing!.registered = 1;
  await provider.render();
  assert.equal(writes, 1);
  assert.equal(messages.at(-1).texts.used, "Used: 400");
  assert.equal(messages.at(-1).metrics[1], "1");
  messages.length = 0;
  await receive({ command: "panel-ready", documentId: 0 });
  assert.equal(messages.length, 0);
  await receive({ command: "panel-ready", documentId: 1 });
  assert.equal(messages.at(-1).texts.used, "Used: 400");
  state.interfaceLocale = "he";
  await provider.render();
  assert.equal(writes, 2);
  messages.length = 0;
  await receive({ command: "panel-ready", documentId: 1 });
  assert.equal(messages.length, 0);
  await receive({ command: "panel-ready", documentId: 2 });
  assert.equal(messages.at(-1).texts.used, "נוצלו: 400");
  await provider.render();
  assert.equal(writes, 2, "Identical state still does not rerender");
});

test("source name collisions have a separate live registration metric", () => {
  const state = fixture();
  state.sourceInventory!.pathCollisions = [{path: "sources/é.md", physicalPaths: ["sources/é.md", "sources/e\u0301.md"]}];
  assert.equal(panel.getPanelData(state).metrics[5], "1");
  assert.match(panel.getEditorLmPanelHtml(state), /Conflicting source names/);
});

test("source read failures leave the panel usable without fabricated counts and recover on refresh", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("resolveWebviewView(view)"), end = source.indexOf("\n}\n", start);
  for (const locale of ["en", "he"]) for (const failureAt of ["inventory", "registry"]) {
    const state = fixture(); state.interfaceLocale = locale;
    let failing = true, html = "", writes = 0;
    const error = new Error("Unsupported source registry schema: PRIVATE_SOURCE_PATH");
    const provider = runInNewContext(`new (class { ${source.slice(start, end)} })()`, {
      schoolMcp_js_1: {schoolStatus: async () => undefined}, desktopSession_js_1: {desktopSessionFile: () => undefined, desktopUpdateStatus: async () => undefined},
      setTimeout, clearTimeout, process, node_os_1: { homedir: () => "desktop-home" }, setupFolder_js_1: { cloudDocumentsRoot: () => undefined },
      projectMigrationInspection_js_1: { inspectProjectMigration: async () => ({ state: "current" }) },
    projectMigrationGate_js_1: { isMigrationRunning: () => false },
    panel_js_1: panel, getInitializationSnapshot: async () => ({ initialized: true }),
      usageConsent_js_1: { hasUsageConsent: async () => true }, getWorkspaceRoot: () => ({ fsPath: "fixture" }),
      discoverSourceInventory: async () => { if (failing && failureAt === "inventory") throw error; return state.sourceInventory; },
      basicProcessing_js_1: { getBasicProcessingSummary: async () => { if (failing) throw error; return state.basicProcessing; } },
      projectWorkflow_js_1: { getPrimaryInitializationAction: () => undefined },
    });
    Object.assign(provider, { renderRevision: 0, panelDocument: 0, signInForm: { state: {}, renderRevision: 0 },
      accountService: { getDisplayState: async () => state.accountDisplay }, interfaceLocale: () => locale,
      refresh() {}, onStateChanged() {} });
    provider.resolveWebviewView({ show() {}, onDidDispose() {}, onDidChangeVisibility() {}, webview: {
      set html(value: string) { html = value; writes++; }, postMessage() {}, onDidReceiveMessage() {},
    } });
    await provider.render();
    assert.match(html, /role="alert"/);
    assert.match(html, locale === "he" ? /אין למחוק או לאפס/ : /do not delete or reset/);
    assert.match(html, /data-command="account-menu"/);
    assert.match(html, /data-command="help"/);
    assert.doesNotMatch(html, /class="metrics"|PRIVATE_SOURCE_PATH/);
    assert.equal(provider.pendingPanelData.metrics.length, 0);
    await provider.render();
    assert.equal(writes, 1, "Repeated errors retain the visible document");
    failing = false;
    await provider.render();
    assert.equal(writes, 2);
    assert.doesNotMatch(html, /role="alert"/);
    assert.match(html, /class="metrics"/);
    assert.equal(provider.pendingPanelData.metrics[0], "1");
  }
});

test("source notices write once for new folders, never during unchanged panel refreshes", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async function notifyReservedSourceFolders("), end = source.indexOf("async function ensureCleanProjectFileVisibility(", start);
  let saved = JSON.stringify({ otherSetting: "preserved", reservedFolderNotices: ["templates"] });
  let writes = 0, notices = 0;
  const notify = runInNewContext(`(${source.slice(start, end).trim()})`, {
    path, projectLayout_js_1: { isReservedSourceMaterialPath },
    fs: { readFile: async () => saved, writeFile: async (_file: string, text: string) => { saved = text; writes++; } },
    vscode: { window: { showInformationMessage: () => { notices++; } } },
  });
  await notify("fixture", ["sources/templates/a.docx"]);
  assert.equal(writes, 0);
  await notify("fixture", ["sources/templates/a.docx", "sources/examples/b.pdf"]);
  assert.equal(writes, 1); assert.equal(notices, 1);
  assert.equal(JSON.parse(saved).otherSetting, "preserved");
  await notify("fixture", ["sources/examples/b.pdf"]);
  assert.equal(writes, 1); assert.equal(notices, 1);
  saved = "{}";
  await notify("fixture", []);
  assert.equal(writes, 1, "An empty inventory does not create a write-refresh loop");
});


test("old projects expose localized upgrade and preserve sign-in access", () => {
  const html = panel.getEditorLmPanelHtml({ initialized: true, interfaceLocale: "he", accountState: "signed-out",
    migration: { state: "upgrade_available", reasons: ["schema <old>"] } });
  assert.match(html, /הפרויקט דורש שדרוג/);
  assert.match(html, /data-command="upgrade-project"/);
  assert.match(html, /data-sign-in-command="start-sign-in"/);
  assert.match(html, /schema &lt;old&gt;/);
  assert.doesNotMatch(html, /class="agent-direction"/);
  const blocked = panel.getEditorLmPanelHtml({ initialized: true,
    migration: { state: "unsupported", reasons: ["unknown"] } });
  assert.doesNotMatch(blocked, /data-command="upgrade-project"/);
});

test("startup reveals old-project panel before account access and offers explicit upgrade", async () => {
  const source = await readFile(path.join(__dirname, "../src/extension.js"), "utf8");
  const start = source.indexOf("async function showProjectUpgradeIfNeeded(");
  const end = source.indexOf("async function openWelcomeIfNeeded(", start);
  const calls: string[] = [];
  let state = "upgrade_available", accept = false;
  const show = runInNewContext(`(${source.slice(start, end).trim()})`, {
    getWorkspaceRoot: () => ({ fsPath: "fixture" }),
    projectMigrationInspection_js_1: { inspectProjectMigration: async () => ({ state }) },
    interfaceLocale_js_1: { getInterfaceLocale: () => "he" },
    vscode: { commands: { executeCommand: async (id: string) => { calls.push(id); } },
      window: { showInformationMessage: async (message: string, action: string) => {
        assert.match(message, /הפרויקט נוצר בגרסה קודמת/); assert.equal(action, "שדרוג הפרויקט");
        return accept ? action : undefined;
      } } },
  });
  assert.equal(await show({ refresh: () => calls.push("refresh") }), true);
  assert.deepEqual(calls, ["workbench.view.extension.editorlm-activitybar", "editorlm.home.focus", "refresh"]);
  accept = true; calls.length = 0;
  await show({ refresh: () => {} });
  await Promise.resolve();
  assert.ok(calls.includes("editorlm.upgradeProject"));
  state = "current"; calls.length = 0;
  assert.equal(await show({ refresh: () => {} }), false);
  assert.deepEqual(calls, []);
});

function tokenSnapshot(state: panel.EditorLmPanelState) {
  const snapshot = state.accountDisplay!.snapshot!;
  assert(snapshot.balanceUnit !== "microcredits");
  return snapshot;
}


async function pendingPanelFixture() {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("resolveWebviewView(view)"), end = source.indexOf("\n}\n", start);
  const timers = new Map<object, () => void>();
  let html = "", options: unknown, receive!: (message: any) => Promise<void>, dispose!: () => void;
  const provider = runInNewContext(`new (class { ${source.slice(start, end)} })()`, {
    schoolMcp_js_1: {schoolStatus: async () => undefined}, desktopSession_js_1: {desktopSessionFile: () => undefined, desktopUpdateStatus: async () => undefined},
    setTimeout(callback: () => void, delay: number) {
      assert.equal(delay, 15_000);
      const timer = { unref() {} }; timers.set(timer, callback); return timer;
    },
    clearTimeout(timer: object) { timers.delete(timer); },
    panel_js_1: panel, getInitializationSnapshot: async () => ({ initialized: false }),
    usageConsent_js_1: { hasUsageConsent: async () => true }, getWorkspaceRoot: () => undefined,
    projectWorkflow_js_1: { getPrimaryInitializationAction: () => undefined },
  });
  Object.assign(provider, { renderRevision: 0, panelDocument: 0, signInForm: { state: {}, renderRevision: 0 },
    accountService: { getDisplayState: () => new Promise(() => {}) }, interfaceLocale: () => "en",
    onStateChanged() {} });
  const view = { show() {}, onDidDispose(callback: () => void) { dispose = callback; }, onDidChangeVisibility() {},
    webview: { set html(value: string) { html = value; }, set options(value: unknown) { options = value; }, postMessage() {},
      onDidReceiveMessage(callback: any) { receive = callback; } } };
  provider.resolveWebviewView(view);
  return { provider, timers, get html() { return html; }, get options() { return options; }, receive: (m: any) => receive(m), dispose: () => dispose(),
    expire() { const [id, callback] = [...timers.entries()][0]; timers.delete(id); callback(); } };
}

test("hung initial panel offers a window reload despite background refresh", async () => {
  const f = await pendingPanelFixture();
  assert.deepEqual(JSON.parse(JSON.stringify(f.options)), { enableScripts: true, enableCommandUris: ["workbench.action.reloadWindow"] });
  const timer = [...f.timers.keys()][0];
  f.provider.refresh(); f.provider.refresh();
  assert.deepEqual([...f.timers.keys()], [timer], "Background events must not postpone the deadline");
  f.expire();
  assert.match(f.html, /role="alert"/);
  assert.match(f.html, /Reload editor window/);
  assert.match(f.html, /href="command:workbench\.action\.reloadWindow"/);
  assert.doesNotMatch(f.html, /class="metrics"|account-active/);
});

test("panel read rejection is visible immediately and does not disclose private errors", async () => {
  const f = await pendingPanelFixture();
  f.provider.accountService.getDisplayState = async () => { throw Error("PRIVATE_TOKEN_PATH"); };
  await f.provider.render();
  assert.equal(f.timers.size, 0);
  assert.match(f.html, /role="alert"/);
  assert.doesNotMatch(f.html, /PRIVATE_TOKEN_PATH/);
  const hebrew = panel.getPanelLoadErrorHtml("he");
  assert.match(hebrew, /lang="he" dir="rtl"/);
  assert.match(hebrew, /רענון חלון העורך/);
  assert.doesNotMatch(hebrew, /script-src|<script/);
});

test("closing a panel cancels its deadline and prevents late reads from writing", async () => {
  const f = await pendingPanelFixture();
  let release!: (value: any) => void;
  f.provider.accountService.getDisplayState = () => new Promise(resolve => { release = resolve; });
  const render = f.provider.render();
  await new Promise(resolve => setImmediate(resolve));
  f.dispose();
  assert.equal(f.timers.size, 0);
  release({ state: "signed-out", stale: false });
  await render;
  assert.equal(f.html, "");
  assert.equal(f.timers.size, 0);
});


test("load error uses only the exact reload command URI without a message bridge", () => {
  for (const locale of ["en", "he"]) {
    const html = panel.getPanelLoadErrorHtml(locale);
    assert.match(html, /href="command:workbench\.action\.reloadWindow"/);
    assert.doesNotMatch(html, /<script|acquireVsCodeApi|retry-panel|href="command:(?!workbench\.action\.reloadWindow)/);
    assert.match(html, locale === "he" ? /רענון חלון העורך/ : /Reload editor window/);
  }
});


test("a stale failed read cannot replace a newer successful panel", async () => {
  const f = await pendingPanelFixture();
  let reject!: (error: Error) => void;
  f.provider.accountService.getDisplayState = () => new Promise((_resolve, no) => { reject = no; });
  const older = f.provider.render();
  await new Promise(resolve => setImmediate(resolve));
  f.provider.accountService.getDisplayState = async () => ({ state: "signed-out", stale: false });
  await f.provider.render();
  const accepted = f.html;
  reject(Error("old failed read"));
  await older;
  assert.equal(f.html, accepted);
  assert.equal(f.timers.size, 0);
});

test("readable text waiting for semantic search is never reported as all sources ready", () => {
  const state = fixture();
  state.interfaceLocale = "he";
  const feedback = (values: Partial<NonNullable<panel.EditorLmPanelState["sourceFeedback"]>>) => ({ total: 1, textAvailable: 1, embedded: 0,
    processing: 0, visualReview: 0, failed: 0, ocrPages: 0, visualItems: 0, unknownReviews: 0, otherChecks: 0, ...values });
  state.sourceFeedback = feedback({});
  let texts = panel.getPanelData(state).texts;
  assert.equal(texts.sourceHeadline, "מקורות זמינים לחיפוש · 0 מתוך 1");
  assert.equal(texts.sourceNext, "הטקסט זמין. החיפוש הסמנטי בהכנה.");
  state.sourceFeedback = feedback({ total: 11, textAvailable: 11, embedded: 8 });
  assert.equal(panel.getPanelData(state).texts.sourceNext, "3 מקורות: הטקסט זמין, החיפוש הסמנטי בהכנה");
  state.sourceFeedback = feedback({ total: 3, textAvailable: 3, embedded: 3 });
  assert.equal(panel.getPanelData(state).texts.sourceNext, "כל המקורות מוכנים.");
  state.sourceFeedback = feedback({ total: 2, textAvailable: 0, embedded: 0, processing: 2 });
  texts = panel.getPanelData(state).texts;
  assert.equal(texts.sourceNext, "2 בעיבוד");
  assert.doesNotMatch(texts.sourceNext, /מוכנים/);
});

test("School controls require desktop state and reflect install, update and conflict", () => {
  const state = fixture();
  assert.doesNotMatch(panel.getEditorLmPanelHtml(state, 1),/install-school/);
  state.school = {version:""};
  const initial=panel.getEditorLmPanelHtml(state, 2);
  assert.match(initial,/install-school/);
  assert.doesNotMatch(initial,/disable-school|connect-classroom/);
  state.school = {version:"0.7.0"};
  assert.match(panel.getEditorLmPanelHtml(state, 3),/disable-school/);
  assert.match(panel.getEditorLmPanelHtml(state, 3),/connect-classroom/);
  state.school = {version:"0.8.2",needsUpdate:true};
  const needsUpdate=panel.getEditorLmPanelHtml(state,4);
  assert.equal(needsUpdate.match(/data-command="install-school"/g)?.length,1);
  assert.doesNotMatch(needsUpdate,/connect-classroom/);
  assert.match(needsUpdate,/disable-school/);
  state.school = {conflict:true};
  assert.doesNotMatch(panel.getEditorLmPanelHtml(state, 4),/install-school|disable-school/);
});
