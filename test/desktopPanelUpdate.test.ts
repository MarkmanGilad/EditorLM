import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { getEditorLmPanelHtml, getPanelLayoutKey } from "../src/ui/panel.js";
import { parseDesktopUpdateStatus } from "../src/gateway/desktopSession.js";

test("desktop update status rejects malformed metadata and strips credentials and URLs", () => {
  assert.deepEqual(parseDesktopUpdateStatus({currentVersion:"2.7.8", availableVersion:"2.7.9", busy:false,
    accessToken:"secret", url:"https://private.invalid"}), {currentVersion:"2.7.8", availableVersion:"2.7.9", busy:false});
  for (const version of ["2.7.8", "2.7.7", "<script>"]) {
    assert.deepEqual(parseDesktopUpdateStatus({currentVersion:"2.7.8", availableVersion:version, busy:true}),
      {currentVersion:"2.7.8", busy:true});
  }
  for (const value of [null, {}, {currentVersion:"x", busy:false}, {currentVersion:"2.7.8", busy:"false"}])
    assert.throws(() => parseDesktopUpdateStatus(value));
});

test("the panel shows desktop-only check/download controls, isolated version text and a disabled busy state", () => {
  for (const interfaceLocale of ["he", "en"]) {
    const state = {initialized:true, interfaceLocale, accountState:"active" as const};
    const cloud = getEditorLmPanelHtml(state);
    assert.doesNotMatch(cloud, /class="desktop-update/);
    const idle = {...state, desktopUpdate:{currentVersion:"2.7.8", busy:false}};
    assert.match(getEditorLmPanelHtml(idle), /data-command="check-desktop-update"/);
    const available = {...idle, desktopUpdate:{...idle.desktopUpdate, availableVersion:"2.7.9"}};
    const html = getEditorLmPanelHtml(available);
    assert.match(html, /<bdi dir="ltr">2\.7\.9<\/bdi>/);
    assert.match(html, /data-command="download-desktop-update"/);
    assert.match(html, interfaceLocale === "he" ? /הורדת עדכון/ : /Download update/);
    assert.notEqual(getPanelLayoutKey(idle, 0), getPanelLayoutKey(available, 0));
    assert.match(getEditorLmPanelHtml({...available, desktopUpdate:{...available.desktopUpdate, busy:true}}),
      /data-command="download-desktop-update" disabled aria-busy="true"/);
  }
});

test("clicking download provides immediate feedback and sends only the fixed host action", () => {
  let click!: () => void;
  const messages: unknown[] = [];
  const button = {dataset:{command:"download-desktop-update"}, disabled:false, textContent:"הורדת עדכון",
    addEventListener: (_event: string, handler: () => void) => { click = handler; }};
  const html = getEditorLmPanelHtml({initialized:true, interfaceLocale:"he", desktopUpdate:{busy:false, availableVersion:"2.7.9"}});
  const script = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)][0][1];
  runInNewContext(script, {acquireVsCodeApi: () => ({getState: () => undefined, postMessage: (m: unknown) => messages.push(m)}),
    document:{querySelectorAll: (selector: string) => selector === "button[data-command]" ? [button] : [], querySelector: () => null}});
  click();
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, "בודקים עדכון…");
  assert.equal(JSON.stringify(messages), '[{"command":"download-desktop-update"}]');
});

test("panel host routes fixed updater actions and stops metadata polling when disposed", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("resolveWebviewView(view)"), end = source.indexOf("\n}\n", start);
  let receive!: (message: unknown) => Promise<void>, poll!: () => Promise<void>, refreshed = 0, cleared = 0;
  let metadata: unknown;
  const actions: string[] = [], disposals: Array<() => void> = [];
  const provider = runInNewContext(`new (class { ${source.slice(start, end)} })()`, {
    setTimeout: () => ({unref() {}}), clearTimeout() {},
    setInterval: (handler: () => Promise<void>) => { poll = handler; return {unref() {}}; }, clearInterval: () => { cleared++; },
    desktopSession_js_1: {desktopSessionFile: () => "fixture", desktopUpdateStatus: async () => metadata,
      desktopSession: async (action: string) => {actions.push(action);}},
  });
  Object.assign(provider, {refresh() {refreshed++;}});
  const view = {visible:true, show() {}, onDidDispose: (callback: () => void) => disposals.push(callback),
    onDidChangeVisibility() {}, webview:{onDidReceiveMessage: (callback: typeof receive) => {receive = callback;}}};
  provider.resolveWebviewView(view);
  await receive({command:"download-desktop-update", url:"https://hostile.invalid", version:"99.0.0"});
  await receive({command:"check-desktop-update"});
  assert.deepEqual(actions, ["download-update", "update"]);
  const before = refreshed; await poll(); assert.equal(refreshed, before, "Unchanged metadata must not read project state again");
  metadata = {currentVersion:"2.7.8", busy:true}; await poll(); assert.equal(refreshed, before + 1);
  view.visible = false; await poll(); assert.equal(refreshed, before + 1);
  for (const dispose of disposals) dispose();
  assert.equal(cleared, 1);
});
