import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { readSourceRegistry, saveSourceRegistry } from "../src/sources/sourceRegistry.js";
import * as path from "node:path";
import { capture, saveCapture } from "../src/tagging/actions.js";
import { sha } from "../src/tagging/model.js";
import { exportTags } from "../src/tagging/presentation.js";
import { verifyTags } from "../src/tagging/review.js";
import { readTags, tagToken, writeTags } from "../src/tagging/store.js";
import { publishTestMap, sandbox, viewerPublication } from "./taggingFixture.js";

test("PDF selection evidence is checked before saving and never sent to the database or JSON export", async t => {
  const root = await sandbox(t), source = "sources/מסמך.pdf", text = "\ufeffאבג\r\nדוגמא זהה";
  await publishTestMap(root, source, text, [{ sourceLocation: "page[2]", pageNumber: 2, kind: "pdf-page",
    parsedTextLineStart: 1, parsedTextLineEnd: 2 }]);
  const quote = "דוגמא", start = text.indexOf(quote), end = start + quote.length;
  const fragment = { kind: "pdf" as const, page: 2, basis: "pdf-user-space" as const, start, end,
    quads: [[12, 45, 66, 45, 66, 38, 12, 38]] };
  const selection = { type: "viewer" as const, source, quote, start, end,
    ...await viewerPublication(root, source), fragments: [fragment] };
  for (const wrong of [{ page: 1 }, { start: start - 2 }, { end: end + 1 }, { quads: [[1,2]] },
    { quads: [[1,2,3,4,5,6,7,Infinity]] }, { quads: Array(4097).fill(fragment.quads[0]) }])
    await assert.rejects(capture(root, { ...selection, fragments: [{ ...fragment, ...wrong }] }));
  await assert.rejects(capture(root, { ...selection, fragments: Array(513).fill(fragment) }));
  assert.equal(tagToken(root), "");
  const pending = await capture(root, selection);
  const saved = await saveCapture(root, pending, { tags: [{ create: "מודגם" }] });
  const view = await verifyTags(root, { editor: true });
  const part = view.active.get(saved.id)!.parts[0]!;
  assert.equal(part.start, start - 2);
  assert.equal("fragments" in part, false);
  assert.equal(view.data.token, saved.token);
  const exported = JSON.parse(await readFile(path.join(root, await exportTags(root, view)), "utf8"));
  assert.doesNotMatch(JSON.stringify(exported), /quads|pdf-user-space/);
  const second = await capture(root, { type: "text", source, normalizedHash: sha("אבג\nדוגמא זהה"), start: part.start, end: part.end });
  assert.equal(second.existing, saved.id);
  await writeTags(root, saved.token, "undo");
  assert.equal(readTags(root).passages.size, 0);
  await writeTags(root, tagToken(root), "redo");
  assert.deepEqual(readTags(root).passages.get(saved.id)!.anchor.parts[0]!, part);
});

