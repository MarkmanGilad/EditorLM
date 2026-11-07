import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { initializeTestProject } from "./projectFixture.js";
import { registryRelative } from "../src/sources/sourceRegistry.js";
import { estimateProjectSize, isExcludedPath, manifestEntryName, packProject, projectTransferBlockers, readTransferManifest, readProjectArchive, unpackProjectArchive, unpackProject, validateTransferManifest, TransferPackageError } from "../src/project/transfer/package.js";
import { ZipReader, ZipWriter } from "../src/project/transfer/zip.js";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createSourceLifecycle, sourceRevision, type SourceLifecycle } from "../src/shared/sourceState.js";
import { readSourceRegistry, saveSourceRegistry } from "../src/sources/sourceRegistry.js";
import { acquireRegisteredEmbeddingOperations } from "../src/sources/sourceOperationRegistry.js";
import { EmbeddingIndexStore } from "../src/embedding/indexStore.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { EditorLmEmbeddingService, type EmbeddingBridge } from "../src/embedding/embeddingService.js";
import { loadEmbeddableSources } from "../src/embedding/projectCorpus.js";

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "editorlm-transfer-"));
  const documents = path.join(root, "Documents");
  const project = path.join(documents, "Case");
  await fs.mkdir(project, { recursive: true });
  await initializeTestProject(project);
  const write = async (relative: string, content: string | Buffer) => {
    await fs.mkdir(path.join(project, path.dirname(relative)), { recursive: true });
    await fs.writeFile(path.join(project, relative), content);
  };
  await write("sources/report.pdf", Buffer.from("%PDF-1.4 fixture\n".repeat(200)));
  await write("sources/starter/template.md", "# starter\n");
  await write("work/draft.md", "# Draft\n\nText.\n");
  await write(".editorlm/skills/user/my-skill/SKILL.md", "custom skill\n");
  await write(".editorlm/state/account-snapshot.json", "{\"secret\":true}\n");
  await write(".editorlm/tmp/scratch.txt", "temporary\n");
  await write(".editorlm/tools/extract-source.py", "print('managed')\n");
  await write(".editorlm/skills/defaults/plan/SKILL.md", "managed default\n");
  await write(".codex/auth.json", "{\"token\":\"x\"}\n");
  await write(".codex/config.toml", "model = \"x\"\n");
  await fs.mkdir(path.join(project, "work", "empty-folder"), { recursive: true });
  return { root, documents, project, remove: () => fs.rm(root, { recursive: true, force: true }) };
}

