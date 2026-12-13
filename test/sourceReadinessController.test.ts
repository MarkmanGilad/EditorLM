import assert from "node:assert/strict";
import test from "node:test";
import { readFile, mkdir, mkdtemp, rm, writeFile, stat, readdir, rename, utimes } from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { createSourceLifecycle, publishCanonicalRevision, publishDomainState, sourceRevision } from "../src/shared/sourceState.js";
import { directTextCoverage } from "../src/shared/sourceCoverage.js";
import { emptySourceRegistry, type RegistryRecord } from "../src/sources/sourceRegistry.js";
import { sourceFileStamp } from "../src/sources/sourceFileStability.js";
import { EmbeddingIndexStore } from "../src/embedding/indexStore.js";
import { DatabaseSync } from "node:sqlite";

const a = "a".repeat(64), b = "b".repeat(64);
async function harness() {
  const root = await mkdtemp(path.join(os.tmpdir(), "editorlm-feedback-"));
  await mkdir(path.join(root, "sources")); await mkdir(path.join(root, ".editorlm/state"), { recursive: true });
  await writeFile(path.join(root, ".editorlm/PROJECT_MAP.md"), "Dedicated feedback test project");
  const registry = emptySourceRegistry();
  const timers = new Map<number, { delay: number; callback: () => void }>();
  const observations = { scans: 0, stats: 0, renders: 0, locale: "he", now: 1000, timerId: 0, root, disposed: false, events: [] as (string[] | undefined)[], changedFiles: [] as string[] };
  const item = { text: "", tooltip: "", name: "", visible: false, show() { this.visible = true; }, hide() { this.visible = false; }, dispose() { observations.disposed = true; } };
  class EventEmitter { event = () => ({ dispose() {} }); fire(uris?: { fsPath: string }[]) { observations.changedFiles = uris?.map(uri => uri.fsPath) ?? []; observations.events.push(uris?.map(uri => uri.fsPath)); } dispose() {} }
  class FileDecoration { constructor(public badge: string, public tooltip: string, public color: any) {} }
  class ThemeColor { constructor(public id: string) {} }
  const uri = (source = "") => ({ scheme: "file", fsPath: path.join(root, source) });
  const localRequire = createRequire(path.resolve("out/src/ui/sourceReadinessFeedback.js"));
  const compiled = await readFile("out/src/ui/sourceReadinessFeedback.js", "utf8");
  const exports: any = {};
  runInNewContext(compiled, { exports, require: (name: string) => {
    if (name === "vscode") return { EventEmitter, FileDecoration, ThemeColor, Uri: { file: (fsPath: string) => ({ scheme: "file", fsPath }) }, StatusBarAlignment: { Left: 1 },
      RelativePattern: class { constructor(public root: any, public pattern: any) {} },
      window: { registerFileDecorationProvider: () => ({ dispose() {} }), createStatusBarItem: () => item },
      workspace: { findFiles: async () => { observations.scans++; return (await readdir(path.join(root, "sources"))).filter(name => name.endsWith(".txt")).map(name => uri(`sources/${name}`)); } } };
    if (name === "node:fs/promises") return { access: async (...args: any[]) => (await import("node:fs/promises")).access(args[0]),
      stat: async (file: string) => { if (file.startsWith(path.join(root, "sources"))) observations.stats++; return stat(file); } };
    if (name === "../project/projectMigrationGate.js") return { projectMigrationReady: async () => true };
    if (name === "../core/projectLayout.js") return { readProjectLayoutVersion: async () => 2 };
    return localRequire(name);
  }, setTimeout: (callback: () => void, delay: number) => { timers.set(++observations.timerId, { callback, delay }); return observations.timerId; },
    clearTimeout: (id: number) => timers.delete(id), Date: class extends Date { static now() { return observations.now; } } });
  const controller = new exports.SourceReadinessFeedback(() => ({ scheme: "file", fsPath: observations.root }),
    () => observations.locale, () => observations.renders++);
  const save = async () => {
    const store = new EmbeddingIndexStore(root);
    try {
      for (const [source, record] of Object.entries(registry.sources)) if (record.versions.v1.domains.embedding.status === "finished") {
        store.replaceSourceVectors(source, a, [{ id: record.sourceId + "-chunk", sourcePath: source, sourceFingerprint: a,
          ordinal: 0, text: "test", textFingerprint: b, lineStart: 1, lineEnd: 1, sourceLocations: ["line[1]"], inputTokens: 1 }],
          [[1, 0]], sourceRevision(record as any), { kind: "whole_source" });
      }
    } finally { store.close(); }
    controller.changed(uri(".editorlm/index.sqlite"), "change");
    await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify(registry));
  };
  const add = async (name: string, embedded = false) => {
    await writeFile(path.join(root, "sources", name), "test");
    const stats = await stat(path.join(root, "sources", name));
    const record: RegistryRecord = { ...createSourceLifecycle(a), sourceSha256: a, format: "text",
      lastProcessed: { sourceSha256: a, canonicalTextSha256: b, sourceModifiedAtMs: stats.mtimeMs, sourceSizeBytes: stats.size,
        characterCount: 4, coverage: directTextCoverage("text", a, b, null) } };
    publishCanonicalRevision(record as any, sourceRevision(record as any), { canonicalTextSha256: b, locationMapSha256: null,
      locationsSha256: null, parsedTextPath: `sources/${name}` }, { status: "not_required", note: "" });
    if (embedded) publishDomainState(record as any, sourceRevision(record as any), "embedding", { status: "finished", note: "" });
    registry.sources[`sources/${name}`] = record;
    return record;
  };
  const load = async () => { controller.refresh(); await controller.load(); };
  return { root, controller, item, timers, registry, observations, uri, save, add, load,
    close: async () => { controller.dispose(); await rm(root, { recursive: true, force: true }); } };
}

