import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { initializeTestProject } from "./projectFixture.js";
import { saveExample } from "./taggingFixture.js";
import { backupTags, readTags, tagBackups, tagDatabase, writeTags } from "../src/tagging/store.js";
import { EmbeddingIndexStore } from "../src/embedding/indexStore.js";
import { TagEdit } from "../src/tagging/model.js";
import { readProjectIdentity } from "../src/usage/projectIdentity.js";
import { estimateProjectSize, isExcludedPath, manifestEntryName, packProject, transferFormat, transferFormatVersion,
  unpackProject, unpackProjectArchive, verifyProjectBackup, type UnpackOptions } from "../src/project/transfer/package.js";
import { ZipReader, ZipWriter } from "../src/project/transfer/zip.js";

const options = {projectName:"סקירה", editorlmVersion:"test"};
const hash = (data:Buffer) => createHash("sha256").update(data).digest("hex");
const oldNote = "OldNote_omitted_from_transfer";
const hidden = [".editorlm/.new-tags-123", ".editorlm/.new-tags-123-journal", ".editorlm/.tagging-write.lock",
  ".editorlm/.tagging-write.lock.recovery", ".editorlm/.tagging-write.lock.stale-41"];
async function fixture(t:TestContext) {
  const temp = await fs.realpath(os.tmpdir());
  assert.doesNotMatch(temp,/dropbox/i);
  const root = await fs.mkdtemp(path.join(temp,"elm-transfer-tags-"));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const project = path.join(root,options.projectName), archive = path.join(root,"backup.zip");
  await fs.mkdir(project);
  await initializeTestProject(project);
  const text = "מתוך הראיון · תמיכה מקצועית בתחילת השנה.";
  await fs.writeFile(path.join(project,"work/draft.md"),text);
  const saved = await saveExample(project, "work/draft.md", "תמיכה מקצועית");
  const db = path.join(project,tagDatabase);
  const execute = (sql:string) => {
    const database = new DatabaseSync(db);
    try { database.exec(sql); } finally { database.close(); }
  };
  return {root,project,archive,db,saved,execute,target:path.join(root,"restored")};
}

// Build independently checked archives for the import tests. The malformed
// database is a valid ZIP entry, not a stream with a broken CRC.
async function zipFolder(project:string, archive:string, managed=false, omit?:string) {
  const writer = await ZipWriter.create(archive);
  const digest = createHash("sha256");
  let files = 0, bytes = 0;
  const names = (await fs.readdir(project,{recursive:true})).map(name=>name.split(path.sep).join("/")).sort();
  try {
    for (const name of names) {
      if (name === omit || managed && isExcludedPath(name)) continue;
      const source = path.join(project,name), stat = await fs.stat(source);
      if (stat.isDirectory()) continue;
      await writer.addFile((managed ? "" : "סקירה/")+name, source, stat.size, stat.mtime);
      digest.update(name + "\n" + hash(await fs.readFile(source)) + "\n");
      files++; bytes+=stat.size;
    }
    if (managed) {
      const manifest = {format:transferFormat,formatVersion:transferFormatVersion,...options,createdAt:new Date().toISOString(),
        files,bytes,excluded:[],contentSha256:digest.digest("hex")};
      const file = archive + ".json";
      await fs.writeFile(file,JSON.stringify(manifest));
      await writer.addFile(manifestEntryName,file,(await fs.stat(file)).size,new Date());
    }
    await writer.finish();
  } catch(e) { await writer.abort(); throw e; }
}

function recovery(root:string,allow = true) {
  const calls:string[] = [];
  const policy:NonNullable<UnpackOptions["tagRecovery"]> = {
    directory:path.join(root,"private"),
    async confirmWithoutTags(){calls.push("asked");return allow;},
    saved(folder){calls.push(folder);}
  };
  return {policy,calls};
}

