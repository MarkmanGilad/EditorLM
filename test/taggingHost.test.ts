import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import * as fs from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { TagTextEditors } from "../src/tagging/textEditors.js";
import { identityName } from "../src/usage/projectIdentity.js";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readTags, tagDatabase } from "../src/tagging/store.js";
import { locales, setInterfaceLocale } from "../src/ui/interfaceLocale.js";
import { tagAdminMessages } from "../src/tagging/tagAdminMessages.js";
import type { PanelAction, PanelState } from "../src/tagging/panelContract.js";
import { sandbox } from "./taggingFixture.js";

// Only VS Code is emulated. Exercise registration, actual provider transport, picker, decorations,
// native document coordinates, live verification, writes, navigation, clipboard and workspace changes.
class Disposable {
  constructor(readonly dispose: () => void = () => {}) {}
}
class EventEmitter {
  private listeners = new Set<(value: any) => void>();
  event = (listener: (value: any) => void) => {
    this.listeners.add(listener);
    return new Disposable(() => this.listeners.delete(listener));
  };
  fire = (value?: any) => { for (const fn of this.listeners) fn(value); };
  dispose() { this.listeners.clear(); }
}
class CancellationTokenSource {
  private event = new EventEmitter();
  token = { isCancellationRequested: false, onCancellationRequested: this.event.event };
  cancel() { this.token.isCancellationRequested = true; this.event.fire(); }
  dispose() { this.event.dispose(); }
}
class Uri {
  constructor(readonly fsPath: string, readonly scheme = "file") {}
  static file = (file: string) => new Uri(file);
  static parse = (value: string) => new Uri(value.slice(value.indexOf(":") + 1), value.split(":")[0]);
  static joinPath = (root: Uri, ...pieces: string[]) => new Uri(path.join(root.fsPath, ...pieces));
  get path() { return this.fsPath.replace(/\\/g, "/"); }
  toString() { return this.scheme + ":" + this.path; }
}
class Range {
  constructor(public start: number, public end: number) {}
  get isEmpty() { return this.start === this.end; }
  isEqual(other: Range) { return this.start === other.start && this.end === other.end; }
}

async function until<T>(check: () => T | undefined): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const result = check();
    if (result !== undefined) return result;
    await delay(25);
  }
  throw new Error("No matching test response from the tag provider");
}