test("native controller preserves icons, refreshes on registry publication, reuses stats and honors locale", async () => {
  const h = await harness();
  try {
    await h.add("ready.txt", true); await h.save(); h.controller.register(); await h.load();
    let decoration = h.controller.provideFileDecoration(h.uri("sources/ready.txt"));
    assert.equal(decoration.badge, "●"); assert.equal(decoration.color.id, "editorlm.source.green");
    assert.match(decoration.tooltip, /הטמעה: מעודכנת/);
    const scanned = h.observations.scans, stats = h.observations.stats;
    h.registry.sources["sources/ready.txt"].versions.v1.domains.embedding.status = "pending";
    await h.save(); h.controller.changed(h.uri(".editorlm/state/source-registry.json"), "change"); await h.load();
    decoration = h.controller.provideFileDecoration(h.uri("sources/ready.txt"));
    assert.equal(decoration.color.id, "editorlm.source.blue");
    assert.equal(h.observations.scans, scanned); assert.equal(h.observations.stats, stats);
    h.observations.locale = "en"; h.controller.localeChanged();
    assert.match(h.controller.provideFileDecoration(h.uri("sources/ready.txt")).tooltip, /Embedding: Waiting/);
    assert.equal(h.controller.provideFileDecoration(h.uri("work/draft.md")), undefined);
    assert.equal(h.controller.provideFileDecoration(h.uri("sources/templates/test.txt")), undefined);
    assert.equal(h.controller.batch.size, 0, "Startup must not replay historical notifications");
  } finally { await h.close(); }
  assert.equal(h.observations.disposed, true); assert.equal(h.timers.size, 0);
});

test("50 added documents produce one start and one honest completion summary without rescanning", async () => {
  const h = await harness();
  try {
    await h.save(); h.controller.register(); await h.load();
    const baseline = h.observations.scans;
    for (let n = 0; n < 50; n++) {
      await h.add(`source-${n}.txt`);
      h.controller.changed(h.uri(`sources/source-${n}.txt`), "create");
    }
    await h.save(); await h.load();
    assert.equal(h.controller.batch.size, 50);
    assert.equal(h.observations.scans, baseline);
    const callback = h.timers.get(h.controller.batchTimer)!.callback;
    callback(); assert.equal(h.controller.notice.finished, false); assert.equal(h.controller.notice.count, 50);
    for (const record of Object.values(h.registry.sources)) record.versions.v1.domains.embedding.status = "finished";
    h.registry.sources["sources/source-49.txt"].versions.v1.domains.embedding.status = "failed";
    await h.save(); h.controller.changed(h.uri(".editorlm/state/source-registry.json"), "change"); await h.load();
    assert.equal(h.controller.notice.finished, true); assert.equal(h.controller.notice.count, 50);
    assert.equal(h.controller.summary.failed, 1);
    assert.match(h.item.text, /1 תקלות/);
    assert.equal(h.controller.batch.size, 0);
    const notice = h.controller.notice;
    await h.load(); assert.equal(h.controller.notice, notice, "Same completed state does not create another notice");
    h.timers.get(h.controller.noticeTimer)!.callback(); assert.equal(h.controller.notice, undefined);
  } finally { await h.close(); }
});