for (const minLength of [195, 321]) test("Windows keeps source notes and the search index usable in deep project and backup folders of at least " + minLength + " characters", { skip: process.platform !== "win32" }, async t => {
  const temp = await fs.realpath(os.tmpdir());
  assert.doesNotMatch(temp, /dropbox/i);
  const parent = await fs.mkdtemp(path.join(temp, "elm-long-tags-"));
  t.after(() => fs.rm(parent, { recursive: true, force: true, maxRetries: 5 }));
  let root = parent;
  while (root.length < minLength) root = path.join(root, "מחקר מעמיק ; Source (Hebrew) #1");
  const project = path.join(root, options.projectName);
  const archive = path.join(root, "גיבוי בדיקה.zip");
  const restored = path.join(root, "עותק לשחזור");
  await fs.mkdir(project, { recursive: true });
  assert.ok(path.join(project, tagBackups, "0".repeat(60)).length > 260);
  await initializeTestProject(project);
  const draft = "work/טיוטה.md";
  const text = "לבדיקת השמירה נבחר ביטוי בתוך מסמך.";
  await fs.writeFile(path.join(project, draft), text);
  const saved = await saveExample(project, draft, "ביטוי");
  await backupTags(project, saved.token);
  const { availableBackups, restoreTags } = await import("../src/tagging/store.js");
  const [copy] = availableBackups(project);
  assert.ok(copy && copy.size > 0);
  const change = new TagEdit(readTags(project));
  change.memo(saved.id, "עדכון זמני");
  const updated = await writeTags(project, saved.token, change.changes());
  await restoreTags(project, copy.name, updated);
  assert.equal(readTags(project).passages.get(saved.id)?.note?.text, "הערה פנימית");
  const store = new EmbeddingIndexStore(project);
  const index = path.join(project, ".editorlm/index.sqlite");
  const live = new DatabaseSync(path.toNamespacedPath(index));
  try {
    live.exec("PRAGMA wal_autocheckpoint=0; INSERT OR REPLACE INTO metadata VALUES('index_generation', '47')");
    assert.equal(store.indexGeneration(), 47);
    assert.ok((await fs.stat(index+"-wal")).size > 0);
    const manifest = await packProject(project, archive, options);
    await verifyProjectBackup(archive, manifest);
    await unpackProject(archive, restored);
    const reopened = new EmbeddingIndexStore(restored, true);
    try { assert.equal(reopened.indexGeneration(), 47); } finally { reopened.close(); }
  } finally { live.close(); store.close(); }
  for (const dir of [project, restored]) {
    assert.equal(await fs.readFile(path.join(dir, draft), "utf8"), text);
    assert.equal(readTags(dir).passages.get(saved.id)?.note?.text, "הערה פנימית");
  }
  assert.ok(!(await fs.readdir(root)).some(name=>name.startsWith(".editorlm-export-")));
});

test("a portable project includes current notes, reviews and references, never history or internal backup bytes", async t => {
  const {root,project,archive,db,saved,target} = await fixture(t);
  const previous = new TagEdit(readTags(project));
  previous.memo(saved.id,oldNote);
  const first = await writeTags(project,previous.before.token,previous.changes());
  await backupTags(project,first);
  const last = new TagEdit(readTags(project));
  last.memo(saved.id,"הערה עדכנית");
  last.data.passages.set(saved.id,{...last.data.passages.get(saved.id)!,review:true});
  await writeTags(project,first,last.changes());
  const current = readTags(project), original = await fs.readFile(db);
  assert(current.canUndo && original.includes(oldNote));
  const backupFiles = await fs.readdir(path.join(project,tagBackups));
  assert(backupFiles.length);
  for (const name of hidden) await fs.writeFile(path.join(project,name),"private");
  for (const name of [...hidden,tagBackups+"/personal.sqlite",tagDatabase+"-journal",tagDatabase+"-wal",
    tagDatabase+"-shm",tagDatabase+".890.tmp",tagDatabase+".890.tmp-journal"]) assert(isExcludedPath(name),name);
  const estimate = await estimateProjectSize(project);
  let verified = 0;
  const manifest = await packProject(project,archive,{...options,beforePublish:async()=> {verified++;}});
  assert.equal(verified,1);
  assert.deepEqual(estimate,{bytes:manifest.bytes,files:manifest.files});
  const reader = await ZipReader.open(archive);
  try {
    const row = reader.entries.find(entry=>entry.name===tagDatabase)!;
    assert(row);
    assert(!reader.entries.some(entry=>isExcludedPath(entry.name)));
    assert(!(await reader.readBuffer(row,4*1024**2)).includes(oldNote));
  } finally {await reader.close();}
  await unpackProject(archive,target);
  await fs.writeFile(db + ".123.tmp","old import scratch");
  const plain = path.join(root,"folder.zip");
  await zipFolder(project,plain);
  await fs.rm(db + ".123.tmp");
  const folder = path.join(root,"folder");
  await unpackProjectArchive(plain,folder);
  for (const dest of [target,folder]) {
    const state = readTags(dest);
    assert.deepEqual(readProjectIdentity(dest),readProjectIdentity(project));
    assert.deepEqual(state.passages,current.passages);
    assert.deepEqual(state.documents,current.documents);
    assert.deepEqual(state.tags,current.tags);
    assert(!state.canUndo && !state.canRedo && state.passages.get(saved.id)?.review);
    assert(!(await fs.readFile(path.join(dest,tagDatabase))).includes(oldNote));
    const files = await fs.readdir(path.join(dest,".editorlm"));
    assert.deepEqual(files.filter(name=>/tagging|new-tags/.test(name)),["tagging.sqlite"]);
  }
  assert.deepEqual(await fs.readFile(db),original);
  assert.deepEqual(await fs.readdir(path.join(project,tagBackups)),backupFiles);
  // The fixture's simulated writer must release its own lock before the
  // original project can accept an undo. Packaging never removes it.
  for (const name of hidden) {
    const file = path.join(project,name);
    assert.equal(await fs.readFile(file,"utf8"),"private");
    await fs.rm(file);
  }
  await writeTags(project,current.token,"undo");
  assert.equal(readTags(project).passages.get(saved.id)?.note?.text,oldNote);
});

