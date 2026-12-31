import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readProjectIdentity, identityName } from "../src/usage/projectIdentity.js";
import { reserveScratch } from "../src/tagging/publication.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { acquireOwnedFileLock } from "../src/shared/ownedFileLock.js";
import { TagEdit } from "../src/tagging/model.js";
import { tagLock } from "../src/tagging/storagePath.js";
import { availableBackups, backupTags, purgePreview, purgeTags, readTags, recoverTagPublication,
  tagBackups, tagDatabase, writeTags } from "../src/tagging/store.js";
import { sandbox, saveExample } from "./taggingFixture.js";

const file = "work/מסמך.md";
const source = "דוגמה בעברית לבדיקת התאוששות";

// Interrupt only the disposable child, after actual SQLite work and while the
// product's cross-process lock is still held. Do not fake a rollback with a throw.
function interrupt(root: string, where: "before" | "linked" | "backup" | "unlinked" | "published") {
  const result = spawnSync(process.execPath, ["-e", [
    "const [root,where,file,fixture,store]=process.argv.slice(1);",
    "const fs=require('node:fs'), path=require('node:path');",
    "const {saveExample}=require(fixture);",
    "const {backupTags,tagToken,tagDatabase}=require(store);",
    "function stop(name){fs.writeFileSync(path.join(root,'pause'),name);process.kill(process.pid,'SIGKILL');}",
    "const link=fs.linkSync, rename=fs.renameSync, unlink=fs.unlinkSync;",
    "fs.linkSync=function(src,out){",
    "  if(out!==path.join(root,tagDatabase))return link(src,out);",
    "  if(where==='before')stop(src); link(src,out); if(where==='linked')stop(src);",
    "};",
    "fs.unlinkSync=function(src){unlink(src);if(where==='unlinked'&&path.basename(src).startsWith('.new-tags-'))stop(src);};",
    "fs.renameSync=function(src,out){",
    "  if(!src.endsWith('.sqlite.tmp'))return rename(src,out);",
    "  if(where==='backup')stop(src); rename(src,out); if(where==='published')stop(src);",
    "};",
    "if(where==='backup'||where==='published')backupTags(root,tagToken(root));else saveExample(root,file,'דוגמה');",
  ].join("\n"), root, where, file, require.resolve("./taggingFixture.js"), require.resolve("../src/tagging/store.js")],
  { encoding: "utf8", windowsHide: true, timeout: 20000 });
  assert.ifError(result.error);
  assert.notEqual(result.status, 0);
  const marker = path.join(root, "pause");
  assert.ok(fs.existsSync(marker), result.stderr);
  const scratch = fs.readFileSync(marker, "utf8");
  assert.equal(path.dirname(scratch), path.join(root, where === "backup" || where === "published" ? tagBackups : ".editorlm"));
  return scratch;
}

test("a dead first writer leaves exactly one verified link to finish, never a foreign alias", async t => {
  const root = await sandbox(t);
  fs.writeFileSync(path.join(root, file), source);
  const scratch = interrupt(root, "linked"), db = path.join(root, tagDatabase);
  const bytes = fs.readFileSync(db);
  assert.equal(fs.statSync(db).nlink, 2);
  assert.throws(() => readTags(root), { code: "outside_project" });
  assert.equal(fs.statSync(db).nlink, 2);
  const writer = await acquireOwnedFileLock(path.join(root, tagLock), "local-tagging");
  try {
    await assert.rejects(recoverTagPublication(root), { code: "busy" });
    const unsafe = path.join(root, "work", path.basename(scratch));
    assert.throws(() => reserveScratch(root, readProjectIdentity(root).id, unsafe, randomUUID()), { code: "outside_project" });
    assert.equal(fs.existsSync(unsafe), false);
    assert.equal(fs.statSync(db).nlink, 2);
  } finally { await writer.release(); }
  const marker = path.join(root, ".editorlm", identityName);
  const savedMarker = fs.readFileSync(marker, "utf8");
  fs.writeFileSync(marker, JSON.stringify({ ...JSON.parse(savedMarker), id: randomUUID() }));
  await recoverTagPublication(root);
  assert.equal(fs.statSync(db).nlink, 2);
  fs.writeFileSync(marker, savedMarker);
  const alias = path.join(root, "unrelated.sqlite");
  fs.linkSync(db, alias);
  await recoverTagPublication(root);
  assert.equal(fs.statSync(db).nlink, 3);
  assert.throws(() => readTags(root, "editor"), { code: "outside_project" });
  fs.unlinkSync(alias);
  await recoverTagPublication(root);
  const saved = readTags(root);
  assert.equal(saved.revision, 1);
  assert.equal([...saved.passages.values()][0]!.note!.text, "הערה פנימית");
  assert.equal(fs.statSync(db).nlink, 1);
  assert.deepEqual(fs.readFileSync(db), bytes);
  assert.ok(!fs.existsSync(scratch) && !fs.existsSync(scratch + ".owner"));
  fs.linkSync(db, scratch); // UUID and same inode, but no publisher's receipt.
  await recoverTagPublication(root);
  assert.equal(fs.statSync(db).nlink, 2);
  assert.throws(() => readTags(root), { code: "outside_project" });
});

