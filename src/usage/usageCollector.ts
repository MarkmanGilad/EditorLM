import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hash, parseUsage, summarize, validTime, type ParserState, type UsageAgent, type UsageRecord, type UsageSummary } from "./usageRecords.js";
import { prioritizeHistory } from "./usageHistory.js";
import { ensureProjectIdentity, locationWindows, migrateLegacyHistoryStart, observeLocation, type LocationWindow } from "./projectIdentity.js";

export interface CollectOptions { projectRoot: string; codexRoots: string[]; claudeRoots: string[]; timeZone: string; maxBytes?: number }
const MAX_LINE = 8 * 1024 * 1024;
/** Called only in a worker (or fixture test). No network, subprocesses, credentials or agent writes. */
export function collectUsage(options: CollectOptions): UsageSummary {
  const root = path.resolve(options.projectRoot), dir = path.join(root, ".editorlm");
  if (!fs.lstatSync(dir).isDirectory() || fs.lstatSync(dir).isSymbolicLink()) throw Error("Usage storage is not a local project directory.");
  if (!fs.existsSync(path.join(dir, "PROJECT_MAP.md"))) throw Error("Initialize an EditorLM project before collecting usage.");
  const projectIdentity = ensureProjectIdentity(root);
  const target = path.join(dir, "usage.sqlite");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (fs.existsSync(target + suffix) && fs.lstatSync(target + suffix).isSymbolicLink()) throw Error("Unsafe usage storage path.");
  }
  const db = new DatabaseSync(target);
  const warnings = new Set<string>();
  const warn = (message: string) => warnings.add(message);
  let budget = options.maxBytes ?? 64 * 1024 * 1024;
  try {
    const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version !== 0 && version !== 1) throw Error("Unsupported usage ledger version.");
    db.exec(`PRAGMA busy_timeout=100; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, agent TEXT NOT NULL, model TEXT NOT NULL, timestamp TEXT NOT NULL,
        input INTEGER, output INTEGER, cacheRead INTEGER, cacheWrite INTEGER, total INTEGER);
      CREATE TABLE IF NOT EXISTS cursors(id TEXT PRIMARY KEY, offset INTEGER NOT NULL, identity TEXT NOT NULL, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notes(message TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL); PRAGMA user_version=1;`);
    db.exec("BEGIN IMMEDIATE");
    try {
      const binding = db.prepare("SELECT value FROM metadata WHERE key='projectId'").get() as { value: string } | undefined;
      if (binding && binding.value !== projectIdentity.id) throw Error("Usage ledger belongs to another project identity.");
      if (!binding) {
        if (db.prepare("SELECT 1 FROM events WHERE agent!='Embedding' LIMIT 1").get()) {
          db.prepare("INSERT OR IGNORE INTO notes VALUES(?)").run("Legacy agent totals were retained from the earlier path-only ledger; their original project identity cannot be verified.");
        }
        db.prepare("INSERT INTO metadata VALUES('projectId',?)").run(projectIdentity.id);
        // Re-evaluate old path-only cursors under the new identity boundary, retaining deduplicated events.
        db.exec("DELETE FROM cursors");
      }
      const savedLocations = db.prepare("SELECT value FROM metadata WHERE key='locations'").get() as { value: string } | undefined;
      const locations: LocationWindow[] = savedLocations ? JSON.parse(savedLocations.value) : [];
      const directory = fs.lstatSync(dir);
      const moved = observeLocation(locations, projectIdentity, root, new Date().toISOString(), hash(`${directory.dev}:${directory.ino}:${directory.birthtimeMs}`));
      const restoredFrom = migrateLegacyHistoryStart(root, projectIdentity, locations);
      // Reset offsets with the boundary in one transaction so previously skipped records
      // are replayed once; existing event IDs still prevent duplicate measurements.
      if (moved || restoredFrom) db.exec("DELETE FROM cursors");
      if (restoredFrom) {
        db.prepare("INSERT OR REPLACE INTO metadata VALUES('historyStartMigration',?)").run(JSON.stringify({ version: 1, projectId: projectIdentity.id, from: restoredFrom }));
        db.prepare("INSERT OR IGNORE INTO notes VALUES(?)").run(`Existing-project upgrade: agent history is eligible from the current folder's creation time (${restoredFrom}), not the later project ID creation time.`);
      }
      db.prepare("INSERT OR REPLACE INTO metadata VALUES('locations',?)").run(JSON.stringify(locations));
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    const locations: LocationWindow[] = JSON.parse((db.prepare("SELECT value FROM metadata WHERE key='locations'").get() as { value: string }).value);
    const resolveWindows = (cwd: unknown) => locationWindows(cwd, locations).map(({ from, until }) => ({ from, until }));
    const savedZone = db.prepare("SELECT value FROM metadata WHERE key='timeZone'").get() as { value: string } | undefined;
    const zone = savedZone?.value ?? options.timeZone;
    new Intl.DateTimeFormat("en", { timeZone: zone });
    db.prepare("INSERT OR IGNORE INTO metadata VALUES('timeZone',?)").run(zone);
    const upsert = db.prepare(`INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      input=COALESCE(MAX(events.input,excluded.input),events.input,excluded.input),
      output=COALESCE(MAX(events.output,excluded.output),events.output,excluded.output),
      cacheRead=COALESCE(MAX(events.cacheRead,excluded.cacheRead),events.cacheRead,excluded.cacheRead),
      cacheWrite=COALESCE(MAX(events.cacheWrite,excluded.cacheWrite),events.cacheWrite,excluded.cacheWrite),
      total=COALESCE(MAX(events.total,excluded.total),events.total,excluded.total)`);
    const save = (r: UsageRecord) => {
      const previous = db.prepare("SELECT * FROM events WHERE id=?").get(r.id) as unknown as UsageRecord | undefined;
      if (previous && (previous.agent !== r.agent || previous.model !== r.model ||
        (["input", "output", "cacheRead", "cacheWrite", "total"] as const).some(k => previous[k] !== null && r[k] !== null && r[k]! < previous[k]!))) {
        warn(`${r.agent}: conflicting repeated usage was skipped; the earlier measurement was preserved.`); return;
      }
      upsert.run(r.id, r.agent, r.model, r.timestamp, r.input, r.output, r.cacheRead, r.cacheWrite, r.total);
    };
    const files: { file: string; agent: UsageAgent }[] = [];
    let visitedDirectories = 0;
    const walk = (folder: string, agent: "Codex" | "Claude", depth = 0) => {
      if (depth > 8 || ++visitedDirectories > 20000 || files.length >= 10000) { warn("History discovery limit reached; coverage is partial."); return; }
      try {
        if (fs.lstatSync(folder).isSymbolicLink()) return;
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
          if (files.length >= 10000 || visitedDirectories > 20000) { warn("History discovery limit reached; coverage is partial."); return; }
          if (entry.isSymbolicLink()) continue;
          const file = path.join(folder, entry.name);
          if (entry.isDirectory()) walk(file, agent, depth + 1);
          else if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push({ file, agent });
        }
      } catch { warn(`${agent}: some local history is unavailable.`); }
    };
    for (const folder of options.codexRoots) walk(folder, "Codex");
    for (const folder of options.claudeRoots) walk(folder, "Claude");
    const queries = path.join(dir, "query-usage.jsonl");
    if (fs.existsSync(queries) && fs.lstatSync(queries).isFile() && !fs.lstatSync(queries).isSymbolicLink()) files.push({ file: queries, agent: "Embedding" });
    const selected = prioritizeHistory(files, root, (file, stat) => {
      const cursor = db.prepare("SELECT offset,identity,state FROM cursors WHERE id=?").get(hash(file)) as { offset: number; identity: string; state: string } | undefined;
      if (!cursor || cursor.identity !== `${stat.dev}:${stat.ino}:${stat.birthtimeMs}` || cursor.offset > stat.size) return false;
      try { const state: ParserState = JSON.parse(cursor.state); return state.scope === true || state.hasProjectUsage === true; }
      catch { return false; }
    });
    const pendingMessage = (priority: number) => priority <= 1
      ? "History import is still in progress; the next refresh will continue."
      : "Project histories are prioritized. Additional history is still being checked for sessions that changed project folders.";
    for (const { file, agent, priority } of selected) {
      if (budget <= 0) { warn(pendingMessage(priority)); break; }
      const id = hash(file);
      let fd: number | undefined;
      try {
        const stat = fs.statSync(file), identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
        db.exec("BEGIN IMMEDIATE");
        const cursor = db.prepare("SELECT * FROM cursors WHERE id=?").get(id) as { offset: number; identity: string; state: string } | undefined;
        let offset = cursor?.identity === identity && cursor.offset <= stat.size ? cursor.offset : 0;
        const state: ParserState = offset && cursor ? JSON.parse(cursor.state) : {};
        if (offset === stat.size) { db.exec("COMMIT"); continue; }
        fd = fs.openSync(file, "r");
        // One large relevant session must not consume the whole pass before other agents/sessions.
        let fileBudget = Math.min(budget, 16 * 1024 * 1024);
        let pending = Buffer.alloc(0), position = offset, oversized = state.skippingLine ?? false;
        while (position < stat.size && budget > 0 && fileBudget > 0) {
          const buffer = Buffer.alloc(Math.min(64 * 1024, stat.size - position, budget, fileBudget));
          const n = fs.readSync(fd, buffer, 0, buffer.length, position);
          if (!n) break;
          position += n; budget -= n; fileBudget -= n;
          pending = Buffer.concat([pending, buffer.subarray(0, n)]);
          let end: number;
          while ((end = pending.indexOf(10)) >= 0) {
            const line = pending.subarray(0, end);
            offset = position - pending.length + end + 1;
            pending = pending.subarray(end + 1);
            if (oversized) { oversized = false; state.skippingLine = false; continue; }
            if (line.length > MAX_LINE) { warn(`${agent}: oversized history records were skipped.`); continue; }
            try { const event = parseUsage(JSON.parse(line.toString("utf8")), agent, root, state, warn, resolveWindows); if (event) { save(event); state.hasProjectUsage = true; } }
            catch { warn(`${agent}: malformed history records were skipped.`); }
          }
          if (pending.length > MAX_LINE || oversized) {
            oversized = true; state.skippingLine = true; pending = Buffer.alloc(0); offset = position;
            warn(`${agent}: oversized history records were skipped.`);
          }
        }
        if (position < stat.size) warn(pendingMessage(priority));
        // Never advance past an incomplete final line. It is retried on the next refresh.
        db.prepare("INSERT OR REPLACE INTO cursors VALUES(?,?,?,?)").run(id, offset, identity, JSON.stringify(state));
        db.exec("COMMIT");
      } catch {
        try { db.exec("ROLLBACK"); } catch { /* No transaction was acquired. */ }
        warn(`${agent}: history could not be read this time; retry later.`);
      } finally { if (fd !== undefined) fs.closeSync(fd); }
    }
    importEmbedding(dir, save, warn);
    // Keep historical parse gaps visible after a later successful incremental scan.
    for (const note of warnings) if (/skipped|counter|identifiable/.test(note)) db.prepare("INSERT OR IGNORE INTO notes VALUES(?)").run(note);
    for (const note of db.prepare("SELECT message FROM notes").all() as { message: string }[]) warn(note.message);
    const records = db.prepare("SELECT * FROM events ORDER BY timestamp,id").all() as unknown as UsageRecord[];
    for (const agent of ["Codex", "Claude", "Embedding"]) if (!records.some(r => r.agent === agent)) warn(`${agent}: no measured usage found for this project (not zero).`);
    warn("Partial coverage: local records only. Deleted logs, other computers, unsupported history formats and unidentifiable sessions may be missing.");
    warn("Embedding includes recorded source batches and newly recorded semantic queries. Queries made before query tracking was installed, or whose local recording failed, cannot be recovered.");
    warn("Codex cache reads are included in total input; cache-write tokens cannot be separated reliably and are shown as unavailable.");
    return { ...summarize(records, path.basename(root), zone, [...warnings], new Date().toISOString()), projectId: projectIdentity.id };
  } finally { db.close(); }
}