async function tree(root: string): Promise<string[]> {
  const result: string[] = [];
  const visit = async (directory: string, prefix: string) => {
    for (const entry of (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { result.push(`${relative}/`); await visit(path.join(directory, entry.name), relative); }
      else result.push(relative);
    }
  };
  await visit(root, "");
  return result;
}

test("exclusion rules cover temporary, managed and per-account material only", () => {
  for (const excluded of [".editorlm/tmp/x", ".editorlm/excluded/a.pdf", ".editorlm/tools/ocr-source.py", ".editorlm/skills/defaults/plan/SKILL.md", ".editorlm/state/account-snapshot.json", ".codex/auth.json"]) assert.equal(isExcludedPath(excluded), true, excluded);
  for (const kept of ["sources/a.pdf", "work/draft.md", ".editorlm/index.sqlite", ".editorlm/state/source-registry.json", ".editorlm/skills/user/x/SKILL.md", ".editorlm/WORK_LOG.md", ".codex/config.toml", ".editorlm/tools-notes.md"]) assert.equal(isExcludedPath(kept), false, kept);
});

test("pack and unpack reproduce the project without excluded files and append a work-log entry", async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await projectTransferBlockers(f.project), []);
    const estimate = await estimateProjectSize(f.project);
    const archive = path.join(f.root, "case.editorlm-project.zip");
    const progress: number[] = [];
    const manifest = await packProject(f.project, archive, { projectName: "Case", editorlmVersion: "2.6.48", senderUserId: "user-1", now: () => new Date("2026-10-08T10:00:00Z"), progress: done => progress.push(done.files) });
    assert.equal(manifest.files, estimate.files);
    assert.equal(manifest.bytes, estimate.bytes);
    assert.equal(progress.at(-1), manifest.files);
    assert.equal(manifest.projectName, "Case");
    assert.equal(manifest.layoutVersion, 2);
    assert.match(manifest.contentSha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(await readTransferManifest(archive), manifest);
    const reader = await ZipReader.open(archive);
    const names = reader.entries.map(entry => entry.name);
    await reader.close();
    assert.ok(names.includes(manifestEntryName));
    assert.ok(names.includes("sources/report.pdf") && names.includes("work/empty-folder/") && names.includes(".editorlm/skills/user/my-skill/SKILL.md") && names.includes(".codex/config.toml"));
    for (const excluded of [".editorlm/tmp/scratch.txt", ".editorlm/tools/extract-source.py", ".editorlm/skills/defaults/plan/SKILL.md", ".editorlm/state/account-snapshot.json", ".codex/auth.json"]) assert.ok(!names.includes(excluded), excluded);
    const target = path.join(f.documents, "Case (copy)");
    const restored = await unpackProject(archive, target, { now: () => new Date("2026-10-09T10:00:00Z"), logEntry: { title: "Project received", lines: ["Done: received.", "Next: continue."] } });
    assert.deepEqual(restored, manifest);
    const originalTree = (await tree(f.project)).filter(item => !isExcludedPath(item.replace(/\/$/, "")) && !item.startsWith(".editorlm/tmp/") && !item.startsWith(".editorlm/tools/") && !item.startsWith(".editorlm/skills/defaults/"));
    const restoredTree = await tree(target);
    assert.deepEqual(restoredTree, originalTree);
    assert.equal(await fs.readFile(path.join(target, "sources", "report.pdf"), "utf8"), await fs.readFile(path.join(f.project, "sources", "report.pdf"), "utf8"));
    const log = await fs.readFile(path.join(target, ".editorlm", "WORK_LOG.md"), "utf8");
    assert.match(log, /### 2026-10-09 — Project received\n\n- Done: received\.\n- Next: continue\.\n$/);
    assert.ok(!(await fs.readdir(f.documents)).some(name => name.includes("importing")), "staging folder must be removed");
    await assert.rejects(unpackProject(archive, target), (error: TransferPackageError) => error.code === "transfer_target_exists");
  } finally { await f.remove(); }
});

test("tampered or foreign packages are refused and leave no partial project", async () => {
  const f = await fixture();
  try {
    const archive = path.join(f.root, "case.zip");
    await packProject(f.project, archive, { projectName: "Case", editorlmVersion: "2.6.48" });
    const bytes = await fs.readFile(archive);
    const marker = Buffer.from("work/draft.md");
    const index = bytes.indexOf(marker);
    const tampered = Buffer.from(bytes);
    tampered[index + marker.length + 3] ^= 0x55; // inside the compressed payload following the local header name
    await fs.writeFile(path.join(f.root, "tampered.zip"), tampered);
    const target = path.join(f.documents, "Tampered");
    await assert.rejects(unpackProject(path.join(f.root, "tampered.zip"), target), (error: Error & { code?: string }) => ["zip_entry_corrupt", "transfer_content_mismatch"].includes(error.code ?? ""));
    assert.deepEqual((await fs.readdir(f.documents)).sort(), ["Case"]);
    await fs.writeFile(path.join(f.root, "plain.zip"), bytes); // same bytes but we will strip the manifest by name check below
    await assert.rejects(unpackProject(path.join(f.root, "not-a-zip.txt"), target));
    await assert.rejects(readTransferManifest(path.join(f.project, "work", "draft.md")));
    assert.throws(() => validateTransferManifest({ format: "other" }), (error: TransferPackageError) => error.code === "transfer_format_unknown");
    assert.throws(() => validateTransferManifest({ format: "editorlm-project-transfer", formatVersion: 2 }), (error: TransferPackageError) => error.code === "transfer_format_version_unsupported");
    assert.throws(() => validateTransferManifest({ format: "editorlm-project-transfer", formatVersion: 1, projectName: "x", editorlmVersion: "1", createdAt: "2026-10-08T00:00:00Z", files: 1, bytes: 1, excluded: [], contentSha256: "nope" }), (error: TransferPackageError) => error.code === "transfer_manifest_invalid");
  } finally { await f.remove(); }
});