test("unpublished first transaction cannot become the next project or keep an erased private note", async t => {
  const root = await sandbox(t);
  fs.writeFileSync(path.join(root, file), source);
  const scratch = interrupt(root, "before");
  assert.equal(readTags(root).token, "");
  assert.ok(fs.existsSync(scratch));
  const op = new TagEdit(readTags(root));
  op.editTag("תגית חדשה");
  await writeTags(root, "", op.changes());
  assert.equal(readTags(root).passages.size, 0);
  assert.equal(fs.existsSync(scratch), false);
  const all = { all: true as const };
  assert.deepEqual((await purgeTags(root, all, purgePreview(root, all))).retained, []);
  assert.equal(fs.readFileSync(path.join(root, file), "utf8"), source);
});

test("a verified but unpublished backup is never offered, retained after erasure, or mistaken for a replacement", async t => {
  const root = await sandbox(t);
  fs.writeFileSync(path.join(root, file), source);
  const saved = await saveExample(root, file, "דוגמה");
  await backupTags(root, saved.token);
  const scratch = interrupt(root, "backup");
  const before = fs.readFileSync(scratch);
  assert.equal(availableBackups(root).length, 1);
  assert.ok(fs.existsSync(scratch));
  const proof = scratch + ".owner", other = path.join(root, "copied-receipt");
  fs.renameSync(proof, other);
  fs.copyFileSync(other, proof);
  await recoverTagPublication(root);
  assert.deepEqual(fs.readFileSync(scratch), before);
  assert.deepEqual(fs.readFileSync(proof), fs.readFileSync(other));
  fs.unlinkSync(proof);
  fs.renameSync(other, proof);
  const prior = path.join(root, "prior");
  fs.renameSync(scratch, prior);
  fs.copyFileSync(prior, scratch); // Same content, same UUID, different file identity.
  await recoverTagPublication(root);
  assert.deepEqual(fs.readFileSync(scratch), before);
  fs.unlinkSync(scratch);
  fs.linkSync(prior, scratch);
  await recoverTagPublication(root);
  assert.equal(fs.statSync(prior).nlink, 2);
  fs.unlinkSync(scratch);
  fs.renameSync(prior, scratch);
  assert.equal(readTags(root).token, saved.token);
  const all = { all: true as const };
  const result = await purgeTags(root, all, purgePreview(root, all));
  assert.deepEqual(result.retained, []);
  assert.deepEqual(fs.readdirSync(path.join(root, tagBackups)), []);
  assert.equal(readTags(root).passages.size, 0);
});

