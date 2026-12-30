import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { test } from "node:test";
import { readSourceRegistry, saveSourceRegistry } from "../src/sources/sourceRegistry.js";
import { TagEdit } from "../src/tagging/model.js";
import { exportTags, panel } from "../src/tagging/presentation.js";
import { readTagQuery } from "../src/tagging/query.js";
import { verifyTags } from "../src/tagging/review.js";
import { readTags, tagDatabase, writeTags } from "../src/tagging/store.js";
import { publishTestMap, sandbox, saveExample } from "./taggingFixture.js";

const find = (root: string, request: unknown): Promise<any> => readTagQuery(root, "find_tagged", request);
const list = (root: string): Promise<any> => readTagQuery(root, "list_tags", {});
const all = { scope: "passages", all_tagged: true, include_notes: true };

async function put(root: string, relative: string, body: string) {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body);
  return file;
}

test("late project boundary hides stored excerpts, context, notes, IDs and counts but preserves ordinary missing records", async t => {
  const root = await sandbox(t);
  const nested = "work/שני/work/סודי.md", sibling = "work/שני נוסף/רגיל.md", missing = "work/חסר.md";
  await put(root, nested, "פרטי לפני ציטוט מוסתר פרטי אחרי");
  const hidden = await saveExample(root, nested, "ציטוט מוסתר");
  const note = new TagEdit(readTags(root));
  note.memo(hidden.id, "הערה מוסתרת");
  await writeTags(root, note.before.token, note.changes());
  await put(root, sibling, "שייך לפרויקט");
  const other = await saveExample(root, sibling, "שייך לפרויקט");
  const absent = await put(root, missing, "חסר מקומי");
  const lost = await saveExample(root, missing, "חסר מקומי");
  await fs.unlink(absent);
  const db = path.join(root, tagDatabase), before = await fs.readFile(db);
  const old = await verifyTags(root, { editor: true });
  const request = { ...all, limit: 1 };
  const page = await find(root, request);
  assert.ok(page.nextCursor);
  assert.equal(panel(old, "parent", hidden.doc).passages.length, 3);
  const marker = await put(root, "work/שני/.editorlm/PROJECT_MAP.md", "nested fixture");
  await assert.rejects(exportTags(root, old), { code: "changed" });
  await assert.rejects(find(root, { ...request, cursor: page.nextCursor }), { code: "tag_selection_changed" });
  const state = await verifyTags(root, { editor: true });
  assert.equal(state.issues.get(hidden.doc)?.code, "outside_project");
  assert.equal(state.issues.get(lost.doc)?.code, "missing");
  const sidebar = panel(state, "parent", hidden.doc);
  assert.notEqual(sidebar.token, old.fingerprint);
  assert.equal(sidebar.currentDocumentId, undefined);
  assert.equal(sidebar.documents.length, 2);
  assert.equal(sidebar.passages.length, 2);
  assert.equal(sidebar.passages.find(p => p.id === lost.id)?.text, "חסר מקומי");
  assert.ok(sidebar.passages.find(p => p.id === lost.id)?.review);
  const exported = JSON.parse(await fs.readFile(path.join(root, await exportTags(root, state)), "utf8"));
  assert.equal(exported.documents.length, 2);
  assert.equal(exported.passages.find((p: any) => p.id === lost.id).original, "חסר מקומי");
  const inventory = await list(root);
  assert.equal(inventory.excludedDocuments, 1);
  const theme = inventory.records.find((r: any) => r.id === other.theme);
  assert.equal(theme.pending, 1);
  assert.equal(theme.passages, 1);
  assert.equal(theme.containingDocuments, 1);
  const result = await find(root, all);
  assert.equal(result.count, 1);
  assert.equal(result.excludedDocuments, 1);
  assert.equal(result.pendingReview, 1);
  assert.equal(result.records[0].row.id, other.id);
  const documents = await find(root, { scope: "documents", document_tags: [hidden.group] });
  assert.equal(documents.count, 1);
  assert.equal(documents.excludedDocuments, 1);
  for (const response of [sidebar, exported, inventory, result, documents]) {
    const json = JSON.stringify(response);
    for (const secret of [hidden.id, hidden.doc, "סודי", "פרטי לפני", "פרטי אחרי", "ציטוט מוסתר", "הערה מוסתרת", "outside_project"])
      assert.ok(!json.includes(secret), secret);
  }
  for (const ids of [{ document_ids: [hidden.doc] }, { passage_ids: [hidden.id] },
    { document_ids: [hidden.doc], document_tags: [hidden.theme] }, { passage_ids: [hidden.id], passage_tags: [hidden.group] }])
    await assert.rejects(find(root, { scope: "passages", ...ids }), { code: "invalid_tool_request" });
  assert.deepEqual(await fs.readFile(db), before);
  await fs.unlink(marker);
  const visible = panel(await verifyTags(root), "parent").passages.find(p => p.id === hidden.id);
  assert.equal(visible?.note, "הערה מוסתרת");
  assert.equal(visible.text, "ציטוט מוסתר");
  assert.deepEqual(await fs.readFile(db), before);
});

test("a marker on a missing file without a stamp invalidates pending operations and hides its historical anchor", async t => {
  const root = await sandbox(t), source = "sources/group/source.pdf";
  await fs.mkdir(path.join(root, "sources/group"));
  await publishTestMap(root, source, "ציטוט מהעבר", [
    { kind: "pdf-page", sourceLocation: "page[1]", parsedTextLineStart: 1, parsedTextLineEnd: 1 },
  ]);
  const saved = await saveExample(root, source, "ציטוט מהעבר");
  const registry = await readSourceRegistry(root);
  delete registry.sources[source];
  await saveSourceRegistry(root, registry);
  const previous = await verifyTags(root);
  assert.equal(previous.issues.get(saved.doc)?.code, "missing");
  await put(root, "sources/group/.editorlm/state/capabilities.json", "{}");
  await assert.rejects(exportTags(root, previous), { code: "changed" });
  const current = await verifyTags(root);
  assert.equal(current.issues.get(saved.doc)?.code, "outside_project");
  assert.deepEqual(panel(current, "parent").passages, []);
  assert.equal((await find(root, all)).totalRecords, 0);
  assert.equal((await list(root)).excludedDocuments, 0);
  const exported = JSON.parse(await fs.readFile(path.join(root, await exportTags(root, current)), "utf8"));
  assert.deepEqual(exported.documents, []);
  assert.deepEqual(exported.passages, []);
  assert.equal(readTags(root).passages.get(saved.id)?.anchor.text, "ציטוט מהעבר");
});

test("the work folder itself cannot become an export destination in a separate project, including an empty tag inventory", async t => {
  const root = await sandbox(t);
  const empty = await verifyTags(root);
  const marker = await put(root, "work/.editorlm/project-identity.json", "{}");
  await assert.rejects(exportTags(root, empty), { code: "outside_project" });
  await put(root, "sources/parent.md", "parent only");
  await saveExample(root, "sources/parent.md", "parent only");
  const active = await verifyTags(root);
  await assert.rejects(exportTags(root, active), { code: "outside_project" });
  assert.deepEqual(await fs.readdir(path.join(root, "work")), [".editorlm"]);
  await fs.unlink(marker);
  const file = await exportTags(root, active);
  assert.match(await fs.readFile(path.join(root, file), "utf8"), /parent only/);
});