test("a saved OCR review queue travels with its corrections and remains pending on import", async () => {
  const f = await fixture();
  try {
    const source = "sources/report.pdf";
    const hash = createHash("sha256").update(await fs.readFile(path.join(f.project, source))).digest("hex");
    const folder = ".editorlm/processed/report/ocr";
    const pending = { reviewStatus: "required", reviewQueuePath: folder + "/review-queue.json", correctionsPath: folder + "/corrections.jsonl" };
    const registry = await readSourceRegistry(f.project);
    registry.sources[source] = { ...createSourceLifecycle(hash), sourceSha256: hash, ocrPending: pending, lastAttempt: { outcome: "review-required" } };
    await fs.writeFile(path.join(f.project, registryRelative), JSON.stringify(registry));
    assert.ok((await projectTransferBlockers(f.project)).includes("processing_in_progress"));
    await fs.mkdir(path.join(f.project, folder), { recursive: true });
    await fs.writeFile(path.join(f.project, pending.reviewQueuePath), '[{"page":2}]');
    await fs.writeFile(path.join(f.project, pending.correctionsPath), "");
    const archive = path.join(f.root, "review.zip");
    const target = path.join(f.documents, "Imported");
    await packProject(f.project, archive, { projectName: "Case", editorlmVersion: "1" });
    await unpackProject(archive, target);
    assert.deepEqual((await readSourceRegistry(target)).sources[source]!.ocrPending, pending);
    assert.equal(await fs.readFile(path.join(target, pending.reviewQueuePath), "utf8"), '[{"page":2}]');
    assert.equal(await fs.readFile(path.join(target, pending.correctionsPath), "utf8"), "");
  } finally { await f.remove(); }
});

