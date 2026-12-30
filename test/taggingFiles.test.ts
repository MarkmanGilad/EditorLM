import assert from "node:assert/strict";
import { test } from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { canonicalTranscript, type Transcript } from "../src/transcription/transcriptModel.js";
import { recordingId, transcriptionDirectory } from "../src/transcription/transcriptionWork.js";
import { publishTranscript } from "../src/transcription/transcriptPublication.js";
import { renderVisibleTranscript, visibleTranscriptPath } from "../src/transcription/visibleTranscript.js";
import { eligibility, listTargets, openedRange, selectOpened, TagFiles } from "../src/tagging/files.js";
import { TagEdit, TagError } from "../src/tagging/model.js";
import { moveTags, verifyTags } from "../src/tagging/review.js";
import { readTags, tagToken, writeTags } from "../src/tagging/store.js";
import { publishTestMap, sandbox, saveExample } from "./taggingFixture.js";

const fails = (code: string) => (error: unknown) => error instanceof TagError && error.code === code;

test("folder choice and explicit files are deduplicated; internal, external and hidden files cannot join the batch", async t => {
  const root = await sandbox(t);
  for (const name of ["sources/examples", ".git", ".editorlm/excluded", "work/sub"]) await fs.mkdir(path.join(root, name));
  for (const name of ["sources/מקור.חדש", "sources/.hidden.md", "sources/examples/sample.pdf", ".git/help.md",
    ".editorlm/excluded/old.md", "work/טקסט.MD", "work/sub/draft.Markdown", "work/other.docx", "test.md"]) await fs.writeFile(path.join(root, name), "");
  assert.deepEqual(await listTargets(root, [], true), []);
  assert.deepEqual(await listTargets(root, ["sources"], false, ["sources/מקור.חדש"]), ["sources/מקור.חדש"]);
  assert.deepEqual(new Set(await listTargets(root, [""], true, ["work/טקסט.MD"])), new Set([
    "sources/מקור.חדש", "sources/examples/sample.pdf", "work/טקסט.MD", "work/sub/draft.Markdown", "test.md"]));
  assert.equal(eligibility("sources/examples/sample.pdf"), "protected");
  assert.equal(eligibility("work/טקסט.MD"), "working");
  const docs = new TagFiles(root);
  assert.ok((await docs.read("sources/מקור.חדש", false)).identity.hash);
  for (const name of ["../outside.md", ".git/help.md", ".editorlm/excluded/old.md", "work/other.docx"]) {
    await assert.rejects(docs.read(name), fails("outside_project"));
  }
  await fs.link(path.join(root, "test.md"), path.join(root, "work/alias.md"));
  await assert.rejects(docs.read("work/alias.md"), fails("outside_project"));
  await fs.symlink(path.join(root, ".editorlm/excluded"), path.join(root, "work/junction"), "junction");
  await assert.rejects(docs.read("work/junction/old.md"), fails("outside_project"));
  await assert.rejects(listTargets(root, ["work/junction"], true), fails("outside_project"));
});

test("newly registered Markdown retains the exact passage and direct tags without touching source bytes", async t => {
  const root = await sandbox(t), file = "sources/מקור חדש #1.md", target = path.join(root, file);
  const text = "מילות פתיחה\r\nתמיכה מקצועית חשובה";
  await fs.writeFile(target, text);
  const { id, doc, token } = await saveExample(root, file, "מקצועית");
  assert.equal(readTags(root).documents.get(doc)!.sourceId, undefined);
  await processBasicTextSource(root, file);
  const readOnly = await verifyTags(root);
  assert.equal(readOnly.active.size, 0);
  assert.equal(tagToken(root), token);
  const verified = await verifyTags(root, { editor: true });
  assert.equal(verified.active.get(id)!.text, "מקצועית");
  assert.equal(verified.data.documents.size, 1);
  assert.equal(verified.data.documents.get(doc)!.links.length, 1);
  assert.ok(verified.data.documents.get(doc)!.sourceId);
  assert.equal((await verifyTags(root)).active.size, 1);
  assert.equal(await fs.readFile(target, "utf8"), text);
  assert.equal((await verifyTags(root, { editor: true })).data.token, verified.data.token);
});

test("external edits invalidate read-only views; a changed quote requires explicit approval even after a revert", async t => {
  const root = await sandbox(t), file = "work/אבחנה.md", target = path.join(root, file);
  const body = "דוח\nבצילום נמצא שבר ביד.";
  await fs.writeFile(target, body);
  const { id, token } = await saveExample(root, file, "נמצא שבר");
  const from = new TagFiles(root);
  const a = await from.read(file);
  assert.equal(a, await from.read(file));
  await fs.writeFile(target, "הקדמה\n" + body);
  await assert.rejects(from.validate(), fails("changed"));
  assert.equal((await verifyTags(root)).active.size, 0);
  assert.equal(tagToken(root), token);
  const shifted = await verifyTags(root, { editor: true });
  assert.equal(shifted.active.get(id)!.parts[0]!.line, 3);
  const edit = new TagEdit(shifted.data);
  edit.memo(id, "הערה נוספת");
  await writeTags(root, shifted.data.token, edit.changes());
  await fs.writeFile(target, body.replace("שבר", "סדק"));
  const review = await verifyTags(root, { editor: true });
  assert.equal(review.active.size, 0);
  assert.equal(review.candidates.get(id)?.text, "נמצא סדק");
  assert.equal(readTags(root).passages.get(id)?.review, true);
  await writeTags(root, review.data.token, "undo");
  assert.equal(readTags(root).passages.get(id)?.note?.text, "הערה פנימית");
  assert.equal(readTags(root).passages.get(id)?.review, true);
  await fs.writeFile(target, body);
  const again = await verifyTags(root, { editor: true });
  assert.equal(again.active.size, 0);
  assert.equal(again.candidates.get(id)!.text, "נמצא שבר");
  const approved = new TagEdit(again.data);
  approved.passage(again.data.passages.get(id)!.documentId, again.candidates.get(id)!, id);
  await writeTags(root, again.data.token, approved.changes(), { validate: () => again.files.validate() });
  assert.equal((await verifyTags(root)).active.size, 1);
});

