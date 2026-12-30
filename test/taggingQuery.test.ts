import assert from "node:assert/strict";
import { test } from "node:test";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { workDocumentPaths } from "../src/core/workDocumentPaths.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { checkReferences } from "../src/sources/referenceChecker.js";
import { registryRelative } from "../src/sources/sourceRegistry.js";
import { readSourceText } from "../src/sources/sourceText.js";
import { responseFitsBudget } from "../src/shared/responseBudget.js";
import { readTagQuery } from "../src/tagging/query.js";
import { readTags, tagDatabase, tagToken, writeTags } from "../src/tagging/store.js";
import { capture, saveCapture } from "../src/tagging/actions.js";
import { sha, TagEdit } from "../src/tagging/model.js";
import { sandbox, publishTestMap, saveExample } from "./taggingFixture.js";

const run = (root: string, args: unknown): Promise<any> => readTagQuery(root, "find_tagged", args);
const list = (root: string, args: unknown = {}): Promise<any> => readTagQuery(root, "list_tags", args);
const byTag = { scope: "passages", document_tags: ["שנת הלימודים הראשונה"], passage_tags: ["תמיכה מקצועית"] };

test("empty read-only calls create nothing and reject unknown fields, raw paths and an implied current selection", async t => {
  const root = await sandbox(t);
  assert.equal((await list(root)).count, 0);
  assert.deepEqual(await fs.readdir(path.join(root, ".editorlm")), []);
  for (const args of [{}, { scope: "passages" }, { ...byTag, sql: "not allowed" }, { ...byTag, path: "/private" },
    { ...byTag, include_notes: "yes" }, { ...byTag, scope: "documents" }, { ...byTag, limit: 123 },
    { ...byTag, contains: "" }, { ...byTag, all_tagged: true }, { scope: "passages", document_ids: [randomUUID()] }]) {
    await assert.rejects(run(root, args));
  }
});

test("highlights are discoverable only by a requested scope and never reveal an adjacent sentence, note or another project", async t => {
  const root = await sandbox(t), another = await sandbox(t);
  const file = "work/מוגן.md", body = "מילים מסומנות בלבד\nשורה פרטית שאינה מסומנת";
  await fs.writeFile(path.join(root, file), body);
  await fs.writeFile(path.join(another, file), "מסמך של משתמש אחר");
  await saveExample(another, file, "משתמש אחר");
  const start = body.indexOf("מסומנות");
  const item = await capture(root, { type: "text", source: file, normalizedHash: sha(body), start, end: start + "מסומנות".length });
  const saved = await saveCapture(root, item, { tags: [], highlightOnly: true });
  const note = new TagEdit(readTags(root));
  note.memo(saved.id, "מידע מהערה פרטית");
  await writeTags(root, note.before.token, note.changes());
  const before = await fs.readFile(path.join(root, tagDatabase));
  assert.equal((await list(root)).count, 0);
  const tagged = await run(root, { scope: "passages", all_tagged: true });
  assert.equal(tagged.count, 0);
  assert.doesNotMatch(JSON.stringify(tagged), /מסומנות|מוגן|מידע מהערה/);
  for (const invalid of [{ scope: "passages" }, { scope: "documents", highlights_only: true },
    { scope: "passages", highlights_only: true, all_tagged: true },
    { scope: "passages", highlights_only: true, passage_tags: ["אחר"] },
    { scope: "passages", include_notes: true }])
    await assert.rejects(run(root, invalid), { code: "invalid_tool_request" });
  await assert.rejects(run(root, { scope: "passages", user: "foreign" }), { code: "invalid_tool_arguments" });
  for (const criteria of [{ highlights_only: true }, { contains: "מסומנות" }, { passage_ids: [saved.id] }]) {
    const result = await run(root, { scope: "passages", ...criteria });
    assert.equal(result.count, 1);
    assert.equal(result.records[0].row.text, "מסומנות");
    assert.deepEqual(result.records[0].row.tagIds, []);
    assert.doesNotMatch(JSON.stringify(result), /שורה פרטית|מילים|משתמש אחר|מידע מהערה/);
  }
  assert.equal((await run(root, { scope: "passages", contains: "שורה פרטית" })).count, 0);
  const withNote = await run(root, { scope: "passages", highlights_only: true, include_notes: true });
  assert.equal(withNote.records[0].row.userNote, "מידע מהערה פרטית");
  await assert.rejects(run(another, { scope: "passages", passage_ids: [saved.id] }));
  assert.deepEqual(await fs.readFile(path.join(root, tagDatabase)), before);
});

