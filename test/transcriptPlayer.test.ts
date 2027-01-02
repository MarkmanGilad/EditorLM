import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import type { TextEditor } from "vscode";
import { direction, locales, setInterfaceLocale } from "../src/ui/interfaceLocale.js";
import { recordingOpenError, transcriptionMessages, transcriptionText } from "../src/ui/transcriptionMessages.js";
import type { MediaRangePlayer } from "../src/integrations/mediaRangePlayer.js";

function playerModule() {
  const file = require.resolve("../src/integrations/mediaRangePlayer.js");
  const local = createRequire(file);
  const warnings: string[] = [];
  const vscode = { Uri: { file: (value: string) => value }, ViewColumn: { Beside: 2 }, window: { showWarningMessage: (message: string) => warnings.push(message) } };
  const exported = {} as { MediaRangePlayer: typeof MediaRangePlayer };
  const render = runInNewContext(readFileSync(file, "utf8") + "\nhtml", {
    exports: exported, require: (name: string) => name === "vscode" ? vscode : local(name),
  }) as (view: { cspSource: string }, language: string) => string;
  return { Player: exported.MediaRangePlayer, render, warnings, vscode };
}

test("both clip menus require a local text editor and an actual Markdown extension on both path styles", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  for (const location of ["editor/context", "commandPalette"]) {
    const action = manifest.contributes.menus[location].find((item: { command: string }) => item.command === "editorlm.saveTranscriptClip");
    const pattern = /^resourceScheme == file && !activeCustomEditorId && resourcePath =~ \/(.+)\/i && editorlm\.interfaceLocale != he && /.exec(action.when);
    assert.ok(pattern);
    const match = new RegExp(pattern[1], "i");
    for (const separator of ["\\", "/"]) {
      const accepts = (name: string) => match.test(("D:/case/work/" + name).replaceAll("/", separator));
      assert.ok(accepts("transcripts/הקלטה (1) #2.mp4.md"));
      assert.ok(accepts("transcripts/compare/מבחן/[3] 4.ogg.azure.md"));
      for (const name of ["transcripts/fileXmd", "transcripts/.md", "transcripts/file.md.txt", "transcripts-old/test.md"]) {
        assert.equal(accepts(name), false);
      }
    }
  }
});

test("clip selection excludes the following line at column zero but includes a selected character and a single caret", async () => {
  const { Player, warnings } = playerModule();
  const root = path.resolve("fixture");
  const player = new Player(() => root);
  const calls: number[][] = [];
  player.playRange = async (range, mode) => {
    assert.equal(mode, "clip");
    calls.push([range.startMs, range.endMs]);
  };
  const text = [
    "<!-- editorlm-recording sourceId=sample media=" + "a".repeat(64) + " provider=azure -->",
    "[#1 00:00:01–00:00:02] אחת",
    "[#2 00:00:02–00:00:03] שתיים",
    "[#3 00:00:03–00:00:04] שלוש",
  ].join("\r\n");
  const select = (line: number, character: number, scheme = "file") => player.clipFromEditor({
    document: { uri: { fsPath: path.join(root, "work", "transcripts", "audio.wav.md"), scheme }, getText: () => text },
    selection: { start: { line: 1, character: 0 }, end: { line, character } },
  } as unknown as TextEditor);
  await select(3, 0);
  await select(3, 1);
  await select(1, 0);
  await select(3, 1, "untitled");
  assert.deepEqual(calls, [[1000, 3000], [1000, 4000], [1000, 2000]]);
  assert.equal(warnings.length, 1);
  player.dispose();
});

for (const locale of locales) test("early-start notice is visible only when exporting video in " + locale, () => {
  const { render } = playerModule();
  const html = render({ cspSource: "blob:" }, locale);
  assert(html.includes(`<html lang="${locale}" dir="${direction(locale)}"`));
  assert(html.includes('id="range" dir="ltr"'));
  const script = /<script nonce="[^"]+">([\s\S]+?)<\/script>/.exec(html);
  assert.ok(script);
  const nodes = new Map();
  const element = () => ({ dataset: {}, append() {}, replaceChildren() {}, addEventListener() {}, play() {} });
  const byId = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  let receive!: (message: unknown) => void;
  runInNewContext(script[1], {
    document: { createElement: element, getElementById: byId },
    window: { addEventListener: (_: string, handle: typeof receive) => { receive = handle; } },
    acquireVsCodeApi: () => ({}),
  });
  const open = (kind: string, mode: string) => receive({ data: { type: "open", kind, mode, src: kind, startMs: 10, endMs: 20 } });
  const note = byId("videoNotice");
  assert.match(note.textContent, {
    en: /a few seconds before/, fr: /quelques secondes avant/, es: /unos segundos antes/,
    ar: /ببضع ثوانٍ/, he: /כמה שניות לפני/,
  }[locale]);
  open("video", "play");
  assert.equal(note.hidden, true);
  open("video", "clip");
  assert.equal(note.hidden, false);
  const audio = byId("audioOnly");
  for (const checked of [true, false]) {
    audio.checked = checked;
    audio.onchange();
    assert.equal(note.hidden, checked);
  }
  open("audio", "clip");
  assert.equal(note.hidden, true);
});

