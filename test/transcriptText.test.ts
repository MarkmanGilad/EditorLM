import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test, { type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import * as media from "../src/transcription/mediaLink.js";
import { comparisonTranscriptPath, visibleTranscriptPath } from "../src/transcription/visibleTranscript.js";

class Uri {
  scheme = "file";
  authority = "";
  query = "";
  fragment = "";
  constructor(public fsPath: string) {}
  toString() { return this.scheme + ":" + this.fsPath; }
}

class Preview {
  viewType = "vscode.markdown.preview.editor";
  constructor(public uri: Uri) {}
}

async function fixture(t: TestContext, platform = "win32") {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-text-link-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = "sources/תיקיית בדיקה/קטע [1] #2.webm";
  const recording = path.join(root, source);
  await fs.mkdir(path.dirname(recording), { recursive: true });
  await fs.writeFile(recording, "synthetic media");
  await processExistingBasicTextSources(root);
  const record = (await readSourceRegistry(root)).sources[source];
  const marker = "<!-- editorlm-recording sourceId=" + record.sourceId + " media=" + record.sourceSha256 + " provider=azure -->";
  const text = marker + "\n[#1 00:00:01–00:00:02] דוגמה\n";
  const uri = new Uri(path.join(root, visibleTranscriptPath(source)));
  const comparison = new Uri(path.join(root, comparisonTranscriptPath(source, "azure")));
  async function save(target: Uri, body = text) {
    await fs.mkdir(path.dirname(target.fsPath), { recursive: true });
    await fs.writeFile(target.fsPath, body);
  }
  await save(uri);
  await save(comparison);

  const state = { focused: true };
  const tab = { isDirty: false, input: new Preview(uri) };
  const group = { viewColumn: 3, activeTab: tab };
  const listeners = new Set<() => void>();
  const listen = (cb: () => void) => { listeners.add(cb); return { dispose: () => listeners.delete(cb) }; };
  const calls: Uri[] = [], hints: string[] = [], warnings: string[] = [];
  const api = {
    Uri, TabInputCustom: Preview,
    workspace: {
      workspaceFolders: [{ uri: new Uri(root) }], isTrusted: true,
      textDocuments: [] as { uri: Uri; isDirty: boolean }[],
      onDidChangeWorkspaceFolders: listen,
      getConfiguration: () => ({ get: () => behavior.modifier }),
    },
    window: {
      state, activeTextEditor: undefined as undefined | { document: { uri: Uri } },
      tabGroups: { activeTabGroup: group, onDidChangeTabs: listen, onDidChangeTabGroups: listen },
      onDidChangeWindowState: listen,
      setStatusBarMessage: (msg: string) => hints.push(msg),
      showWarningMessage: (msg: string) => warnings.push(msg),
    },
    commands: {
      executeCommand: async (command: string, target: Uri, id: string, options: { viewColumn: number; preview: boolean }) => {
        assert.equal(command, "vscode.openWith");
        assert.equal(id, "default");
        assert.equal(options.preview, false);
        assert.equal(options.viewColumn, group.viewColumn);
        calls.push(target);
        api.window.activeTextEditor = { document: { uri: target } };
      },
    },
  };
  const behavior = { modifier: "alt", beforeReturn: async () => {} };
  const file = require.resolve("../src/integrations/transcriptText.js");
  const local = createRequire(file);
  const out = {} as { openTranscriptText: (arg: Uri) => Promise<void> };
  const link = {
    ...media,
    async resolveTranscriptRange(...args: Parameters<typeof media.resolveTranscriptRange>) {
      const result = await media.resolveTranscriptRange(...args);
      await behavior.beforeReturn();
      return result;
    },
  };
  runInNewContext(readFileSync(file, "utf8"), {
    exports: out, process: { platform },
    require: (id: string) => id === "vscode" ? api : id.endsWith("/mediaLink.js") ? link : local(id),
  });
  const open = async (target = uri) => {
    await out.openTranscriptText(target);
    assert.equal(listeners.size, 0);
  };
  return { open, uri, comparison, tab, group, api, calls, hints, warnings, save, text, marker, recording, root, state, listeners, behavior };
}

test("playback action belongs to the Markdown preview title and stays out of the command palette", () => {
  const { commands, menus } = JSON.parse(readFileSync("package.json", "utf8")).contributes;
  const titles = { "": /Playback and Editing/, Fr: /écouter et modifier/, Es: /reproducir y editar/, Ar: /للاستماع والتعديل/, He: /ניגון ועריכה/ };
  for (const suffix of ["", "Fr", "Es", "Ar", "He"] as const) {
    const command = "editorlm.openTranscriptText" + suffix;
    const he = suffix === "He";
    const matching = (item: { command: string }) => item.command === command;
    const entry = commands.find(matching);
    assert.match(entry.title, titles[suffix]);
    assert.doesNotMatch(entry.title, he ? /[a-z]/i : /[א-ת]/);
    const actions = menus["editor/title"].filter(matching);
    assert.equal(actions.length, 1);
    const when = actions[0].when.replace(/^(?:editorlm\.desktopPilot && )?/, "");
    assert.match(when, /^isWorkspaceTrusted && resourceScheme == file && activeCustomEditorId == vscode\.markdown\.preview\.editor && resourcePath =~ /);
    if (suffix) assert.ok(when.endsWith(" && editorlm.interfaceLocale == " + suffix.toLowerCase()));
    else assert.ok(when.includes(" && editorlm.interfaceLocale != he && (!editorlm.desktopPilot || "));
    assert.match(actions[0].group, /^navigation@/);
    assert.equal(menus.commandPalette.find(matching).when, "false");
    assert.equal(menus["editor/context"].find(matching), undefined);
  }
});

for (const platform of ["win32", "darwin"]) test("opens the verified transcript or comparison locally and explains the modifier on " + platform, async t => {
  const f = await fixture(t, platform);
  await f.open();
  f.tab.input = new Preview(f.comparison);
  f.behavior.modifier = "ctrlCmd";
  await f.open(f.comparison);
  assert.deepEqual(f.calls, [f.uri, f.comparison]);
  assert.match(f.hints[0], platform === "darwin" ? /Cmd/ : /Ctrl/);
  assert.match(f.hints[1], platform === "darwin" ? /Option/ : /Alt/);
  assert.equal(await fs.readFile(f.uri.fsPath, "utf8"), f.text);
  assert.equal(await fs.readFile(f.comparison.fsPath, "utf8"), f.text);
  assert.equal(f.warnings.length, 0);
});

test("never opens an unrelated or dirty file, a nonlocal URI or an untrusted or different tab", async t => {
  const f = await fixture(t);
  await f.open(f.comparison);
  f.tab.isDirty = true;
  await f.open();
  f.tab.isDirty = false;
  f.api.workspace.textDocuments.push({ uri: f.uri, isDirty: true });
  await f.open();
  f.api.workspace.textDocuments.pop();
  f.api.workspace.isTrusted = false;
  await f.open();
  f.api.workspace.isTrusted = true;
  f.tab.input.viewType = "different.editor";
  await f.open();
  f.tab.input.viewType = "vscode.markdown.preview.editor";
  f.uri.scheme = "untitled";
  await f.open();
  f.uri.scheme = "file";
  f.uri.fragment = "L1";
  await f.open();
  const other = new Uri(path.join(f.root, "work", "notes.md"));
  await f.save(other);
  f.tab.input = new Preview(other);
  await f.open(other);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.hints, []);
});