test("symbolic links, reserved names and running source processing block packing", async () => {
  const f = await fixture();
  try {
    const registryPath = path.join(f.project, registryRelative);
    const original = await fs.readFile(registryPath, "utf8");
    const registry = JSON.parse(original);
    registry.sources["sources/report.pdf"] = { sourceId: "src-1", extractionRequest: { id: "r1", sourceId: "src-1", versionId: "v1", sourceSha256: "a".repeat(64), requestedAt: "2026-10-08T00:00:00Z", mode: "ocr", languages: ["eng"] } };
    await fs.writeFile(registryPath, JSON.stringify(registry));
    assert.ok((await projectTransferBlockers(f.project)).includes("processing_in_progress"));
    await fs.writeFile(registryPath, original);
    assert.deepEqual(await projectTransferBlockers(f.project), []);
    await fs.writeFile(path.join(f.project, manifestEntryName), "{}");
    await assert.rejects(packProject(f.project, path.join(f.root, "x.zip"), { projectName: "Case", editorlmVersion: "1" }), (error: TransferPackageError) => error.code === "transfer_manifest_name_reserved");
    await fs.rm(path.join(f.project, manifestEntryName));
    await fs.symlink(path.join(f.project, "work"), path.join(f.project, "alias"), process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(packProject(f.project, path.join(f.root, "x.zip"), { projectName: "Case", editorlmVersion: "1" }), (error: TransferPackageError) => error.code === "transfer_symlink_unsupported");
    await assert.rejects(fs.stat(path.join(f.root, "x.zip")));
    assert.deepEqual(await projectTransferBlockers(f.root), ["project_not_initialized"]);
  } finally { await f.remove(); }
});

test("common file/directory prefixes round-trip with one canonical digest order", async () => {
  const f = await fixture();
  try {
    await fs.mkdir(path.join(f.project, "sources", "a"));
    await fs.writeFile(path.join(f.project, "sources", "a", "b.txt"), "inner");
    await fs.writeFile(path.join(f.project, "sources", "a.txt"), "outer");
    const archive = path.join(f.root, "prefix.zip");
    await packProject(f.project, archive, { projectName: "Case", editorlmVersion: "1" });
    const restored = path.join(f.documents, "Restored");
    await unpackProject(archive, restored);
    assert.equal(await fs.readFile(path.join(restored, "sources/a/b.txt"), "utf8"), "inner");
  } finally { await f.remove(); }
});

test("active embedding prevents packing and same-size edits during packing discard the output", async () => {
  const f = await fixture();
  try {
    const source = "sources/a.txt", text = "source", hash = createHash("sha256").update(text).digest("hex");
    await fs.writeFile(path.join(f.project, source), text);
    const registry = await readSourceRegistry(f.project);
    registry.sources[source] = { ...createSourceLifecycle(hash), sourceSha256: hash, format: "text" };
    await saveSourceRegistry(f.project, registry, { reconcileProcessing: false });
    const saved = await fs.readFile(path.join(f.project, registryRelative));
    assert.ok(await acquireRegisteredEmbeddingOperations(f.project, [{ source, revision: sourceRevision(registry.sources[source] as SourceLifecycle) }], { ownerId: "transfer-test", ownerPid: process.pid }));
    assert.ok((await projectTransferBlockers(f.project)).includes("processing_in_progress"));
    const archive = path.join(f.root, "changing.zip");
    await assert.rejects(packProject(f.project, archive, { projectName: "Case", editorlmVersion: "1" }), { code: "processing_in_progress" });
    await fs.writeFile(path.join(f.project, registryRelative), saved);
    let edited = false;
    // Synchronous edit in progress callback guarantees a change between archive entries.
    const syncFs = await import("node:fs");
    await assert.rejects(packProject(f.project, archive, { projectName: "Case", editorlmVersion: "1", progress: () => {
      if (!edited) { edited = true; syncFs.writeFileSync(path.join(f.project, source), "edited"); }
    } }), { code: "transfer_project_changed" });
    await assert.rejects(fs.stat(archive));
  } finally { await f.remove(); }
});

test("SQLite snapshot preserves committed WAL data without copying live sidecars", async () => {
  const f = await fixture();
  let database: DatabaseSync | undefined;
  try {
    const store = new EmbeddingIndexStore(f.project); store.close();
    database = new DatabaseSync(path.join(f.project, ".editorlm/index.sqlite"));
    database.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE transfer_fixture(value TEXT); INSERT INTO transfer_fixture VALUES('committed');");
    const archive = path.join(f.root, "wal.zip");
    await packProject(f.project, archive, { projectName: "Case", editorlmVersion: "1" });
    const restored = path.join(f.documents, "Snapshot");
    await unpackProject(archive, restored);
    const entries = await fs.readdir(path.join(restored, ".editorlm"));
    assert.ok(!entries.includes("index.sqlite-wal") && !entries.includes("index.sqlite-shm"));
    const copy = new DatabaseSync(path.join(restored, ".editorlm/index.sqlite"), { readOnly: true });
    try { assert.equal(copy.prepare("SELECT value FROM transfer_fixture").get()!.value, "committed"); } finally { copy.close(); }
  } finally { database?.close(); await f.remove(); }
});

test("untrusted expansion sizes and incorrect manifest counts fail before extraction", async () => {
  const f = await fixture();
  try {
    const payload = Buffer.alloc(1024 * 1024), payloadFile = path.join(f.root, "payload");
    await fs.writeFile(payloadFile, payload);
    const digest = createHash("sha256").update(`payload.bin\n${createHash("sha256").update(payload).digest("hex")}\n`).digest("hex");
    for (const bytes of [1, 101 * 1024 ** 3]) {
      const manifest = JSON.stringify({ format: "editorlm-project-transfer", formatVersion: 1, projectName: "Case", editorlmVersion: "1", createdAt: new Date().toISOString(), files: 1, bytes, excluded: [], contentSha256: digest });
      const manifestFile = path.join(f.root, "manifest"); await fs.writeFile(manifestFile, manifest);
      const archive = path.join(f.root, "hostile.zip"), writer = await ZipWriter.create(archive);
      await writer.addFile("payload.bin", payloadFile, payload.length, new Date());
      await writer.addFile(manifestEntryName, manifestFile, Buffer.byteLength(manifest), new Date()); await writer.finish();
      const target = path.join(f.documents, "Hostile");
      await assert.rejects(unpackProject(archive, target), { code: bytes === 1 ? "transfer_content_mismatch" : "transfer_expansion_limit" });
      assert.deepEqual(await fs.readdir(f.documents), ["Case"]);
    }
  } finally { await f.remove(); }
});

async function folderZip(project: string, archive: string, prefix = "", extra?: [string, string]) {
  const writer = await ZipWriter.create(archive);
  for (const relative of await tree(project)) {
    if (relative.endsWith("/")) await writer.addDirectory(prefix + relative, new Date());
    else {
      const source = path.join(project, relative), stat = await fs.stat(source);
      await writer.addFile(prefix + relative, source, stat.size, stat.mtime);
    }
  }
  if (extra) {
    const stat = await fs.stat(extra[1]); await writer.addFile(extra[0], extra[1], stat.size, stat.mtime);
  }
  await writer.finish();
}

test("folder and managed ZIP preserve registered canonical locations and avoid re-embedding unchanged sources", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "editorlm-transfer-reuse-"));
  const project = path.join(root, "Original"), source = "sources/transfer.txt";
  const calls: string[][] = [];
  const bridge: EmbeddingBridge = {
    async accountSnapshot() { return {
      schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(),
      accountStatus: "active", allowanceTokens: 100_000, usedTokens: 0, reservedTokens: 0,
      model: "text-embedding-3-large", pricingVersion: "transfer-fixture",
    }; },
    async embed(_project, request) {
      calls.push(request.chunks);
      return { embeddings: request.chunks.map(() => [1, ...Array(3071).fill(0)]),
        usage: { totalTokens: 10, basis: "measured", chargedTokens: 10 } };
    },
  };
  try {
    await fs.mkdir(project); await initializeTestProject(project);
    await fs.writeFile(path.join(project, source), "Synthetic transfer source.\nSecond paragraph with preserved evidence.\n");
    await processBasicTextSource(project, source);
    const service = new EditorLmEmbeddingService(project, bridge);
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([source])).quoteId);
    assert.equal(calls.length, 1);
    const canonical = await loadEmbeddableSources(project, [source]);
    assert.equal(canonical.length, 1);
    const original = new EmbeddingIndexStore(project);
    const vectors = original.allVectors(), generation = original.indexGeneration(); original.close();
    assert.ok(vectors.length > 0 && vectors.every(chunk => chunk.lineStart >= 1 && chunk.lineEnd >= chunk.lineStart));
    const registry = await fs.readFile(path.join(project, registryRelative));
    const index = await fs.readFile(path.join(project, ".editorlm/index.sqlite"));
    for (const format of ["folder", "managed"]) {
      const archive = path.join(root, `${format}.zip`), target = path.join(root, `${format}-copy`);
      if (format === "folder") await folderZip(project, archive, "Original/");
      else await packProject(project, archive, { projectName: "Original", editorlmVersion: "2.6.61" });
      await unpackProjectArchive(archive, target);
      assert.deepEqual(await fs.readFile(path.join(target, registryRelative)), registry);
      const copied = await loadEmbeddableSources(target, [source]);
      assert.equal(copied[0]!.text, canonical[0]!.text);
      assert.deepEqual(copied[0]!.locations, canonical[0]!.locations);
      assert.deepEqual(copied[0]!.sourceRevision, canonical[0]!.sourceRevision);
      assert.equal((await new EditorLmEmbeddingService(target, bridge).maintainSourceEmbedding(source)).status, "skipped");
      assert.equal(calls.length, 1, "import and automatic maintenance must not repeat paid embedding");
      const restored = new EmbeddingIndexStore(target);
      try { assert.deepEqual(restored.allVectors(), vectors); assert.equal(restored.indexGeneration(), generation); }
      finally { restored.close(); }
    }
    assert.deepEqual(await fs.readFile(path.join(project, registryRelative)), registry);
    assert.deepEqual(await fs.readFile(path.join(project, ".editorlm/index.sqlite")), index);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("ordinary folder ZIP imports a root or wrapped old-environment project without credentials or format changes", async () => {
  const f = await fixture();
  try {
    const registry = await fs.readFile(path.join(f.project, registryRelative));
    const source = await fs.readFile(path.join(f.project, "sources/report.pdf"));
    for (const prefix of ["", "Case/"]) {
      const archive = path.join(f.root, prefix ? "wrapped.zip" : "Case.zip");
      await folderZip(f.project, archive, prefix);
      const preview = await readProjectArchive(archive);
      assert.equal(preview.format, "editorlm-folder-zip"); assert.equal(preview.projectName, "Case");
      await assert.rejects(readTransferManifest(archive), { code: "transfer_format_unknown" });
      await assert.rejects(unpackProject(archive, path.join(f.documents, "Strict")), { code: "transfer_format_unknown" });
      const target = path.join(f.documents, prefix ? "Wrapped copy" : "Root copy");
      await unpackProjectArchive(archive, target);
      assert.deepEqual(await fs.readFile(path.join(target, registryRelative)), registry);
      assert.deepEqual(await fs.readFile(path.join(target, "sources/report.pdf")), source);
      assert.equal(await fs.readFile(path.join(target, "work/draft.md"), "utf8"), "# Draft\n\nText.\n");
      assert.equal(await fs.readFile(path.join(target, ".editorlm/skills/user/my-skill/SKILL.md"), "utf8"), "custom skill\n");
      for (const name of [".codex/auth.json", ".editorlm/state/account-snapshot.json", ".editorlm/tmp/scratch.txt"])
        await assert.rejects(fs.stat(path.join(target, name)), { code: "ENOENT" });
      await assert.rejects(unpackProjectArchive(archive, target), { code: "transfer_target_exists" });
    }
    assert.deepEqual(await fs.readFile(path.join(f.project, registryRelative)), registry);
    assert.deepEqual(await fs.readFile(path.join(f.project, "sources/report.pdf")), source);
  } finally { await f.remove(); }
});