async function host(t: TestContext) {
  const root = await sandbox(t);
  const file = path.join(root, "work/מסמך.md");
  const text = "התחלה\r\nאור ראשון ואור שני";
  await fs.writeFile(file, text);
  const uri = Uri.file(file);
  const doc = { uri, version: 1, isDirty: false, isClosed: false, languageId: "markdown",
    getText: (range?: Range) => range ? text.slice(range.start, range.end) : text,
    positionAt: (n: number) => n, offsetAt: (n: number) => n };
  const editor = {
    document: doc, selection: new Range(0, 0), get selections() { return [this.selection]; },
    marks: [] as { range: Range }[], revealed: undefined as Range | undefined,
    setDecorations(_key: unknown, marks: { range: Range }[]) { this.marks = marks; },
    revealRange(range: Range) { this.revealed = range; },
  };
  const selected = new EventEmitter(), changed = new EventEmitter(), trust = new EventEmitter(), handoff = new EventEmitter();
  const incoming = new EventEmitter(), noop = () => new Disposable();
  const commands = new Map<string, (...args: any[]) => Promise<unknown>>();
  const pickers: ((p: any) => void)[] = [];
  const warnings: string[] = [], messages: any[] = [], calls: string[] = [], copies: string[] = [];
  const status: string[] = [], notices: string[] = [];
  const panel = { visible: true, onDidDispose: noop, onDidChangeVisibility: noop, webview: {
    cspSource: "sandbox", asWebviewUri: (u: Uri) => u, onDidReceiveMessage: incoming.event,
    postMessage: async (packet: any) => { messages.push(packet); return true; },
  } };
  let provider: any, enabled = false, allowed = true, checks = 0;
  let atCursor = false;
  let pendingCheck: Promise<void> | undefined;
  let virtual: TagTextEditors | undefined;
  const retiredText: Promise<string>[] = [];
  const notes: { closed: boolean }[] = [];
  const workspace: any = {
    isTrusted: false, workspaceFolders: [{ uri: Uri.file(root) }], textDocuments: [doc],
    asRelativePath: (u: Uri) => path.relative(root, u.fsPath),
    onDidGrantWorkspaceTrust: trust.event, onDidChangeWorkspaceFolders: handoff.event,
    onDidRenameFiles: noop, onDidChangeTextDocument: noop, onDidSaveTextDocument: noop, onDidCloseTextDocument: noop,
    registerTextDocumentContentProvider: (_: string, editor: TagTextEditors) => {
      virtual = editor;
      const changes = editor.onDidChange(uri => { retiredText.push(editor.provideTextDocumentContent(uri)); });
      return new Disposable(() => { changes.dispose(); virtual = undefined; });
    },
    openTextDocument: async (u: Uri) => {
      assert.equal(u.fsPath, uri.fsPath);
      return doc;
    },
  };
  const vscode = { workspace, Disposable, EventEmitter, CancellationTokenSource, Uri, Range, Selection: Range,
    TabInputText: class {}, TabInputCustom: class {}, ThemeIcon: class {}, ThemeColor: class {},
    MarkdownString: class { appendText(s: string) { return s; } }, DecorationRangeBehavior: {}, OverviewRulerLane: {},
    TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2 }, TextEditorRevealType: { InCenter: 0 },
    env: { language: "he", clipboard: { writeText: async (message: string) => { copies.push(message); } } },
    commands: {
      registerCommand: (id: string, fn: (...args: any[]) => Promise<unknown>) => {
        assert.equal(commands.has(id), false);
        commands.set(id, fn);
        return new Disposable(() => commands.delete(id));
      },
      executeCommand: async (id: string, key: string, value: boolean) => {
        if (id === "setContext" && key === "editorlm.tagsReady") enabled = value;
        else if (id === "setContext" && key === "editorlm.tagsAtCursor") atCursor = value;
        else calls.push(id);
      },
    },
    extensions: { getExtension: () => undefined, onDidChange: noop },
    window: {
      state: { focused: true }, activeTextEditor: editor, visibleTextEditors: [editor], tabGroups: { activeTabGroup: {}, all: [], onDidChangeTabs: noop },
      onDidChangeTextEditorSelection: selected.event, onDidChangeVisibleTextEditors: noop, onDidChangeActiveTextEditor: noop,
      createTextEditorDecorationType: noop, showTextDocument: async () => editor,
      showWarningMessage: async (text: string) => { warnings.push(text); },
      setStatusBarMessage: (message: string) => {
        status.push(message);
        return new Disposable(() => status.push("closed"));
      },
      showInformationMessage: async (message: string): Promise<string | undefined> => { notices.push(message); return undefined; },
      showInputBox: (_: unknown, token: CancellationTokenSource["token"]) => new Promise<undefined>(resolve => {
        const note = { closed: false };
        notes.push(note);
        token.onCancellationRequested(() => { note.closed = true; resolve(undefined); });
      }),
      registerWebviewViewProvider: (id: string, view: any) => {
        assert.equal(id, "editorlm.tags");
        provider = view;
        return new Disposable(() => { provider = undefined; });
      },
      createQuickPick() {
        const accept = new EventEmitter(), input = new EventEmitter(), hidden = new EventEmitter();
        const pick = { value: "", selectedItems: [], onDidTriggerButton: noop, onDidChangeValue: input.event,
          hidden: false, hide() { this.hidden = true; hidden.fire(); },
          onDidHide: hidden.event, onDidAccept: accept.event, accept: accept.fire, type: input.fire,
          show() { const action = pickers.shift(); assert.ok(action); action(pick); }, dispose: () => {} };
        return pick;
      },
    },
  };
  const mod = require("node:module") as { _load: (...args: any[]) => any };
  const native = mod._load;
  let registration;
  try {
    mod._load = function(name: string, parent: NodeModule, isMain: boolean) {
      return name === "vscode" ? vscode : native.call(this, name, parent, isMain);
    };
    registration = require("../src/tagging/registration.js") as typeof import("../src/tagging/registration.js");
  } finally { mod._load = native; }
  const watcher = { onDidCreate: changed.event, onDidChange: changed.event, onDidDelete: changed.event };
  setInterfaceLocale("he");
  const subscription = registration.registerTagging({ extensionUri: Uri.file(process.cwd()) } as any, watcher as any,
    async current => {
      checks++;
      const wait = pendingCheck;
      pendingCheck = undefined;
      if (wait) await wait;
      return current.fsPath === root && allowed;
    });
  function pauseReadiness() {
    let resume!: () => void;
    pendingCheck = new Promise(resolve => { resume = resolve; });
    handoff.fire();
    return resume;
  }
  t.after(() => { subscription.dispose(); setInterfaceLocale("en"); });
  const command = (name: string, ...args: any[]) => commands.get("editorlm.tags." + name)!(...args);
  const selection = (start: number, end: number, kind = 2) => {
    editor.selection = new Range(start, end);
    selected.fire({ textEditor: editor, selections: editor.selections, kind });
  };
  async function state(): Promise<PanelState> {
    const from = messages.length;
    await command("show");
    return until(() => messages.slice(from).find(m => m.type === "state")?.state);
  }
  async function perform(token: string, action: PanelAction) {
    const last = messages.length;
    incoming.fire({ type: "perform", action, token });
    return until(() => messages.slice(last).find(m => m.type === "result")?.status);
  }
  async function open() {
    if (!workspace.isTrusted) {
      workspace.isTrusted = true;
      trust.fire();
    }
    await until(() => enabled && provider || undefined);
    const from = messages.length;
    provider.resolveWebviewView(panel);
    incoming.fire({ type: "ready" });
    return until<PanelState>(() => messages.slice(from).find(m => m.type === "state")?.state);
  }
  return { root, text, file, uri, editor, pickers, calls, copies, warnings, commands, window: vscode.window,
    changed, status, notices, atCursor: () => atCursor, renders: () => messages.filter(m => m.type === "state").length,
    notes, pauseReadiness, attached: () => !!provider && enabled, checks: () => checks, virtual: () => virtual, retiredText,
    state, perform, selection, command, open, subscription, revoke() { allowed = false; handoff.fire(); } };
}