test("every transcription label has all five translations and preserves its substitution fields", () => {
  for (const [name, values] of Object.entries(transcriptionMessages)) {
    const expected = values.en.match(/\{\w+\}/g)?.sort() ?? [];
    for (const locale of locales) {
      assert.ok(values[locale].trim(), name);
      assert.deepEqual(values[locale].match(/\{\w+\}/g)?.sort() ?? [], expected, name + " " + locale);
    }
  }
  assert.equal(transcriptionText("unknown", "play"), transcriptionMessages.play.en);
});

test("changing language relabels the existing player without replaying, sending or altering a selection", () => {
  const { Player, render } = playerModule();
  const player = new Player(() => path.resolve("fixture"));
  const script = /<script nonce="[^"]+">([\s\S]+?)<\/script>/.exec(render({ cspSource: "blob:" }, "en"))![1];
  const nodes = new Map();
  let plays = 0, sends = 0, events = 0;
  const element = () => ({ dataset: {}, append() {}, replaceChildren() {}, addEventListener() {}, play() { plays++; } });
  const byId = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  let receive!: (message: unknown) => void;
  const documentElement = { lang: "en", dir: "ltr" };
  runInNewContext(script, {
    document: { documentElement, createElement: element, getElementById: byId },
    window: { addEventListener: (_: string, handle: typeof receive) => { receive = handle; } },
    acquireVsCodeApi: () => ({ postMessage() { sends++; } }),
  });
  const panel = { title: "", dispose() {}, webview: { postMessage(data: unknown) { events++; receive({ data }); } } };
  Object.assign(player, { panel, current: { warning: "old" } });
  try {
    receive({ data: { type: "open", mode: "clip", kind: "video", src: "fixture", startMs: 1100, endMs: 2500 } });
    byId("audioOnly").checked = true;
    byId("audioOnly").onchange();
    byId("start").value = "1.3";
    byId("start").onchange();
    const range = byId("range").textContent;
    const titles = new Set<string>();
    for (const locale of ["fr", "es", "ar", "he", "en"] as const) {
      setInterfaceLocale(locale);
      titles.add(panel.title);
      assert.equal(documentElement.lang, locale);
      assert.equal(documentElement.dir, direction(locale));
      assert.equal(byId("warning").textContent, transcriptionText(locale, "replaced"));
      assert.equal(byId("videoNotice").hidden, true);
      assert.equal(byId("audioOnly").checked, true);
      assert.equal(byId("start").value, "1.3");
      assert.equal(byId("range").textContent, range);
    }
    assert.equal(titles.size, 5);
    assert.equal(events, 5);
    assert.equal(plays, 0);
    assert.equal(sends, 0);
  } finally {
    player.dispose();
    setInterfaceLocale("en");
  }
  assert.equal(events, 5);
});

test("a failed recording link gives localized guidance without exposing raw errors", async () => {
  const { resolveMediaRangeLink } = await import("../src/transcription/mediaLink.js");
  await assert.rejects(resolveMediaRangeLink("fixture", "invalid"), error => {
    for (const locale of locales) {
      assert.equal(recordingOpenError(locale, error), transcriptionMessages.invalidLink[locale]);
      assert.equal(recordingOpenError(locale, new Error("untrusted/path")), transcriptionMessages.openFailed[locale]);
    }
    return true;
  });
});

test("a replacement warning uses the current player language even when it changed during the dialog", async () => {
  setInterfaceLocale("en");
  const { Player, vscode } = playerModule();
  const player = new Player(() => path.resolve("fixture"));
  const posts: any[] = [];
  Object.assign(vscode.window, { showWarningMessage: async (warning: string, accept: string) => {
    assert.equal(warning, transcriptionText("en", "replaced"));
    setInterfaceLocale("ar");
    return accept;
  } });
  Object.assign(player, { versionOf: async () => "fixture",
    panel: { reveal() {}, dispose() {}, webview: { asWebviewUri: String, postMessage: (value: any) => posts.push(value) } } });
  try {
    await (player as any).open({ status: "version_changed",
      currentTarget: { relativePath: "sources/voice.wav", startMs: 0, endMs: 1000 } }, "play");
    assert.equal(posts.find(event => event.type === "open")?.warning, transcriptionText("ar", "replaced"));
  } finally {
    player.dispose();
    setInterfaceLocale("en");
  }
});
