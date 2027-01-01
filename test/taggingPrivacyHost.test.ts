import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { PanelState } from "../src/tagging/panelContract.js";
import { TagEdit } from "../src/tagging/model.js";
import { readTags, tagDatabase, writeTags } from "../src/tagging/store.js";
import { sandbox, saveExample } from "./taggingFixture.js";

// The provider, editor decorations, watcher handling, file reads and SQLite store are real.
// Substitute only the editor API. No native commands or clipboard operations are permitted.
function editorHost(root: string, file: string, body: string) {
  const noop = () => ({ dispose() {} });
  const uri = (fsPath: string) => ({ fsPath, scheme: "file", toString: () => "file:" + fsPath });
  const doc = { uri: uri(path.join(root, file)), isDirty: false, isClosed: false,
    positionAt: (n: number) => n, offsetAt: (n: number) => n, getText: () => body };
  const marks: unknown[][] = [], states: PanelState[] = [], prompts: string[] = [], effects: unknown[] = [];
  const editor = { document: doc, selection: { start: 0, end: 0 }, setDecorations(_style: unknown, ranges: unknown[]) { marks.push(ranges); } };
  const cursorContext: boolean[] = [];
  let provider: any, receive: (message: object) => void;
  const vscode = {
    Uri: { file: uri, joinPath: (base: typeof doc.uri, ...pieces: string[]) => uri(path.join(base.fsPath, ...pieces)) },
    EventEmitter: class { dispose() {} }, Range: class {}, DecorationRangeBehavior: {}, OverviewRulerLane: {},
    CancellationTokenSource: class { token = {}; cancel() {} dispose() {} },
    TabInputCustom: class {}, TabInputText: class {},
    MarkdownString: class { appendText(value: string) { return value; } },
    workspace: {
      isTrusted: true, textDocuments: [doc], onDidGrantWorkspaceTrust: noop, registerTextDocumentContentProvider: noop,
      onDidChangeTextDocument: noop, onDidSaveTextDocument: noop, onDidCloseTextDocument: noop,
    },
    window: {
      activeTextEditor: editor, visibleTextEditors: [editor], tabGroups: { activeTabGroup: {}, all: [], onDidChangeTabs: noop },
      onDidChangeTextEditorSelection: noop, onDidChangeVisibleTextEditors: noop, onDidChangeActiveTextEditor: noop,
      createTextEditorDecorationType: noop, registerWebviewViewProvider(_name: string, impl: any) { provider = impl; return noop(); },
      async showWarningMessage(_title: string, options: any) { prompts.push(options.detail); },
      async showInputBox(options: any) { prompts.push(options.value); },
    },
    extensions: { getExtension: () => undefined, onDidChange: noop },
    commands: { executeCommand: (...args: any[]) => {
      if (args.length === 3 && args[0] === "setContext" && args[1] === "editorlm.tagsAtCursor" && typeof args[2] === "boolean")
        cursorContext.push(args[2]);
      else effects.push(args);
    } },
    env: { clipboard: { writeText: (text: string) => effects.push(text) } },
  };
  const modules = require("node:module") as { _load: (...args: any[]) => any };
  const original = modules._load;
  try {
    modules._load = function(name: string, parent: NodeModule, main: boolean) {
      return name === "vscode" ? vscode : original.call(this, name, parent, main);
    };
    const { ProjectTags } = require("../src/tagging/host.js") as typeof import("../src/tagging/host.js");
    const host = new ProjectTags({ extensionUri: uri(process.cwd()) } as any, root, () => true);
    provider.resolveWebviewView({ visible: true, onDidDispose: noop, onDidChangeVisibility: noop, webview: {
      onDidReceiveMessage(fn: typeof receive) { receive = fn; return noop(); },
      cspSource: "stub", asWebviewUri: (u: unknown) => u,
      async postMessage(m: any) { if (m.type === "state") states.push(m.state); return true; },
    } });
    receive!({ type: "ready" });
    return { host, marks, states, prompts, effects, uri, doc, cursorContext };
  } finally { modules._load = original; }
}

async function until(ready: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (ready()) return;
    await delay(25);
  }
  assert.fail("Timed out waiting for the open tag panel and editor decorations");
}