test("an edited database or cancelled publication preserves a prior backup and local project boundaries", async t => {
  const {project,archive,root,execute} = await fixture(t);
  await fs.writeFile(archive,"previous");
  await assert.rejects(packProject(project,path.join(project,"work/backup.zip"),options),{code:"transfer_target_invalid"});
  const alias = path.join(root,"alias");
  await fs.symlink(path.join(project,"work"),alias,process.platform==="win32" ? "junction" : "dir");
  await assert.rejects(packProject(project,path.join(alias,"backup.zip"),options),{code:"transfer_target_invalid"});
  await assert.rejects(packProject(project,archive,{...options,beforePublish:async()=>{throw Error("cancelled");}}),/cancelled/);
  assert.equal(await fs.readFile(archive,"utf8"),"previous");
  let changed = false;
  await assert.rejects(packProject(project,archive,{...options,progress:()=>{
    if (changed) return;
    changed = true;
    execute("UPDATE metadata SET revision=revision+1,token='"+randomUUID()+"'");
  }}),{code:"transfer_project_changed"});
  assert(changed);
  assert.equal(await fs.readFile(archive,"utf8"),"previous");
  assert(!(await fs.readdir(root)).some(name=>name.startsWith(".editorlm-export-")));
});

test("a damaged tag database requires opt-in and a verified private recovery copy for either archive type", async t => {
  const {project,db,root} = await fixture(t);
  const original = Buffer.from("invalid database with private notes");
  const journal = Buffer.from("original journal");
  await fs.writeFile(db,original);
  await fs.writeFile(db+"-journal",journal);
  for (const managed of [false,true]) {
    const archive = path.join(root,"damaged-"+managed+".zip"),target = path.join(root,"restored-"+managed);
    await zipFolder(project,archive,managed);
    const before = hash(await fs.readFile(archive));
    await assert.rejects(unpackProjectArchive(archive,target),{code:"transfer_tagging_invalid"});
    const refuse = recovery(path.join(root,"cancelled-"+managed),false);
    await assert.rejects(unpackProjectArchive(archive,target,{tagRecovery:refuse.policy}),{code:"transfer_import_cancelled"});
    assert.deepEqual(refuse.calls,["asked"]);
    await assert.rejects(fs.stat(refuse.policy.directory),{code:"ENOENT"});
    const blocked = recovery(root);
    blocked.policy.directory = path.join(root,"unwritable-"+managed);
    await fs.writeFile(blocked.policy.directory,"existing");
    await assert.rejects(unpackProjectArchive(archive,target,{tagRecovery:blocked.policy}),{code:"transfer_tagging_backup_failed"});
    assert.deepEqual(blocked.calls,["asked"]);
    await assert.rejects(fs.stat(target),{code:"ENOENT"});
    if (managed) {
      const mismatch = recovery(path.join(root,"incorrect-archive"));
      mismatch.policy.downloadedSha256 = "0".repeat(64);
      await assert.rejects(unpackProjectArchive(archive,target,{tagRecovery:mismatch.policy}),{code:"transfer_tagging_backup_failed"});
      assert.deepEqual(await fs.readdir(mismatch.policy.directory),[]);
      await assert.rejects(fs.stat(target),{code:"ENOENT"});
    }
    const internal = recovery(root);
    internal.policy.directory = path.join(project,"work");
    const unchanged = await fs.readdir(internal.policy.directory);
    await assert.rejects(unpackProjectArchive(archive,target,{tagRecovery:internal.policy}),{code:"transfer_tagging_backup_failed"});
    assert.deepEqual(await fs.readdir(internal.policy.directory),unchanged);
    const accepted = recovery(root);
    if (managed) accepted.policy.downloadedSha256 = before;
    await unpackProjectArchive(archive,target,{tagRecovery:accepted.policy});
    assert.equal(accepted.calls.length,2);
    const saved = accepted.calls[1]!;
    assert.equal(path.dirname(saved),accepted.policy.directory);
    assert.deepEqual(await fs.readFile(path.join(saved,"tagging.sqlite")),original);
    if (!managed) assert.deepEqual(await fs.readFile(path.join(saved,"tagging.sqlite-journal")),journal);
    if (managed) assert.equal(hash(await fs.readFile(path.join(saved,"original.editorlm-project.zip"))),before);
    assert.equal(hash(await fs.readFile(archive)),before);
    assert(!(await fs.readdir(path.join(target,".editorlm"))).some(name=>name.startsWith("tagging")));
    assert.deepEqual(await fs.readFile(path.join(project,"work/draft.md")),await fs.readFile(path.join(target,"work/draft.md")));
  }
});