test("a forged or stale marker, wrong location, wrong comparison provider or changed source cannot pass", async t => {
  const f = await fixture(t);
  for (const body of ["ordinary Markdown", f.marker, f.marker + "\n" + f.text, f.text.replace("sourceId=", "sourceId=x"), f.text.replace(/media=\w+/, "media=" + "0".repeat(64))]) {
    await f.save(f.uri, body);
    await f.open();
  }
  f.tab.input = new Preview(f.comparison);
  await f.save(f.comparison, f.text.replace("provider=azure", "provider=openai"));
  await f.open(f.comparison);
  const other = new Uri(f.uri.fsPath.replace(".webm.md", "2.webm.md"));
  await f.save(other);
  f.tab.input = new Preview(other);
  await f.open(other);
  f.tab.input = new Preview(f.uri);
  await f.save(f.uri);
  await fs.writeFile(f.recording, "replacement");
  await f.open();
  await processExistingBasicTextSources(f.root);
  await f.open();
  assert.deepEqual(f.calls, []);
});

test("a window switch, changed tab, unsaved edit or file change during the media check cancels opening", async t => {
  const f = await fixture(t);
  f.behavior.beforeReturn = async () => {
    f.state.focused = false;
    for (const cb of f.listeners) cb();
    f.state.focused = true;
  };
  await f.open();
  f.behavior.beforeReturn = async () => { f.group.activeTab = { ...f.tab }; };
  await f.open();
  f.group.activeTab = f.tab;
  f.behavior.beforeReturn = async () => { f.tab.isDirty = true; };
  await f.open();
  f.tab.isDirty = false;
  f.behavior.beforeReturn = () => f.save(f.uri, f.text + "extra line\n");
  await f.open();
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.hints, []);
});

test("a replacement recording during validation does not open a stale transcript", async t => {
  const f = await fixture(t);
  f.behavior.beforeReturn = () => fs.writeFile(f.recording, "later replacement");
  await f.open();
  assert.deepEqual(f.calls, []);
});
