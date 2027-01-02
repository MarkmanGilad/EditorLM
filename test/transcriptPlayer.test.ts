import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import type { TextEditor } from "vscode";
import type { MediaRangePlayer } from "../src/integrations/mediaRangePlayer.js";

function playerModule() {
  const file = require.resolve("../src/integrations/mediaRangePlayer.js");
  const local = createRequire(file);
  const warnings: string[] = [];
  const vscode = { window: { showWarningMessage: (message: string) => warnings.push(message) } };
  const exported = {} as { MediaRangePlayer: typeof MediaRangePlayer };
  const render = runInNewContext(readFileSync(file, "utf8") + "\nhtml", {
    exports: exported, require: (name: string) => name === "vscode" ? vscode : local(name),
  }) as (view: { cspSource: string }, language: string) => string;
  return { Player: exported.MediaRangePlayer, render, warnings };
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
});

for (const locale of ["he", "en"]) test("early-start notice is visible only when exporting video in " + locale, () => {
  const { render } = playerModule();
  const script = /<script nonce="[^"]+">([\s\S]+?)<\/script>/.exec(render({ cspSource: "blob:" }, locale));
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
  assert.match(note.textContent, locale === "he" ? /כמה שניות לפני/ : /a few seconds before/);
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
