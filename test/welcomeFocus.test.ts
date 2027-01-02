import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as homeMessages from "../src/ui/homeMessages.js";
import { SignInFormController } from "../src/ui/signInForm.js";

test("signing back into an initialized project replaces welcome with the guide once", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async function refreshWelcomePanel(");
  const end = source.indexOf("class EditorLmPanelProvider", start);
  assert.ok(start >= 0 && end > start);
  for (const locale of ["en", "he", "fr", "es", "ar"]) {
    const actions: string[] = [];
    let state = "signed-out";
    const panel = { dispose: () => actions.push("close welcome"), webview: { html: "" } };
    const context = { process, homeMessages_js_1: homeMessages, node_os_1: { homedir: () => "desktop-home" }, setupFolder_js_1: { cloudDocumentsRoot: () => undefined }, activeWelcomePanel: panel, welcomeRenderRevision: 0, welcomeRenderStates: new WeakMap(),
      getWorkspaceRoot: () => ({ fsPath: "existing-project" }),
      getInitializationSnapshot: async () => ({ initialized: true }),
      usageConsent_js_1: { hasUsageConsent: async () => true },
      welcome_js_1: { getWelcomeHtml: JSON.stringify },
      vscode: { workspace: { isTrusted: true }, commands: { executeCommand: async (id: string) => { actions.push(id); } } } };
    const refresh = runInNewContext(`${source.slice(start, end)}; refreshWelcomePanel`, context);
    const account = { state: async () => state };
    const provider = { hasSavedSetup: async () => false, locale, signInFormState: {}, signInFormRevision: 0 };
    await refresh(account, provider);
    assert.deepEqual(actions, []);
    assert.match(panel.webview.html, /signed-out/);
    state = "active";
    await Promise.all([refresh(account, provider), refresh(account, provider)]);
    await refresh(account, provider);
    assert.deepEqual(actions, ["close welcome", "editorlm.gettingStarted"]);
    assert.equal(context.activeWelcomePanel, undefined);
  }
});

test("welcome does not bypass consent, account problems, or uninitialized folders", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async function refreshWelcomePanel(");
  const end = source.indexOf("class EditorLmPanelProvider", start);
  for (const [workspace, initialized, state, consent] of [
    [true, true, "active", false], [true, false, "active", true],
    [false, false, "active", true], [true, true, "missing", true],
    [true, true, "unavailable", true], [true, true, "suspended", true],
  ] as const) {
    const panel = { webview: { html: "" }, dispose: () => assert.fail("Must keep welcome") };
    const context = { process, homeMessages_js_1: homeMessages, node_os_1: { homedir: () => "desktop-home" }, setupFolder_js_1: { cloudDocumentsRoot: () => undefined }, activeWelcomePanel: panel, welcomeRenderRevision: 0, welcomeRenderStates: new WeakMap(),
      getWorkspaceRoot: () => workspace ? { fsPath: "test-project" } : undefined,
      getInitializationSnapshot: async () => ({ initialized }),
      partialSetup_js_1: { readPartialSetup: async () => undefined },
      usageConsent_js_1: { hasUsageConsent: async () => consent },
      welcome_js_1: { getWelcomeHtml: JSON.stringify },
      vscode: { workspace: { isTrusted: true }, commands: { executeCommand: async () => assert.fail("Must not open guide") } } };
    const refresh = runInNewContext(`${source.slice(start, end)}; refreshWelcomePanel`, context);
    await refresh({ state: async () => state }, { hasSavedSetup: async () => false, locale: "en", signInFormState: {}, signInFormRevision: 0 });
    assert.ok(panel.webview.html.length > 0);
  }
});

test("background welcome refresh preserves sign-in button focus, but feedback and reset render", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async function refreshWelcomePanel(");
  const end = source.indexOf("class EditorLmPanelProvider", start);
  assert.ok(start >= 0 && end > start);
  let renders = 0, focused = false, html = "";
  const panel = { webview: { set html(value: string) { renders++; focused = false; html = value; } } };
  const form = new SignInFormController(async () => {}, () => {});
  const provider = { hasSavedSetup: async () => false, locale: "en", get signInFormState() { return form.state; }, get signInFormRevision() { return form.renderRevision; } };
  const account = { state: async () => "signed-out" };
  const context = { process, homeMessages_js_1: homeMessages, node_os_1: { homedir: () => "desktop-home" }, setupFolder_js_1: { cloudDocumentsRoot: () => undefined }, activeWelcomePanel: panel, welcomeRenderRevision: 0, welcomeRenderStates: new WeakMap(),
    getWorkspaceRoot: () => undefined, getInitializationSnapshot: async () => ({ initialized: false }),
    usageConsent_js_1: { hasUsageConsent: async () => true }, welcome_js_1: { getWelcomeHtml: JSON.stringify },
    vscode: { workspace: { isTrusted: true } } };
  const refresh = runInNewContext(`${source.slice(start, end)}; refreshWelcomePanel`, context);
  await refresh(account, provider);
  focused = true;
  for (let i = 0; i < 3; i++) await refresh(account, provider);
  assert.equal(focused, true);
  assert.equal(renders, 1, "Background events preserve the sign-in button focus");
  await form.submit(); await refresh(account, provider);
  assert.equal(renders, 2);
  assert.match(html, /"opened":true/);
  focused = true;
  await refresh(account, provider);
  assert.equal(focused, true);
  form.reset(); await refresh(account, provider);
  assert.doesNotMatch(html, /"opened":true/);
  const last = renders;
  context.activeWelcomePanel = { webview: { set html(value: string) { renders++; html = value; } } };
  await refresh(account, provider);
  assert.equal(renders, last + 1, "Reopened panels need their own first render");
});


test("native Trust changes the welcome render state and enables its next action", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async function refreshWelcomePanel(");
  const end = source.indexOf("class EditorLmPanelProvider", start);
  let renders = 0, state: { workspaceTrusted?: boolean; incompleteSetup?: boolean } = {};
  let partial = false;
  const workspace = { isTrusted: false };
  const context = { process, homeMessages_js_1: homeMessages, node_os_1: { homedir: () => "desktop-home" }, setupFolder_js_1: { cloudDocumentsRoot: () => undefined }, activeWelcomePanel: { webview: { set html(value: string) { renders++; state = JSON.parse(value); } } },
    welcomeRenderRevision: 0, welcomeRenderStates: new WeakMap(),
    getWorkspaceRoot: () => ({ fsPath: "test-project" }), getInitializationSnapshot: async () => ({ initialized: false }),
    partialSetup_js_1: { readPartialSetup: async () => partial ? {} : undefined },
    usageConsent_js_1: { hasUsageConsent: async () => true }, welcome_js_1: { getWelcomeHtml: JSON.stringify },
    vscode: { workspace } };
  const refresh = runInNewContext(`${source.slice(start, end)}; refreshWelcomePanel`, context);
  const account = { state: async () => "active" }, provider = { hasSavedSetup: async () => false, locale: "en", signInFormState: {}, signInFormRevision: 0 };
  await refresh(account, provider);
  assert.equal(state.workspaceTrusted, false);
  workspace.isTrusted = true;
  await refresh(account, provider);
  assert.equal(state.workspaceTrusted, true);
  assert.equal(renders, 2);
  partial = true;
  await refresh(account, provider);
  assert.equal(state.incompleteSetup, true);
  assert.equal(renders, 3, "Partial setup must remain visible on the welcome surface");
});