test("no unverifiable file can be silently removed or omitted from a partial erasure warning", async t => {
  const root = await sandbox(t);
  fs.writeFileSync(path.join(root, file), source);
  await saveExample(root, file, "דוגמה");
  const scratch = interrupt(root, "backup");
  fs.truncateSync(scratch, 2048);
  const bytes = fs.readFileSync(scratch);
  const all = { all: true as const };
  const result = await purgeTags(root, all, purgePreview(root, all));
  assert.deepEqual(result.retained, [path.relative(root, scratch).split(path.sep).join("/")]);
  assert.deepEqual(fs.readFileSync(scratch), bytes);
  const moved = path.join(root, "moved");
  fs.renameSync(path.join(root, tagBackups), moved);
  fs.symlinkSync(moved, path.join(root, tagBackups), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(recoverTagPublication(root), { code: "outside_project" });
  assert.deepEqual(fs.readFileSync(path.join(moved, path.basename(scratch))), bytes);
});

test("a real SQLite capacity error reports disk_full, rolls back and can be retried", async t => {
  const root = await sandbox(t);
  fs.writeFileSync(path.join(root, file), source);
  await saveExample(root, file, "דוגמה");
  const before = readTags(root);
  // A connection-local page cap triggers SQLITE_FULL without filling the machine's disk.
  const result = spawnSync(process.execPath, ["-e", [
    "const [root,store,model]=process.argv.slice(1);",
    "const {readTags,writeTags}=require(store);",
    "const {TagEdit}=require(model);",
    "const proto=require('node:sqlite').DatabaseSync.prototype, exec=proto.exec;",
    "proto.exec=function(sql){",
    "  const result=exec.apply(this,arguments);",
    "  if(sql==='BEGIN IMMEDIATE'){",
    "    const count=this.prepare('PRAGMA page_count').get().page_count;",
    "    this.prepare('PRAGMA max_page_count='+count).get();",
    "  }",
    "  return result;",
    "};",
    "const data=readTags(root), edit=new TagEdit(data);",
    "for(let i=0;i<40;i++)edit.editTag('qa-'+i,undefined,'a'.repeat(1980));",
    "writeTags(root,data.token,edit.changes()).catch(error=>console.log(error.code));",
  ].join("\n"), root, require.resolve("../src/tagging/store.js"), require.resolve("../src/tagging/model.js")],
  { encoding: "utf8", windowsHide: true, timeout: 20000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "disk_full");
  assert.deepEqual(readTags(root, "editor"), before);
  const retry = new TagEdit(before);
  retry.editTag("אחרי פינוי מקום");
  await writeTags(root, before.token, retry.changes());
  assert.equal(readTags(root).tags.size, before.tags.size + 1);
});

test("only genuine orphan receipts disappear after the unlink and backup rename interruption windows", async t => {
  const root = await sandbox(t);
  fs.writeFileSync(path.join(root, file), source);
  for (const point of ["unlinked", "published"] as const) {
    const scratch = interrupt(root, point);
    assert.ok(!fs.existsSync(scratch) && fs.existsSync(scratch + ".owner"));
    const saved = readTags(root);
    assert.equal(saved.passages.size, 1);
    await recoverTagPublication(root);
    assert.deepEqual(readTags(root), saved);
    assert.equal(fs.existsSync(scratch + ".owner"), false);
    assert.equal(availableBackups(root).length, point === "published" ? 1 : 0);
  }
});

test("failed receipt writes and initial SQLite connections leave no empty scratch files", async t => {
  const root = await sandbox(t);
  const metadata = path.join(root, ".editorlm");
  for (const point of ["receipt", "connection"] as const) {
    const result = spawnSync(process.execPath, ["-e", [
      "const [root,store,model,point]=process.argv.slice(1),fs=require('node:fs');",
      "const {readTags,writeTags}=require(store), {TagEdit}=require(model);",
      "const edit=new TagEdit(readTags(root));edit.editTag('fixture');",
      "const open=fs.openSync,write=fs.writeFileSync,proto=require('node:sqlite').DatabaseSync.prototype;",
      "let fd;",
      "fs.openSync=function(file,flags){const v=open.apply(this,arguments);if(String(file).endsWith('.owner')&&flags==='wx')fd=v;return v};",
      "fs.writeFileSync=function(file){",
      "  if(point==='receipt'&&file===fd&&typeof fd==='number'){write(fd,'partial');throw Object.assign(Error(),{code:'ENOSPC'});}",
      "  return write.apply(this,arguments);",
      "};",
      "if(point==='connection')proto.exec=()=>{throw Object.assign(Error(),{errcode:14});};",
      "writeTags(root,'',edit.changes()).catch(error=>console.log(error.code));",
    ].join("\n"), root, require.resolve("../src/tagging/store.js"), require.resolve("../src/tagging/model.js"), point],
    { encoding: "utf8", windowsHide: true, timeout: 20000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), point === "receipt" ? "disk_full" : "recovery_required");
    assert.deepEqual(fs.readdirSync(metadata).filter(n => n.startsWith(".new-tags-")), []);
    assert.equal(readTags(root).token, "");
  }
});
