import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import * as fs from "node:fs";
import { fileSha256 } from "../src/sources/sourceRegistry.js";
import { capture, saveCapture } from "../src/tagging/actions.js";
import { TagFiles } from "../src/tagging/files.js";
import { sha, TagEdit, TagError } from "../src/tagging/model.js";
import { readTags, tagDatabase, writeTags } from "../src/tagging/store.js";
import { sandbox } from "./taggingFixture.js";

const time = new Date("2026-09-04T10:10:10.000Z");
function swap(file: string) {
  const next = file + ".next";
  fs.writeFileSync(next, "נוסח חלופי", { flag: "wx" });
  fs.utimesSync(next, time, time);
  const old = fs.statSync(file, { bigint: true }), replacement = fs.statSync(next, { bigint: true });
  assert.equal(old.mtimeNs, replacement.mtimeNs);
  assert.equal(old.size, replacement.size);
  assert.notEqual(old.ino, replacement.ino);
  fs.renameSync(next, file);
}

test("an equal-size, equal-mtime file substitution after async verification rolls back the entire transaction", async t => {
  const root = await sandbox(t), source = "work/מחברת.md", original = "נוסח מקורי";
  const file = path.join(root, source);
  fs.writeFileSync(file, original);
  fs.utimesSync(file, time, time);
  const selection = { type: "text" as const, source, start: 0, end: 4, normalizedHash: sha(original) };
  const saved = await saveCapture(root, await capture(root, selection), { tags: [{ create: "לפני" }] });
  const prior = readTags(root);
  const pending = await capture(root, selection);
  let ran = false;
  await assert.rejects(saveCapture(root, pending, { tags: [{ create: "מאוחר" }], guard() { swap(file); ran = true; } }), { code: "changed" });
  assert.ok(ran);
  assert.deepEqual(readTags(root), prior);
  assert.equal(saved.token, prior.token);
});

test("a queued save rechecks the selected file after the predecessor releases its lock", async t => {
  const root = await sandbox(t), source = "work/מחברת.md", file = path.join(root, source);
  fs.writeFileSync(file, "נוסח מקורי");
  fs.utimesSync(file, time, time);
  const data = readTags(root), files = new TagFiles(root);
  const doc = await files.read(source, false);
  const edit = new TagEdit(data);
  edit.link("documents", [edit.document(doc.identity).id], [{ create: "ניסיון" }]);
  let started!: () => void, release!: () => void;
  const begin = new Promise<void>(resolve => { started = resolve; });
  const ready = new Promise<void>(resolve => { release = resolve; });
  const held = writeTags(root, data.token, edit.changes(), {
    validate: async () => { started(); await ready; throw new TagError("changed"); },
  });
  await begin;
  let verified = false;
  const queued = writeTags(root, data.token, edit.changes(), {
    validate: async () => { verified = true; await files.validate(); }, confirm: files.confirm,
  });
  try { swap(file); assert.equal(verified, false); }
  finally { release(); }
  await assert.rejects(held, { code: "changed" });
  await assert.rejects(queued, { code: "changed" });
  assert.equal(verified, true);
  assert.equal(fs.existsSync(path.join(root, tagDatabase)), false);
});

test("changing the source inside an in-flight read invalidates its stamp even with the same timestamp", async t => {
  const root = await sandbox(t), source = "work/מחברת.md", file = path.join(root, source);
  fs.writeFileSync(file, "נוסח מקורי");
  fs.utimesSync(file, time, time);
  const io = require("node:fs/promises");
  const original = io.readFile;
  let replaced = false;
  try {
    io.readFile = async (target: string, ...args: any[]) => {
      const bytes = await original(target, ...args);
      if (target === file && !replaced) { swap(file); replaced = true; }
      return bytes;
    };
    const pending = capture(root, { type: "text", source, start: 0, end: 4, normalizedHash: sha("נוסח מקורי") });
    await assert.rejects(pending, { code: "changed" });
    assert.ok(replaced);
  } finally { io.readFile = original; }
  assert.equal(fs.existsSync(path.join(root, tagDatabase)), false);
});

test("the write queue serializes a burst without adopting a stale selection or losing the next save", async t => {
  const root = await sandbox(t), original = readTags(root);
  const results = await Promise.allSettled(Array.from({ length: 32 }, (_, n) => {
    const edit = new TagEdit(original);
    edit.editTag("בקשה " + n);
    return writeTags(root, original.token, edit.changes());
  }));
  assert.equal(results[0]?.status, "fulfilled");
  assert.ok(results.slice(1).every(result => result.status === "rejected" && result.reason?.code === "changed"));
  const current = readTags(root);
  assert.deepEqual([...current.tags.values()].map(tag => tag.name), ["בקשה 0"]);
  const chosen = new TagEdit(current);
  chosen.editTag("בחירה חדשה");
  await writeTags(root, current.token, chosen.changes());
  assert.equal(readTags(root).tags.size, 2);
});

test("media digests cover short, empty, exact and partial final buffers without carrying data across reads", async t => {
  const root = await sandbox(t);
  const size = 2 * 1024 ** 2, content = Buffer.alloc(size * 2 + 43, 0x2c);
  for (const n of [0, 1, size - 1, size, size + 1, content.length]) {
    const file = path.join(root, "sources", "מדידת שמע " + n + ".WAV");
    const bytes = content.subarray(0, n);
    fs.writeFileSync(file, bytes);
    fs.utimesSync(file, time, time);
    assert.equal(await fileSha256(file), sha(bytes));
    if (!n) continue;
    const changed = Buffer.from(bytes);
    changed[n - 1] = 0x7d;
    fs.writeFileSync(file, changed);
    fs.utimesSync(file, time, time);
    assert.notEqual(sha(changed), sha(bytes));
    assert.equal(await fileSha256(file), sha(changed));
  }
});
