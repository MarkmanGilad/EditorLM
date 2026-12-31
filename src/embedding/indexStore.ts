import { embeddingAllowance } from "../gateway/accountSnapshot.js";
import { checkedEmbeddingScope } from "./scopedChunks.js";
import type { EmbeddingScope } from "./models.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sqliteFilePath } from "../shared/projectPaths.js";
import type { EmbeddingUsage } from "../gateway/embeddingInput.js";

import { embeddingChunkerVersion, embeddingIndexSchemaVersion, embeddingModel, type AccountAllowanceSnapshot, type EmbeddingChunk, type EmbeddingQuote } from "./models.js";
import { deserializeVector, serializeVector } from "./semanticRanker.js";
import { sha256 } from "./fingerprints.js";
import type { SourceRevision } from "../shared/sourceState.js";

export interface StoredVectorChunk extends EmbeddingChunk {
  embeddingScope?: EmbeddingScope;
  sourceRevision: SourceRevision;
  vector: number[];
  model: string;
}

export interface StoredJobBatch {
  quoteId: string;
  batchOrdinal: number;
  requestId: string;
  recoveryRequestId?: string;
  chunkIds: string[];
  actualTokens: number | null;
  usageBasis?: "measured" | "unknown";
  chargedTokens: number;
  status: "pending" | "completed" | "failed" | "recovery-required";
}

export interface StoredReadiness {
  sourcePath: string;
  inputSignature: string;
  ready: boolean;
}

export interface SourceIndexReadiness {
  sourcePath: string;
  sourceRevision: SourceRevision;
  complete: boolean;
}

export class EmbeddingIndexStore {
  private readonly database: DatabaseSync;

  constructor(readonly projectRoot: string, readOnly = false) {
    const indexPath = path.join(projectRoot, ".editorlm", "index.sqlite");
    if (!readOnly) fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    this.database = new DatabaseSync(sqliteFilePath(indexPath), { readOnly });
    try {
      this.database.exec(`${readOnly ? "" : "PRAGMA journal_mode = WAL;"} PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`);
      if (readOnly) {
        if (Number(this.getMetadata("schema_version")) !== embeddingIndexSchemaVersion) throw new Error("Unsupported pre-release local index. Use a new test project; existing source files are unchanged.");
      } else this.initializeSchema();
    } catch (error) { this.database.close(); throw error; }
  }

  close(): void {
    this.database.close();
  }