test("foreign identities, unsafe document paths, bad registries and a broken index never allow skipping tags", async t => {
  const {root,project,db,execute,target} = await fixture(t);
  const original = await fs.readFile(db);
  const {policy,calls} = recovery(root);
  const block = async (name:string) => {
    const archive = path.join(root,name+".zip");
    await zipFolder(project,archive);
    await assert.rejects(unpackProjectArchive(archive,target,{tagRecovery:policy}));
    assert.deepEqual(calls,[]);
    await assert.rejects(fs.stat(target),{code:"ENOENT"});
  };
  execute("UPDATE metadata SET project='"+randomUUID()+"'");
  await block("foreign");
  await fs.writeFile(db,original);
  execute("UPDATE documents SET path='../outside.md'");
  await block("unsafe");
  await fs.writeFile(db,"bad");
  const index = path.join(project,".editorlm/index.sqlite");
  await fs.writeFile(index,"broken index");
  await block("broken-index");
  await fs.rm(index);
  const idFile = path.join(project,".editorlm/project-identity.json"), id = await fs.readFile(idFile);
  await fs.rm(idFile);
  await block("no-id");
  await fs.writeFile(idFile,id);
  await fs.writeFile(path.join(project,".editorlm/state/source-registry.json"),"not-json");
  await block("broken-registry");
});

test("a damaged ZIP fails streaming verification and extraction before any recovery choice", async t => {
  const {project,archive,target,root} = await fixture(t);
  const manifest = await packProject(project,archive,options);
  await verifyProjectBackup(archive,manifest);
  await assert.rejects(verifyProjectBackup(archive,{...manifest,bytes:manifest.bytes+1}),{code:"transfer_content_mismatch"});
  const reader = await ZipReader.open(archive);
  const item = reader.entries.find(row=>row.name===tagDatabase)!;
  const untouched = path.join(root,"untouched.txt");
  await fs.writeFile(untouched,"keep");
  try {
    await assert.rejects(reader.extract(item,untouched),{code:"EEXIST"});
    assert.equal(await fs.readFile(untouched,"utf8"),"keep");
  } finally {await reader.close();}
  const raw = await fs.readFile(archive);
  const pos = item.offset + 30 + raw.readUInt16LE(item.offset+26) + raw.readUInt16LE(item.offset+28) + Math.floor(item.compressed/2);
  raw[pos] = raw[pos]! ^ 1;
  await fs.writeFile(archive,raw);
  await assert.rejects(verifyProjectBackup(archive,manifest),{code:"zip_entry_corrupt"});
  const {policy,calls} = recovery(root);
  await assert.rejects(unpackProjectArchive(archive,target,{tagRecovery:policy}),{code:"zip_entry_corrupt"});
  assert.deepEqual(calls,[]);
  await assert.rejects(fs.stat(target),{code:"ENOENT"});
});

