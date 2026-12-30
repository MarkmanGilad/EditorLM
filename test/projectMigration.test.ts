import { reusableOcrVersions } from "../src/project/projectMigrationAdapters.js";
import { projectMigrationReady } from "../src/project/projectMigrationGate.js";
import { migrationProcessStart } from "../src/project/projectMigrationTransaction.js";
import { spawn } from "node:child_process";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { isSystemSource } from "../src/sources/regulationsDescription.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { inspectCanonicalTextReadiness } from "../src/sources/canonicalTextReadiness.js";
import { enqueueAutomaticSourceExtraction } from "../src/sources/automaticSourceExtraction.js";
import { reprocessMigrationHeldSource } from "../src/project/projectMigrationRecovery.js";
import { prepareMigrationShell } from "../src/project/projectMigrationPackages.js";
import { currentCapabilityReleases } from "./capabilityReleaseFixture.js";
import { writeProjectCapabilities } from "../src/capabilities/projectState.js";
import { migrationSnapshot } from "../src/project/projectMigrationTransaction.js";
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createSourceLifecycle } from "../src/shared/sourceState.js";
import { readSourceRegistry, renderCorpus } from "../src/sources/sourceRegistry.js";
import { inspectProjectMigration } from "../src/project/projectMigrationInspection.js";
import { assertProjectMigrationReady, assertSourceMigrationReady } from "../src/project/projectMigrationGate.js";
import { upgradeExistingProject } from "../src/project/projectMigrationService.js";
import { restoreMigration, snapshotSqlite } from "../src/project/projectMigrationTransaction.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
async function write(root: string, file: string, text: string) { await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true }); await fs.writeFile(path.join(root, file), text); }
async function fixture(schema = 2) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-migration-"));
  const record: any = { sourceSha256: hash("hello"), format: "markdown", lastAttempt: { outcome: "processed" }, lastProcessed: { sourceSha256: hash("hello"), canonicalTextSha256: hash("hello"), parsedTextPath: "sources/a.md" } };
  if (schema === 2) { Object.assign(record, createSourceLifecycle(hash("hello"), "source-a")); record.versions.v1.domains.summary = { status: "finished", note: "old" }; }
  const registry = { schemaVersion: schema, sources: { "sources/a.md": record }, ...(schema === 2 ? { deletedSources: {}, unresolvedIdentities: {}, approvals: {} } : {}) };
  await write(root, ".editorlm/state/source-registry.json", JSON.stringify(registry));
  await write(root, "sources/a.md", "hello"); await write(root, "work/result.md", "keep");
  await write(root, ".editorlm/tools/README.md", "old tools"); await write(root, ".editorlm/skills/defaults/custom.md", "user customization");
  await write(root, ".editorlm/PROJECT_MAP.md", "project"); await write(root, "AGENTS.md", "agent");
  return root;
}
const shell = async (stage: string) => {
  await fs.unlink(path.join(stage, ".editorlm/tools/README.md"));
  await fs.unlink(path.join(stage, ".editorlm/skills/defaults/custom.md"));
  await write(stage, ".editorlm/tools/current.py", "new");
};
for (const schema of [1, 2]) test(`schema ${schema} upgrade retains source and output bytes, derives current registry`, async () => {
  const root = await fixture(schema);
  try {
    assert.equal((await inspectProjectMigration(root)).state, "upgrade_available");
    await assert.rejects(assertProjectMigrationReady(root), { code: "project_upgrade_required" });
    const result = await upgradeExistingProject(root, { prepareShell: shell });
    assert.equal(result.state, "completed");
    const registry = await readSourceRegistry(root);
    assert.equal(registry.schemaVersion, 2); assert.equal(registry.sources["sources/a.md"]!.sourceSha256, hash("hello"));
    assert.equal(await fs.readFile(path.join(root, "sources/a.md"), "utf8"), "hello");
    assert.equal(await fs.readFile(path.join(root, "work/result.md"), "utf8"), "keep");
    const backup = path.join(root, ".editorlm/migrations", result.operationId, "backup");
    assert.equal(await fs.readFile(path.join(backup, ".editorlm/skills/defaults/custom.md"), "utf8"), "user customization");
    await assert.rejects(fs.stat(path.join(backup, "sources/a.md")), { code: "ENOENT" });
    assert.equal((await inspectProjectMigration(root)).state, "current");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test("the approved project upgrade preserves tags in-place and blocks competing edits and retention", async () => {
  const root = await fixture();
  try {
    const tags = await import("../src/tagging/store.js");
    const { TagEdit } = await import("../src/tagging/model.js");
    const { shellFile } = await import("../src/project/projectMigrationTransaction.js");
    for (const file of [tags.tagDatabase, tags.tagDatabase + "-journal", tags.tagDatabase + "-wal", tags.tagDatabase + "-shm",
      tags.tagBackups + "/fixture.sqlite", ".editorlm/.new-tags-copy", ".editorlm/.tagging-write.lock"]) assert.equal(shellFile(file), false);
    const edit = new TagEdit(tags.readTags(root));
    edit.editTag("מידע שמור");
    const token = await tags.writeTags(root, "", edit.changes());
    await tags.backupTags(root, token);
    const before = await fs.readFile(path.join(root, tags.tagDatabase));
    const copies = tags.availableBackups(root);
    const result = await upgradeExistingProject(root, { prepareShell: async stage => {
      await assert.rejects(fs.stat(path.join(stage, tags.tagDatabase)), { code: "ENOENT" });
      await assert.rejects(tags.writeTags(root, token, "undo"), { code: "busy" });
      await assert.rejects(tags.maintainTags(root), { code: "busy" });
      await assert.rejects(tags.backupTags(root, token), { code: "busy" });
      await shell(stage);
    } });
    assert.equal(result.state, "completed");
    assert.ok(result.baseline[tags.tagDatabase]);
    assert.ok(!result.changes.some(change => change.path.includes("tagging")));
    assert.deepEqual(await fs.readFile(path.join(root, tags.tagDatabase)), before);
    assert.deepEqual(tags.availableBackups(root), copies);
    await tags.writeTags(root, token, "undo");
    assert.equal(tags.readTags(root).tags.size, 0);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("crash after deletion restores exact bytes and retains later user conflicts", async () => {
  const root = await fixture();
  try {
    const before = await fs.readFile(path.join(root, ".editorlm/state/source-registry.json"), "utf8");
    await assert.rejects(upgradeExistingProject(root, { prepareShell: shell, afterChange: async change => { if (change.path.endsWith("custom.md")) throw new Error("simulated crash"); } }), /simulated crash/);
    assert.equal((await inspectProjectMigration(root)).state, "recovery_required");
    await write(root, ".editorlm/skills/defaults/custom.md", "new user text");
    await assert.rejects(restoreMigration(root), /Recovery conflict/);
    assert.equal(await fs.readFile(path.join(root, ".editorlm/skills/defaults/custom.md"), "utf8"), "new user text");
    await fs.unlink(path.join(root, ".editorlm/skills/defaults/custom.md"));
    await restoreMigration(root);
    assert.equal(await fs.readFile(path.join(root, ".editorlm/state/source-registry.json"), "utf8"), before);
    assert.equal(await fs.readFile(path.join(root, ".editorlm/skills/defaults/custom.md"), "utf8"), "user customization");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test("unknown formats and missing existing registry never become empty current projects", async () => {
  const root = await fixture();
  try {
    await write(root, ".editorlm/state/source-registry.json", '{"schemaVersion":99,"sources":{}}');
    assert.equal((await inspectProjectMigration(root)).state, "unsupported");
    await fs.unlink(path.join(root, ".editorlm/state/source-registry.json"));
    assert.equal((await inspectProjectMigration(root)).state, "recovery_required");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test("SQLite snapshot includes committed WAL content", async () => {
  const root = await fixture();
  const db = new DatabaseSync(path.join(root, ".editorlm/index.sqlite"));
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE preserved(value TEXT); INSERT INTO preserved VALUES ('kept');");
    const target = path.join(root, ".editorlm/migrations/test/backup.sqlite");
    await snapshotSqlite(root, target);
    const copy = new DatabaseSync(target, { readOnly: true });
    try { assert.equal(copy.prepare("SELECT value FROM preserved").get()?.value, "kept"); } finally { copy.close(); }
  } finally { db.close(); await fs.rm(root, { recursive: true, force: true }); }
});
test("upgrade panel exposes one action and escapes diagnostic text", () => {
  const html = getEditorLmPanelHtml({ initialized: true, interfaceLocale: "he", migration: { state: "upgrade_available", reasons: ["<unsafe>"] } });
  assert.match(html, /שדרוג הפרויקט/); assert.match(html, /data-command="upgrade-project"/); assert.ok(!html.includes("<unsafe>"));
});

async function ocrFixture(schema: number, processorVersion: number, itemId = "page-0001") {
  const root = await fixture(schema), file = ".editorlm/state/source-registry.json";
  const registry = JSON.parse(await fs.readFile(path.join(root, file), "utf8"));
  const record = registry.sources["sources/a.md"];
  const directory = ".editorlm/processed/ocr-run";
  const binding = schema === 2 ? { sourceId: record.sourceId, versionId: "v1", sourceSha256: record.sourceSha256 } : undefined;
  record.lastProcessed.ocrManifestPath = `${directory}/manifest.json`;
  record.ocrPending = { reviewQueuePath: `${directory}/review-queue.json` };
  await write(root, `${directory}/manifest.json`, JSON.stringify({ processorVersion, sourcePath: "sources/a.md", sourceFingerprint: record.sourceSha256, sourceBinding: binding, pages: [{ page: 1, mode: "ocr" }] }));
  await write(root, `${directory}/review-queue.json`, JSON.stringify({ sourcePath: "sources/a.md", sourceBinding: binding, items: [{ id: "page-0001", page: 1 }] }));
  await write(root, `${directory}/corrections.jsonl`, JSON.stringify({ sourceBinding: binding, itemId, status: "corrected", reviewedText: "saved correction" }) + "\n");
  await write(root, file, JSON.stringify(registry)); return root;
}
test("proven historical OCR decisions acquire the new identity without losing text or page binding", async () => {
  const root = await ocrFixture(1, 8);
  try {
    const source = "sources/a.pdf", registryFile = ".editorlm/state/source-registry.json";
    const legacy = JSON.parse(await fs.readFile(path.join(root, registryFile), "utf8"));
    legacy.sources[source] = legacy.sources["sources/a.md"]; delete legacy.sources["sources/a.md"];
    legacy.sources[source].format = "pdf"; legacy.sources[source].lastProcessed.parsedTextPath = source;
    await fs.rename(path.join(root,"sources/a.md"),path.join(root,source));
    await write(root,registryFile,JSON.stringify(legacy));
    for (const file of ["manifest.json","review-queue.json"]) {
      const relative = `.editorlm/processed/ocr-run/${file}`, metadata = JSON.parse(await fs.readFile(path.join(root,relative),"utf8"));
      metadata.sourcePath=source; await write(root,relative,JSON.stringify(metadata));
    }
    const result = await upgradeExistingProject(root, { prepareShell: shell });
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.migrationHold, undefined);
    const file = ".editorlm/processed/ocr-run/corrections.jsonl";
    const correction = JSON.parse(await fs.readFile(path.join(root,file),"utf8"));
    assert.equal(correction.reviewedText,"saved correction"); assert.equal(correction.sourceBinding.sourceId,record.sourceId);
    const backup = JSON.parse(await fs.readFile(path.join(root,".editorlm/migrations",result.operationId,"backup",file),"utf8"));
    assert.equal(backup.sourceBinding,undefined);
    const review = await new ManagedToolService(root, async () => {}).getSourceReviewQueue(source, "all", { view: "history" });
    assert.equal(review.items[0].status, "corrected");
    const python = await promisify(execFile)("python", ["-B", "-c", "import sys,runpy,json; from pathlib import Path; sys.path.insert(0,sys.argv[1]); tool=runpy.run_path(str(Path(sys.argv[1])/'ocr-source.py')); print(json.dumps(tool['read_corrections'](Path(sys.argv[2]))))", path.resolve("resources/project-shell/tools"), path.join(root,file)]);
    assert.equal(JSON.parse(python.stdout)["page-0001"].reviewedText, "saved correction");
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});
test("unbound page decision is held while unsupported OCR with bound decisions resumes normally", async () => {
  for (const [processor,id,held] of [[8,"page-9999",true],[3,"page-0001",false]] as const) {
    const root = await ocrFixture(2,processor,id);
    try {
      await upgradeExistingProject(root,{prepareShell:shell});
      const record=(await readSourceRegistry(root)).sources["sources/a.md"]!;
      assert.equal(Boolean(record.migrationHold),held);
      if (held) {
        await assert.rejects(assertSourceMigrationReady(root,"sources/a.md"),{code:"source_migration_hold"});
        assert.match(renderCorpus({sources:{"sources/a.md":record}}),/migration_hold/);
      } else {
        assert.equal(record.lastProcessed,undefined);
        assert.equal(record.migrationRetainedProcessing.lastProcessed.ocrManifestPath,".editorlm/processed/ocr-run/manifest.json");
        assert.equal(record.versions[record.currentVersion].domains.extraction.status,"pending");
      }
      assert.match(await fs.readFile(path.join(root,".editorlm/processed/ocr-run/corrections.jsonl"),"utf8"),/saved correction/);
    } finally { await fs.rm(root,{recursive:true,force:true}); }
  }
});
test("changed source keeps the old canonical version and schedules ordinary processing",async()=>{
  const root=await fixture(1);
  try {
    const file=path.join(root,".editorlm/state/source-registry.json"),registry=JSON.parse(await fs.readFile(file,"utf8"));
    registry.sources["sources/a.md"].sourceSha256=hash("changed");
    await fs.writeFile(file,JSON.stringify(registry));await write(root,"sources/a.md","changed");
    await upgradeExistingProject(root,{prepareShell:shell});
    const record=(await readSourceRegistry(root)).sources["sources/a.md"]!;
    assert.equal(record.currentVersion,"v2");assert.equal(record.versions.v1.sourceSha256,hash("hello"));
    assert.equal(record.lastProcessed.sourceSha256,hash("hello"));assert.equal(record.migrationHold,undefined);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

test("known historical index preserves vectors and maps occurrences to retained source identity",async()=>{
  const root=await fixture(1);
  try {
    const db=new DatabaseSync(path.join(root,".editorlm/index.sqlite"));
    db.exec(`CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT); INSERT INTO metadata VALUES('schema_version','5');
      CREATE TABLE sources(source_path TEXT PRIMARY KEY,source_fingerprint TEXT,indexed_at TEXT,model TEXT);
      CREATE TABLE chunks(chunk_id TEXT PRIMARY KEY,source_path TEXT,source_fingerprint TEXT,ordinal INTEGER,text TEXT,text_fingerprint TEXT,line_start INTEGER,line_end INTEGER,source_locations_json TEXT,input_tokens INTEGER);
      CREATE TABLE vectors(chunk_id TEXT PRIMARY KEY,model TEXT,dimensions INTEGER,vector_blob BLOB,created_at TEXT);`);
    db.prepare("INSERT INTO sources VALUES(?,?,?,?)").run("sources/a.md",hash("old"),"2026-01-01","text-embedding-3-large");
    db.prepare("INSERT INTO chunks VALUES(?,?,?,?,?,?,?,?,?,?)").run("chunk-a","sources/a.md",hash("old"),0,"hello",hash("hello"),1,1,"[]",1);
    db.prepare("INSERT INTO vectors VALUES(?,?,?,?,?)").run("chunk-a","text-embedding-3-large",1,Buffer.from(new Float32Array([1]).buffer),"2026-01-01");
    db.close();
    const result=await upgradeExistingProject(root,{prepareShell:shell});
    const converted=new DatabaseSync(path.join(root,".editorlm/index.sqlite"),{readOnly:true});
    try {
      assert.equal(converted.prepare("SELECT value FROM metadata WHERE key='schema_version'").get()?.value,"8");
      assert.equal(converted.prepare("SELECT count(*) AS n FROM vectors").get()?.n,1);
      assert.equal(converted.prepare("SELECT count(*) AS n FROM vector_inputs").get()?.n,1);
      const record=(await readSourceRegistry(root)).sources["sources/a.md"]!;
      assert.equal(converted.prepare("SELECT source_id FROM sources").get()?.source_id,record.sourceId);
      const savedRevision = JSON.parse(String(converted.prepare("SELECT source_revision_json FROM sources").get()?.source_revision_json));
      assert.equal(savedRevision.versionId, "unresolved");
      assert.equal(savedRevision.sourceSha256, "");
      assert.match(String(converted.prepare("SELECT source_fingerprint FROM chunks").get()?.source_fingerprint), /^legacy-unresolved:/);
    } finally {converted.close();}
    const saved=new DatabaseSync(path.join(root,".editorlm/migrations",result.operationId,"sqlite-backup/index.sqlite"),{readOnly:true});
    try {assert.equal(saved.prepare("SELECT value FROM metadata WHERE key='schema_version'").get()?.value,"5");} finally {saved.close();}
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

for (const schema of [1, 2]) test(`upgrade schema ${schema} keeps converted text usable through current readers without requeueing`, async () => {
  const root = await fixture();
  try {
    await write(root, ".editorlm/state/source-registry.json", JSON.stringify({ schemaVersion: 2, sources: {}, deletedSources: {}, approvals: {}, unresolvedIdentities: {} }));
    await write(root, "sources/table.csv", "name,value\nalpha,1\n");
    await processExistingBasicTextSources(root);
    await promisify(execFile)("python", ["-B", "resources/project-shell/tools/extract-source.py", "--project-root", root, "--source", "sources/table.csv"]);
    const registry = await readSourceRegistry(root), before = await inspectCanonicalTextReadiness(root, "sources/table.csv");
    if (schema === 1) {
      for (const record of Object.values(registry.sources)) {
        for (const field of ["sourceId", "currentVersion", "versions", "maintenance"]) delete record[field];
        for (const field of ["sourceId", "versionId", "canonicalRevision", "locationsSha256"]) delete record.lastProcessed[field];
      }
      await write(root, ".editorlm/state/source-registry.json", JSON.stringify({ schemaVersion: 1, sources: registry.sources }));
    } else {
      for (const record of Object.values(registry.sources)) record.versions[record.currentVersion].domains.summary = { status: "pending", note: "old" };
      await write(root, ".editorlm/state/source-registry.json", JSON.stringify(registry));
    }
    await upgradeExistingProject(root, { prepareShell: shell });
    const after = await inspectCanonicalTextReadiness(root, "sources/table.csv");
    assert.equal(after.text, before.text);
    assert.deepEqual(after.entries, before.entries);
    await processExistingBasicTextSources(root);
    assert.equal(await enqueueAutomaticSourceExtraction(root), 0);
    const record = (await readSourceRegistry(root)).sources["sources/table.csv"]!;
    assert.equal(record.lastProcessed.parsedTextPath, registry.sources["sources/table.csv"]!.lastProcessed.parsedTextPath);
    await assert.rejects(upgradeExistingProject(root, { prepareShell: shell }), /current/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("every replacement and deletion can be rolled back byte for byte", async () => {
  const sample = await fixture();
  let count: number;
  try { count = (await upgradeExistingProject(sample, { prepareShell: shell })).changes.length; }
  finally { await fs.rm(sample, { recursive: true, force: true }); }
  for (let failAt = 1; failAt <= count; failAt++) {
    const root = await fixture();
    try {
      const before = await migrationSnapshot(root); let n = 0;
      await assert.rejects(upgradeExistingProject(root, { prepareShell: shell, afterChange: async () => { if (++n === failAt) throw Error("interruption"); } }), /interruption/);
      await restoreMigration(root);
      assert.deepEqual(await migrationSnapshot(root), before);
      await upgradeExistingProject(root, { prepareShell: shell });
      assert.equal((await inspectProjectMigration(root)).state, "current");
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

test("preparation failure and concurrent attempts never publish a partial shell", async () => {
  const root = await fixture();
  try {
    const before = await migrationSnapshot(root);
    await assert.rejects(upgradeExistingProject(root, { prepareShell: async () => {
      await assert.rejects(upgradeExistingProject(root, { prepareShell: shell }), /already running/);
      await assert.rejects(assertProjectMigrationReady(root), { code: "project_upgrade_in_progress" });
      throw Error("download failed");
    } }), /download failed/);
    assert.deepEqual(await migrationSnapshot(root), before);
    assert.equal((await inspectProjectMigration(root)).state, "upgrade_available");
    await upgradeExistingProject(root, { prepareShell: shell });
    assert.equal((await inspectProjectMigration(root)).state, "current");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("missing saved decisions remain held across scans until explicit reprocessing retains their history", async () => {
  const root = await ocrFixture(2, 8);
  try {
    const file = ".editorlm/state/source-registry.json", registry = JSON.parse(await fs.readFile(path.join(root, file), "utf8"));
    registry.sources["sources/a.md"].lastProcessed.ocrRecordedDecisionCount = 2;
    await write(root, file, JSON.stringify(registry));
    await upgradeExistingProject(root, { prepareShell: shell });
    const held = (await readSourceRegistry(root)).sources["sources/a.md"]!;
    assert.ok(held.migrationHold);
    await write(root, "sources/a.md", "Changed while held");
    await processExistingBasicTextSources(root);
    assert.deepEqual((await readSourceRegistry(root)).sources["sources/a.md"]!.migrationHold, held.migrationHold);
    await assert.rejects(reprocessMigrationHeldSource(root, "sources/a.md", "wrong", "yes"), /changed/);
    await reprocessMigrationHeldSource(root, "sources/a.md", held.migrationHold.operationId, "Reprocess and retain evidence");
    const resolved = (await readSourceRegistry(root)).sources["sources/a.md"]!;
    assert.equal(resolved.migrationHold, undefined);
    assert.deepEqual(resolved.migrationRetainedProcessing.lastProcessed, held.lastProcessed);
    assert.match(await fs.readFile(path.join(root, ".editorlm/processed/ocr-run/corrections.jsonl"), "utf8"), /saved correction/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("managed upgrade prepares current authenticated declarations and preserves personal skills", async () => {
  const root = await fixture();
  const cache = await fs.mkdtemp(path.join(tmpdir(), "editorlm-upgrade-cache-"));
  try {
    const bundle = currentCapabilityReleases(cache), index = bundle.releases.findIndex(release => release.id === "editorlm.core");
    const release = bundle.releases[index]!;
    await write(root, ".editorlm/state/codex-router.sha256", hash("agent"));
    await writeProjectCapabilities(root, { schemaVersion: 1, hosts: ["codex"], enabled: { "editorlm.core": { version: "1.4.0", enabledAt: "2026-01-01", skills: [] } }, pendingReload: false });
    await write(root, ".editorlm/skills/user/personal/SKILL.md", "---\nname: personal\ndescription: Personal instructions\n---\nPreserve this");
    const result = await upgradeExistingProject(root, { prepareShell: stage => prepareMigrationShell(stage, {
      resolve: async () => ({ releases: [release], envelopes: [bundle.envelopes[index]!], totalBytes: 0 }), authorize: async () => {},
      asset: async () => { throw Error("No core assets expected"); },
    }, cache) });
    assert.equal(result.state, "completed");
    assert.match(await fs.readFile(path.join(root, ".editorlm/skills/user/personal/SKILL.md"), "utf8"), /Preserve this/);
    assert.equal((await inspectProjectMigration(root)).state, "current");
    const saved = JSON.parse(await fs.readFile(path.join(cache, "envelopes", `${release.id}@${release.version}.json`), "utf8"));
    assert.equal(saved.signatureBase64, bundle.envelopes[index]!.signatureBase64);
  } finally { await fs.rm(root, { recursive: true, force: true }); await fs.rm(cache, { recursive: true, force: true }); }
});

test("upgrade preserves derived system identity and exact approval scope, including retired-only history", async () => {
  const root = await fixture(2);
  try {
    const file = ".editorlm/state/source-registry.json", registry = JSON.parse(await fs.readFile(path.join(root,file),"utf8"));
    const source = "sources/regulations/DisabilityStatue.html", record = registry.sources["sources/a.md"];
    record.format = "html";
    record.managedSourceIdentity = { packageId: "medical.il-disability", packageVersion: "1.0.0", sourceVersion: "1.0.0", sha256: record.sourceSha256 };
    record.lastProcessed.parsedTextPath = source;
    registry.sources = { [source]: record };
    await write(root,source,"hello");
    const approval = { sourceId: record.sourceId, domains: ["completion","summary"], maintainOnUpdate: true, approvedAt: "2026-01-01", requestQuote: "Only page 1", scope: { kind: "source_locations", versionId: "v1", locations: ["page:1"] } };
    registry.approvals = { retained: approval, retired: { ...approval, domains: ["summary"] } };
    record.maintenance.approvalRefs = { completion: ["retained"], summary: ["retained","retired"] };
    await write(root,file,JSON.stringify(registry));
    const result = await upgradeExistingProject(root,{prepareShell:shell});
    const upgraded = await readSourceRegistry(root), migrated = upgraded.sources[source]!;
    assert.deepEqual(migrated.managedSourceIdentity,record.managedSourceIdentity);
    assert.equal(isSystemSource(source,migrated),true);
    assert.equal(isSystemSource("sources/copy.html",migrated),false);
    assert.equal(migrated.origin,undefined);
    assert.deepEqual(upgraded.approvals.retained, { ...approval, domains: ["completion"] });
    assert.equal(upgraded.approvals.retired,undefined);
    assert.ok(JSON.parse(await fs.readFile(path.join(root,".editorlm/migrations",result.operationId,"backup",file),"utf8")).approvals.retired);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

test("a bound superseded manual correction does not hold the current original",async()=>{
  const root=await fixture(2);
  try {
    const file=".editorlm/state/source-registry.json", registry=JSON.parse(await fs.readFile(path.join(root,file),"utf8"));
    registry.sources["sources/a.md"].supersededCorrection={sourceSha256:hash("hello"),canonicalTextSha256:hash("manual"),parsedTextPath:".editorlm/processed/previous-manual.txt"};
    await write(root,".editorlm/processed/previous-manual.txt","manual");await write(root,file,JSON.stringify(registry));
    await upgradeExistingProject(root,{prepareShell:shell});
    assert.equal((await readSourceRegistry(root)).sources["sources/a.md"]!.migrationHold,undefined);
    assert.equal(await fs.readFile(path.join(root,".editorlm/processed/previous-manual.txt"),"utf8"),"manual");
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

test("historical schema one without stored identity fingerprints is refused before creating a transaction",async()=>{
  const root=await fixture(1);
  try {
    const file=".editorlm/state/source-registry.json", registry=JSON.parse(await fs.readFile(path.join(root,file),"utf8"));
    delete registry.sources["sources/a.md"].sourceSha256;await write(root,file,JSON.stringify(registry));
    const before=await migrationSnapshot(root);
    assert.equal((await inspectProjectMigration(root)).state,"unsupported");
    await assert.rejects(upgradeExistingProject(root,{prepareShell:shell}),/unsupported/);
    assert.deepEqual(await migrationSnapshot(root),before);
    await assert.rejects(fs.stat(path.join(root,".editorlm/migrations/active.json")),{code:"ENOENT"});
  } finally {await fs.rm(root,{recursive:true,force:true});}
});


test("temporary filesystem failures retry without misclassifying valid projects", async t => {
  const root = await fixture();
  const io = require("node:fs/promises") as typeof fs;
  const original = io.readFile;
  let remaining = 1;
  const failure = Object.assign(new Error("file is locked"), { code: "EBUSY" });
  t.mock.method(io, "readFile", async (...args: any[]) => {
    if (String(args[0]) === path.join(root, ".editorlm/state/source-registry.json") && remaining-- > 0) throw failure;
    return (original as any)(...args);
  });
  try {
    assert.equal((await inspectProjectMigration(root)).state, "upgrade_available");
    remaining = 20;
    await assert.rejects(assertProjectMigrationReady(root), error => error === failure);
    await assert.rejects(projectMigrationReady(root), error => error === failure);
    remaining = 0;
    assert.equal(await projectMigrationReady(root), false);
  } finally { t.mock.restoreAll(); await fs.rm(root, { recursive: true, force: true }); }
});

test("busy SQLite is an access failure and a later inspection recovers", async () => {
  const root = await fixture();
  let db: DatabaseSync | undefined;
  try {
    await upgradeExistingProject(root, { prepareShell: shell });
    db = new DatabaseSync(path.join(root, ".editorlm/index.sqlite"));
    db.exec("CREATE TABLE metadata(key TEXT,value TEXT); INSERT INTO metadata VALUES('schema_version','8'); BEGIN EXCLUSIVE");
    await assert.rejects(projectMigrationReady(root), error => (error as any).errcode === 5);
    db.exec("COMMIT");
    assert.equal(await projectMigrationReady(root), true);
  } finally { db?.close(); await fs.rm(root, { recursive: true, force: true }); }
});

test("OCR compatibility follows the Python declaration including a future processor", async () => {
  const source = await fs.readFile(path.resolve("resources/project-shell/tools/ocr-source.py"), "utf8");
  const current = reusableOcrVersions(source);
  assert.ok(current.reusable.has(current.current));
  const future = reusableOcrVersions(source.replace(/^PROCESSOR_VERSION\s*=.*$/m, `PROCESSOR_VERSION = ${current.current + 1}`));
  assert.equal(future.current, current.current + 1); assert.ok(future.reusable.has(current.current + 1));
  assert.throws(() => reusableOcrVersions(source.replace(/^REUSABLE_OCR_PROCESSOR_VERSIONS\s*=.*$/m, "REUSABLE_OCR_PROCESSOR_VERSIONS = {dynamic_versions()}")), /Unknown reusable/);
});

test("recovery distinguishes an active owner from a recycled live process identifier", async () => {
  const root = await fixture();
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true, stdio: "ignore" });
  try {
    const before = await migrationSnapshot(root);
    await assert.rejects(upgradeExistingProject(root, { prepareShell: async stage => {
      await assert.rejects(restoreMigration(root), /still active/);
      await shell(stage);
    }, afterChange: async () => { throw Error("interrupted"); } }), /interrupted/);
    const file = path.join(root, ".editorlm/migrations/active.json");
    const active = JSON.parse(await fs.readFile(file, "utf8"));
    active.pid = child.pid; active.ownerStartedAt = await migrationProcessStart(child.pid!);
    await fs.writeFile(file, JSON.stringify(active));
    await assert.rejects(restoreMigration(root), /Another upgrade process/);
    active.ownerStartedAt = "earlier-process-incarnation";
    await fs.writeFile(file, JSON.stringify(active));
    await restoreMigration(root);
    assert.deepEqual(await migrationSnapshot(root), before);
  } finally { child.kill(); await fs.rm(root, { recursive: true, force: true }); }
});


test("Windows online-only metadata stops upgrade before reading file contents", { skip: process.platform !== "win32" }, async () => {
  const root = await fixture();
  const placeholder = path.join(root, "work/result.md");
  const attributes = async (value: string) => {
    const script = `(Get-Item -LiteralPath '${placeholder.replaceAll("'", "''")}').Attributes = ${value}`;
    await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true });
  };
  try {
    await attributes("0x1000");
    await assert.rejects(upgradeExistingProject(root, { prepareShell: shell }), { code: "project_files_online_only" });
    await assert.rejects(fs.stat(path.join(root, ".editorlm/migrations/active.json")), { code: "ENOENT" });
    await attributes("0x80");
    await upgradeExistingProject(root, { prepareShell: shell });
    assert.equal((await inspectProjectMigration(root)).state, "current");
  } finally { await attributes("0x80"); await fs.rm(root, { recursive: true, force: true }); }
});


test("upgrade aligns exact core dependencies and caches verified selected packages without changing source assets", async () => {
  const root = await fixture(), cache = await fs.mkdtemp(path.join(tmpdir(), "editorlm-upgrade-packages-"));
  try {
    const bundle = currentCapabilityReleases(cache);
    const core = bundle.releases.find(item => item.id === "editorlm.core")!;
    const provider = bundle.releases.find(item => item.id === "provider.codex")!;
    const releases = [core, provider];
    const previous = releases.map(item => ({ ...structuredClone(item), version: "0.9.0", dependencies: item.dependencies.map(dep => ({ ...dep, version: "0.9.0" })) }));
    await write(root, ".editorlm/state/codex-router.sha256", hash("agent"));
    await writeProjectCapabilities(root, { schemaVersion: 1, hosts: ["codex"], enabled: Object.fromEntries(previous.map(item => [item.id, { version: item.version, enabledAt: "2026-01-01" }])), pendingReload: false });
    const calls: unknown[] = [];
    const result = await upgradeExistingProject(root, { prepareShell: stage => prepareMigrationShell(stage, {
      resolve: async requested => {
        calls.push(requested);
        return requested.every(item => item.version) ? { releases: previous, totalBytes: 0 }
          : { releases, envelopes: releases.map(item => bundle.envelopes[bundle.releases.indexOf(item)]), totalBytes: 0 };
      }, authorize: async selected => { assert.deepEqual(selected, releases); },
      asset: async () => { throw Error("No provider installer or assets expected"); },
    }, cache) });
    assert.equal(result.state, "completed");
    assert.deepEqual(calls, [previous.map(({id, version}) => ({id, version})), releases.map(({id}) => ({id}))]);
    const saved = JSON.parse(await fs.readFile(path.join(root, ".editorlm/state/capabilities.json"), "utf8"));
    assert.deepEqual(saved.hosts, ["codex"]);
    assert.equal(saved.enabled[provider.id].version, core.version);
    assert.equal(saved.enabled[provider.id].enabledAt, "2026-01-01");
    const { verifyCachedRelease } = await import("../src/capabilities/trust.js");
    assert.deepEqual(await verifyCachedRelease(cache, provider.id, provider.version, bundle.keys), provider);
    assert.equal(await fs.readFile(path.join(root, "sources/a.md"), "utf8"), "hello");
    assert.equal(await fs.readFile(path.join(root, "work/result.md"), "utf8"), "keep");
  } finally { await fs.rm(root, { recursive: true, force: true }); await fs.rm(cache, { recursive: true, force: true }); }
});

for (const changed of ["source", "ocr", "provider", "handler", "additional", "downgrade"] as const) test(`upgrade refuses ${changed} changes before download or active writes`, async () => {
  const root = await fixture(), cache = await fs.mkdtemp(path.join(tmpdir(), "editorlm-upgrade-guard-"));
  try {
    const bundle = currentCapabilityReleases(cache), core = bundle.releases.find(item => item.id === "editorlm.core")!;
    const provider = structuredClone(bundle.releases.find(item => item.id === "provider.codex")!);
    if (changed === "source" || changed === "ocr" || changed === "handler") {
      provider.id = changed === "ocr" ? "ocr.fra" : "medical.il-disability";
      provider.category = changed === "ocr" ? "ocr-language" : "expertise";
      provider.assets = [{ path: "data", sha256: hash("old"), size: 3 }];
      provider.components = changed === "source" ? [{type:"project-assets",handlerVersion:1,config:{asset:"data",destination:"law/data"}}]
        : changed === "ocr" ? [{type:"ocr-language",handlerVersion:1,config:{asset:"data",language:"fra",locale:"fr"}}]
        : [{type:"node-handler",handlerVersion:1,config:{asset:"data",handler:"medical-source-extractor"}}];
    }
    const previous = [core, provider].map(item => ({ ...structuredClone(item), version: "0.9.0", dependencies: item.dependencies.map(dep => ({ ...dep, version: "0.9.0" })) }));
    const next = [structuredClone(core), structuredClone(provider)];
    if (changed === "source" || changed === "ocr") next[1].assets[0].sha256 = hash("new");
    if (changed === "provider") next[1].components[0].config!.host = "claude-code";
    if (changed === "handler") next[1].components[0].config!.handler = "new-handler";
    if (changed === "additional") next.push({ ...structuredClone(provider), id: "provider.claude-code" });
    if (changed === "downgrade") next[1].version = "0.8.0";
    await writeProjectCapabilities(root, { schemaVersion: 1, hosts: ["codex"], enabled: Object.fromEntries(previous.map(item => [item.id, {version:item.version,enabledAt:"2026-01-01"}])), pendingReload:false });
    const before = await fs.readFile(path.join(root, ".editorlm/state/capabilities.json"), "utf8");
    let authorized = false;
    await assert.rejects(upgradeExistingProject(root, { prepareShell: stage => prepareMigrationShell(stage, {
      resolve: async requested => ({ releases: requested.every(item => item.version) ? previous : next, totalBytes: 0 }),
      authorize: async () => { authorized = true; }, asset: async () => { throw Error("Unexpected download"); },
    }, cache) }));
    assert.equal(authorized, false);
    assert.equal(await fs.readFile(path.join(root, ".editorlm/state/capabilities.json"), "utf8"), before);
    assert.equal((await inspectProjectMigration(root)).state, "upgrade_available");
    await assert.rejects(fs.stat(path.join(root, ".editorlm/migrations/active.json")), {code:"ENOENT"});
  } finally { await fs.rm(root, {recursive:true,force:true}); await fs.rm(cache, {recursive:true,force:true}); }
});


for (const failDownload of [false, true]) test(`signed medical package preparation ${failDownload ? "failure preserves the old project" : "updates the cached handler and retains source bytes"}`, async () => {
  const root = await fixture(), cache = await fs.mkdtemp(path.join(tmpdir(), "editorlm-upgrade-medical-"));
  try {
    const { generateKeyPairSync, sign } = await import("node:crypto");
    const keys = generateKeyPairSync("ed25519"), bundle = currentCapabilityReleases(cache);
    const core = bundle.releases.find(item => item.id === "editorlm.core")!;
    const medical = structuredClone(bundle.releases.find(item => item.id === "medical.il-disability")!);
    const bytes: Record<string,string> = {"DisabilityStatue.html":"reference", "SOURCE_VERSION":"edition", "sourceExtractor.js":"exports.edition = 2;"};
    // This approved historical fixture contains only the original three medical assets.
    medical.components = medical.components.filter(component => component.type !== "project-assets" || Object.hasOwn(bytes, component.config!.asset!));
    medical.assets = Object.entries(bytes).map(([file,text]) => ({path:file,size:Buffer.byteLength(text),sha256:hash(text)}));
    const releases = [core, medical];
    const previous = releases.map(item => ({...structuredClone(item),version:"0.9.0",dependencies:item.dependencies.map(dep=>({...dep,version:"0.9.0"}))}));
    previous[1].assets.find(asset=>asset.path==="sourceExtractor.js")!.sha256=hash("old-handler");
    const envelopes = releases.map(release => { const bytes=Buffer.from(JSON.stringify(release)); return {schemaVersion:1 as const,keyId:release.keyId,payloadBase64:bytes.toString("base64"),sha256:hash(bytes.toString()),signatureBase64:sign(null,bytes,keys.privateKey).toString("base64")}; });
    await write(root,".editorlm/state/codex-router.sha256",hash("agent"));
    await write(root,".editorlm/law/impairment-schedule/DisabilityStatue.html","reference");
    await writeProjectCapabilities(root,{schemaVersion:1,hosts:["codex"],enabled:Object.fromEntries(previous.map(item=>[item.id,{version:item.version,enabledAt:"2026-01-01"}])),pendingReload:false});
    const before=await fs.readFile(path.join(root,".editorlm/state/capabilities.json"),"utf8");
    const run=()=>upgradeExistingProject(root,{prepareShell:stage=>prepareMigrationShell(stage,{
      resolve:async requested=>requested.every(item=>item.version)?{releases:previous,totalBytes:0}:{releases,envelopes,totalBytes:100},authorize:async()=>{},
      asset:async (_release,asset)=>{if(failDownload)throw Error("download interrupted");return new Response(bytes[asset.path]);},
    },cache)});
    if(failDownload){await assert.rejects(run(),/download interrupted/);assert.equal(await fs.readFile(path.join(root,".editorlm/state/capabilities.json"),"utf8"),before);assert.equal((await inspectProjectMigration(root)).state,"upgrade_available");}
    else {
      await run();const {verifyCachedRelease}=await import("../src/capabilities/trust.js");
      const verified=await verifyCachedRelease(cache,medical.id,medical.version,new Map([[medical.keyId,keys.publicKey.export({type:"spki",format:"pem"}).toString()]]));
      assert.deepEqual(verified,medical);
      assert.equal(await fs.readFile(path.join(cache,medical.id,medical.version,"sourceExtractor.js"),"utf8"),bytes["sourceExtractor.js"]);
      const state=JSON.parse(await fs.readFile(path.join(root,".editorlm/state/capabilities.json"),"utf8"));assert.equal(state.enabled[medical.id].version,medical.version);
      assert.deepEqual(state.enabled[medical.id].skills,medical.components.flatMap(component=>component.type==="managed-skills"?component.config!.skills!:[]));
    }
    assert.equal(await fs.readFile(path.join(root,".editorlm/law/impairment-schedule/DisabilityStatue.html"),"utf8"),"reference");
  } finally {await fs.rm(root,{recursive:true,force:true});await fs.rm(cache,{recursive:true,force:true});}
});

test("upgrade journal replacement retries a transient Windows lock and preserves the live file on failure", async t => {
  if (process.platform !== "win32") return;
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-journal-lock-"));
  const target = path.join(root, "journal.json");
  const native = require("node:fs/promises");
  const rename = native.rename;
  const { atomicMigrationWrite } = await import("../src/project/projectMigrationTransaction.js");
  try {
    await fs.writeFile(target, "before");
    let attempts = 0;
    const retry = t.mock.method(native, "rename", async (...args: any[]) => {
      if (++attempts <= 2) throw Object.assign(new Error("locked"), { code: "EPERM" });
      assert.equal(await fs.readFile(target, "utf8"), "before");
      return rename(...args);
    });
    await atomicMigrationWrite(target, Buffer.from("after"));
    retry.mock.restore();
    assert.equal(attempts, 3);
    assert.equal(await fs.readFile(target, "utf8"), "after");
    const failure = t.mock.method(native, "rename", async () => { throw Object.assign(new Error("locked"), { code: "EPERM" }); });
    await assert.rejects(atomicMigrationWrite(target, "lost"), { code: "EPERM" });
    failure.mock.restore();
    assert.equal(await fs.readFile(target, "utf8"), "after");
    assert.deepEqual(await fs.readdir(root), ["journal.json"]);
  } finally { t.mock.restoreAll(); await fs.rm(root, { recursive: true, force: true }); }
});