test("agent result separates document and passage tags, sources and drafts, additions and private notes", async t => {
  const root = await sandbox(t), source = "sources/לימודים.pdf", work = "work/פרק.md";
  const raw = "הקדמה מטעם המקור\nתמיכה\nמקצועית\nפרשנות פרטית";
  await publishTestMap(root, source, raw, [
    { kind: "pdf-page", sourceLocation: "page[2]", parsedTextLineStart: 1, parsedTextLineEnd: 3 },
    { kind: "pdf-appearance-review", textOrigin: "visual_description", sourceLocation: "page[2]", parsedTextLineStart: 4, parsedTextLineEnd: 4 },
  ]);
  const a = await saveExample(root, source, "תמיכה\nמקצועית");
  await saveExample(root, source, "פרשנות פרטית");
  await fs.writeFile(path.join(root, work), "טיוטה מסומנת");
  await saveExample(root, work, "טיוטה מסומנת");
  const before = await fs.readFile(path.join(root, tagDatabase));
  const inventory = await list(root, { prefix: "תְּמ" });
  assert.equal(inventory.count, 1);
  assert.deepEqual(inventory.records[0], { id: a.theme, name: "תמיכה מקצועית", definition: "", color: "#e8b439", documents: 0,
    passages: 2, additions: 1, containingDocuments: 2, pending: 0, uncertain: 0 });
  const result = await run(root, byTag);
  assert.equal(result.count, 2);
  assert.equal(result.containingDocuments, 2);
  assert.equal(result.agentAdditions, 0);
  assert.doesNotMatch(JSON.stringify(result), /פרשנות פרטית|הקדמה מטעם|הערה פנימית|userNote|unitHash|relativeStart/);
  const matches = result.records.map((r: any) => r.row);
  assert.equal(matches.find((p: any) => p.id === a.id).quote, "תמיכה\nמקצועית");
  assert.match(matches.find((p: any) => p.id === a.id).locations[0].link, /page=2/);
  assert.equal(matches.find((p: any) => p.path === work).quote, undefined);
  assert.equal(matches.find((p: any) => p.path === work).role, "working");
  const full = await run(root, { ...byTag, include_notes: true, include_agent_additions: true });
  assert.equal(full.count, 2);
  assert.equal(full.agentAdditions, 1);
  const extra = full.records.find((r: any) => r.group === "agent_additions").row;
  assert.equal(extra.quote, undefined);
  assert.equal(extra.text, "פרשנות פרטית");
  assert.equal(extra.userNote, "הערה פנימית");
  assert.equal((await run(root, { ...byTag, contains: "תמיכה מקצועית" })).count, 1);
  assert.equal((await run(root, { ...byTag, contains: "מקצועית פרשנות", include_agent_additions: true })).count, 0);
  assert.equal((await run(root, { ...byTag, contains: "הקדמה" })).documentsWithoutMatches, 2);
  assert.equal((await run(root, { scope: "documents", document_tags: [a.group] })).count, 2);
  assert.equal((await run(root, { scope: "documents", document_tags: [a.theme] })).count, 0);
  assert.equal((await run(root, { scope: "passages", passage_tags: [a.theme, a.group], passage_match: "all" })).count, 0);
  assert.deepEqual(await fs.readFile(path.join(root, tagDatabase)), before);
  await fs.writeFile(path.join(root, work), "עודכן");
  const refreshed = await run(root, byTag);
  assert.equal(refreshed.count, 1);
  assert.equal(refreshed.pendingReview, 1);
  assert.equal(refreshed.excludedDocuments, 1);
  assert.deepEqual(await fs.readFile(path.join(root, tagDatabase)), before);
});