test("tagged projects preserve committed index WAL records and publish neither database's sidecars", async t => {
  const {project,archive,target,saved}=await fixture(t);
  const store = new EmbeddingIndexStore(project);
  store.close();
  const active = new DatabaseSync(path.join(project,".editorlm/index.sqlite"));
  try {
    active.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE tag_transfer(value INTEGER); INSERT INTO tag_transfer VALUES(43)");
    await packProject(project,archive,{...options,beforePublish:async()=>{}});
    await unpackProject(archive,target);
    assert.equal(readTags(target).passages.get(saved.id)?.note?.text,"הערה פנימית");
    const items = await fs.readdir(path.join(target,".editorlm"));
    assert(!items.some(name => /^(index|tagging)\.sqlite-/.test(name)));
    const copy = new DatabaseSync(path.join(target,".editorlm/index.sqlite"),{readOnly:true});
    try { assert.equal(copy.prepare("SELECT value FROM tag_transfer").get()?.value,43); }
    finally {copy.close();}
  } finally {active.close();}
});

test("a database without a completed first transaction is never exported or adopted as an empty project", async t => {
  const {project,archive,target,execute} = await fixture(t);
  execute("UPDATE metadata SET revision=0,token=''");
  await assert.rejects(packProject(project,archive,options),{code:"transfer_tagging_invalid"});
  await assert.rejects(fs.stat(archive),{code:"ENOENT"});
  await zipFolder(project,archive);
  await assert.rejects(unpackProjectArchive(archive,target),{code:"transfer_tagging_invalid"});
  await assert.rejects(fs.stat(target),{code:"ENOENT"});
});

test("recover the committed note from a folder ZIP with an open rollback journal in private staging only", async t => {
  const {project,db,archive,target,saved}=await fixture(t);
  const writing = new DatabaseSync(db);
  try {
    writing.exec("PRAGMA synchronous=FULL; PRAGMA cache_size=1; BEGIN IMMEDIATE; UPDATE memos SET content=hex(randomblob(200000))");
    assert((await fs.stat(db+"-journal")).size>0);
    await zipFolder(project,archive);
    writing.exec("ROLLBACK");
  } finally {writing.close();}
  const before = hash(await fs.readFile(archive));
  const reader = await ZipReader.open(archive);
  try { assert(reader.entries.some(e=>e.name.endsWith(tagDatabase+"-journal"))); }
  finally { await reader.close(); }
  await unpackProjectArchive(archive,target);
  const restored = readTags(target);
  assert.equal(restored.passages.get(saved.id)?.note?.text,"הערה פנימית");
  assert(!restored.canUndo && !restored.canRedo);
  await assert.rejects(fs.stat(path.join(target,tagDatabase+"-journal")),{code:"ENOENT"});
  assert.equal(hash(await fs.readFile(archive)),before);
  assert.equal(readTags(project).passages.get(saved.id)?.note?.text,"הערה פנימית");
});

test("neither a nested tagging database nor its old backups can cross a project boundary", async t => {
  for (const name of ["work/other/.editorlm/tagging.sqlite","sources/sub/.EDITORLM/tagging-backups/old.sqlite"]) {
    const {root,project,archive,target,saved} = await fixture(t);
    const privateFile = path.join(project,name);
    await fs.mkdir(path.dirname(privateFile),{recursive:true});
    await fs.writeFile(privateFile,oldNote);
    await fs.writeFile(archive,"previous backup");
    await assert.rejects(estimateProjectSize(project),{code:"transfer_nested_project"});
    await assert.rejects(packProject(project,archive,options),{code:"transfer_nested_project"});
    assert.equal(await fs.readFile(archive,"utf8"),"previous backup");
    const {policy,calls} = recovery(root);
    for (const managed of [false,true]) {
      const archiveFile=path.join(root,managed ? "managed.zip" : "plain.zip");
      await zipFolder(project,archiveFile,managed);
      await assert.rejects(unpackProjectArchive(archiveFile,target,{tagRecovery:policy}),{code:"transfer_nested_project"});
      await assert.rejects(fs.stat(target),{code:"ENOENT"});
    }
    assert.deepEqual(calls,[]);
    assert.equal(readTags(project).passages.get(saved.id)!.note!.text,"הערה פנימית");
    assert.equal(await fs.readFile(privateFile,"utf8"),oldNote);
  }
});

