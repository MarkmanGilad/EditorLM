import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { collectUsage } from "../src/usage/usageCollector.js";
import { ensureProjectIdentity, identityName, locationHash, locationWindows, migrateLegacyHistoryStart, observeLocation, type LocationWindow } from "../src/usage/projectIdentity.js";
import { hash, parseUsage } from "../src/usage/usageRecords.js";
import { usageCacheKey } from "../src/usage/usageService.js";
import { restoreEditorLmWorkflowDefaults } from "../src/project/projectInitializer.js";
import { initializeTestProject as initializeProject } from "./projectFixture.js";

const oldTime = "2020-01-01T00:00:00Z";
const jsonl = (...values: unknown[]) => values.map(v => JSON.stringify(v) + "\n").join("");
const claude = (cwd: string, id: string, timestamp: string) => ({ type: "assistant", cwd, timestamp,
  message: { id, model: "test", usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 } } });
function fixture(t: any) {
  const temp = fs.mkdtempSync(path.join(tmpdir(), "editorlm-identity-test-")), root = path.join(temp, "case"), logs = path.join(temp, "logs");
  fs.mkdirSync(path.join(root, ".editorlm"), { recursive: true }); fs.mkdirSync(logs);
  fs.writeFileSync(path.join(root, ".editorlm", "PROJECT_MAP.md"), "fixture");
  fs.mkdirSync(path.join(root, ".editorlm/state"), { recursive: true });
  fs.writeFileSync(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify({ schemaVersion: 2, sources: {}, deletedSources: {}, approvals: {}, unresolvedIdentities: {} }));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  return { root, temp, logs, file: path.join(logs, "history.jsonl"),
    options: { projectRoot: root, codexRoots: [] as string[], claudeRoots: [logs], timeZone: "UTC" } };
}
function seedIdentity(root: string) {
  const value = { ...ensureProjectIdentity(root), createdAt: oldTime };
  fs.writeFileSync(path.join(root, ".editorlm", identityName), JSON.stringify(value));
  return value;
}

test("reopening is one persistent identity and usage is bound to it without double counting", t => {
  const f = fixture(t), identity = seedIdentity(f.root);
  const before = fs.readFileSync(path.join(f.root, ".editorlm", identityName));
  fs.writeFileSync(f.file, jsonl(claude(f.root, "one", "2021-01-01T00:00:00Z")));
  for (let i = 0; i < 3; i++) {
    const result = collectUsage(f.options);
    assert.equal(result.projectId, identity.id); assert.equal(result.totals[0].total, 100);
  }
  assert.deepEqual(fs.readFileSync(path.join(f.root, ".editorlm", identityName)), before);
});

test("deleting and recreating the same folder creates a new project and excludes both agents' old history", t => {
  const f = fixture(t), first = seedIdentity(f.root), prior = "2021-01-01T00:00:00Z";
  fs.writeFileSync(f.file, jsonl(claude(f.root, "old", prior)));
  assert.equal(collectUsage(f.options).totals[0].total, 100);
  const oldKey = usageCacheKey(f.root);
  fs.rmSync(f.root, { recursive: true }); fs.mkdirSync(path.join(f.root, ".editorlm"), { recursive: true });
  fs.writeFileSync(path.join(f.root, ".editorlm", "PROJECT_MAP.md"), "new project");
  const second = ensureProjectIdentity(f.root), next = new Date(Date.parse(second.createdAt) + 1000).toISOString();
  assert.notEqual(second.id, first.id); assert.notEqual(usageCacheKey(f.root), oldKey);
  fs.appendFileSync(f.file, jsonl(claude(f.root, "new", next)));
  const counter = (timestamp: string, total: number) => ({ type: "event_msg", timestamp, payload: { type: "token_count", info: {
    total_token_usage: { input_tokens: total, cached_input_tokens: 0, output_tokens: 0, total_tokens: total },
    last_token_usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 0, total_tokens: 10 },
  } } });
  const codexLogs = path.join(f.temp, "codex"); fs.mkdirSync(codexLogs);
  fs.writeFileSync(path.join(codexLogs, "history.jsonl"), jsonl(
    { type: "session_meta", payload: { cwd: f.root, id: "session" } }, counter(prior, 10), counter(next, 20)));
  const result = collectUsage({ ...f.options, codexRoots: [codexLogs] });
  assert.equal(result.projectId, second.id);
  assert.equal(result.agentTotals.find(r => r.agent === "Claude")?.total, 100);
  assert.equal(result.agentTotals.find(r => r.agent === "Codex")?.total, 10);
  assert.ok(result.warnings.some(w => /pre-identity/.test(w)));
});