  saveQuote(quote: EmbeddingQuote, chunks: readonly EmbeddingChunk[], snapshot: AccountAllowanceSnapshot): void {
    if (quote.sourceScopes && (Array.isArray(quote.sourceScopes) || Object.keys(quote.sourceScopes).some(source => !quote.sourcePaths.includes(source)))) throw new Error("Invalid quote source scopes.");
    const transaction = this.database.prepare("BEGIN IMMEDIATE");
    transaction.run();
    try {
      this.database.prepare(`INSERT INTO quotes
        (quote_id, created_at, expires_at, status, source_paths_json, source_set_fingerprint, chunk_count,
         changed_chunk_count, reused_chunk_count, input_tokens, model, pricing_version, snapshot_json,
         query_authorization_hours, source_scopes_json)
        VALUES (?, ?, ?, 'quoted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(quote.quoteId, quote.createdAt, quote.expiresAt, JSON.stringify(quote.sourcePaths), quote.sourceSetFingerprint,
          quote.chunkCount, quote.changedChunkCount, quote.reusedChunkCount, quote.inputTokens, quote.model,
          quote.pricingVersion, JSON.stringify(snapshot), 0, quote.sourceScopes ? JSON.stringify(Object.fromEntries(Object.entries(quote.sourceScopes).map(([source, scope]) => [source, checkedEmbeddingScope(scope)]))) : null);
      const insert = this.database.prepare(`INSERT INTO quote_chunks
        (quote_id, chunk_id, source_path, source_fingerprint, ordinal, text, text_fingerprint, line_start, line_end,
         source_locations_json, page_start, page_end, pages_json, page_spans_json, input_tokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const chunk of chunks) {
        insert.run(quote.quoteId, chunk.id, chunk.sourcePath, chunk.sourceFingerprint, chunk.ordinal, chunk.text,
          chunk.textFingerprint, chunk.lineStart, chunk.lineEnd, JSON.stringify(chunk.sourceLocations),
          chunk.pageStart ?? null, chunk.pageEnd ?? null, JSON.stringify(chunk.pages ?? []), JSON.stringify(chunk.pageSpans ?? []),
          chunk.inputTokens);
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
    const inputTokens = Number(row.input_tokens);
    const storedScopes = row.source_scopes_json === null ? undefined : parseJson<Record<string, unknown>>(row.source_scopes_json);
    if (storedScopes && (typeof storedScopes !== "object" || Array.isArray(storedScopes) || Object.keys(storedScopes).some(source => !sourcePaths.includes(source)))) throw new Error("Invalid quote source scopes.");
    const quote: EmbeddingQuote = {
      ...(storedScopes ? { sourceScopes: Object.fromEntries(Object.entries(storedScopes).map(([source, scope]) => [source, checkedEmbeddingScope(scope)])) } : {}),
      quoteId: String(row.quote_id), createdAt: String(row.created_at), expiresAt: String(row.expires_at), sourcePaths,
      sourceSetFingerprint: String(row.source_set_fingerprint), chunkCount: Number(row.chunk_count),
      changedChunkCount: Number(row.changed_chunk_count), reusedChunkCount: Number(row.reused_chunk_count),
      inputTokens, ...embeddingAllowance(snapshot, inputTokens),
      model: String(row.model), pricingVersion: String(row.pricing_version),
      estimatedProviderMicrousd: snapshot.inputMicrousdPerMillionTokens === undefined ? undefined
        : Math.ceil(inputTokens * snapshot.inputMicrousdPerMillionTokens / 1_000_000),
    };
    const chunks = (this.database.prepare("SELECT * FROM quote_chunks WHERE quote_id = ? ORDER BY source_path, ordinal").all(quoteId) as Record<string, unknown>[])
      .map(rowToChunk);
    return { quote, chunks, status: String(row.status) };
  }

  /** Only an interrupted whole-source publication with all provider work
   * checkpointed is eligible for local recovery after a rename. */
  interruptedPublication(quoteId?: string, requestId?: string) {
    if (!quoteId && !requestId) return undefined;
    const rows = this.database.prepare(`SELECT q.quote_id FROM quotes q
      WHERE q.status='executing' AND q.model=? AND q.source_scopes_json IS NULL
        AND (? IS NULL OR q.quote_id=?)
        AND (? IS NULL OR EXISTS (SELECT 1 FROM job_batches b WHERE b.quote_id=q.quote_id AND b.request_id=?))
        AND NOT EXISTS (SELECT 1 FROM job_batches j WHERE j.quote_id=q.quote_id AND j.status<>'completed')
      LIMIT 2`).all(embeddingModel, quoteId ?? null, quoteId ?? null, requestId ?? null, requestId ?? null);
    if (rows.length !== 1) return undefined;
    const saved = this.loadQuote(String(rows[0]!.quote_id));
    return saved?.quote.sourcePaths.length === 1 ? saved : undefined;
  }

  markQuoteStatus(quoteId: string, status: "executing" | "completed" | "failed"): void {
    this.database.prepare("UPDATE quotes SET status = ? WHERE quote_id = ?").run(status, quoteId);
  }

  hasCurrentVector(chunk: EmbeddingChunk, model = embeddingModel): boolean {
    return Boolean(this.database.prepare("SELECT 1 FROM vectors WHERE chunk_id = ? AND model = ?").get(chunk.id, model));
  }

  /** Vector input identity excludes source version, occurrence and coordinates.
   * Reuse only exact provider text and model; callers publish current metadata. */
  reusableVectorForChunk(chunk: EmbeddingChunk, model = embeddingModel): number[] | undefined {
    const row = (this.database.prepare(`SELECT vector_blob, dimensions FROM vector_inputs
      WHERE text_fingerprint=? AND text=? AND model=?`).get(chunk.textFingerprint, chunk.text, model)
      ?? this.database.prepare(`SELECT v.vector_blob, v.dimensions FROM chunks c
      JOIN vectors v ON v.chunk_id=c.chunk_id
      WHERE c.text_fingerprint=? AND c.text=? AND v.model=? LIMIT 1`)
      .get(chunk.textFingerprint, chunk.text, model)) as { vector_blob: Uint8Array; dimensions: number } | undefined;
    if (!row) return undefined;
    const vector = deserializeVector(row.vector_blob);
    if (vector.length !== row.dimensions || !vector.every(Number.isFinite)) throw new Error("Stored embedding vector is invalid.");
    return vector;
  }

  vectorForChunk(chunkId: string, model = embeddingModel): number[] | undefined {
    const row = this.database.prepare("SELECT vector_blob FROM vectors WHERE chunk_id=? AND model=?").get(chunkId, model) as { vector_blob?: Uint8Array } | undefined;
    return row?.vector_blob ? deserializeVector(row.vector_blob) : undefined;
  }

  replaceSourceVectors(sourcePath: string, sourceFingerprint: string, chunks: readonly EmbeddingChunk[], vectors: readonly number[][], revision: SourceRevision, embeddingScope?: EmbeddingScope): void {
    if (embeddingScope) checkedEmbeddingScope(embeddingScope);
    if (chunks.length !== vectors.length) throw new Error("Embedding vector count does not match the chunk count.");
    if (!revision?.sourceId || !/^v[1-9]\d*$/.test(revision.versionId) || !/^[a-f0-9]{64}$/.test(revision.sourceSha256)
      || !Number.isSafeInteger(revision.canonicalRevision) || revision.canonicalRevision < 1) throw new Error("Embedding publication requires a registered source revision.");
    if (chunks.some(chunk => chunk.sourcePath !== sourcePath || chunk.sourceFingerprint !== sourceFingerprint)) throw new Error("Embedding chunks do not match their publication source.");
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const retainedIds = new Set(chunks.map((chunk) => chunk.id));
      if (retainedIds.size !== chunks.length) throw new Error("Duplicate embedding occurrence identities.");
      for (const chunk of chunks) {
        const owner = this.database.prepare("SELECT source_id FROM chunks WHERE chunk_id=?").get(chunk.id) as { source_id: string } | undefined;
        if (owner && owner.source_id !== revision.sourceId) throw new Error("An embedding occurrence belongs to a different source identity.");
      }
      const oldIds = (this.database.prepare("SELECT chunk_id FROM chunks WHERE source_id=?").all(revision.sourceId) as Array<{ chunk_id: string }>);
      for (const old of oldIds) {
        if (!retainedIds.has(String(old.chunk_id))) this.database.prepare("DELETE FROM chunks WHERE chunk_id=?").run(String(old.chunk_id));
      }
      this.database.prepare(`INSERT INTO sources (source_id, source_path, source_revision_json, source_fingerprint, indexed_at, model, embedding_scope_json)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source_id) DO UPDATE SET source_path=excluded.source_path,
        source_revision_json=excluded.source_revision_json, source_fingerprint=excluded.source_fingerprint,
        indexed_at=excluded.indexed_at, model=excluded.model, embedding_scope_json=excluded.embedding_scope_json`).run(revision.sourceId, sourcePath, JSON.stringify(revision), sourceFingerprint, new Date().toISOString(), embeddingModel, embeddingScope ? JSON.stringify(embeddingScope) : null);
      const chunkInsert = this.database.prepare(`INSERT INTO chunks
        (chunk_id, source_id, source_path, source_fingerprint, ordinal, text, text_fingerprint, line_start, line_end, source_locations_json,
         page_start, page_end, pages_json, page_spans_json, input_tokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chunk_id) DO UPDATE SET source_path=excluded.source_path, source_fingerprint=excluded.source_fingerprint, ordinal=excluded.ordinal,
        text=excluded.text, text_fingerprint=excluded.text_fingerprint, line_start=excluded.line_start,
        line_end=excluded.line_end, source_locations_json=excluded.source_locations_json,
        page_start=excluded.page_start, page_end=excluded.page_end, pages_json=excluded.pages_json,
        page_spans_json=excluded.page_spans_json,
        input_tokens=excluded.input_tokens`);
      const vectorInsert = this.database.prepare(`INSERT INTO vectors (chunk_id, model, dimensions, vector_blob, created_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(chunk_id) DO UPDATE SET model=excluded.model, dimensions=excluded.dimensions,
        vector_blob=excluded.vector_blob, created_at=excluded.created_at`);
      chunks.forEach((chunk, index) => {
        chunkInsert.run(chunk.id, revision.sourceId, chunk.sourcePath, chunk.sourceFingerprint, chunk.ordinal, chunk.text, chunk.textFingerprint,
          chunk.lineStart, chunk.lineEnd, JSON.stringify(chunk.sourceLocations), chunk.pageStart ?? null, chunk.pageEnd ?? null,
          JSON.stringify(chunk.pages ?? []), JSON.stringify(chunk.pageSpans ?? []), chunk.inputTokens);
        vectorInsert.run(chunk.id, embeddingModel, vectors[index]!.length, serializeVector(vectors[index]!), new Date().toISOString());
      });
      this.setMetadata(`chunker_version:${revision.sourceId}`, embeddingChunkerVersion);
      this.setMetadata(`chunk_count:${revision.sourceId}`, String(chunks.length));
      this.setMetadata("chunker_version", embeddingChunkerVersion);
      this.bumpGeneration();
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  allVectors(scope?: readonly string[]): StoredVectorChunk[] {
    const where = scope?.length ? `WHERE c.source_path IN (${scope.map(() => "?").join(",")})` : "";
    const rows = this.database.prepare(`SELECT c.*, s.source_revision_json, s.embedding_scope_json, v.model, v.vector_blob FROM chunks c
      JOIN sources s ON s.source_id=c.source_id JOIN vectors v ON v.chunk_id=c.chunk_id ${where}`)
      .all(...(scope ?? [])) as Record<string, unknown>[];
    return rows.map((row) => ({ ...rowToChunk(row), ...(row.embedding_scope_json === null ? {} : { embeddingScope: checkedEmbeddingScope(parseJson(row.embedding_scope_json)) }), sourceRevision: parseJson<SourceRevision>(row.source_revision_json), model: String(row.model), vector: deserializeVector(row.vector_blob as Uint8Array) }));
  }

  indexedSources(): Array<{ sourcePath: string; sourceFingerprint: string; sourceRevision: SourceRevision }> {
    return (this.database.prepare("SELECT source_path, source_fingerprint, source_revision_json FROM sources ORDER BY source_path, source_id").all() as Record<string, unknown>[])
      .map((row) => ({ sourcePath: String(row.source_path), sourceFingerprint: String(row.source_fingerprint), sourceRevision: parseJson<SourceRevision>(row.source_revision_json) }));
  }

  /** Count vectors only for the selected identities. Never load text or vector blobs.
   * An interrupted rename can leave a different on-disk path for the same identity. */
  indexedVectorStatus(sourceIds?: readonly string[]) {
    const where = sourceIds ? "WHERE s.source_id IN (SELECT value FROM json_each(?))" : "";
    const rows = this.database.prepare(`SELECT s.source_id, s.source_fingerprint, s.model,
        m.value AS expected, COUNT(c.chunk_id) AS chunks, COUNT(v.chunk_id) AS vectors
      FROM sources s LEFT JOIN metadata m ON m.key='chunk_count:' || s.source_id
      LEFT JOIN chunks c ON c.source_path=s.source_path AND c.source_id=s.source_id
      LEFT JOIN vectors v ON v.chunk_id=c.chunk_id AND v.model=s.model
      ${where} GROUP BY s.source_id`).all(...(sourceIds ? [JSON.stringify(sourceIds)] : []));
    return new Map(rows.map(row => [String(row.source_id), {
      fingerprint: String(row.source_fingerprint),
      vectors: Number(row.vectors),
      complete: row.model === embeddingModel && Number(row.vectors) > 0 && row.chunks === row.vectors
        && (row.expected === null || Number(row.expected) === row.vectors),
    }]));
  }

  /** Validate the publication receipt and its rows in one SQLite snapshot.
   * The count is written in the same transaction as the vectors. Never infer
   * the expected count from the surviving rows or from today's chunker. */
  hasCompletePublication(sourcePath: string, fingerprint: string, revision: SourceRevision): boolean {
    const row = this.database.prepare(`SELECT s.source_revision_json, s.embedding_scope_json
      FROM sources s JOIN metadata m ON m.key = 'chunk_count:' || s.source_id
      JOIN chunks c ON c.source_id=s.source_id LEFT JOIN vectors v ON v.chunk_id=c.chunk_id
      WHERE s.source_id=? AND s.source_path=? AND s.source_fingerprint=? AND s.model=?
      GROUP BY s.source_id
      HAVING m.value=CAST(COUNT(*) AS TEXT)
        AND COUNT(DISTINCT c.ordinal)=COUNT(*) AND MIN(c.ordinal)=0 AND MAX(c.ordinal)=COUNT(*)-1
        AND COUNT(CASE WHEN c.source_path=s.source_path AND c.source_fingerprint=s.source_fingerprint
          AND v.model=s.model AND v.dimensions>0 AND length(v.vector_blob)=4*v.dimensions THEN 1 END)=COUNT(*)
        AND MIN(v.dimensions)=MAX(v.dimensions)`)
      .get(revision.sourceId, sourcePath, fingerprint, embeddingModel);
    if (!row || (row.embedding_scope_json !== null && checkedEmbeddingScope(parseJson(row.embedding_scope_json)).kind !== "whole_source")) return false;
    const saved = parseJson<SourceRevision>(row.source_revision_json);
    return saved.sourceId === revision.sourceId && saved.versionId === revision.versionId
      && saved.sourceSha256 === revision.sourceSha256 && saved.canonicalRevision === revision.canonicalRevision;
  }

  /** Read-only display metadata; never load text/vector blobs or publish readiness. */
  sourceReadinessMetadata(): SourceIndexReadiness[] {
    const incomplete = this.incompleteSourceIds();
    const rows = this.database.prepare(`SELECT source_id, source_path, source_revision_json, model, embedding_scope_json,
      (SELECT COUNT(*) FROM chunks c WHERE c.source_id=s.source_id) chunk_count FROM sources s`).all() as Record<string, unknown>[];
    return rows.map(row => ({ sourcePath: String(row.source_path), sourceRevision: parseJson<SourceRevision>(row.source_revision_json),
      complete: row.model === embeddingModel && Number(row.chunk_count) > 0
        && !incomplete.has(String(row.source_id)) && (row.embedding_scope_json === null
          || checkedEmbeddingScope(parseJson(row.embedding_scope_json)).kind === "whole_source") }));
  }

  /** Caller holds the registry lock and has verified the current canonical artifacts. */
  relocateSource(revision: SourceRevision, sourcePath: string): boolean {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.database.prepare("SELECT source_revision_json, source_path FROM sources WHERE source_id=?").get(revision.sourceId) as Record<string, unknown> | undefined;
      if (!row) { this.database.exec("COMMIT"); return false; }
      const saved = parseJson<SourceRevision>(row.source_revision_json);
      if (saved.versionId !== revision.versionId || saved.sourceSha256 !== revision.sourceSha256 || saved.canonicalRevision !== revision.canonicalRevision
        || row.source_path === sourcePath) { this.database.exec("COMMIT"); return false; }
      this.database.prepare("UPDATE sources SET source_path=? WHERE source_id=?").run(sourcePath, revision.sourceId);
      this.database.prepare("UPDATE chunks SET source_path=? WHERE source_id=?").run(sourcePath, revision.sourceId);
      this.database.prepare("DELETE FROM readiness_cache WHERE source_path IN (?, ?)").run(String(row.source_path), sourcePath);
      this.bumpGeneration();
      this.database.exec("COMMIT"); return true;
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }

  saveJobBatch(batch: StoredJobBatch): void {
    this.database.prepare(`INSERT INTO job_batches
      (quote_id, batch_ordinal, request_id, recovery_request_id, chunk_ids_json, actual_tokens, usage_basis, charged_tokens, status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(quote_id, batch_ordinal) DO UPDATE SET request_id=excluded.request_id,
      recovery_request_id=excluded.recovery_request_id, chunk_ids_json=excluded.chunk_ids_json,
      actual_tokens=excluded.actual_tokens, usage_basis=excluded.usage_basis, charged_tokens=excluded.charged_tokens,
      status=excluded.status, updated_at=excluded.updated_at`)
      .run(batch.quoteId, batch.batchOrdinal, batch.requestId, batch.recoveryRequestId ?? null,
        JSON.stringify(batch.chunkIds), batch.actualTokens, batch.usageBasis ?? null, batch.chargedTokens, batch.status, new Date().toISOString());
  }

  loadJobBatch(quoteId: string, batchOrdinal: number): StoredJobBatch | undefined {
    const row = this.database.prepare("SELECT * FROM job_batches WHERE quote_id=? AND batch_ordinal=?").get(quoteId, batchOrdinal) as Record<string, unknown> | undefined;
    return row ? {
      quoteId, batchOrdinal, requestId: String(row.request_id),
      recoveryRequestId: row.recovery_request_id ? String(row.recovery_request_id) : undefined,
      chunkIds: parseJson<string[]>(row.chunk_ids_json ?? "[]"),
      actualTokens: row.actual_tokens === null ? null : Number(row.actual_tokens),
      usageBasis: row.usage_basis === null ? undefined : row.usage_basis as "measured" | "unknown",
      chargedTokens: Number(row.charged_tokens),
      status: String(row.status) as StoredJobBatch["status"],
    } : undefined;
  }

  /** A renewed quote is not a new paid operation when an identical ordered
   * provider input already has an unsettled durable request. Occurrence IDs and
   * locations may differ; only exact text under the same model is reusable. */
  findUnsettledBatch(chunks: readonly EmbeddingChunk[]): StoredJobBatch | undefined {
    return this.unsettledInputs().find(({ chunks: input }) => input.length === chunks.length
      && input.every((chunk, i) => chunk.text === chunks[i]!.text && chunk.textFingerprint === chunks[i]!.textFingerprint))?.job;
  }

  /** Original provider membership is immutable, even when a new quote batches differently. */
  unsettledInputs(): { job: StoredJobBatch; chunks: EmbeddingChunk[] }[] {
    const rows = this.database.prepare(`SELECT j.quote_id, j.batch_ordinal FROM job_batches j
      JOIN quotes q ON q.quote_id=j.quote_id
      WHERE j.status <> 'completed' AND q.model=? ORDER BY j.updated_at DESC`).all(embeddingModel) as Record<string, unknown>[];
    const seen = new Set<string>();
    return rows.flatMap(row => {
      const job = this.loadJobBatch(String(row.quote_id), Number(row.batch_ordinal))!;
      if (seen.has(job.requestId)) return [];
      seen.add(job.requestId);
      const saved = this.loadQuote(job.quoteId);
      if (!saved) throw new Error("Unsettled embedding request lost its quoted input.");
      const byId = new Map(saved.chunks.map(chunk => [chunk.id, chunk]));
      const chunks = job.chunkIds.map(id => byId.get(id));
      if (chunks.some(chunk => !chunk)) throw new Error("Unsettled embedding request membership is corrupt.");
      return [{ job, chunks: chunks as EmbeddingChunk[] }];
    });
  }

  persistBatchVectors(batch: StoredJobBatch, chunks: readonly EmbeddingChunk[], vectors: readonly number[][], usage: EmbeddingUsage): void {
    if (chunks.length !== vectors.length || chunks.map((chunk) => chunk.id).join("\0") !== batch.chunkIds.join("\0")) {
      throw new Error("Embedding batch vectors do not match the persisted request membership.");
    }
    if (chunks.some(chunk => chunk.textFingerprint !== sha256(chunk.text))) throw new Error("Embedding input fingerprint mismatch.");
    this.database.exec("BEGIN IMMEDIATE");
    try {
      // Durable paid input results are independent of evidence occurrences.
      // Until final guarded publication, an interrupted or stale job must not
      // replace source fingerprints, locations or searchable chunks.
      const insert = this.database.prepare(`INSERT INTO vector_inputs
        (model, text_fingerprint, text, dimensions, vector_blob, created_at)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(model, text_fingerprint) DO NOTHING`);
      chunks.forEach((chunk, index) => {
        insert.run(embeddingModel, chunk.textFingerprint, chunk.text, vectors[index]!.length,
          serializeVector(vectors[index]!), new Date().toISOString());
      });
      this.saveJobBatch({ ...batch, status: "completed", actualTokens: usage.totalTokens, usageBasis: usage.basis, chargedTokens: usage.chargedTokens });
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  completedJobSummary(quoteId: string): { chunks: number; actualTokens: number | null; chargedTokens: number } {
    const rows = this.database.prepare(`SELECT chunk_ids_json, actual_tokens, charged_tokens FROM job_batches
      WHERE quote_id=? AND status='completed'`).all(quoteId) as Array<{ chunk_ids_json: string; actual_tokens: number | null; charged_tokens: number }>;
    return rows.reduce<{ chunks: number; actualTokens: number | null; chargedTokens: number }>((summary, row) => ({
      chunks: summary.chunks + parseJson<string[]>(row.chunk_ids_json).length,
      actualTokens: summary.actualTokens === null || row.actual_tokens === null ? null : summary.actualTokens + Number(row.actual_tokens),
      chargedTokens: summary.chargedTokens + Number(row.charged_tokens),
    }), { chunks: 0, actualTokens: 0, chargedTokens: 0 });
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

  indexGeneration(): number { return Number(this.getMetadata("index_generation") ?? "0"); }

  private bumpGeneration(): void { this.setMetadata("index_generation", String(this.indexGeneration() + 1)); }

  sourceChunkerCurrent(sourceId: string): boolean {
    return this.getMetadata(`chunker_version:${sourceId}`) === embeddingChunkerVersion;
  }

  incompleteSourceIds(): Set<string> {
    const rows = this.database.prepare(`SELECT s.source_id, COUNT(v.chunk_id) count FROM sources s
      LEFT JOIN chunks c ON c.source_id=s.source_id LEFT JOIN vectors v ON v.chunk_id=c.chunk_id GROUP BY s.source_id`).all() as Array<{ source_id: string; count: number }>;
    return new Set(rows.filter(row => Number(this.getMetadata(`chunk_count:${row.source_id}`) ?? row.count) > row.count).map(row => row.source_id));
  }

  removeSource(sourceId: string): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const removed = this.database.prepare("DELETE FROM sources WHERE source_id=?").run(sourceId);
      if (removed.changes) this.bumpGeneration();
      this.database.prepare("DELETE FROM metadata WHERE key IN (?, ?)").run(`chunker_version:${sourceId}`, `chunk_count:${sourceId}`);
      this.database.exec("COMMIT");
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }

  private getMetadata(key: string): string | undefined {
    const row = this.database.prepare("SELECT value FROM metadata WHERE key=?").get(key) as { value?: string } | undefined;
    return row?.value;
  }

  private setMetadata(key: string, value: string): void {
    this.database.prepare("INSERT INTO metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
  }

  private initializeSchema(): void {
    this.database.exec("CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const version = this.getMetadata("schema_version");
    if (version && Number(version) !== embeddingIndexSchemaVersion) throw new Error("Unsupported pre-release local index. Use a new test project; existing source files are unchanged.");
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sources (source_id TEXT PRIMARY KEY, source_path TEXT NOT NULL, source_revision_json TEXT NOT NULL, source_fingerprint TEXT NOT NULL, indexed_at TEXT NOT NULL, model TEXT NOT NULL, embedding_scope_json TEXT);
      CREATE INDEX IF NOT EXISTS sources_path ON sources(source_path);
      CREATE TABLE IF NOT EXISTS chunks (
        chunk_id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(source_id) ON DELETE CASCADE, source_path TEXT NOT NULL,
        source_fingerprint TEXT NOT NULL, ordinal INTEGER NOT NULL, text TEXT NOT NULL, text_fingerprint TEXT NOT NULL,
        line_start INTEGER NOT NULL, line_end INTEGER NOT NULL, source_locations_json TEXT NOT NULL,
        page_start INTEGER, page_end INTEGER, pages_json TEXT NOT NULL DEFAULT '[]', page_spans_json TEXT NOT NULL DEFAULT '[]',
        input_tokens INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chunks_source ON chunks(source_path, ordinal);
      CREATE INDEX IF NOT EXISTS chunks_text_fingerprint ON chunks(text_fingerprint);
      CREATE TABLE IF NOT EXISTS vectors (
        chunk_id TEXT PRIMARY KEY REFERENCES chunks(chunk_id) ON DELETE CASCADE, model TEXT NOT NULL,
        dimensions INTEGER NOT NULL, vector_blob BLOB NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS vector_inputs (
        model TEXT NOT NULL, text_fingerprint TEXT NOT NULL, text TEXT NOT NULL,
        dimensions INTEGER NOT NULL, vector_blob BLOB NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY(model, text_fingerprint)
      );
      CREATE TABLE IF NOT EXISTS quotes (
        quote_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, status TEXT NOT NULL,
        source_paths_json TEXT NOT NULL, source_set_fingerprint TEXT NOT NULL, chunk_count INTEGER NOT NULL,
        changed_chunk_count INTEGER NOT NULL, reused_chunk_count INTEGER NOT NULL, input_tokens INTEGER NOT NULL,
        model TEXT NOT NULL, pricing_version TEXT NOT NULL, snapshot_json TEXT NOT NULL, query_authorization_hours INTEGER NOT NULL, source_scopes_json TEXT
      );
      CREATE TABLE IF NOT EXISTS quote_chunks (
        quote_id TEXT NOT NULL REFERENCES quotes(quote_id) ON DELETE CASCADE, chunk_id TEXT NOT NULL,
        source_path TEXT NOT NULL, source_fingerprint TEXT NOT NULL, ordinal INTEGER NOT NULL, text TEXT NOT NULL,
        text_fingerprint TEXT NOT NULL, line_start INTEGER NOT NULL, line_end INTEGER NOT NULL,
        source_locations_json TEXT NOT NULL, page_start INTEGER, page_end INTEGER,
        pages_json TEXT NOT NULL DEFAULT '[]', page_spans_json TEXT NOT NULL DEFAULT '[]',
        input_tokens INTEGER NOT NULL, PRIMARY KEY(quote_id, chunk_id)
      );
      CREATE TABLE IF NOT EXISTS job_batches (
        quote_id TEXT NOT NULL REFERENCES quotes(quote_id) ON DELETE CASCADE, batch_ordinal INTEGER NOT NULL,
        request_id TEXT NOT NULL, recovery_request_id TEXT, chunk_ids_json TEXT NOT NULL,
        actual_tokens INTEGER, usage_basis TEXT, charged_tokens INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL, updated_at TEXT NOT NULL,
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
    inputTokens: Number(row.input_tokens),
  };
}

function parseJson<T>(value: unknown): T {
  return JSON.parse(String(value)) as T;
}