test("new files clear the previous completion notice before the next batch begins", async () => {
  const h = await harness();
  try {
    await h.save(); h.controller.register(); await h.load();
    await h.add("done.txt", true); await h.save();
    h.controller.changed(h.uri("sources/done.txt"), "create"); await h.load();
    h.timers.get(h.controller.batchTimer)!.callback();
    assert.equal(h.controller.notice.finished, true);
    const previousTimer = h.controller.noticeTimer;
    await h.add("next.txt");
    h.controller.changed(h.uri("sources/next.txt"), "create");
    assert.equal(h.controller.notice, undefined);
    assert.equal(h.timers.has(previousTimer), false);
    assert.doesNotMatch(h.item.text, /הסתיים|work finished/);
    await h.save(); await h.load(); h.timers.get(h.controller.batchTimer)!.callback();
    assert.equal(h.controller.notice.finished, false);
  } finally { await h.close(); }
});

test("an atomic replacement with identical size and timestamp cannot regain stale green status", async () => {
  const h = await harness();
  try {
    const name = "sources/sync.txt", file = path.join(h.root, name), replacement = path.join(h.root, "copy");
    const record = await h.add("sync.txt", true);
    const stamp = 1700000000;
    await utimes(file, stamp, stamp);
    record.lastProcessed!.sourceModifiedAtMs = stamp * 1000;
    record.sourceFileStamp = sourceFileStamp(await stat(file));
    await h.save(); h.controller.register(); await h.load();
    assert.equal(h.controller.summary.embedded, 1);
    await writeFile(replacement, "edit"); await utimes(replacement, stamp, stamp); await rename(replacement, file);
    h.controller.changed(h.uri(name), "change"); await h.load();
    assert.equal(h.controller.summary.textAvailable, 0);
    assert.equal(h.controller.summary.embedded, 0);
    assert.equal(h.controller.summary.processing, 1);
    // A fresh publication can also arrive after a second missed file event.
    await writeFile(replacement, "test"); await utimes(replacement, stamp, stamp); await rename(replacement, file);
    record.sourceFileStamp = sourceFileStamp(await stat(file));
    await h.save(); h.controller.changed(h.uri(".editorlm/state/source-registry.json"), "change"); await h.load();
    assert.equal(h.controller.summary.embedded, 1);
    const reads = h.observations.stats;
    await h.load();
    assert.equal(h.observations.stats, reads);
  } finally { await h.close(); }
});

test("unreadable registry preserves counts, changes every dot to unknown and recovers", async () => {
  const h = await harness();
  try {
    await h.add("ready.txt", true); await h.save(); h.controller.register(); await h.load();
    await writeFile(path.join(h.root, ".editorlm/state/source-registry.json"), "{broken");
    await h.load();
    assert.equal(h.controller.summary.total, 1); assert.equal(h.controller.summary.unavailable, true);
    assert.equal(h.controller.provideFileDecoration(h.uri("sources/ready.txt")).color.id, "editorlm.source.gray");
    assert.match(h.item.text, /לא ניתן לקרוא/);
    assert.equal(await readFile(path.join(h.root, ".editorlm/state/source-registry.json"), "utf8"), "{broken", "No repair or reset during display");
    await h.save(); await h.load(); assert.equal(h.controller.summary.unavailable, undefined);
    assert.equal(h.controller.provideFileDecoration(h.uri("sources/ready.txt")).color.id, "editorlm.source.green");
  } finally { await h.close(); }
});

test("deleted index removes current embedding without rewriting registry or recreating index", async () => {
  const h = await harness();
  try {
    await h.add("ready.txt", true); await h.save(); h.controller.register(); await h.load();
    const before = await readFile(path.join(h.root, ".editorlm/state/source-registry.json"), "utf8");
    await rm(path.join(h.root, ".editorlm/index.sqlite"));
    h.controller.changed(h.uri(".editorlm/index.sqlite"), "delete"); await h.load();
    assert.equal(h.controller.summary.embedded, 0);
    assert.equal(h.controller.provideFileDecoration(h.uri("sources/ready.txt")).color.id, "editorlm.source.blue");
    assert.equal(await readFile(path.join(h.root, ".editorlm/state/source-registry.json"), "utf8"), before);
    await assert.rejects(stat(path.join(h.root, ".editorlm/index.sqlite")), { code: "ENOENT" });
  } finally { await h.close(); }
});