test("equal source and canonical bytes never rebind an old selection after publication or map changes", async t => {
  const root = await sandbox(t), source = "sources/אותו תוכן.pdf", text = "אותו משפט";
  const map = [{ sourceLocation: "page[1]", pageNumber: 1, kind: "pdf-page", parsedTextLineStart: 1, parsedTextLineEnd: 1 }];
  const { locationMapPath } = await publishTestMap(root, source, text, map);
  const published = await viewerPublication(root, source);
  const valid = { type: "viewer" as const, source, quote: text, start: 0, end: text.length, ...published };
  const pending = await capture(root, valid);
  for (const wrong of [{ sourceId: "other" }, { versionId: "v2" },
    { canonicalRevision: published.canonicalRevision + 1 }, { locationMapSha256: sha("different") }]) {
    await assert.rejects(capture(root, { ...valid, ...wrong }), { code: "changed" });
    await assert.rejects(saveCapture(root, { ...pending, selection: { ...valid, ...wrong } },
      { highlightOnly: true, tags: [] }), { code: "changed" });
  }

  // Two real, independently registered copies at the same relative path have
  // identical bytes and map hashes. Identity alone must prevent cross-binding.
  const other = await sandbox(t);
  await publishTestMap(other, source, text, map);
  const copy = await viewerPublication(other, source);
  assert.notEqual(copy.sourceId, published.sourceId);
  assert.deepEqual({ ...copy, sourceId: published.sourceId }, published);
  await assert.rejects(capture(other, valid), { code: "changed" });
  assert.equal(tagToken(other), "");

  // Returning to byte-identical content still has its own registered version.
  await writeFile(path.join(other, source), "temporary content");
  await processBasicTextSource(other, source);
  await publishTestMap(other, source, text, map);
  const again = await viewerPublication(other, source);
  assert.equal(again.sourceId, copy.sourceId);
  assert.notEqual(again.versionId, copy.versionId);
  assert.equal(again.canonicalTextSha256, copy.canonicalTextSha256);
  assert.equal(again.sourceSha256, copy.sourceSha256);
  await assert.rejects(capture(other, { ...valid, ...copy }), { code: "changed" });
  await capture(other, { ...valid, ...again });

  // Republish the same logical coordinates with a new map digest while a
  // picker is open. No source hash, canonical hash or revision changes.
  const registry = await readSourceRegistry(root), record = registry.sources[source]!;
  const file = path.join(root, locationMapPath);
  const contents = JSON.stringify(JSON.parse(await readFile(file, "utf8")), null, 2);
  await writeFile(file, contents);
  record.lastProcessed.locationMapSha256 = sha(contents);
  await saveSourceRegistry(root, registry);
  const refreshed = await viewerPublication(root, source);
  assert.notEqual(refreshed.locationMapSha256, published.locationMapSha256);
  assert.deepEqual({ ...refreshed, locationMapSha256: published.locationMapSha256 }, published);
  await assert.rejects(capture(root, valid), { code: "changed" });
  await assert.rejects(saveCapture(root, pending, { tags: [{ create: "ישן" }] }), { code: "changed" });
  assert.equal(tagToken(root), "");
  const active = await capture(root, { ...valid, ...refreshed });
  await saveCapture(root, active, { tags: [{ create: "חדש" }] });
  assert.deepEqual([...readTags(root).tags.values()].map(tag => tag.name), ["חדש"]);
});

test("Word fragments must match their part, element, path and raw canonical unit offsets", async t => {
  const root = await sandbox(t), source = "sources/מסמך.docx", text = "הקדמה\r\nהמשפט שזוהה";
  const word = { sourcePart: "word/document.xml", elementId: "docx-" + "a".repeat(64),
    structuralPath: "document[1]/body[1]/p[2]" };
  await publishTestMap(root, source, text, [{ ...word, sourceLocation: "paragraph[2]", story: "body",
    kind: "paragraph", parsedTextLineStart: 2, parsedTextLineEnd: 2 }]);
  const quote = "שזוהה", start = text.indexOf(quote), end = start + quote.length;
  const fragment = { ...word, kind: "docx" as const, start, end, from: 6, to: 11 };
  const selection = { type: "viewer" as const, source, quote, start, end,
    ...await viewerPublication(root, source), fragments: [fragment] };
  for (const wrong of [{ from: 5 }, { to: 12 }, { sourcePart: "word/footer2.xml" },
    { structuralPath: "document[1]/body[1]/p[1]" }, { elementId: "docx-" + "b".repeat(64) }])
    await assert.rejects(capture(root, { ...selection, fragments: [{ ...fragment, ...wrong }] }));
  assert.equal(tagToken(root), "");
  const pending = await capture(root, selection);
  const saved = await saveCapture(root, pending, { tags: [{ create: "תוכן" }] });
  const part = readTags(root).passages.get(saved.id)!.anchor.parts[0]!;
  assert.equal("fragments" in part, false);
});
