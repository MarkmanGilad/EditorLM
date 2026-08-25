import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { embeddingIndexSchemaVersion, embeddingModel, type AccountAllowanceSnapshot, type EmbeddingChunk, type EmbeddingQuote } from "./models.js";
import { deserializeVector, serializeVector } from "./semanticRanker.js";

export interface StoredVectorChunk extends EmbeddingChunk {
  vector: number[];
  model: string;
}

export interface StoredJobBatch {
  quoteId: string;
  batchOrdinal: number;
  requestId: string;
  recoveryRequestId?: string;
  chunkIds: string[];
  actualTokens: number;
  status: "pending" | "completed" | "failed" | "recovery-required";
}

export interface StoredReadiness {
  sourcePath: string;
  inputSignature: string;
  ready: boolean;
}

export class EmbeddingIndexStore {
  private readonly database: DatabaseSync;

  constructor(readonly projectRoot: string) {
    const indexPath = path.join(projectRoot, ".editorlm", "index.sqlite");
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    this.database = new DatabaseSync(indexPath);
    this.database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  close(): void {
    this.database.close();
  }

  saveQuote(quote: EmbeddingQuote, chunks: readonly EmbeddingChunk[], snapshot: AccountAllowanceSnapshot): void {
    const transaction = this.database.prepare("BEGIN IMMEDIATE");
    transaction.run();
    try {
      this.database.prepare(`INSERT INTO quotes
        (quote_id, created_at, expires_at, status, source_paths_json, source_set_fingerprint, chunk_count,
         changed_chunk_count, reused_chunk_count, estimated_tokens, model, pricing_version, snapshot_json,
         query_authorization_hours)
        VALUES (?, ?, ?, 'quoted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(quote.quoteId, quote.createdAt, quote.expiresAt, JSON.stringify(quote.sourcePaths), quote.sourceSetFingerprint,
          quote.chunkCount, quote.changedChunkCount, quote.reusedChunkCount, quote.estimatedTokens, quote.model,
          quote.pricingVersion, JSON.stringify(snapshot), 0);
      const insert = this.database.prepare(`INSERT INTO quote_chunks
        (quote_id, chunk_id, source_path, source_fingerprint, ordinal, text, text_fingerprint, line_start, line_end,
         source_locations_json, page_start, page_end, pages_json, page_spans_json, estimated_tokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const chunk of chunks) {
        insert.run(quote.quoteId, chunk.id, chunk.sourcePath, chunk.sourceFingerprint, chunk.ordinal, chunk.text,
          chunk.textFingerprint, chunk.lineStart, chunk.lineEnd, JSON.stringify(chunk.sourceLocations),
          chunk.pageStart ?? null, chunk.pageEnd ?? null, JSON.stringify(chunk.pages ?? []), JSON.stringify(chunk.pageSpans ?? []),
          chunk.estimatedTokens);
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  loadQuote(quoteId: string): { quote: EmbeddingQuote; chunks: EmbeddingChunk[]; status: string } | undefined {
    const row = this.database.prepare("SELECT * FROM quotes WHERE quote_id = ?").get(quoteId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const sourcePaths = parseJson<string[]>(row.source_paths_json);
    const snapshot = parseJson<AccountAllowanceSnapshot>(row.snapshot_json);
    const estimatedTokens = Number(row.estimated_tokens);
    const quote: EmbeddingQuote = {
      quoteId: String(row.quote_id), createdAt: String(row.created_at), expiresAt: String(row.expires_at), sourcePaths,
      sourceSetFingerprint: String(row.source_set_fingerprint), chunkCount: Number(row.chunk_count),
      changedChunkCount: Number(row.changed_chunk_count), reusedChunkCount: Number(row.reused_chunk_count),
      estimatedTokens, allowanceRemainingBefore: snapshot.allowanceTokens - snapshot.usedTokens - snapshot.reservedTokens,
      allowanceRemainingAfterMaximum: snapshot.allowanceTokens - snapshot.usedTokens - snapshot.reservedTokens - estimatedTokens,
      model: String(row.model), pricingVersion: String(row.pricing_version),
      estimatedProviderMicrousd: snapshot.inputMicrousdPerMillionTokens === undefined ? undefined
        : Math.ceil(estimatedTokens * snapshot.inputMicrousdPerMillionTokens / 1_000_000),
    };
    const chunks = (this.database.prepare("SELECT * FROM quote_chunks WHERE quote_id = ? ORDER BY source_path, ordinal").all(quoteId) as Record<string, unknown>[])
      .map(rowToChunk);
    return { quote, chunks, status: String(row.status) };
  }

  markQuoteStatus(quoteId: string, status: "executing" | "completed" | "failed"): void {
    this.database.prepare("UPDATE quotes SET status = ? WHERE quote_id = ?").run(status, quoteId);
  }

  hasCurrentVector(chunk: EmbeddingChunk, model = embeddingModel): boolean {
    return Boolean(this.database.prepare("SELECT 1 FROM vectors WHERE chunk_id = ? AND model = ?").get(chunk.id, model));
  }

  vectorForChunk(chunkId: string, model = embeddingModel): number[] | undefined {
    const row = this.database.prepare("SELECT vector_blob FROM vectors WHERE chunk_id=? AND model=?").get(chunkId, model) as { vector_blob?: Uint8Array } | undefined;
    return row?.vector_blob ? deserializeVector(row.vector_blob) : undefined;
  }

  replaceSourceVectors(sourcePath: string, sourceFingerprint: string, chunks: readonly EmbeddingChunk[], vectors: readonly number[][]): void {
    if (chunks.length !== vectors.length) throw new Error("Embedding vector count does not match the chunk count.");
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const retainedIds = new Set(chunks.map((chunk) => chunk.id));
      const oldIds = (this.database.prepare("SELECT chunk_id FROM chunks WHERE source_path=?").all(sourcePath) as Array<{ chunk_id: string }>);
      for (const old of oldIds) {
        if (!retainedIds.has(String(old.chunk_id))) this.database.prepare("DELETE FROM chunks WHERE chunk_id=?").run(String(old.chunk_id));
      }
      this.database.prepare(`INSERT INTO sources (source_path, source_fingerprint, indexed_at, model)
        VALUES (?, ?, ?, ?) ON CONFLICT(source_path) DO UPDATE SET source_fingerprint=excluded.source_fingerprint,
        indexed_at=excluded.indexed_at, model=excluded.model`).run(sourcePath, sourceFingerprint, new Date().toISOString(), embeddingModel);
      const chunkInsert = this.database.prepare(`INSERT INTO chunks
        (chunk_id, source_path, source_fingerprint, ordinal, text, text_fingerprint, line_start, line_end, source_locations_json,
         page_start, page_end, pages_json, page_spans_json, estimated_tokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chunk_id) DO UPDATE SET source_fingerprint=excluded.source_fingerprint, ordinal=excluded.ordinal,
        text=excluded.text, text_fingerprint=excluded.text_fingerprint, line_start=excluded.line_start,
        line_end=excluded.line_end, source_locations_json=excluded.source_locations_json,
        page_start=excluded.page_start, page_end=excluded.page_end, pages_json=excluded.pages_json,
        page_spans_json=excluded.page_spans_json,
        estimated_tokens=excluded.estimated_tokens`);
      const vectorInsert = this.database.prepare(`INSERT INTO vectors (chunk_id, model, dimensions, vector_blob, created_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(chunk_id) DO UPDATE SET model=excluded.model, dimensions=excluded.dimensions,
        vector_blob=excluded.vector_blob, created_at=excluded.created_at`);
      chunks.forEach((chunk, index) => {
        chunkInsert.run(chunk.id, chunk.sourcePath, chunk.sourceFingerprint, chunk.ordinal, chunk.text, chunk.textFingerprint,
          chunk.lineStart, chunk.lineEnd, JSON.stringify(chunk.sourceLocations), chunk.pageStart ?? null, chunk.pageEnd ?? null,
          JSON.stringify(chunk.pages ?? []), JSON.stringify(chunk.pageSpans ?? []), chunk.estimatedTokens);
        vectorInsert.run(chunk.id, embeddingModel, vectors[index]!.length, serializeVector(vectors[index]!), new Date().toISOString());
      });
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  allVectors(scope?: readonly string[]): StoredVectorChunk[] {
    const where = scope?.length ? `WHERE c.source_path IN (${scope.map(() => "?").join(",")})` : "";
    const rows = this.database.prepare(`SELECT c.*, v.model, v.vector_blob FROM chunks c JOIN vectors v ON v.chunk_id=c.chunk_id ${where}`)
      .all(...(scope ?? [])) as Record<string, unknown>[];
    return rows.map((row) => ({ ...rowToChunk(row), model: String(row.model), vector: deserializeVector(row.vector_blob as Uint8Array) }));
  }

  indexedSources(): Array<{ sourcePath: string; sourceFingerprint: string }> {
    return (this.database.prepare("SELECT source_path, source_fingerprint FROM sources ORDER BY source_path").all() as Record<string, unknown>[])
      .map((row) => ({ sourcePath: String(row.source_path), sourceFingerprint: String(row.source_fingerprint) }));
  }

  saveJobBatch(batch: StoredJobBatch): void {
    this.database.prepare(`INSERT INTO job_batches
      (quote_id, batch_ordinal, request_id, recovery_request_id, chunk_ids_json, actual_tokens, status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(quote_id, batch_ordinal) DO UPDATE SET request_id=excluded.request_id,
      recovery_request_id=excluded.recovery_request_id, chunk_ids_json=excluded.chunk_ids_json,
      actual_tokens=excluded.actual_tokens, status=excluded.status, updated_at=excluded.updated_at`)
      .run(batch.quoteId, batch.batchOrdinal, batch.requestId, batch.recoveryRequestId ?? null,
        JSON.stringify(batch.chunkIds), batch.actualTokens, batch.status, new Date().toISOString());
  }

  loadJobBatch(quoteId: string, batchOrdinal: number): StoredJobBatch | undefined {
    const row = this.database.prepare("SELECT * FROM job_batches WHERE quote_id=? AND batch_ordinal=?").get(quoteId, batchOrdinal) as Record<string, unknown> | undefined;
    return row ? {
      quoteId, batchOrdinal, requestId: String(row.request_id),
      recoveryRequestId: row.recovery_request_id ? String(row.recovery_request_id) : undefined,
      chunkIds: parseJson<string[]>(row.chunk_ids_json ?? "[]"),
      actualTokens: Number(row.actual_tokens ?? 0),
      status: String(row.status) as StoredJobBatch["status"],
    } : undefined;
  }

  persistBatchVectors(batch: StoredJobBatch, chunks: readonly EmbeddingChunk[], vectors: readonly number[][], actualTokens: number): void {
    if (chunks.length !== vectors.length || chunks.map((chunk) => chunk.id).join("\0") !== batch.chunkIds.join("\0")) {
      throw new Error("Embedding batch vectors do not match the persisted request membership.");
    }
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const sourceFingerprints = new Map(chunks.map((chunk) => [chunk.sourcePath, chunk.sourceFingerprint]));
      for (const [sourcePath, sourceFingerprint] of sourceFingerprints) {
        this.database.prepare(`INSERT INTO sources (source_path, source_fingerprint, indexed_at, model)
          VALUES (?, ?, ?, ?) ON CONFLICT(source_path) DO UPDATE SET source_fingerprint=excluded.source_fingerprint,
          indexed_at=excluded.indexed_at, model=excluded.model`)
          .run(sourcePath, sourceFingerprint, new Date().toISOString(), embeddingModel);
      }
      const chunkInsert = this.database.prepare(`INSERT INTO chunks
        (chunk_id, source_path, source_fingerprint, ordinal, text, text_fingerprint, line_start, line_end, source_locations_json,
         page_start, page_end, pages_json, page_spans_json, estimated_tokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chunk_id) DO UPDATE SET source_fingerprint=excluded.source_fingerprint, ordinal=excluded.ordinal,
        text=excluded.text, text_fingerprint=excluded.text_fingerprint, line_start=excluded.line_start,
        line_end=excluded.line_end, source_locations_json=excluded.source_locations_json,
        page_start=excluded.page_start, page_end=excluded.page_end, pages_json=excluded.pages_json,
        page_spans_json=excluded.page_spans_json,
        estimated_tokens=excluded.estimated_tokens`);
      const vectorInsert = this.database.prepare(`INSERT INTO vectors (chunk_id, model, dimensions, vector_blob, created_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(chunk_id) DO UPDATE SET model=excluded.model, dimensions=excluded.dimensions,
        vector_blob=excluded.vector_blob, created_at=excluded.created_at`);
      chunks.forEach((chunk, index) => {
        chunkInsert.run(chunk.id, chunk.sourcePath, chunk.sourceFingerprint, chunk.ordinal, chunk.text, chunk.textFingerprint,
          chunk.lineStart, chunk.lineEnd, JSON.stringify(chunk.sourceLocations), chunk.pageStart ?? null, chunk.pageEnd ?? null,
          JSON.stringify(chunk.pages ?? []), JSON.stringify(chunk.pageSpans ?? []), chunk.estimatedTokens);
        vectorInsert.run(chunk.id, embeddingModel, vectors[index]!.length, serializeVector(vectors[index]!), new Date().toISOString());
      });
      this.saveJobBatch({ ...batch, status: "completed", actualTokens });
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  completedJobSummary(quoteId: string): { chunks: number; actualTokens: number } {
    const rows = this.database.prepare(`SELECT chunk_ids_json, actual_tokens FROM job_batches
      WHERE quote_id=? AND status='completed'`).all(quoteId) as Array<{ chunk_ids_json: string; actual_tokens: number }>;
    return rows.reduce((summary, row) => ({
      chunks: summary.chunks + parseJson<string[]>(row.chunk_ids_json).length,
      actualTokens: summary.actualTokens + Number(row.actual_tokens),
    }), { chunks: 0, actualTokens: 0 });
  }

  cachedQueryVector(fingerprint: string): number[] | undefined {
    const row = this.database.prepare("SELECT vector_blob FROM query_cache WHERE query_fingerprint=? AND model=?")
      .get(fingerprint, embeddingModel) as { vector_blob?: Uint8Array } | undefined;
    return row?.vector_blob ? deserializeVector(row.vector_blob) : undefined;
  }

  cacheQueryVector(fingerprint: string, vector: readonly number[]): void {
    this.database.prepare(`INSERT INTO query_cache (query_fingerprint, model, dimensions, vector_blob, created_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(query_fingerprint) DO UPDATE SET vector_blob=excluded.vector_blob,
      dimensions=excluded.dimensions, created_at=excluded.created_at`)
      .run(fingerprint, embeddingModel, vector.length, serializeVector(vector), new Date().toISOString());
  }

  queryRequest(fingerprint: string): { requestId: string; recoveryRequestId?: string } | undefined {
    const row = this.database.prepare("SELECT request_id, recovery_request_id FROM query_requests WHERE query_fingerprint=?")
      .get(fingerprint) as { request_id?: string; recovery_request_id?: string } | undefined;
    return row?.request_id ? { requestId: row.request_id, recoveryRequestId: row.recovery_request_id || undefined } : undefined;
  }

  saveQueryRequest(fingerprint: string, requestId: string, recoveryRequestId?: string): void {
    this.database.prepare(`INSERT INTO query_requests(query_fingerprint, request_id, recovery_request_id, updated_at)
      VALUES(?,?,?,?) ON CONFLICT(query_fingerprint) DO UPDATE SET request_id=excluded.request_id,
      recovery_request_id=excluded.recovery_request_id, updated_at=excluded.updated_at`)
      .run(fingerprint, requestId, recoveryRequestId ?? null, new Date().toISOString());
  }

  counts(): { sources: number; chunks: number } {
    const sources = this.database.prepare("SELECT count(*) AS count FROM sources").get() as { count: number };
    const chunks = this.database.prepare("SELECT count(*) AS count FROM vectors").get() as { count: number };
    return { sources: Number(sources.count), chunks: Number(chunks.count) };
  }

  cachedReadiness(sourcePath: string, inputSignature: string): boolean | undefined {
    const row = this.database.prepare(`SELECT ready FROM readiness_cache
      WHERE source_path=? AND input_signature=?`).get(sourcePath, inputSignature) as { ready?: number } | undefined;
    return row?.ready === undefined ? undefined : Boolean(row.ready);
  }

  cacheReadiness(entry: StoredReadiness): void {
    this.database.prepare(`INSERT INTO readiness_cache(source_path, input_signature, ready, checked_at)
      VALUES(?,?,?,?) ON CONFLICT(source_path) DO UPDATE SET input_signature=excluded.input_signature,
      ready=excluded.ready, checked_at=excluded.checked_at`)
      .run(entry.sourcePath, entry.inputSignature, entry.ready ? 1 : 0, new Date().toISOString());
  }

  private getMetadata(key: string): string | undefined {
    const row = this.database.prepare("SELECT value FROM metadata WHERE key=?").get(key) as { value?: string } | undefined;
    return row?.value;
  }

  private setMetadata(key: string, value: string): void {
    this.database.prepare("INSERT INTO metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
  }

  private migrate(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sources (source_path TEXT PRIMARY KEY, source_fingerprint TEXT NOT NULL, indexed_at TEXT NOT NULL, model TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chunks (
        chunk_id TEXT PRIMARY KEY, source_path TEXT NOT NULL REFERENCES sources(source_path) ON DELETE CASCADE,
        source_fingerprint TEXT NOT NULL, ordinal INTEGER NOT NULL, text TEXT NOT NULL, text_fingerprint TEXT NOT NULL,
        line_start INTEGER NOT NULL, line_end INTEGER NOT NULL, source_locations_json TEXT NOT NULL,
        page_start INTEGER, page_end INTEGER, pages_json TEXT NOT NULL DEFAULT '[]', page_spans_json TEXT NOT NULL DEFAULT '[]',
        estimated_tokens INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chunks_source ON chunks(source_path, ordinal);
      CREATE TABLE IF NOT EXISTS vectors (
        chunk_id TEXT PRIMARY KEY REFERENCES chunks(chunk_id) ON DELETE CASCADE, model TEXT NOT NULL,
        dimensions INTEGER NOT NULL, vector_blob BLOB NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS quotes (
        quote_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, status TEXT NOT NULL,
        source_paths_json TEXT NOT NULL, source_set_fingerprint TEXT NOT NULL, chunk_count INTEGER NOT NULL,
        changed_chunk_count INTEGER NOT NULL, reused_chunk_count INTEGER NOT NULL, estimated_tokens INTEGER NOT NULL,
        model TEXT NOT NULL, pricing_version TEXT NOT NULL, snapshot_json TEXT NOT NULL, query_authorization_hours INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS quote_chunks (
        quote_id TEXT NOT NULL REFERENCES quotes(quote_id) ON DELETE CASCADE, chunk_id TEXT NOT NULL,
        source_path TEXT NOT NULL, source_fingerprint TEXT NOT NULL, ordinal INTEGER NOT NULL, text TEXT NOT NULL,
        text_fingerprint TEXT NOT NULL, line_start INTEGER NOT NULL, line_end INTEGER NOT NULL,
        source_locations_json TEXT NOT NULL, page_start INTEGER, page_end INTEGER,
        pages_json TEXT NOT NULL DEFAULT '[]', page_spans_json TEXT NOT NULL DEFAULT '[]',
        estimated_tokens INTEGER NOT NULL, PRIMARY KEY(quote_id, chunk_id)
      );
      CREATE TABLE IF NOT EXISTS job_batches (
        quote_id TEXT NOT NULL REFERENCES quotes(quote_id) ON DELETE CASCADE, batch_ordinal INTEGER NOT NULL,
        request_id TEXT NOT NULL, recovery_request_id TEXT, chunk_ids_json TEXT NOT NULL,
        actual_tokens INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(quote_id, batch_ordinal)
      );
      CREATE TABLE IF NOT EXISTS query_cache (
        query_fingerprint TEXT PRIMARY KEY, model TEXT NOT NULL, dimensions INTEGER NOT NULL, vector_blob BLOB NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS query_requests (
        query_fingerprint TEXT PRIMARY KEY, request_id TEXT NOT NULL, recovery_request_id TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS readiness_cache (
        source_path TEXT PRIMARY KEY, input_signature TEXT NOT NULL,
        ready INTEGER NOT NULL CHECK(ready IN (0, 1)), checked_at TEXT NOT NULL
      );
    `);
    const jobColumns = new Set((this.database.prepare("PRAGMA table_info(job_batches)").all() as Array<{ name: string }>).map((column) => column.name));
    if (!jobColumns.has("chunk_ids_json")) {
      this.database.exec("ALTER TABLE job_batches ADD COLUMN chunk_ids_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!jobColumns.has("actual_tokens")) {
      this.database.exec("ALTER TABLE job_batches ADD COLUMN actual_tokens INTEGER NOT NULL DEFAULT 0");
    }
    for (const table of ["chunks", "quote_chunks"]) {
      const columns = new Set((this.database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((column) => column.name));
      if (!columns.has("page_start")) this.database.exec(`ALTER TABLE ${table} ADD COLUMN page_start INTEGER`);
      if (!columns.has("page_end")) this.database.exec(`ALTER TABLE ${table} ADD COLUMN page_end INTEGER`);
      if (!columns.has("pages_json")) this.database.exec(`ALTER TABLE ${table} ADD COLUMN pages_json TEXT NOT NULL DEFAULT '[]'`);
      if (!columns.has("page_spans_json")) this.database.exec(`ALTER TABLE ${table} ADD COLUMN page_spans_json TEXT NOT NULL DEFAULT '[]'`);
    }
    const version = this.getMetadata("schema_version");
    if (version && Number(version) > embeddingIndexSchemaVersion) throw new Error("EditorLM index was created by a newer extension.");
    this.setMetadata("schema_version", String(embeddingIndexSchemaVersion));
  }
}

function rowToChunk(row: Record<string, unknown>): EmbeddingChunk {
  return {
    id: String(row.chunk_id), sourcePath: String(row.source_path), sourceFingerprint: String(row.source_fingerprint),
    ordinal: Number(row.ordinal), text: String(row.text), textFingerprint: String(row.text_fingerprint),
    lineStart: Number(row.line_start), lineEnd: Number(row.line_end),
    sourceLocations: parseJson<string[]>(row.source_locations_json),
    pageStart: row.page_start === null || row.page_start === undefined ? undefined : Number(row.page_start),
    pageEnd: row.page_end === null || row.page_end === undefined ? undefined : Number(row.page_end),
    pages: parseJson<number[]>(row.pages_json ?? "[]"),
    pageSpans: parseJson<EmbeddingChunk["pageSpans"]>(row.page_spans_json ?? "[]") ?? [],
    estimatedTokens: Number(row.estimated_tokens),
  };
}

function parseJson<T>(value: unknown): T {
  return JSON.parse(String(value)) as T;
}
