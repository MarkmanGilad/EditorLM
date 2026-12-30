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
  const doc = { uri: uri(path.join(root, file)), isDirty: false, isClosed: false, positionAt: (n: number) => n, getText: () => body };
  const marks: unknown[][] = [], states: PanelState[] = [], prompts: string[] = [], effects: unknown[] = [];
  const editor = { document: doc, setDecorations(_style: unknown, ranges: unknown[]) { marks.push(ranges); } };
  let provider: any, receive: (message: object) => void;
  const vscode = {
    Uri: { file: uri, joinPath: (base: typeof doc.uri, ...pieces: string[]) => uri(path.join(base.fsPath, ...pieces)) },
    EventEmitter: class { dispose() {} }, Range: class {}, DecorationRangeBehavior: {}, OverviewRulerLane: {},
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
    commands: { executeCommand: (...args: any[]) => effects.push(args) },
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
    return { host, marks, states, prompts, effects, uri, doc };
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
  const { host, states, marks, prompts, effects, uri, doc } = editorHost(root, file, body);
  try {
    await until(() => states.length > 0 && marks.at(-1)?.length === 1);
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
      const local = uri(db);
      host.invalidate(target as any);
      host.invalidate(target as any);
      host.invalidate(local as any);
      await until(() => views.length > 0);
      assert.deepEqual(views, [target.fsPath]);

      // A second window's write invalidates all readers. A repeated notification
      // for our own write must never request a second drawing of the same page.
      host.invalidate(local as any);
      await delay(520);
      assert.deepEqual(views, [target.fsPath]);
      const peer = new TagEdit(readTags(root));
      peer.editTag("מעבר לחלון נוסף");
      await writeTags(root, saved, peer.changes());
      host.invalidate(local as any);
      host.invalidate(target as any);
      await until(() => views.length > 1);
      assert.deepEqual(views, [target.fsPath, undefined]);
      host.invalidate(target as any);
      host.invalidate(uri(path.join(root, "sources", "דוגמה.docx")) as any);
      host.invalidate(target as any);
      await until(() => views.length > 2);
      assert.deepEqual(views, [target.fsPath, undefined, undefined]);
    });
  } finally { host.dispose(); }
});