function importEmbedding(dir: string, save: (record: UsageRecord) => void, warn: (message: string) => void): void {
  const file = path.join(dir, "index.sqlite");
  if (!fs.existsSync(file)) return;
  let db: DatabaseSync | undefined;
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw Error("Unsafe index path");
    db = new DatabaseSync(file, { readOnly: true });
    // Separate read-only connection: no schema changes, no writes and no waiting on processing locks.
    db.exec("PRAGMA busy_timeout=0; PRAGMA query_only=ON;");
    const rows = db.prepare(`SELECT b.request_id,b.quote_id,b.batch_ordinal,b.actual_tokens,b.usage_basis,b.status,b.updated_at,q.model
      FROM job_batches b JOIN quotes q ON q.quote_id=b.quote_id WHERE b.status='completed'`).all();
    for (const r of rows) {
      if (!validTime(r.updated_at)) { warn("Embedding: records without a valid date were skipped."); continue; }
      const tokens = r.usage_basis === "measured" && Number.isSafeInteger(r.actual_tokens) && Number(r.actual_tokens) >= 0 ? Number(r.actual_tokens) : null;
      if (tokens === null) warn("Embedding: some completed batches have no measured token count.");
      save({ id: hash(`embedding:${r.quote_id}:${r.batch_ordinal}`), agent: "Embedding", model: String(r.model), timestamp: r.updated_at,
        input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, total: tokens });
    }
  } catch { warn("Embedding: the local usage index is unavailable or busy; retry later."); }
  finally { db?.close(); }
}