test("moving and restoring a backup retain identity and counts, not usage from the reused old location", t => {
  const f = fixture(t), identity = seedIdentity(f.root);
  fs.writeFileSync(f.file, jsonl(claude(f.root, "old-own", "2021-01-01T00:00:00Z")));
  assert.equal(collectUsage(f.options).totals[0].total, 100);
  const moved = path.join(f.temp, "renamed"); fs.renameSync(f.root, moved);
  const options = { ...f.options, projectRoot: moved };
  assert.equal(collectUsage(options).projectId, identity.id);
  const next = new Date(Date.now() + 1000).toISOString();
  fs.appendFileSync(f.file, jsonl(claude(f.root, "old-path-other-project", next), claude(moved, "new-own", next)));
  const result = collectUsage(options);
  assert.equal(result.totals[0].total, 200); assert.equal(result.projectId, identity.id);
  const backup = path.join(f.temp, "backup"); fs.cpSync(moved, backup, { recursive: true });
  fs.rmSync(moved, { recursive: true }); fs.cpSync(backup, moved, { recursive: true });
  assert.equal(collectUsage(options).totals[0].total, 200);
  assert.equal(collectUsage(options).projectId, identity.id);
});

test("legacy ledger migration preserves measurements and labels earlier path-only attribution", t => {
  const f = fixture(t); seedIdentity(f.root);
  fs.writeFileSync(f.file, jsonl(claude(f.root, "old", "2021-01-01T00:00:00Z")));
  collectUsage(f.options);
  const db = new DatabaseSync(path.join(f.root, ".editorlm", "usage.sqlite"));
  db.exec("DELETE FROM metadata WHERE key IN ('projectId','locations')"); db.close();
  fs.unlinkSync(path.join(f.root, ".editorlm", identityName));
  fs.appendFileSync(f.file, jsonl(claude(f.root, "ambiguous-old", "2021-01-02T00:00:00Z")));
  const result = collectUsage(f.options);
  assert.equal(result.totals[0].total, 100);
  assert.ok(result.warnings.some(w => /Legacy agent totals/.test(w)));
  assert.ok(result.warnings.some(w => /pre-identity/.test(w)));
});

test("a mismatched identity cannot merge another ledger or silently replace the ID", t => {
  const f = fixture(t); seedIdentity(f.root); collectUsage(f.options);
  fs.unlinkSync(path.join(f.root, ".editorlm", identityName));
  const replacement = ensureProjectIdentity(f.root);
  assert.throws(() => collectUsage(f.options), /another project identity/);
  assert.equal(ensureProjectIdentity(f.root).id, replacement.id);
});

test("invalid identity is not overwritten; storage errors do not fail project setup", async t => {
  const f = fixture(t), file = path.join(f.root, ".editorlm", identityName);
  fs.writeFileSync(file, "damaged");
  assert.throws(() => ensureProjectIdentity(f.root));
  await initializeProject(f.root, { conversation: "English", artifact: "English" });
  assert.equal(fs.readFileSync(file, "utf8"), "damaged");
});

test("initialization, settings reinstall and restore never regenerate an existing project identity", async t => {
  const f = fixture(t);
  await initializeProject(f.root, { conversation: "English", artifact: "English" });
  const identity = ensureProjectIdentity(f.root);
  await initializeProject(f.root, { conversation: "Hebrew", artifact: "Hebrew" });
  await restoreEditorLmWorkflowDefaults(f.root);
  assert.deepEqual(ensureProjectIdentity(f.root), identity);
});

test("hashed location windows handle repeated moves, subfolders and unknown move gaps conservatively", t => {
  const f = fixture(t), identity = seedIdentity(f.root), moved = path.join(f.temp, "moved"), locations: LocationWindow[] = [];
  observeLocation(locations, identity, f.root, "2021-01-01T00:00:00Z");
  observeLocation(locations, identity, moved, "2021-03-01T00:00:00Z");
  observeLocation(locations, identity, f.root, "2021-05-01T00:00:00Z");
  assert.equal(locations[0].until, "2021-01-01T00:00:00Z");
  assert.equal(locations[1].until, "2021-03-01T00:00:00Z");
  assert.equal(locationWindows(path.join(f.root, "sub"), locations).length, 2);
  assert.equal(locationWindows(f.root + "-other", locations).length, 0);
  assert.equal(locations[2].root, locationHash(f.root));
  assert.doesNotMatch(JSON.stringify(locations), /case|moved/);
});

