import * as fs from "node:fs/promises";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { EmbeddingIndexStore } from "../embedding/indexStore.js";
import { embeddingIndexSchemaVersion } from "../embedding/models.js";
import type { SourceRegistry } from "../sources/sourceRegistry.js";

/** Known SQLite 5–7 contracts are copied into a fresh current index. Original SQL bytes remain in the transaction backup. */
export async function prepareMigrationIndex(snapshot: string, stage: string, registry: SourceRegistry): Promise<boolean> {
  const old = new DatabaseSync(snapshot, { readOnly: true });
  try {
    const version = Number(old.prepare("SELECT value FROM metadata WHERE key='schema_version'").get()?.value);
    if (version === embeddingIndexSchemaVersion) return false;
    if (![5, 6, 7].includes(version)) throw new Error(`Unsupported embedding index schema ${version}; preserve the index for a verified adapter.`);
    const initial = new EmbeddingIndexStore(stage); initial.close();
    const target = new DatabaseSync(path.join(stage, ".editorlm/index.sqlite"));
    try {
      target.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
      const columns = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name);
      const copy = (table: string) => {
        const from = columns(old, table), into = columns(target, table);
        if (!from.length) return;
        const shared = into.filter(name => from.includes(name));
        const statement = target.prepare(`INSERT INTO ${table} (${shared.join(",")}) VALUES (${shared.map(() => "?").join(",")})`);
        for (const row of old.prepare(`SELECT * FROM ${table}`).iterate()) statement.run(...shared.map(name => row[name]!));
      };
      for (const table of ["quotes", "quote_chunks", "job_batches", "query_cache", "query_requests", "vector_inputs"]) copy(table);
      // Retain paid reusable inputs even where an old indexed occurrence cannot be bound to a registered identity.
      const input = target.prepare("INSERT OR IGNORE INTO vector_inputs(model,text_fingerprint,text,dimensions,vector_blob,created_at) VALUES (?,?,?,?,?,?)");
      for (const row of old.prepare("SELECT c.text_fingerprint,c.text,v.model,v.dimensions,v.vector_blob,v.created_at FROM chunks c JOIN vectors v ON v.chunk_id=c.chunk_id").iterate()) input.run(row.model!,row.text_fingerprint!,row.text!,row.dimensions!,row.vector_blob!,row.created_at!);
      const records = new Map(Object.entries(registry.sources));
      for (const entry of Object.values(registry.deletedSources)) if (!records.has(entry.lastPath)) records.set(entry.lastPath, entry.record);
      const included = new Map<string,string>();
      const unresolvedSources = new Set<string>();
      for (const row of old.prepare("SELECT * FROM sources").iterate()) {
        const source = String(row.source_path), record = records.get(source);
        if (!record || registry.unresolvedIdentities[source]) continue;
        if (row.source_id !== undefined && row.source_id !== record.sourceId) continue;
        // A path proves source identity, not the version used for an old vector.
        // Preserve occurrences as explicitly unresolved/stale until normal reindexing.
        const unresolved = row.source_revision_json == null;
        const revision = row.source_revision_json ?? JSON.stringify({ sourceId: record.sourceId,
          versionId: "unresolved", sourceSha256: "", canonicalRevision: 0 });
        target.prepare("INSERT INTO sources(source_id,source_path,source_revision_json,source_fingerprint,indexed_at,model,embedding_scope_json) VALUES (?,?,?,?,?,?,?)")
          .run(record.sourceId, source, revision, unresolved ? `legacy-unresolved:${row.source_fingerprint}` : row.source_fingerprint!,row.indexed_at!,row.model!,row.embedding_scope_json ?? null);
        included.set(source, record.sourceId);
        if (unresolved) unresolvedSources.add(source);
      }
      const into = columns(target,"chunks"), from = columns(old,"chunks");
      const shared = into.filter(name => from.includes(name) || name === "source_id");
      const insert = target.prepare(`INSERT INTO chunks(${shared.join(",")}) VALUES (${shared.map(() => "?").join(",")})`);
      const chunkIds = new Set<string>();
      for (const row of old.prepare("SELECT * FROM chunks").iterate()) {
        const id = included.get(String(row.source_path)); if (!id) continue;
        insert.run(...shared.map(name => name === "source_id" ? id : name === "source_fingerprint" && unresolvedSources.has(String(row.source_path)) ? `legacy-unresolved:${row[name]}` : row[name]!)); chunkIds.add(String(row.chunk_id));
      }
      const vector = target.prepare("INSERT INTO vectors(chunk_id,model,dimensions,vector_blob,created_at) VALUES (?,?,?,?,?)");
      for (const row of old.prepare("SELECT * FROM vectors").iterate()) if (chunkIds.has(String(row.chunk_id))) vector.run(row.chunk_id!,row.model!,row.dimensions!,row.vector_blob!,row.created_at!);
      if (target.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" || target.prepare("PRAGMA foreign_key_check").all().length) throw new Error("Prepared index failed integrity checks.");
      target.exec("COMMIT");
      target.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;");
    } catch (error) {
      try { target.exec("ROLLBACK"); } catch { /* COMMIT may already have succeeded. */ }
      throw error;
    } finally { target.close(); }
    // Verify through the unchanged runtime reader.
    const verified = new EmbeddingIndexStore(stage, true); try { verified.allVectors(); } finally { verified.close(); }
    for (const suffix of ["-wal", "-shm"]) await fs.rm(path.join(stage, `.editorlm/index.sqlite${suffix}`), { force: true });
    return true;
  } finally { old.close(); }
}