test("trusted native controls and Hebrew Explorer panel share one live tag state with fresh selections", { timeout: 45_000 }, async t => {
  const h = await host(t);
  const { text, uri } = h;
  assert.equal(h.commands.size, 24);
  const { groupSummary } = require("../src/tagging/picker.js") as typeof import("../src/tagging/picker.js");
  const one = { documents: 1, changes: 1, unchanged: 1, additions: 1 } as Parameters<typeof groupSummary>[0];
  assert.equal(groupSummary(one), "מסמך אחד · שיוך חדש אחד · שיוך קיים אחד · תוספת סוכן אחת");
  assert.equal(groupSummary(one, true), "מסמך אחד · שיוך אחד להסרה · שיוך אחד אינו קיים · תוספת סוכן אחת");
  setInterfaceLocale("en");
  assert.equal(groupSummary(one), "1 document · 1 new link · 1 existing link · 1 agent addition");
  setInterfaceLocale("he");
  await h.command("documentsHe", uri);
  await assert.rejects(fs.access(path.join(h.root, tagDatabase)));
  await h.open();
  assert.equal((await h.state()).passages.length, 0);
  // Dismiss the whole-document and dirty-file prompts in each language.
  // Neither dismissal may start a picker, save a file, or create tag storage.
  for (const locale of locales) {
    setInterfaceLocale(locale);
    h.selection(0, 0);
    assert.equal(await h.command("passage"), false);
    assert.equal(h.notices.pop(), tagAdminMessages.chooseWhole[locale]);
    assert.equal(await h.command("details"), false);
    assert.equal(h.notices.pop(), tagAdminMessages.noTags[locale]);
    h.selection(0, 5);
    h.editor.document.isDirty = true;
    assert.equal(await h.command("passage"), false);
    assert.equal(h.notices.pop(), tagAdminMessages.saveBeforeTagging[locale]);
    assert.equal(h.editor.document.isDirty, true);
    h.editor.document.isDirty = false;
  }
  setInterfaceLocale("he");
  assert.deepEqual(h.warnings, []);
  await assert.rejects(fs.access(path.join(h.root, tagDatabase)));

  const second = text.lastIndexOf("אור"), first = text.indexOf("אור");
  h.selection(second, second + 3);
  h.pickers.push(p => {
    p.value = "מדידות";
    p.type(p.value);
    assert.match(p.activeItems[0].label, /צור ושייך/);
    p.accept();
  });
  assert.equal(await h.command("passageHe"), true);
  const saved = await h.state();
  assert.equal(saved.locale, "he");
  assert.equal(saved.quickTagName, "מדידות");
  assert.equal(saved.passages.length, 1);
  assert.equal(saved.passages[0]!.text, "אור");
  assert.equal(saved.currentDocumentId, saved.passages[0]!.documentId);
  await until(() => h.editor.marks.length === 1 || undefined);
  assert.equal(h.editor.marks[0]!.range.start, second);
  const id = saved.passages[0]!.id;
  // A delayed SQLite watcher event must not hash every source again. An actual
  // source notification in the same burst must still refresh the projection.
  const db = Uri.file(path.join(h.root, tagDatabase)), rendered = h.renders();
  h.changed.fire(db);
  await delay(650);
  assert.equal(h.renders(), rendered);
  h.changed.fire(uri);
  h.changed.fire(db);
  await until(() => h.renders() > rendered || undefined);
  await until(() => h.editor.marks.length === 1 || undefined);
  assert.equal(h.atCursor(), true);
  h.selection(second, second);
  assert.equal(h.atCursor(), true, "the start of a CRLF-backed mark belongs to it");
  h.selection(second + 3, second + 3);
  assert.equal(h.atCursor(), false, "the end is exclusive");
  assert.equal(await h.command("detailsHe"), false);
  assert.match(h.notices.pop()!, /אין תגיות/);
  assert.deepEqual(h.warnings, []);
  h.selection(first, first + 3);
  assert.equal(h.atCursor(), false, "identical but untagged text");
  h.selection(second - 1, second + 1);
  assert.equal(h.atCursor(), true, "partially overlapping selection");
  h.selection(first, first + 3);
  const quick = await h.state();
  assert.equal(await h.perform(quick.token, { type: "quickTag" }), "done");
  assert.ok(h.calls.includes("workbench.action.focusActiveEditorGroup"));
  const now = await h.state();
  assert.equal(now.passages.length, 2);
  assert.equal(await h.perform(saved.token, { type: "deletePassage", id }), "stale");
  const target = await h.state();
  assert.equal(await h.perform(target.token, { type: "open", id }), "done");
  assert.equal(h.editor.revealed!.start, second);
  assert.equal(h.editor.selection.end, second + 3);
  assert.equal((await h.state()).quickTagName, undefined);
  assert.equal(await h.perform(target.token, { type: "copy", id }), "done");
  assert.equal(h.copies.length, 1);
  assert.match(h.copies[0]!, /אור/);
  assert.doesNotMatch(h.copies[0]!, /מדידות/);

  const another = path.join(h.root, "work/חדש.md");
  await fs.writeFile(another, "קובץ נוסף");
  h.pickers.push(p => {
    p.value = "מאמר";
    p.type(p.value);
    p.accept();
    assert.equal(p.activeItems[0].action, "apply");
    assert.match(p.activeItems[0].detail, /2 מסמכים/);
    p.accept();
  });
  assert.equal(await h.command("documents", uri, [uri, Uri.file(another)]), true);
  const group = await h.state();
  assert.equal(group.documents.length, 2);
  assert.ok(group.documents.every(d => d.tagIds.length === 1));
  assert.ok(group.passages.every(p => p.tagIds.length === 1));
  assert.equal(await h.perform(group.token, { type: "undo" }), "done");
  assert.equal((await h.state()).documents.length, 1);
  assert.equal(await h.command("redoHe"), true);
  assert.equal((await h.state()).documents.length, 2);
  assert.equal(await fs.readFile(h.file, "utf8"), text);
  assert.deepEqual(h.warnings, []);
  assert.ok(h.calls.every(id => id === "editorlm.tags.focus" || id === "workbench.action.focusActiveEditorGroup"));
  h.selection(0, 5);
  const highlight = (p: any) => {
    const last = p.items.at(-1);
    assert.match(last.label, /הדגש בלבד/);
    p.selectedItems = [last];
    p.accept();
  };
  h.pickers.push(highlight);
  assert.equal(await h.command("passageHe"), true);
  const marked = await h.state();
  assert.equal(marked.passages.length, 3);
  assert.equal(marked.passages[0]!.tagIds.length, 0);
  assert.equal(marked.quickTagName, undefined);
  h.selection(first, first + 3);
  h.pickers.push(highlight);
  assert.equal(await h.command("passageHe"), false);
  assert.equal(readTags(h.root).passages.size, 3);
  assert.equal(readTags(h.root).passages.get(id)!.links.length, 1);
  assert.equal(h.calls.filter(id => id === "workbench.action.focusActiveEditorGroup").length, 1);

  const media = path.join(h.root, "sources/שמע.wav"), original = Buffer.from("A strictly synthetic file");
  await fs.writeFile(media, original);
  const notices = h.notices.length;
  const beforeMedia = readTags(h.root).token;
  h.pickers.push(p => {
    p.value = "ניסיון מדיה";
    p.type(p.value);
    writeFileSync(media, Buffer.from("A different source"));
    p.accept();
  });
  assert.equal(await h.command("documentsHe", Uri.file(media)), false);
  assert.equal(readTags(h.root).token, beforeMedia);
  assert.equal(h.notices.length, notices);
  assert.equal(h.warnings.length, 1);
  assert.doesNotMatch(h.warnings.pop()!, /שמע|ניסיון מדיה|\.wav/);
  const verifying = "$(sync~spin) מאמת מקור…";
  assert.deepEqual(h.status, [verifying, "closed", verifying, "closed"]);
  h.pickers.push(p => { p.value = "ניסיון מדיה"; p.type(p.value); p.accept(); });
  assert.equal(await h.command("documentsHe", Uri.file(media)), true);
  assert.notEqual(readTags(h.root).token, beforeMedia);
  assert.equal(h.notices.length, notices + 1);
  assert.deepEqual(h.status.slice(4), [verifying, "closed", verifying, "closed"]);

  // Simulate the user changing tabs just after the transaction. A late toast must not take focus back.
  h.selection(first, first + 3);
  h.pickers.push(p => { p.value = "ניסוי"; p.type(p.value); p.accept(); });
  assert.equal(await h.command("passageHe"), true);
  h.selection(second, second + 3);
  h.window.showInformationMessage = async () => {
    h.window.activeTextEditor = { ...h.editor, document: { ...h.editor.document, uri: Uri.file(another) } };
    return undefined;
  };
  assert.equal(await h.command("quick"), true);
  assert.equal(h.window.activeTextEditor.document.uri.fsPath, another);
  assert.equal(h.calls.filter(id => id === "workbench.action.focusActiveEditorGroup").length, 1);
  h.window.activeTextEditor = h.editor;
  const prior = readTags(h.root);
  h.selection(first, first + 3);
  h.pickers.push(p => { p.value = "שם פרטי מאוד"; p.type(p.value); h.selection(0, 2); p.accept(); });
  assert.equal(await h.command("passageHe"), false);
  assert.equal(readTags(h.root).token, prior.token);
  assert.equal(h.warnings.length, 1);
  assert.doesNotMatch(h.warnings[0]!, /שם פרטי מאוד|אור|\.md/);
  await t.test("identity replacement, deletion and recovery at one workspace path retire old views and pending saves", async () => {
    const metadata = path.join(h.root, ".editorlm");
    const marker = path.join(metadata, identityName), changedIdentity = Uri.file(marker);
    const original = await fs.readFile(marker, "utf8");
    const another = JSON.stringify({ ...JSON.parse(original), id: randomUUID() });
    const db = path.join(h.root, tagDatabase), bytes = await fs.readFile(db);
    const old = await h.state(), checks = h.checks();
    await until(() => h.editor.marks.length || undefined);
    // Routine SQLite parent and unchanged identity notifications do not reset the project.
    h.changed.fire(Uri.file(metadata));
    h.changed.fire(changedIdentity);
    assert.equal((await h.state()).scopeId, old.scopeId);
    assert.equal(h.checks(), checks);
    assert.equal(h.attached(), true);

    const editor = h.virtual()!, tab = new Uri("/processed/read.md", "editorlm-tag-text");
    editor["virtual"].set(tab.toString(), "work/מסמך.md");
    assert.match(await editor.provideTextDocumentContent(tab as any), /אור/);
    await fs.writeFile(marker, another);
    h.changed.fire(changedIdentity);
    assert.equal(h.attached(), false);
    assert.deepEqual(h.editor.marks, []);
    assert.equal(h.retiredText.length, 1);
    assert.equal(await h.retiredText[0], "");
    assert.equal(await editor.provideTextDocumentContent(tab as any), "");
    const blocked = await h.open();
    assert.ok(h.checks() > checks);
    assert.notEqual(blocked.scopeId, old.scopeId);
    assert.ok(blocked.error);
    assert.deepEqual(blocked.passages, []);
    assert.deepEqual(blocked.documents, []);
    assert.deepEqual(blocked.tags, []);
    assert.equal(await h.perform(old.token, { type: "copy", id }), "stale");
    assert.equal(h.copies.length, 1);

    await fs.unlink(marker);
    h.changed.fire(changedIdentity);
    await h.command("show");
    assert.equal(h.attached(), false);
    await assert.rejects(fs.access(marker), { code: "ENOENT" });
    await fs.writeFile(marker, "{");
    h.changed.fire(changedIdentity);
    await h.command("show");
    assert.equal(h.attached(), false);
    await fs.writeFile(marker, original);
    h.changed.fire(changedIdentity);
    const recovered = await h.open();
    assert.notEqual(recovered.scopeId, old.scopeId);
    assert.equal(recovered.passages.length, old.passages.length);
    assert.equal(recovered.quickTagName, undefined);
    await until(() => h.editor.marks.length || undefined);

    // Retire a native picker, then restore the original identity *before* its callback
    // resolves. Even an identical database and source must not revive an old operation.
    h.selection(first, first + 3);
    h.pickers.push(p => {
      p.value = "לא אמור להישמר";
      p.type(p.value);
      h.changed.fire(Uri.file(metadata));
      assert.equal(p.hidden, false);
      writeFileSync(marker, another);
      h.changed.fire(Uri.file(metadata));
      assert.equal(p.hidden, true);
      assert.equal(h.attached(), false);
      assert.deepEqual(h.editor.marks, []);
      writeFileSync(marker, original);
      h.changed.fire(changedIdentity);
      p.accept();
    });
    assert.equal(await h.command("passageHe"), false);
    const reopened = await h.open();
    assert.notEqual(reopened.scopeId, recovered.scopeId);
    assert.equal(reopened.passages.length, old.passages.length);

    h.selection(second, second + 3);
    h.pickers.push(p => {
      p.selectedItems = [p.items.find((item: { action?: string }) => item.action === "note")];
      p.accept();
    });
    const pendingNote = h.command("passageHe");
    const note = await until(() => h.notes.at(-1));
    h.changed.fire(Uri.file(metadata));
    assert.equal(note.closed, false);
    await fs.writeFile(marker, another);
    h.changed.fire(changedIdentity);
    assert.equal(note.closed, true);
    assert.equal(await pendingNote, false);
    await fs.writeFile(marker, original);
    h.changed.fire(changedIdentity);
    assert.equal((await h.open()).passages.length, old.passages.length);

    // An outstanding save confirmation still applies to the original dirty document
    // if the user only changed tabs, but not if the project was replaced meanwhile.
    const dirty = h.editor.document;
    let saves = 0;
    Object.assign(dirty, { save: async () => { dirty.isDirty = false; saves++; return true; } });
    h.selection(second, second + 3);
    dirty.isDirty = true;
    h.window.showInformationMessage = async () => {
      h.window.activeTextEditor = { ...h.editor, document: { ...dirty, uri: Uri.file(path.join(h.root, "work/חדש.md")) } };
      return "שמור והמשך";
    };
    assert.equal(await h.command("passageHe"), false);
    assert.equal(saves, 1);
    h.window.activeTextEditor = h.editor;
    dirty.isDirty = true;
    h.window.showInformationMessage = async () => {
      writeFileSync(marker, another); // No watcher event. The command must also check ownership.
      return "שמור והמשך";
    };
    assert.equal(await h.command("passageHe"), false);
    assert.equal(saves, 1);
    assert.ok(dirty.isDirty);
    dirty.isDirty = false;
    await fs.writeFile(marker, original);
    h.changed.fire(changedIdentity);
    const restored = await h.open();
    assert.equal(restored.passages.length, old.passages.length);
    assert.equal(await h.perform(restored.token, { type: "open", id }), "done");

    // The editor can be resolving during a replacement. Don't move its cursor
    // to the previous project's passage when the host call returns.
    h.editor.revealed = undefined;
    h.window.showTextDocument = async () => {
      writeFileSync(marker, another);
      return h.editor;
    };
    assert.equal(await h.command("back"), false);
    assert.equal(h.editor.revealed, undefined);
    await fs.writeFile(marker, original);
    h.changed.fire(changedIdentity);
    const previous = await h.open();
    assert.equal(previous.passages.length, old.passages.length);

    // A replacement directory can carry a copy of the very same identity marker.
    // A command waiting for readiness in the first scope must not operate in the next.
    const resume = h.pauseReadiness();
    const toggle = h.command("toggle");
    const priorFolder = path.join(h.root, "prior-metadata");
    await fs.rename(metadata, priorFolder);
    await fs.mkdir(metadata);
    await fs.writeFile(marker, original);
    h.changed.fire(Uri.file(metadata));
    const other = await h.open();
    assert.notEqual(other.scopeId, previous.scopeId);
    assert.deepEqual(other.passages, []);
    await fs.rename(metadata, path.join(h.root, "replacement-metadata"));
    await fs.rename(priorFolder, metadata);
    h.changed.fire(Uri.file(metadata));
    const final = await h.open();
    assert.notEqual(final.scopeId, other.scopeId);
    resume();
    assert.equal(await toggle, undefined);
    assert.equal((await h.state()).highlightsVisible, true);
    assert.equal(final.passages.length, old.passages.length);
    assert.deepEqual(await fs.readFile(db), bytes);
  });
  h.revoke();
  await h.command("documents", uri);
  assert.equal(readTags(h.root).token, prior.token);
  h.subscription.dispose();
  assert.equal(h.commands.size, 0);
});