test("editing an original clears a green dot immediately and removes its stale text and embedding counts", async () => {
  const h = await harness();
  try {
    await h.add("ready.txt", true); await h.save(); h.controller.register(); await h.load();
    await writeFile(path.join(h.root, "sources/ready.txt"), "changed original bytes");
    h.controller.changed(h.uri("sources/ready.txt"), "change");
    assert.equal(h.controller.provideFileDecoration(h.uri("sources/ready.txt")).color.id, "editorlm.source.gray");
    await h.load();
    assert.equal(h.controller.summary.textAvailable, 0); assert.equal(h.controller.summary.embedded, 0);
    assert.equal(h.controller.provideFileDecoration(h.uri("sources/ready.txt")).color.id, "editorlm.source.gray");
  } finally { await h.close(); }
});

test("read-only index metadata reports partial scope and missing vectors while preserving accepted existing chunkers", async () => {
  const h = await harness();
  try {
    const record = await h.add("ready.txt", true); await h.save();
    const target = path.join(h.root, ".editorlm/index.sqlite");
    const database = new DatabaseSync(target);
    database.prepare("UPDATE metadata SET value='large-passages-v0' WHERE key=?").run(`chunker_version:${record.sourceId}`);
    database.close();
    const before = await readFile(target);
    let store = new EmbeddingIndexStore(h.root, true);
    try { assert.equal(store.sourceReadinessMetadata()[0].complete, true); }
    finally { store.close(); }
    assert.deepEqual(await readFile(target), before, "Display metadata reads must not change the database");
    const partial = new DatabaseSync(target);
    partial.prepare("UPDATE sources SET embedding_scope_json=?").run(JSON.stringify({ kind: "source_locations", versionId: "v1", locations: ["line[1]"] }));
    partial.close();
    store = new EmbeddingIndexStore(h.root, true);
    try { assert.equal(store.sourceReadinessMetadata()[0].complete, false); }
    finally { store.close(); }
    const missing = new DatabaseSync(target);
    missing.prepare("UPDATE sources SET embedding_scope_json=NULL").run();
    missing.prepare("DELETE FROM vectors").run(); missing.close();
    store = new EmbeddingIndexStore(h.root, true);
    try { assert.equal(store.sourceReadinessMetadata()[0].complete, false); }
    finally { store.close(); }
  } finally { await h.close(); }
});


test("missed atomic registry publication refreshes text availability without scanning sources", async () => {
  const h = await harness();
  try {
    const record = await h.add("scan.txt");
    record.versions.v1.domains.extraction.status = "processing";
    await h.save(); h.controller.register(); await h.load();
    const tick = async () => {
      const id = h.controller.reconcileTimer;
      const timer = h.timers.get(id);
      assert.ok(timer, "Registered controller must reconcile missed file events");
      h.timers.delete(id); await timer.callback(); await h.controller.load();
    };
    await tick();
    assert.equal(h.controller.summary.textAvailable, 0);
    const scanned = h.observations.scans, stats = h.observations.stats;
    record.versions.v1.domains.extraction.status = "finished";
    const target = path.join(h.root, ".editorlm/state/source-registry.json");
    await writeFile(target + ".next", JSON.stringify(h.registry)); await rename(target + ".next", target);
    // No watcher event is delivered, matching the stale live hover regression.
    await tick();
    assert.equal(h.controller.summary.textAvailable, 1);
    assert.match(h.controller.provideFileDecoration(h.uri("sources/scan.txt")).tooltip, /הטקסט זמין/);
    assert.equal(h.observations.scans, scanned); assert.equal(h.observations.stats, stats);
    const renders = h.observations.renders;
    await tick(); assert.equal(h.observations.renders, renders, "Unchanged metadata must not reload or render");
  } finally { await h.close(); }
  assert.equal(h.timers.size, 0);
});


