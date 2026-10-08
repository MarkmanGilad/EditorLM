import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";

async function harness(options: { missing?: boolean; fail?: boolean; cancelDuringActivation?: boolean } = {}) {
  const calls: Array<[string, ...unknown[]]> = [];
  const token = { isCancellationRequested: false };
  let provider: any;
  let disposeListener = () => {};
  let disposed = false, released = false, warnings = 0;
  let tabsListener: (event: any) => void = () => {};
  const closedGroups: any[] = [];
  const deferred: Array<() => void> = [];
  const panel = { viewColumn: 1, onDidDispose(callback: () => void) {
    disposeListener = callback; return { dispose() { released = true; } };
  }, dispose() { disposed = true; disposeListener(); } };
  const vscode = {
    TabInputCustom: class { constructor(public viewType: string) {} },
    Disposable: { from(...items: any[]) { return { dispose() { items.forEach(item => item.dispose()); } }; } },
    extensions: { getExtension() { return options.missing ? undefined : { async activate() {
      if (options.cancelDuringActivation) token.isCancellationRequested = true;
    } }; } },
    window: {
      tabGroups: { all: [{}, {}], onDidChangeTabs(callback: (event: any) => void) { tabsListener = callback; return { dispose() {} }; },
        async close(group: any) { closedGroups.push(group); } },
      registerCustomEditorProvider(type: string, value: any) { assert.equal(type, "editorlm.htmlPreview"); provider = value; return { dispose() {} }; },
      showWarningMessage() { warnings++; },
    },
    commands: { async executeCommand(command: string, ...args: unknown[]) {
      calls.push([command, ...args]);
      if (options.fail && command.startsWith("livePreview.")) throw new Error("Server unavailable");
    } }, l10n: { t: (message: string) => message },
  };
  const module = { exports: {} as any };
  const script = await readFile(resolve("out/src/integrations/htmlPreview.js"), "utf8");
  runInNewContext(script, { exports: module.exports, setTimeout(callback: () => void) { deferred.push(callback); }, require(id: string) {
    assert.equal(id, "vscode", "The routing adapter must not read files or implement a server"); return vscode;
  } });
  module.exports.registerHtmlPreview();
  const uri = { scheme: "file", fsPath: "/test/sources/תקנות.html" };
  const document = provider.openCustomDocument(uri);
  return { calls, uri, document, panel, token, provider, closedGroups, closed: (viewType: string, group: any) => tabsListener({ closed: [{ input: new vscode.TabInputCustom(viewType), group }] }),
    retire: () => deferred.splice(0).forEach(callback => callback()), run: () => provider.resolveCustomEditor(document, panel, token),
    state: () => ({ disposed, released, warnings }) };
}

test("HTML default delegates the requested URI to the existing preview without reading or writing originals", async () => {
  const h = await harness(); await h.run();
  assert.equal(h.document.uri, h.uri);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0][0], "livePreview.start.internalPreview.atFile");
  assert.equal(h.calls[0][1], h.uri);
  assert.equal(h.state().disposed, false, "The native open must resolve before its routing input is closed");
  h.retire();
  assert.deepEqual(h.state(), { disposed: true, released: true, warnings: 0 });
});

test("unavailable preview falls back explicitly to native text without reopening the default route", async () => {
  for (const options of [{ missing: true }, { fail: true }]) {
    const h = await harness(options); await h.run(); h.retire();
    const last = h.calls.at(-1)!;
    assert.equal(last[0], "vscode.openWith"); assert.equal(last[1], h.uri); assert.equal(last[2], "default");
    assert.deepEqual(h.state(), { disposed: true, released: true, warnings: 1 });
  }
});

test("cancelled HTML opening does not launch a server or open a replacement editor", async () => {
  const h = await harness({ cancelDuringActivation: true }); await h.run(); h.retire();
  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.state(), { disposed: true, released: true, warnings: 0 });
});

test("retired HTML routing closes only its empty native group, preserving other editors", async () => {
  const h = await harness();
  h.closed("editorlm.htmlPreview", { tabs: [{}] });
  h.closed("another.editor", { tabs: [] });
  assert.equal(h.closedGroups.length, 0);
  const empty = { tabs: [] }; h.closed("editorlm.htmlPreview", empty);
  assert.equal(h.closedGroups.length, 1); assert.equal(h.closedGroups[0], empty);
});