test("restoring an old backup at the same path does not claim intervening usage by its replacement", t => {
  const f = fixture(t), identity = seedIdentity(f.root);
  fs.writeFileSync(f.file, jsonl(claude(f.root, "own", "2021-01-01T00:00:00Z")));
  collectUsage(f.options);
  const backup = path.join(f.temp, "backup"); fs.cpSync(f.root, backup, { recursive: true });
  // Bound the backup's last observation deterministically; its directory is later recreated.
  const db = new DatabaseSync(path.join(backup, ".editorlm", "usage.sqlite"));
  const windows: LocationWindow[] = JSON.parse((db.prepare("SELECT value FROM metadata WHERE key='locations'").get() as {value: string}).value);
  windows[0].lastSeen = "2021-01-02T00:00:00Z";
  db.prepare("UPDATE metadata SET value=? WHERE key='locations'").run(JSON.stringify(windows)); db.close();
  fs.rmSync(f.root, { recursive: true }); fs.mkdirSync(path.join(f.root, ".editorlm"), { recursive: true });
  assert.notEqual(ensureProjectIdentity(f.root).id, identity.id);
  fs.appendFileSync(f.file, jsonl(claude(f.root, "replacement", "2021-02-01T00:00:00Z")));
  fs.rmSync(f.root, { recursive: true }); fs.cpSync(backup, f.root, { recursive: true });
  const result = collectUsage(f.options);
  assert.equal(result.projectId, identity.id); assert.equal(result.totals[0].total, 100);
  assert.ok(result.warnings.some(w => /unobserved-location/.test(w)));
});

test("restoring only an identity without its ledger cannot infer the missing location history", t => {
  const f = fixture(t), identity = seedIdentity(f.root);
  fs.writeFileSync(f.file, jsonl(claude(f.root, "ambiguous", "2021-01-01T00:00:00Z")));
  fs.rmSync(f.root, { recursive: true }); fs.mkdirSync(path.join(f.root, ".editorlm"), { recursive: true });
  fs.writeFileSync(path.join(f.root, ".editorlm", "PROJECT_MAP.md"), "restored");
  fs.writeFileSync(path.join(f.root, ".editorlm", identityName), JSON.stringify(identity));
  const result = collectUsage(f.options);
  assert.equal(result.projectId, identity.id); assert.equal(result.totals.length, 0);
  assert.ok(result.warnings.some(w => /unobserved-location/.test(w)));
});

test("identity creation during first collection does not defeat worker coalescing", async t => {
  const f = fixture(t), workers: EventEmitter[] = [];
  class FakeWorker extends EventEmitter {
    constructor() { super(); workers.push(this); }
    terminate() { return Promise.resolve(0); }
  }
  const exports: any = {};
  runInNewContext(fs.readFileSync(path.resolve("out/src/usage/usageService.js"), "utf8"), {
    exports, __dirname: path.resolve("out/src/usage"), process, setTimeout, clearTimeout, setInterval, clearInterval,
    require: (name: string) => name === "../ui/accountStorage.js" ? { accountStorageData: async () => undefined } : name === "node:worker_threads" ? { Worker: FakeWorker } : name === "../project/projectMigrationGate.js" ? { projectMigrationReady: async () => true } : require(name),
  });
  const first = exports.refreshProjectUsage(f.root);
  ensureProjectIdentity(f.root); // Simulates the first worker creating the marker.
  const second = exports.refreshProjectUsage(f.root);
  await Promise.resolve(); // Admission is read before starting a worker.
  assert.equal(workers.length, 1); assert.equal(second, first);
  workers[0].emit("message", { error: "fixture result" });
  assert.equal((await first).error, "fixture result");
});