test("conversion uses a stable badge and readable hover without animation refresh events", async () => {
  const h = await harness();
  try {
    const pending = await h.add("scan.txt");
    pending.versions.v1.domains.extraction.status = "processing";
    const ready = await h.add("ready.txt");
    ready.versions.v1.domains.embedding.status = "processing";
    await h.save(); h.controller.register(); await h.load();
    const first = h.controller.provideFileDecoration(h.uri("sources/scan.txt")).badge;
    assert.notEqual(first, "●");
    assert.equal(h.controller.provideFileDecoration(h.uri("sources/ready.txt")).badge, "●");
    assert.equal(h.controller.provideFileDecoration(h.uri("sources")).badge, "●");
    const decorationBefore = h.controller.provideFileDecoration(h.uri("sources/scan.txt"));
    assert.match(decorationBefore.tooltip, /עיבוד טקסטואלי: מתבצע/);
    assert.ok([...h.timers.values()].every(timer => timer.delay !== 250), "No animation timer may invalidate native hover");
    for (let frame = 0; frame < 12; frame++) {
      const current = h.controller.provideFileDecoration(h.uri("sources/scan.txt"));
      assert.equal(current.badge, first);
      assert.equal(current.tooltip, decorationBefore.tooltip);
    }
    pending.versions.v1.domains.extraction.status = "finished";
    Object.assign(pending.lastProcessed!, { ocrReviewStatus: "required", ocrRequiredReviewCount: 1, ocrReviewPendingCount: 1, ocrUnresolvedCount: 0 });
    await h.save(); await h.load();
    const decoration = h.controller.provideFileDecoration(h.uri("sources/scan.txt"));
    assert.equal(decoration.badge, "●"); assert.equal(decoration.color.id, "editorlm.source.orange");
    assert.notEqual(h.controller.provideFileDecoration(h.uri("sources/scan.txt"))?.badge, "◜");
  } finally { await h.close(); }
  assert.equal(h.timers.size, 0);
});

test("conversion failure, unreadable status and workspace switch remove the animated badge", async () => {
  const h = await harness();
  try {
    const record = await h.add("scan.txt");
    record.versions.v1.domains.extraction.status = "pending";
    await h.save(); h.controller.register(); await h.load();
    assert.equal(h.controller.provideFileDecoration(h.uri("sources/scan.txt")).badge, "◜");
    record.versions.v1.domains.extraction.status = "failed";
    await h.save(); await h.load();
    assert.notEqual(h.controller.provideFileDecoration(h.uri("sources/scan.txt"))?.badge, "◜");
    assert.equal(h.controller.provideFileDecoration(h.uri("sources/scan.txt")).color.id, "editorlm.source.red");
    record.versions.v1.domains.extraction.status = "processing";
    await h.save(); await h.load(); assert.equal(h.controller.provideFileDecoration(h.uri("sources/scan.txt")).badge, "◜");
    await writeFile(path.join(h.root, ".editorlm/state/source-registry.json"), "{");
    await h.load(); assert.notEqual(h.controller.provideFileDecoration(h.uri("sources/scan.txt"))?.badge, "◜");
    await h.save(); await h.load(); assert.equal(h.controller.provideFileDecoration(h.uri("sources/scan.txt")).badge, "◜");
    h.controller.workspaceChanged(); assert.notEqual(h.controller.provideFileDecoration(h.uri("sources/scan.txt"))?.badge, "◜");
  } finally { await h.close(); }
  assert.equal(h.timers.size, 0);
});


test("heartbeat refresh preserves hover and publishes only visible row and count changes", async () => {
  const h = await harness();
  try {
    const scan = await h.add("scan.txt"), other = await h.add("other.txt");
    scan.versions.v1.domains.extraction.status = "processing";
    scan.extractionRequest = {id:"test-request",sourceId:scan.sourceId,versionId:"v1",sourceSha256:a,
      requestedAt:new Date().toISOString(),mode:"ocr",languages:["eng"]};
    await h.save(); h.controller.register(); await h.load();
    const initial = h.controller.provideFileDecoration(h.uri("sources/scan.txt")).tooltip;
    const events = h.observations.events.length, renders = h.observations.renders;
    for (let i=0; i<5; i++) {
      scan.versions.v1.domains.extraction.status = i%2 ? "processing" : "pending";
      scan.versions.v1.domains.extraction.note = `internal poll ${i}`;
      await h.save(); h.controller.changed(h.uri(".editorlm/state/source-registry.json"),"change"); await h.load();
      assert.equal(h.controller.provideFileDecoration(h.uri("sources/scan.txt")).tooltip,initial);
    }
    assert.equal(h.observations.events.length,events);
    assert.equal(h.observations.renders,renders);
    other.versions.v1.domains.embedding.status="failed";
    await h.save();await h.load();
    assert.ok(h.observations.changedFiles.includes(h.uri("sources/other.txt").fsPath));
    assert.ok(!h.observations.changedFiles.includes(h.uri("sources/scan.txt").fsPath));
    delete scan.extractionRequest;scan.versions.v1.domains.extraction.status="finished";
    await h.save();await h.load();
    assert.ok(h.observations.changedFiles.includes(h.uri("sources/scan.txt").fsPath));
    assert.match(h.controller.provideFileDecoration(h.uri("sources/scan.txt")).tooltip,/הטקסט זמין/);
    assert.ok(h.observations.events.every(event=>event!==undefined));
  } finally {await h.close();}
});