test("folder ZIP preserves committed index WAL rows and drops only copied connection sidecars", async () => {
  const f = await fixture(); let database: DatabaseSync | undefined;
  try {
    const store = new EmbeddingIndexStore(f.project); store.close();
    database = new DatabaseSync(path.join(f.project, ".editorlm/index.sqlite"));
    database.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE transfer_fixture(value TEXT); INSERT INTO transfer_fixture VALUES('committed');");
    const archive = path.join(f.root, "wal-folder.zip"), target = path.join(f.documents, "WAL copy");
    await folderZip(f.project, archive, "Case/");
    await unpackProjectArchive(archive, target);
    const copied = new DatabaseSync(path.join(target, ".editorlm/index.sqlite"), { readOnly: true });
    try { assert.equal(copied.prepare("SELECT value FROM transfer_fixture").get()!.value, "committed"); }
    finally { copied.close(); }
    assert.equal(database.prepare("SELECT value FROM transfer_fixture").get()!.value, "committed");
    const entries = await fs.readdir(path.join(target, ".editorlm"));
    assert.ok(!entries.some(name => name.endsWith("-wal") || name.endsWith("-shm") || name.includes(".import-")));
  } finally { database?.close(); await f.remove(); }
});

test("folder import rejects unrelated contents, in-progress processing, corrupt index and invalid package manifests", async () => {
  const f = await fixture();
  try {
    const target = path.join(f.documents, "Rejected"), archive = path.join(f.root, "rejected.zip");
    await folderZip(f.project, archive, "Case/", ["outside.txt", path.join(f.project, "work/draft.md")]);
    await assert.rejects(readProjectArchive(archive), { code: "transfer_format_unknown" });
    const registryFile = path.join(f.project, registryRelative), original = await fs.readFile(registryFile);
    const busy = JSON.parse(original.toString()); busy.sources = { "sources/report.pdf": { ocrPending: {} } };
    await fs.writeFile(registryFile, JSON.stringify(busy));
    await folderZip(f.project, archive);
    await assert.rejects(unpackProjectArchive(archive, target), { code: "processing_in_progress" });
    await fs.writeFile(registryFile, original);
    await fs.writeFile(path.join(f.project, ".editorlm/index.sqlite"), "not a database");
    await folderZip(f.project, archive);
    await assert.rejects(unpackProjectArchive(archive, target));
    await fs.rm(path.join(f.project, ".editorlm/index.sqlite"));
    await fs.writeFile(path.join(f.project, manifestEntryName), "{}");
    await folderZip(f.project, archive);
    await assert.rejects(readProjectArchive(archive), { code: "transfer_format_unknown" });
    assert.deepEqual(await fs.readdir(f.documents), ["Case"]);
  } finally { await f.remove(); }
});

test("ZIP reader refuses symbolic-link attributes instead of importing their link text as source content", async () => {
  const f = await fixture();
  try {
    const archive = path.join(f.root, "link.zip"); await folderZip(f.project, archive);
    const data = await fs.readFile(archive), at = data.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    assert.ok(at >= 0); data.writeUInt32LE((0xa1ff << 16) >>> 0, at + 38); await fs.writeFile(archive, data);
    await assert.rejects(readProjectArchive(archive), { code: "zip_unsupported" });
  } finally { await f.remove(); }
});
