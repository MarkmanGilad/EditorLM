import assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";
import { TagEditorState } from "../src/tagging/editorState.js";
import { TagEdit } from "../src/tagging/model.js";
import { verifyTags } from "../src/tagging/review.js";
import { writeTags } from "../src/tagging/store.js";
import type { TagTextEditors } from "../src/tagging/textEditors.js";
import type { TagViewers, ViewerSnapshot } from "../src/tagging/viewerContract.js";
import { publishTestMap, sandbox, saveExample } from "./taggingFixture.js";

// The database, publication checks, navigation and source bytes are real local
// fixtures. Only the editor surface and the delayed viewer acknowledgement are fake.
function moduleWithHost() {
  const modules = require("node:module") as { _load: (...args: any[]) => any };
  const original = modules._load;
  const vscode = {
    workspace: { textDocuments: [] },
    Uri: { file: (fsPath: string) => ({ scheme: "file", fsPath, path: fsPath.replace(/\\/g, "/") }) },
    window: { showInformationMessage() {} },
  };
  try {
    modules._load = function(name: string, parent: NodeModule, main: boolean) {
      return name === "vscode" ? vscode : original.call(this, name, parent, main);
    };
    return require("../src/tagging/navigation.js") as typeof import("../src/tagging/navigation.js");
  } finally { modules._load = original; }
}

test("navigation checks the exact source, map and tag revision at dispatch and after a delayed reply", async t => {
  const { TagNavigation } = moduleWithHost();
  const root = await sandbox(t), file = "sources/מקור.pdf";
  await publishTestMap(root, file, "הראיה הנבחרת", [
    { kind: "pdf-page", sourceLocation: "page[1]", parsedTextLineStart: 1, parsedTextLineEnd: 1 },
  ]);
  const saved = await saveExample(root, file, "הראיה");
  const view = await verifyTags(root, { editor: true });
  let accepted: ((snapshot: ViewerSnapshot) => boolean) | undefined;
  let calls = 0, refreshed = 0, fallback = 0, changed = false;
  const viewers: TagViewers = {
    async reveal(uri, id, accepts) {
      calls++;
      accepted = accepts;
      if (changed) {
        const edit = new TagEdit(view.data);
        edit.editTag("שינוי בחלון אחר");
        await writeTags(root, view.data.token, edit.changes());
      }
      return uri.fsPath === path.join(root, file) && id === saved.id;
    },
    refresh() { refreshed++; },
    async tagActive() { return false; },
    dispose() {},
  };
  const text = { highlights: true, async show() { fallback++; } } as unknown as TagTextEditors;
  const nav = new TagNavigation(root, text, () => viewers, () => {}, new TagEditorState(root));
  await nav.openChecked(view, saved.id);
  const uri = { scheme: "file", fsPath: path.join(root, file) } as ViewerSnapshot["uri"];
  const snapshot = await nav.snapshot(uri);
  assert.ok(snapshot && accepted);
  assert.equal(accepted(snapshot), true);
  assert.equal(accepted({ ...snapshot, annotationToken: "another" }), false);
  assert.equal(accepted({ ...snapshot, source: "sources/עותק.pdf" }), false);
  const version = { ...snapshot.canonical.version, versionId: "v2" };
  assert.equal(accepted({ ...snapshot, canonical: { ...snapshot.canonical, version } }), false);
  const { record } = snapshot.canonical;
  assert.equal(accepted({ ...snapshot, canonical: { ...snapshot.canonical,
    record: { ...record, lastProcessed: { ...record.lastProcessed, locationMapSha256: "d".repeat(64) } } } }), false);
  changed = true;
  await assert.rejects(nav.openChecked(view, saved.id), { code: "changed" });
  assert.equal(calls, 2);
  assert.equal(refreshed, 1);
  assert.equal(fallback, 0);
});