test("tagging a synthetic impairment never changes medical evidence, progress, summary or source readiness", async t => {
  for (const artifact of ["English","Hebrew"] as const) {
    const root = await sandbox(t);
    const source = artifact === "English" ? "sources/test.md" : "sources/בדיקה.md";
    const { medicalEvidence, medicalSummary } = workDocumentPaths(artifact);
    await writeProjectSettings(root, {layoutVersion:2, conversation:"Hebrew", artifact});
    await fs.writeFile(path.join(root,source), "כותרת\nקטע סינתטי לסימון\nסיום\n");
    await processBasicTextSource(root,source);
    const {version} = await readSourceText(root,source);
    const progress = artifact === "Hebrew"
      ? "<!-- editorlm-medical-progress: " + JSON.stringify({source,version,throughLine:1}) + " -->"
      : "<!-- editorlm-source-versions: " + JSON.stringify({schemaVersion:1,sources:{[source]:version}}) + " -->";
    const evidence = ["## Approved scope","", "- `" + source + "`","",progress,"## ליקוי לדוגמה","[" + source + "#L2]"].join("\n");
    await fs.writeFile(path.join(root,medicalEvidence),evidence);
    if (artifact === "Hebrew") await fs.writeFile(path.join(root,medicalSummary),"סיכום לדוגמה שנכתב בנפרד");
    await fs.writeFile(path.join(root,".gitignore"),"# custom project rules\n");
    const snapshot = async () => {
      const files = (await fs.readdir(path.join(root,"work"))).sort().map(name => "work/" + name);
      const protectedFiles = [source,registryRelative,".gitignore",...files];
      const hashes = await Promise.all(protectedFiles.map(async file => sha(await fs.readFile(path.join(root,file),"utf8"))));
      const {findings} = await checkReferences(root,[medicalEvidence]);
      return {files,hashes,status:findings.map(item => item.status)};
    };
    const before = await snapshot();
    assert.deepEqual(before.status,["valid"]);
    const saved = await saveExample(root,source,"קטע סינתטי לסימון");
    const add = new TagEdit(readTags(root));
    const tag = add.editTag("ליקוי לדוגמה");
    add.link("passages",[saved.id],[{id:tag.id}]);
    add.link("documents",[saved.doc],[{id:tag.id}]);
    await writeTags(root,add.data.token,add.changes());
    const query = (name: string) => run(root,{scope:"passages",passage_tags:[name],document_tags:[name]});
    assert.equal((await query(tag.name)).records[0].row.quote,"קטע סינתטי לסימון");
    assert.deepEqual(await snapshot(),before);
    const rename = new TagEdit(readTags(root));
    const updated = rename.editTag("נושא מחקר",tag.color,tag.definition,tag.id);
    await writeTags(root,rename.data.token,rename.changes());
    assert.equal((await query(updated.name)).count,1);
    assert.deepEqual(await snapshot(),before);
    const remove = new TagEdit(readTags(root));
    remove.deleteTag(tag.id);
    await writeTags(root,remove.data.token,remove.changes());
    assert.equal((await list(root,{prefix:updated.name})).count,0);
    assert.equal(readTags(root).passages.get(saved.id)?.anchor.text,"קטע סינתטי לסימון");
    assert.deepEqual(await snapshot(),before);
  }
});

test("cursor bound to exact filters, current source versions and database revision", async t => {
  const root = await sandbox(t);
  for (const file of ["work/א.md", "work/ב.md"]) {
    await fs.writeFile(path.join(root, file), file);
    await saveExample(root, file, file);
  }
  const q = { ...byTag, limit: 1 };
  const first = await run(root, q);
  assert.ok(first.nextCursor);
  const second = await run(root, { ...q, cursor: first.nextCursor });
  assert.equal(second.nextCursor, null);
  assert.notEqual(first.records[0].row.path, second.records[0].row.path);
  await assert.rejects(run(root, { ...q, include_notes: true, cursor: first.nextCursor }), { code: "tag_selection_changed" });
  const op = new TagEdit(readTags(root));
  op.editTag("טרי");
  await writeTags(root, tagToken(root), op.changes());
  await assert.rejects(run(root, { ...q, cursor: first.nextCursor }), { code: "tag_selection_changed" });
  const newer = await run(root, q);
  await fs.writeFile(path.join(root, "work/א.md"), "חדש");
  await assert.rejects(run(root, { ...q, cursor: newer.nextCursor }), { code: "tag_selection_changed" });
  await fs.writeFile(path.join(root, tagDatabase), "broken fixture");
  await assert.rejects(list(root), { code: "recovery_required" });
});

test("a long saved passage is paged losslessly with explicit fragment boundaries, never silently truncated", async t => {
  const root = await sandbox(t), file = "work/large.md";
  const text = "עברית ✦ טקסט 😀 מאומת ".repeat(1300);
  await fs.writeFile(path.join(root, file), text);
  await saveExample(root, file, text);
  let cursor: string | undefined, data = "", count = 0;
  do {
    const response = await run(root, { ...byTag, ...(cursor ? { cursor } : {}) });
    assert.ok(responseFitsBudget(response));
    assert.equal(response.recordFragment.start, data.length);
    data += response.recordFragment.json;
    cursor = response.nextCursor;
    assert.ok(++count < 30);
  } while (cursor);
  assert.equal(JSON.parse(data).row.text, text);
});
