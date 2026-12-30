import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { checkEntity } from "../src/tagging/schema.js";
import { checkedTarget, cleanName, documentFor, emptyState, filterTags, sha, TagEdit, TagError, type Anchor } from "../src/tagging/model.js";
import { availableBackups, backupTags, maintainTags, portableTags, purgePreview, purgeTags,
  readTags, restoreTags, settleStagedTags, tagBackups, tagDatabase, tagToken, writeTags } from "../src/tagging/store.js";

function workspace(t: TestContext) {
  const parent = fs.realpathSync(tmpdir());
  assert.doesNotMatch(parent, /dropbox/i);
  const dir = fs.mkdtempSync(path.join(parent, "editorlm-test-tags-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, ".editorlm"));
  return dir;
}

function quote(text: string, start = 2): Anchor {
  const hash = sha("  " + text);
  const end = start + text.length;
  return { start, end, kind: "text", text, version: { sourceSha256: hash, canonicalTextSha256: hash },
    parts: [{ start, end, text, line: 1, endLine: 1, column: start + 1, endColumn: end + 1, unit: "document",
      unitHash: hash, relativeStart: start, prefix: "  ", suffix: "", occurrences: 1, location: "line[1]",
      kind: "direct", origin: "author", caveats: [] }] };
}

const failure = (code: string) => (e: unknown) => e instanceof TagError && e.code === code;

async function prepare(root: string) {
  const op = new TagEdit(readTags(root));
  const documents = ["work/a.md", "sources/דוגמה.pdf", "sources/b.docx", "sources/c.msg"].map(name =>
    op.document({ path: name, hash: sha(name) }));
  const docTag = op.editTag("שנת הלימודים הראשונה");
  const theme = op.editTag("תמיכה מקצועית");
  op.link("documents", documents.map(d => d.id), [{ id: docTag.id }]);
  const passages = [0, 0, 1, 2, 2].map((doc, i) => op.passage(documents[doc]!.id, quote("ליווי מורה " + i, i + 1)));
  op.link("passages", passages.slice(0, 2).map(p => p.id), [{ id: theme.id }]);
  op.memo(passages[0]!.id, "הערה פרטית!");
  await writeTags(root, "", op.changes());
  return { documents, docTag, theme, passages };
}

test("a persisted zero revision cannot impersonate an empty project during import or export", async t => {
  const root = workspace(t);
  settleStagedTags(root); // an absent DB is legitimate
  await prepare(root);
  const file = path.join(root, tagDatabase);
  const db = new DatabaseSync(file);
  try { db.exec("UPDATE metadata SET revision=0,token=''"); } finally { db.close(); }
  const bytes = fs.readFileSync(file);
  assert.throws(() => settleStagedTags(root), failure("recovery_required"));
  assert.throws(() => portableTags(root, path.join(root, "copy")), failure("recovery_required"));
  assert.throws(() => tagToken(root), failure("recovery_required"));
  assert.deepEqual(fs.readFileSync(file), bytes);
});

test("only an editor can recover the hot journal left by an interrupted writer", async t => {
  const root = workspace(t);
  const { passages } = await prepare(root);
  const file = path.join(root, tagDatabase);
  const interrupted = spawnSync(process.execPath, ["-e", [
    "const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);",
    "db.exec('PRAGMA synchronous=FULL; PRAGMA cache_size=1; BEGIN IMMEDIATE; UPDATE memos SET content=hex(randomblob(200000))');",
    "process.kill(process.pid, 'SIGKILL');",
  ].join("\n"), file], { timeout: 10000, windowsHide: true });
  assert.ifError(interrupted.error);
  assert.notEqual(interrupted.status, 0);
  const journal = fs.readFileSync(file + "-journal");
  assert.ok(journal.length > 512);
  assert.throws(() => readTags(root), failure("recovery_required"));
  assert.deepEqual(fs.readFileSync(file + "-journal"), journal);
  assert.equal(readTags(root, "editor").passages.get(passages[0]!.id)?.note?.text, "הערה פרטית!");
  assert.equal(fs.existsSync(file + "-journal"), false);
  assert.equal(readTags(root).passages.size, 5);
});

test("read-only requests create no files and refuse a lost, malformed or conflicting database", async t => {
  const root = workspace(t);
  const file = path.join(root, tagDatabase);
  assert.equal(readTags(root).tags.size, 0);
  assert.equal(tagToken(root), "");
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
  fs.writeFileSync(file + "-journal", "abandoned");
  assert.throws(() => readTags(root), failure("recovery_required"));
  fs.unlinkSync(file + "-journal");
  fs.writeFileSync(file, "corrupt");
  assert.throws(() => readTags(root, "editor"), failure("recovery_required"));
  await assert.rejects(writeTags(root, "", []), failure("recovery_required"));
  assert.equal(fs.readFileSync(file, "utf8"), "corrupt");
  fs.unlinkSync(file);
  fs.writeFileSync(path.join(path.dirname(file), "tagging (conflicted copy).sqlite"), "preserve");
  assert.throws(() => readTags(root), failure("conflict"));
});

test("first save is atomic; links use foreign keys and duplicate tags do not create an undo step", async t => {
  const root = workspace(t);
  const bad = new TagEdit(readTags(root));
  bad.document({ path: "work/draft.md", hash: sha("unchanged") }).links.push({ tagId: randomUUID(), at: Date.now() });
  await assert.rejects(writeTags(root, "", bad.changes()));
  assert.equal(fs.existsSync(path.join(root, tagDatabase)), false);
  const { documents, docTag } = await prepare(root);
  const db = new DatabaseSync(path.join(root, tagDatabase), { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA journal_mode").get()!.journal_mode, "delete");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { db.close(); }
  const prior = readTags(root);
  const duplicate = new TagEdit(prior);
  duplicate.link("documents", [documents[0]!.id, documents[0]!.id], [{ id: docTag.id }]);
  assert.deepEqual(duplicate.changes(), []);
  assert.equal(await writeTags(root, prior.token, []), prior.token);
  assert.throws(() => duplicate.editTag("  שנת  הלימודים הראשונה  "), failure("duplicate"));
});

test("batch undo / redo and deletion restore only changed links, retained highlights and private notes", async t => {
  const root = workspace(t);
  const { documents, docTag, theme, passages } = await prepare(root);
  const first = readTags(root);
  const op = new TagEdit(first);
  op.link("passages", passages.map(p => p.id), [{ id: theme.id }]);
  assert.equal(op.changes().length, 3);
  await writeTags(root, first.token, op.changes(), { bulk: true });
  const saved = readTags(root);
  assert.equal(saved.passages.size, 5);
  assert.equal(new Set([...saved.passages.values()].map(p => p.documentId)).size, 3);
  assert.ok([...saved.documents.values()].every(doc => doc.links.every(l => l.tagId === docTag.id)));
  assert.ok([...saved.passages.values()].every(p => p.links.length === 1 && p.links[0]!.tagId === theme.id));
  await writeTags(root, saved.token, "undo");
  const undone = readTags(root);
  assert.deepEqual(undone.passages, first.passages);
  assert.ok(undone.canRedo);
  await writeTags(root, undone.token, "redo");
  assert.deepEqual(readTags(root).passages, saved.passages);
  const remove = new TagEdit(readTags(root));
  remove.deleteTag(theme.id);
  await writeTags(root, remove.before.token, remove.changes(), { bulk: true });
  assert.equal(readTags(root).passages.get(passages[0]!.id)!.links.length, 0);
  assert.equal(readTags(root).passages.get(passages[0]!.id)!.note?.text, "הערה פרטית!");
  await writeTags(root, tagToken(root), "undo");
  assert.deepEqual(readTags(root).passages, saved.passages);
  assert.equal(documentFor(readTags(root), documents[0]!)?.id, documents[0]!.id);
});

test("stale views, failed preflight, locked database and competing windows cannot cause a partial edit", async t => {
  const root = workspace(t);
  await prepare(root);
  const a = new TagEdit(readTags(root)), b = new TagEdit(readTags(root));
  a.editTag("one");
  b.editTag("two");
  await assert.rejects(writeTags(root, a.before.token, a.changes(), { validate: async () => { throw new TagError("changed"); } }), failure("changed"));
  assert.deepEqual(readTags(root), a.before);
  const db = new DatabaseSync(path.join(root, tagDatabase));
  try {
    db.exec("BEGIN EXCLUSIVE");
    await assert.rejects(writeTags(root, a.before.token, a.changes()), failure("busy"));
  } finally { db.close(); }
  const result = await Promise.allSettled([a, b].map(e => writeTags(root, e.before.token, e.changes())));
  assert.deepEqual(result.map(r => r.status), ["fulfilled", "rejected"]);
  assert.equal(readTags(root).tags.size, 3);
  assert.equal(readTags(root).revision, 2);
  const file = path.join(root, tagDatabase);
  fs.renameSync(file, file + ".old-copy");
  fs.copyFileSync(file + ".old-copy", file);
  assert.throws(() => readTags(root), failure("conflict"));
});

test("valid backups survive normal retention, restore preserves damaged data, and permanent erase removes matching backups", async t => {
  const root = workspace(t);
  const { passages } = await prepare(root);
  for (let i = 0; i < 5; i++) await backupTags(root, tagToken(root));
  assert.equal(availableBackups(root).length, 3);
  await maintainTags(root);
  const name = availableBackups(root).at(-1)!.name;
  const file = path.join(root, tagDatabase);
  fs.writeFileSync(file, "retained damaged copy");
  assert.throws(() => readTags(root), failure("recovery_required"));
  const recovery = await restoreTags(root, name, undefined);
  assert.equal(fs.readFileSync(path.join(recovery, "tagging.sqlite"), "utf8"), "retained damaged copy");
  assert.equal(readTags(root).passages.size, 5);
  const target = { passage: passages[0]!.id };
  const preview = purgePreview(root, target);
  assert.equal(preview.records, 1);
  assert.equal(preview.backups.length, 3);
  await assert.rejects(purgeTags(root, target, { ...preview, token: randomUUID() }), failure("changed"));
  assert.deepEqual((await purgeTags(root, target, preview)).retained, []);
  assert.equal(availableBackups(root).length, 0);
  assert.equal(readTags(root).passages.size, 4);
  assert.ok(!fs.readFileSync(file).includes(Buffer.from("הערה פרטית!")));
});

test("only live data enters a portable snapshot, import is independent and the original still undoes", async t => {
  const root = workspace(t), imported = workspace(t);
  const { passages } = await prepare(root);
  const remove = new TagEdit(readTags(root));
  remove.data.passages.delete(passages[0]!.id);
  await writeTags(root, remove.before.token, remove.changes(), { bulk: true });
  const file = path.join(imported, tagDatabase);
  fs.copyFileSync(path.join(root, ".editorlm/project-identity.json"), path.join(imported, ".editorlm/project-identity.json"));
  assert.ok(portableTags(root, file));
  assert.ok(!fs.readFileSync(file).includes(Buffer.from("הערה פרטית!")));
  settleStagedTags(imported);
  assert.equal(readTags(imported).passages.size, 4);
  assert.equal(readTags(imported).canUndo, false);
  assert.ok(!fs.existsSync(path.join(imported, tagBackups)));
  await writeTags(root, tagToken(root), "undo");
  assert.equal(readTags(root).passages.size, 5);
  assert.equal(readTags(imported).passages.size, 4);
});

test("a mismatched project is never treated as recoverable damage to an imported tagging database", async t => {
  const original = workspace(t), other = workspace(t), staged = workspace(t);
  await prepare(original);
  await prepare(other);
  fs.copyFileSync(path.join(other, ".editorlm/project-identity.json"), path.join(staged, ".editorlm/project-identity.json"));
  assert.ok(portableTags(original, path.join(staged, tagDatabase)));
  assert.throws(() => settleStagedTags(staged), failure("outside_project"));
  assert.throws(() => readTags(staged), failure("outside_project"));
  assert.equal(readTags(original).passages.size, 5);
});

test("identity boundaries reject internal or external paths and malformed data", () => {
  for (const name of ["/etc/file.md", "../other.md", ".editorlm/excluded/x.md", "sources/x/.git/y.md",
    "sources/../../outside.txt", "C:file.md", "sources/a.md:hidden", ".codex/a.md", "work/page.pdf", "doc\\a.md"]) {
    assert.throws(() => checkedTarget(name), failure("outside_project"));
  }
  assert.equal(checkedTarget("תיקייה/מסמך.MARKDOWN"), "תיקייה/מסמך.MARKDOWN");
  assert.equal(checkedTarget("sources/scan.bin"), "sources/scan.bin");
  assert.throws(() => checkEntity("tags", { id: "not-an-id" } as any), failure("recovery_required"));
});

test("Hebrew prefix search keeps exact names separate, ignores vowels and controls only for search", () => {
  const op = new TagEdit(emptyState());
  const tags = ["בית ספר", "תכנון", "תְּמִיכָה מקצועית", "תמ", "תמיכה", "Assessment", "1-א", ...Array.from({length: 500}, (_, i) => "מספר " + i)].map(name => op.editTag(name));
  assert.deepEqual(filterTags(tags, "\u200fתמ").map(t => t.name), ["תמ", "תמיכה", cleanName("תְּמִיכָה מקצועית")]);
  assert.equal(filterTags(tags, "ת").length, 4);
  assert.equal(filterTags(tags, "a").length, 1);
  assert.equal(filterTags(tags, "1").length, 1);
  assert.equal(filterTags(tags, "מקצועית").length, 0);
  assert.equal(filterTags(tags, "מקצועית", true).length, 1);
  assert.equal(filterTags(tags, "").length, 507);
});
