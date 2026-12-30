import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test, { type TestContext } from "node:test";
import { initializeTestProject } from "./projectFixture.js";
import { processBasicSourcePath, processBasicTextSource, processExistingBasicTextSources, processWatchedSourceChanges } from "../src/sources/basicProcessing.js";
import { isRegisterableSourcePath } from "../src/shared/sourceFormats.js";
import { ProjectBoundary } from "../src/shared/projectBoundary.js";
import { collectSourceInventory } from "../src/sources/sourceDiscovery.js";
import { isFeedbackSource } from "../src/sources/sourceReadinessFeedback.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { inspectCanonicalTextReadiness } from "../src/sources/canonicalTextReadiness.js";
import { selectEmbeddableSources } from "../src/embedding/projectCorpus.js";
import { listTargets, TagFiles } from "../src/tagging/files.js";
import { listWorkDocuments } from "../src/project/workDocuments.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";

async function setup(t: TestContext) {
  const temp = await fs.realpath(tmpdir());
  assert.doesNotMatch(temp, /dropbox/i);
  const root = await fs.mkdtemp(path.join(temp, "private-sources-"));
  t.after(() => fs.rm(root, { force:true, recursive:true }));
  await initializeTestProject(root);
  const save = async (relative: string, text = "private fixture") => {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), {recursive:true});
    await fs.writeFile(file, text);
  };
  return { root, save, service:new ManagedToolService(root, async () => {}) };
}

test("project metadata is never registered as a source even in an incomplete copy", () => {
  const hidden = [
    "sources/foo/.editorlm/tagging.sqlite", "sources/.editorlm/tagging-backups/snapshot.sqlite",
    "sources/עותק/.EditorLM/state/source-registry.json", "sources/folder/.EDITORLM. /notes.md",
    "sources\\folder\\.editorlm\\processed\\private.txt",
  ];
  const visible = ["sources/.editorlm-notes/הערות.md", "sources/editorlm/report.txt", "sources/.editorlm.files/x.bin"];
  assert.ok(hidden.every(file => !isRegisterableSourcePath(file) && !isFeedbackSource(file, 2)));
  assert.ok(visible.every(isRegisterableSourcePath));
  const inventory = collectSourceInventory([...hidden, ...visible, "sources/עותק/work/report.md"]);
  assert.deepEqual([...inventory.unprocessed, ...inventory.unsupported].map(item => item.path).sort(), [...visible].sort());
  assert.equal(inventory.pathCollisions.length, 0);
});

test("a nested project contributes no private data, sources or drafts to its parent", async t => {
  const {root, save, service} = await setup(t);
  const branch = "sources/לבדיקה/פרויקט אחר";
  const foreign = branch + "/sources/מכתב.md";
  const good = branch + " 2/מכתב.md";
  const local = "work/מסמך.md";
  const internal = branch + "/.editorlm/tagging.sqlite";
  const listing = [foreign, good, branch + "/work/טיוטה.md", internal, branch + "/.editorlm/PROJECT_MAP.md",
    branch + "/.editorlm/state/source-registry.json", branch + "/.editorlm/tagging-backups/old.sqlite",
    "work/Other/.editorlm/PROJECT_SETTINGS.md", "work/Other/work/different.md", local];
  for (const file of listing) await save(file, file === good ? "Public within this project." : "private fixture");
  await processExistingBasicTextSources(root);
  assert.deepEqual(Object.keys((await readSourceRegistry(root)).sources), [good]);
  assert.deepEqual(await processBasicSourcePath(root, branch), []);
  assert.deepEqual(await processBasicSourcePath(root, foreign), []);
  for (const file of [foreign,internal]) {
    assert.equal((await processBasicTextSource(root, file)).outcome, "not-applicable");
    await assert.rejects(service.sourceProcessingStatus(file), {code:"invalid_project_file"});
    await assert.rejects(new TagFiles(root).read(file));
  }
  assert.deepEqual((await service.sourceProcessingStatus()).sources.map(x=>x.path), [good]);
  assert.deepEqual((await selectEmbeddableSources(root)).requestedSourcePaths, [good]);
  assert.deepEqual(await listWorkDocuments(root,2), [local]);
  await assert.rejects(listTargets(root,[],false,[foreign]));
  await assert.rejects(listTargets(root,[branch + "/work"],true));
  assert.ok(!(await listTargets(root,["sources","work"],true)).some(file=>file===foreign || file.includes("different")));
  assert.equal(await fs.readFile(path.join(root, internal),"utf8"), "private fixture");
});

test("a project directory alias cannot expose another project's metadata or draft to direct registration", async t => {
  const {root, save} = await setup(t);
  const other = "sources/תיקיה/inner";
  await save(other + "/.EditorLM/STATE/Source-Registry.json", "{}");
  await save(other + "/.EditorLM/memo.md");
  await save(other + "/work/שיעור.md");
  await save("sources/swapped 2/שיעור.md", "parent");
  const boundary = new ProjectBoundary(root);
  for (const [dir, link, name] of [["work","swapped","שיעור.md"], [".EditorLM","meta","memo.md"]] as const) {
    const alias = path.join(root,"sources",link);
    await fs.symlink(path.join(root, other, dir), alias, process.platform === "win32" ? "junction" : "dir");
    const file = "sources/" + link + "/" + name;
    assert.equal(await boundary.excludes(file), true);
    assert.equal((await processBasicTextSource(root, file)).outcome, "not-applicable");
    await assert.rejects(new TagFiles(root).read(file), {code:"outside_project"});
  }
  assert.equal(await boundary.excludes(other + "/work/שיעור.md"), true);
  assert.equal(await boundary.excludes("sources/swapped 2/שיעור.md"), false);
  assert.deepEqual(Object.keys((await readSourceRegistry(root)).sources), []);
});

test("a late project marker stops further reading without deleting a previous registration", async t => {
  const {root, save} = await setup(t);
  const file = "sources/Example/work/notes.md", neighbor = "sources/Example 2/notes.md";
  await save(file, "Version one.");
  await save(neighbor, "Available.");
  await processExistingBasicTextSources(root);
  const previous = (await readSourceRegistry(root)).sources[file]!;
  assert.ok(previous.lastProcessed);
  const pending = new TagFiles(root);
  await pending.read(file);
  await save("sources/Example/.editorlm/PROJECT_MAP.md");
  await assert.rejects(pending.validate(), {code:"changed"});
  await save(file, "Private after project marker.");
  const absence = {missingSince:new Map([[file,1]]),now:10000,graceMs:1};
  await processWatchedSourceChanges(root,new Map([[file,"upsert"]]),absence);
  await processWatchedSourceChanges(root,new Map([["sources/Example/.editorlm/PROJECT_MAP.md","upsert"]]),absence);
  await processExistingBasicTextSources(root);
  const current = await readSourceRegistry(root);
  assert.deepEqual(current.sources[file], previous);
  assert.equal(current.deletedSources[previous.sourceId], undefined);
  assert.equal(absence.missingSince.has(file),false);
  await assert.rejects(inspectCanonicalTextReadiness(root,file), {code:"source_text_rejected"});
  await assert.rejects(selectEmbeddableSources(root,[file]));
  assert.deepEqual((await selectEmbeddableSources(root)).requestedSourcePaths,[neighbor]);
  await fs.unlink(path.join(root,"sources/Example/.editorlm/PROJECT_MAP.md"));
  await processExistingBasicTextSources(root);
  assert.equal((await readSourceRegistry(root)).sources[file]!.sourceId,previous.sourceId);
  assert.equal((await inspectCanonicalTextReadiness(root,file)).text,"Private after project marker.");
});