test("2.0.20 upgrade recovers skipped Codex since folder creation, preserves Claude and resumes without duplicates", async t => {
  const f = fixture(t), birth = fs.lstatSync(f.root).birthtimeMs;
  fs.writeFileSync(path.join(f.root, ".editorlm", "usage.sqlite"), "");
  await new Promise(resolve => setTimeout(resolve, 20));
  const identity = ensureProjectIdentity(f.root), time = new Date(Date.parse(identity.createdAt) - 1).toISOString();
  const beforeFolder = new Date(Math.floor(birth) - 1000).toISOString();
  const windows: LocationWindow[] = [{ root: identity.origin, directory: identity.directory, from: identity.createdAt, lastSeen: identity.createdAt }];
  const codexDir = path.join(f.temp, "codex"); fs.mkdirSync(codexDir);
  const codexFile = path.join(codexDir, "history.jsonl");
  const counter = (timestamp: string, input: number, last: number) => ({ type: "event_msg", timestamp, payload: { type: "token_count", info: {
    total_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 0, total_tokens: input },
    last_token_usage: { input_tokens: last, cached_input_tokens: 0, output_tokens: 0, total_tokens: last },
  } } });
  fs.writeFileSync(codexFile, jsonl({ type: "session_meta", payload: { cwd: f.root, id: "session" } },
    { type: "turn_context", payload: { cwd: f.root, model: "codex-test" } }, counter(beforeFolder, 10, 10), counter(time, 30, 20)));
  const existing = parseUsage(claude(f.root, "already-imported", time), "Claude", f.root, {}, () => {})!;
  fs.writeFileSync(f.file, jsonl(claude(f.root, "previous-folder", beforeFolder), claude(f.root, "already-imported", time)));
  // Reproduce the released ledger: Claude saved, Codex skipped and its cursor at EOF.
  const db = new DatabaseSync(path.join(f.root, ".editorlm", "usage.sqlite"));
  db.exec(`CREATE TABLE events(id TEXT PRIMARY KEY,agent TEXT,model TEXT,timestamp TEXT,input INTEGER,output INTEGER,cacheRead INTEGER,cacheWrite INTEGER,total INTEGER);
    CREATE TABLE cursors(id TEXT PRIMARY KEY,offset INTEGER,identity TEXT,state TEXT);
    CREATE TABLE notes(message TEXT PRIMARY KEY); CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT); PRAGMA user_version=1;`);
  db.prepare("INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?)").run(existing.id, existing.agent, existing.model, existing.timestamp, existing.input, existing.output, existing.cacheRead, existing.cacheWrite, existing.total);
  db.prepare("INSERT INTO metadata VALUES('projectId',?)").run(identity.id);
  db.prepare("INSERT INTO metadata VALUES('locations',?)").run(JSON.stringify(windows));
  const stat = fs.statSync(codexFile);
  db.prepare("INSERT INTO cursors VALUES(?,?,?,?)").run(hash(codexFile), stat.size, `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`, "{}"); db.close();
  const originalIdentity = fs.readFileSync(path.join(f.root, ".editorlm", identityName)), originalLog = fs.readFileSync(codexFile);
  const options = { ...f.options, codexRoots: [codexDir] };
  const first = collectUsage({ ...options, maxBytes: 0 }); // Boundary persists even before a bounded import can run.
  assert.equal(first.agentTotals.find(r => r.agent === "Claude")?.total, 100);
  const result = collectUsage(options);
  assert.equal(result.projectId, identity.id);
  assert.equal(result.agentTotals.find(r => r.agent === "Codex")?.total, 20);
  assert.equal(result.agentTotals.find(r => r.agent === "Claude")?.total, 100);
  assert.deepEqual(collectUsage(options).totals, result.totals);
  assert.deepEqual(fs.readFileSync(path.join(f.root, ".editorlm", identityName)), originalIdentity);
  assert.deepEqual(fs.readFileSync(codexFile), originalLog);
  const check = new DatabaseSync(path.join(f.root, ".editorlm", "usage.sqlite"), { readOnly: true });
  const migration = JSON.parse((check.prepare("SELECT value FROM metadata WHERE key='historyStartMigration'").get() as { value: string }).value);
  check.close();
  assert.equal(migration.from, new Date(Math.ceil(birth)).toISOString());
});

test("legacy backfill is not applied to a moved, restored or already migrated location", async t => {
  const f = fixture(t); fs.writeFileSync(path.join(f.root, ".editorlm", "usage.sqlite"), "");
  await new Promise(resolve => setTimeout(resolve, 20));
  const identity = ensureProjectIdentity(f.root);
  const initial = (): LocationWindow => ({ root: identity.origin, directory: identity.directory, from: identity.createdAt, lastSeen: identity.createdAt });
  assert.equal(migrateLegacyHistoryStart(f.root, identity, [{ ...initial(), directory: "another-instance" }]), undefined);
  assert.equal(migrateLegacyHistoryStart(f.root, identity, [{ ...initial(), until: identity.createdAt }, initial()]), undefined);
  const eligible = [initial()];
  assert.equal(migrateLegacyHistoryStart(f.root, identity, eligible), new Date(Math.ceil(fs.lstatSync(f.root).birthtimeMs)).toISOString());
  assert.equal(migrateLegacyHistoryStart(f.root, identity, eligible), undefined);
  const moved = path.join(f.temp, "moved"); fs.renameSync(f.root, moved);
  assert.equal(migrateLegacyHistoryStart(moved, identity, [initial()]), undefined);
});

test("fresh initialization does not backdate the UUID to an older ordinary folder", async t => {
  const f = fixture(t); fs.unlinkSync(path.join(f.root, ".editorlm", "PROJECT_MAP.md"));
  await new Promise(resolve => setTimeout(resolve, 20));
  await initializeProject(f.root);
  const identity = ensureProjectIdentity(f.root);
  const windows: LocationWindow[] = [{ root: identity.origin, directory: identity.directory, from: identity.createdAt, lastSeen: identity.createdAt }];
  assert.equal(migrateLegacyHistoryStart(f.root, identity, windows), undefined);
  assert.equal(windows[0].from, identity.createdAt);
});