test("a destination inside any other project is refused, including a directory alias", async t => {
  const {root,project,archive} = await fixture(t);
  const peer = path.join(root,"peer"), destination = path.join(peer,"work","subfolder");
  await fs.mkdir(peer);
  await initializeTestProject(peer);
  await fs.mkdir(destination);
  const alias = path.join(root,"alias");
  await fs.symlink(destination,alias,process.platform === "win32" ? "junction" : "dir");
  await packProject(project,archive,options);
  for (const dir of [peer,destination,alias]) {
    const inside = path.join(dir,"backup.zip");
    const target = path.join(dir,"imported");
    await assert.rejects(packProject(project,inside,options),{code:"transfer_project_destination"});
    await assert.rejects(unpackProject(archive,target),{code:"transfer_project_destination"});
    await assert.rejects(fs.stat(inside),{code:"ENOENT"});
    await assert.rejects(fs.stat(target),{code:"ENOENT"});
  }
  assert.deepEqual(await fs.readdir(destination),[]);
  const naturalSibling = path.join(root,"peer-restored");
  await unpackProject(archive,naturalSibling);
  assert.equal(readTags(naturalSibling).passages.size,1);
});

test("a folder ZIP with old tag backups but no live database cannot silently import as an untagged project", async t => {
  const {root,project,archive,db,saved,target}=await fixture(t);
  await backupTags(project,saved.token);
  const before=await fs.readFile(db);
  await zipFolder(project,archive,false,tagDatabase);
  const original=await fs.readFile(archive);
  const {policy,calls}=recovery(root);
  await assert.rejects(unpackProjectArchive(archive,target,{tagRecovery:policy}),{code:"transfer_tagging_missing"});
  assert.deepEqual(calls,[]);
  await assert.rejects(fs.stat(target),{code:"ENOENT"});
  assert.deepEqual(await fs.readFile(archive),original);
  assert.deepEqual(await fs.readFile(db),before);
  assert.equal(readTags(project).passages.get(saved.id)!.note!.text,"הערה פנימית");

  const untouched=path.join(root,"never tagged");
  await fs.mkdir(untouched);
  await initializeTestProject(untouched);
  for (const metadata of [false,true]) {
    const zip=path.join(root,"fresh-"+metadata+".zip"), imported=path.join(root,"fresh-"+metadata);
    if (metadata) {
      await fs.mkdir(path.join(untouched,tagBackups));
      await fs.writeFile(path.join(untouched,tagBackups,".DS_Store"),"finder");
    }
    await zipFolder(untouched,zip);
    await unpackProjectArchive(zip,imported);
    await assert.rejects(fs.stat(path.join(imported,tagDatabase)),{code:"ENOENT"});
    await assert.rejects(fs.stat(path.join(imported,tagBackups)),{code:"ENOENT"});
  }
});

test("a destination that becomes a project after confirmation cannot receive a private backup",async t=>{
  const {root,project}=await fixture(t);
  const other=path.join(root,"was empty"), zip=path.join(other,"save.zip");
  await fs.mkdir(other);
  await fs.writeFile(zip,"previous");
  await assert.rejects(packProject(project,zip,{...options,beforePublish:async()=>{
    await fs.mkdir(path.join(other,".editorlm"));
    await fs.writeFile(path.join(other,".editorlm","PROJECT_MAP.md"),"New project");
  }}),{code:"transfer_project_destination"});
  assert.equal(await fs.readFile(zip,"utf8"),"previous");
  assert.deepEqual((await fs.readdir(other)).sort(),[".editorlm","save.zip"]);
});