test("a project marker next to an already open tagged file clears highlights and rejects old or replayed operations", async t => {
  const root = await sandbox(t), file = "work/child/note.md", body = "hidden words";
  await fs.mkdir(path.join(root, "work/child"));
  await fs.writeFile(path.join(root, file), body);
  const item = await saveExample(root, file, "hidden");
  const db = path.join(root, tagDatabase), before = await fs.readFile(db);
  const { host, states, marks, prompts, effects, uri, doc, cursorContext } = editorHost(root, file, body);
  try {
    await until(() => states.length > 0 && marks.at(-1)?.length === 1);
    assert.equal(cursorContext.at(-1), true);
    const old = states.at(-1)!;
    assert.equal(old.error, undefined);
    assert.equal(old.currentDocumentId, item.doc);
    assert.equal(old.passages[0]?.id, item.id);
    const marker = path.join(root, "work/child/.editorlm/PROJECT_SETTINGS.md");
    await fs.mkdir(path.dirname(marker));
    await fs.writeFile(marker, "child marker");
    // Even before a file event is delivered a stale action must not expose the saved data.
    await assert.rejects(host.perform({ type: "copy", id: item.id }, old.token), { code: "changed" });
    host.invalidate(uri(marker) as any);
    assert.deepEqual(marks.at(-1), []);
    assert.equal(cursorContext.at(-1), false);
    await until(() => states.at(-1)?.token !== old.token);
    const hidden = states.at(-1)!;
    assert.equal(hidden.error, undefined);
    assert.deepEqual(hidden.passages, []);
    assert.deepEqual(hidden.documents, []);
    assert.equal(hidden.currentDocumentId, undefined);
    await assert.rejects(host.perform({ type: "note", id: item.id }, hidden.token), { code: "changed" });
    await assert.rejects(host.perform({ type: "purgeDocument", id: item.doc }, hidden.token), { code: "changed" });
    await assert.rejects(host.perform({ type: "deleteTag", id: item.theme }, hidden.token), { code: "outside_project" });
    await assert.rejects(host.command("preview", doc.uri as any), { code: "outside_project" });
    assert.deepEqual(prompts, []);
    assert.deepEqual(effects, []);
    assert.equal(await host.perform({ type: "purgeProject" }, hidden.token), false);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0]!, /Every record in this project/);
    assert.doesNotMatch(prompts[0]!, /hidden words|note\.md|הערה פנימית/);
    await fs.unlink(marker);
    host.invalidate(uri(marker) as any);
    await until(() => states.at(-1)?.passages[0]?.id === item.id && marks.at(-1)?.length === 1);
    assert.equal(states.at(-1)?.passages[0]?.note, "הערה פנימית");
    assert.deepEqual(readTags(root).passages.get(item.id)?.anchor.text, "hidden");
    assert.deepEqual(await fs.readFile(db), before);

    await t.test("a delayed local database event cannot swallow the changed viewer in a burst", async () => {
      const edit = new TagEdit(host.rows.read());
      edit.editTag("הערה חדשה");
      const saved = await writeTags(root, edit.data.token, edit.changes());
      host.rows.saved(edit.data, saved);
      assert.ok(host.rows.currentLocalWrite());
      const views: Array<string | undefined> = [];
      host["viewers"].refresh = target => { views.push(target?.fsPath); };
      const target = uri(path.join(root, "sources", "מצגת # 1.pdf"));
      const local = uri(db), directory = uri(path.dirname(db));
      host.invalidate(target as any);
      host.invalidate(target as any);
      host.invalidate(local as any);
      host.invalidate(directory as any);
      await until(() => views.length > 0);
      assert.deepEqual(views, [target.fsPath]);

      // Keep the document deadline even when another database or directory
      // event arrives less than 450 ms after the document change.
      host.invalidate(target as any);
      await delay(270);
      host.invalidate(directory as any);
      await delay(270);
      assert.deepEqual(views.splice(1), [target.fsPath]);

      // A second window's write invalidates all readers. A repeated notification
      // for our own write must never request a second drawing of the same page.
      host.invalidate(directory as any);
      await delay(520);
      assert.deepEqual(views, [target.fsPath]);
      const peer = new TagEdit(readTags(root));
      peer.editTag("מעבר לחלון נוסף");
      await writeTags(root, saved, peer.changes());
      // A directory event alone must still surface changes made elsewhere.
      host.invalidate(directory as any);
      host.invalidate(target as any);
      await until(() => views.length > 1);
      assert.deepEqual(views, [target.fsPath, undefined]);
      host.invalidate(target as any);
      host.invalidate(uri(path.join(root, "sources", "דוגמה.docx")) as any);
      host.invalidate(target as any);
      await until(() => views.length > 2);
      assert.deepEqual(views, [target.fsPath, undefined, undefined]);

      // Windows can report the previous journal while the next save still owns
      // the writer lock. Do not read the whole database ahead of rows.saved().
      const next = new TagEdit(host.rows.read());
      next.editTag("כתיבה ברצף");
      const during = await writeTags(root, next.data.token, next.changes(), {
        validate: async () => {
          host.invalidate(directory as any);
          await delay(540);
        }
      });
      host.rows.saved(next.data, during);
      await delay(120);
      assert.equal(views.length, 3);

      // If a pending write fails, a peer change must still reach every viewer.
      const prior = readTags(root);
      const external = new TagEdit(prior);
      external.editTag("שינוי בחלון אחר");
      await writeTags(root, prior.token, external.changes());
      const cancelled = new TagEdit(readTags(root));
      cancelled.editTag("לא נשמר");
      let beforeCancel = -1;
      await assert.rejects(writeTags(root, cancelled.data.token, cancelled.changes(), {
        validate: async () => {
          host.invalidate(local as any);
          await delay(540);
          beforeCancel = views.length;
          throw new Error("Simulated cancellation");
        }
      }));
      assert.equal(beforeCancel, 3);
      await until(() => views.length > 3);
      assert.deepEqual(views, [target.fsPath, undefined, undefined, undefined]);
    });

    await t.test("maintenance yields to active saves, still runs on busy days and stops after disposal", async clock => {
      // Isolate only the timer and final call. The same real database remains available.
      clearTimeout(host["maintenance"]);
      host["maintenance"] = undefined;
      const store = require("../src/tagging/store.js") as typeof import("../src/tagging/store.js");
      const calls = clock.mock.method(store, "maintainTags", async () => {});
      clock.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
      const day = 24 * 60 * 60 * 1000;
      const tick = async (ms: number) => { clock.mock.timers.tick(ms); await Promise.resolve(); };
      host["scheduleMaintenance"]();
      for (let i = 0; i < 14; i++) {
        await tick(4000);
        host["scheduleMaintenance"]();
      }
      await tick(3999);
      assert.equal(calls.mock.callCount(), 0);
      await tick(1);
      assert.equal(calls.mock.callCount(), 1);
      await tick(day - 1);
      assert.equal(calls.mock.callCount(), 1);
      await tick(1);
      assert.equal(calls.mock.callCount(), 2);
      host.dispose();
      await tick(day);
      assert.equal(calls.mock.callCount(), 2);
    });
  } finally { host.dispose(); }
});