test("a duplicate file never inherits tags; confirmed rename retains identity, notes and undo", async t => {
  const root = await sandbox(t), file = "work/טיוטה.md", after = "work/סיכום.md";
  await fs.writeFile(path.join(root, file), "מורה");
  const { id, doc } = await saveExample(root, file, "מורה");
  await fs.copyFile(path.join(root, file), path.join(root, after));
  await assert.rejects(moveTags(root, [{ from: file, to: after }]), fails("conflict"));
  await fs.unlink(path.join(root, file));
  assert.ok((await verifyTags(root, { editor: true })).issues.has(doc));
  await moveTags(root, [{ from: file, to: after }]);
  const current = await verifyTags(root, { editor: true });
  assert.equal(current.data.documents.get(doc)!.path, after);
  assert.equal(current.active.get(id)?.text, "מורה");
  assert.equal(current.data.passages.get(id)!.note?.text, "הערה פנימית");
  await writeTags(root, current.data.token, "undo");
  assert.equal(readTags(root).passages.size, 0);
});

test("mapped content is checked against the registered original, text and map without modifying a single source", async t => {
  const root = await sandbox(t), file = "sources/שיעור 💡.pdf";
  const text = "לפני\r\nאחרי";
  const paths = await publishTestMap(root, file, text, [
    { kind: "pdf-page", sourceLocation: "page[1]", parsedTextLineStart: 1, parsedTextLineEnd: 1 },
    { kind: "pdf-page", sourceLocation: "page[2]", parsedTextLineStart: 2, parsedTextLineEnd: 2 },
  ]);
  const { id } = await saveExample(root, file, "לפני\nאחרי");
  assert.equal((await verifyTags(root)).active.get(id)?.parts.length, 2);
  const files = new TagFiles(root), opened = await files.read(file);
  assert.equal(opened.canonical?.text, text);
  const desc = path.join(root, paths.locationMapPath), old = await fs.readFile(desc);
  await fs.writeFile(desc, "{}");
  await assert.rejects(files.validate(), fails("changed"));
  const disrupted = await verifyTags(root, { editor: true });
  assert.equal(disrupted.active.size, 0);
  assert.equal(disrupted.data.passages.get(id)!.note?.text, "הערה פנימית");
  await fs.writeFile(desc, old);
  assert.equal((await verifyTags(root)).active.size, 1);
  await fs.writeFile(path.join(root, file), "replaced");
  assert.equal((await verifyTags(root)).active.size, 0);
});

test("published transcript and visible Hebrew file share anchors, identity and real timestamps; stale aliases fail closed", async t => {
  const root = await sandbox(t), file = "sources/הקלטה.mp3";
  await fs.writeFile(path.join(root, file), "synthetic media fixture");
  await processBasicTextSource(root, file);
  const record = (await readSourceRegistry(root)).sources[file]!;
  const transcript: Transcript = {
    schemaVersion: 1, provider: "azure", sourcePath: file, sourceId: record.sourceId,
    mediaSha256: record.sourceSha256!, durationMs: 12000, audioTrackOnly: false, nextSegmentId: 3,
    pieces: [{ startMs: 0, endMs: 12000, status: "transcribed", index: 0 }],
    segments: [{ id: 1, startMs: 1, endMs: 4749, pieceIndex: 0, speaker: "דובר 1", machineText: "תמיד לומדים" },
      { id: 2, startMs: 4752, endMs: 12000, pieceIndex: 0, machineText: "ביחד" }],
  };
  const dir = transcriptionDirectory(root, recordingId(transcript));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "transcript.json"), JSON.stringify(transcript));
  await publishTranscript(root, file, transcript, canonicalTranscript(transcript));
  const visible = visibleTranscriptPath(file), output = path.join(root, visible);
  await fs.mkdir(path.dirname(output), { recursive: true });
  const body = renderVisibleTranscript(transcript, undefined, "he");
  await fs.writeFile(output, body);
  const files = new TagFiles(root), current = await files.opened(visible);
  assert.equal(current.doc, await files.read(file));
  const start = body.indexOf("לומדים"), end = body.indexOf("ביחד") + 4;
  const a = selectOpened(current, { start, end });
  assert.equal(a.text, "לומדים\nביחד");
  assert.equal(a.parts[0]!.segment!.endMs, 4749);
  assert.equal(a.parts[1]!.segment!.speaker, undefined);
  assert.deepEqual(openedRange(current, a), { start, end });
  await fs.writeFile(output, body.replace("לומדים", "שינינו"));
  await assert.rejects(new TagFiles(root).opened(visible), fails("changed"));
});
