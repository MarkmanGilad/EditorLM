import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { inspectCanonicalTextReadiness } from "../src/sources/canonicalTextReadiness.js";
import { readSourceRegistry, saveSourceRegistry } from "../src/sources/sourceRegistry.js";
import { anchorFor } from "../src/tagging/anchors.js";
import { TagFiles } from "../src/tagging/files.js";
import { sha, TagEdit } from "../src/tagging/model.js";
import { readTags, writeTags } from "../src/tagging/store.js";

export async function sandbox(t: TestContext) {
  const parent = await fs.realpath(tmpdir());
  assert.doesNotMatch(parent, /dropbox/i);
  const root = await fs.mkdtemp(path.join(parent, "elm-test-tags-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const name of ["work", "sources", ".editorlm"]) await fs.mkdir(path.join(root, name));
  return root;
}

export async function publishTestMap(root: string, file: string, text: string, entries: Record<string, unknown>[]) {
  await fs.writeFile(path.join(root, file), "synthetic document fixture");
  await processBasicTextSource(root, file);
  const data = await readSourceRegistry(root);
  const record = data.sources[file]!;
  const folder = ".editorlm/processed/" + record.sourceId;
  await fs.mkdir(path.join(root, folder), { recursive: true });
  const parsedTextPath = folder + "/parsed-text.txt", locationMapPath = folder + "/location-map.json";
  const map = JSON.stringify({ schemaVersion: 3, sourcePath: file,
    sourceSha256: record.sourceSha256, canonicalTextSha256: sha(text), entries });
  await fs.writeFile(path.join(root, parsedTextPath), text);
  await fs.writeFile(path.join(root, locationMapPath), map);
  Object.assign(record.lastProcessed, { parsedTextPath, locationMapPath, locationMapSha256: sha(map), canonicalTextSha256: sha(text) });
  await saveSourceRegistry(root, data);
  return { parsedTextPath, locationMapPath };
}

export async function viewerPublication(root: string, source: string) {
  const canonical = await inspectCanonicalTextReadiness(root, source);
  return { ...canonical.version, locationMapSha256: canonical.record.lastProcessed.locationMapSha256 as string };
}

export async function saveExample(root: string, file: string, words: string) {
  const files = new TagFiles(root);
  const doc = await files.read(file);
  assert.ok(doc.content);
  const state = readTags(root);
  const edit = new TagEdit(state), target = edit.document(doc.identity);
  const at = doc.content.text.indexOf(words);
  assert.notEqual(at, -1);
  const a = edit.passage(target.id, anchorFor(doc.content, at, at + words.length));
  const tag = (name: string) => [...state.tags.values()].find(t => t.name === name) ?? edit.editTag(name);
  const theme = tag("תמיכה מקצועית");
  const group = tag("שנת הלימודים הראשונה");
  edit.link("passages", [a.id], [{ id: theme.id }]);
  edit.link("documents", [target.id], [{ id: group.id }]);
  edit.memo(a.id, "הערה פנימית");
  const token = await writeTags(root, state.token, edit.changes(), { validate: () => files.validate() });
  return { token, doc: target.id, id: a.id, theme: theme.id, group: group.id };
}
