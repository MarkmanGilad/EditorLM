import { randomUUID } from "node:crypto";

import { chunkSource } from "./chunker.js";
import { fingerprintSourceSet, normalizeText, sha256 } from "./fingerprints.js";
import { EmbeddingIndexStore } from "./indexStore.js";
import { embeddingModel, type AccountAllowanceSnapshot, type EmbeddingChunk, type EmbeddingQuote, type EmbeddingStatus, type SemanticSearchResult } from "./models.js";
import { assertInitializedProject, loadEmbeddableSources, readAccountSnapshot, writeAccountSnapshot } from "./projectCorpus.js";
import { rankByCosine } from "./semanticRanker.js";

export interface EmbeddingBridge {
  accountSnapshot(projectRoot: string): Promise<AccountAllowanceSnapshot>;
  embed(projectRoot: string, request: {
    requestId: string;
    chunks: string[];
    recoveryOfRequestId?: string;
  }): Promise<{ embeddings: number[][]; usage: { totalTokens: number } }>;
}

export class EmbeddingBridgeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "EmbeddingBridgeError";
  }
}

export class EditorLmEmbeddingService {
  constructor(private readonly projectRoot: string, private readonly bridge: EmbeddingBridge) {}

  async projectStatus(): Promise<{
    initialized: true;
    registeredSources: number;
    processedSources: number;
    accountSnapshot: AccountAllowanceSnapshot;
    embedding: EmbeddingStatus;
  }> {
    await assertInitializedProject(this.projectRoot);
    const snapshot = await this.bridge.accountSnapshot(this.projectRoot);
    await writeAccountSnapshot(this.projectRoot, snapshot);
    const sources = await loadEmbeddableSources(this.projectRoot).catch(() => []);
    const embedding = await this.embeddingStatus();
    return {
      initialized: true,
      registeredSources: await registeredSourceCount(this.projectRoot),
      processedSources: sources.length,
      accountSnapshot: snapshot,
      embedding,
    };
  }

  async quoteEmbedding(sourcePaths?: readonly string[]): Promise<EmbeddingQuote> {
    const snapshot = await readAccountSnapshot(this.projectRoot);
    if (!snapshot || Date.parse(snapshot.expiresAt) <= Date.now()) {
      throw new EmbeddingBridgeError("account_snapshot_required", "Call editorlm_project_status before requesting an embedding quote.");
    }
    if (snapshot.accountStatus !== "active") throw new EmbeddingBridgeError("account_inactive", "An active EditorLM account is required.");
    if (snapshot.model !== embeddingModel) throw new Error("The account snapshot uses an unsupported embedding model.");
    const sources = await loadEmbeddableSources(this.projectRoot, sourcePaths);
    const chunks = sources.flatMap((source) => chunkSource(source));
    const store = new EmbeddingIndexStore(this.projectRoot);
    try {
      const changed = chunks.filter((chunk) => !store.hasCurrentVector(chunk));
      const estimatedTokens = changed.reduce((total, chunk) => total + chunk.estimatedTokens, 0);
      const available = snapshot.allowanceTokens - snapshot.usedTokens - snapshot.reservedTokens;
      if (estimatedTokens > available) throw new EmbeddingBridgeError("allowance_exhausted", "The estimated embedding scope exceeds the current allowance snapshot.");
      const quote: EmbeddingQuote = {
        quoteId: randomUUID(),
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        sourcePaths: sources.map((source) => source.relativePath),
        sourceSetFingerprint: fingerprintSourceSet(sources.map((source) => ({ relativePath: source.relativePath, fingerprint: source.sourceFingerprint }))),
        chunkCount: chunks.length,
        changedChunkCount: changed.length,
        reusedChunkCount: chunks.length - changed.length,
        estimatedTokens,
        allowanceRemainingBefore: available,
        allowanceRemainingAfterMaximum: available - estimatedTokens,
        model: embeddingModel,
        pricingVersion: snapshot.pricingVersion,
        estimatedProviderMicrousd: snapshot.inputMicrousdPerMillionTokens === undefined ? undefined
          : Math.ceil(estimatedTokens * snapshot.inputMicrousdPerMillionTokens / 1_000_000),
        queryAuthorizationHours: 8,
      };
      store.saveQuote(quote, chunks, snapshot);
      return quote;
    } finally {
      store.close();
    }
  }

  async embedSources(quoteId: string): Promise<{
    quoteId: string;
    embeddedChunks: number;
    reusedChunks: number;
    totalTokens: number;
    queryAuthorizedUntil: string;
  }> {
    const store = new EmbeddingIndexStore(this.projectRoot);
    try {
      const saved = store.loadQuote(quoteId);
      if (!saved) throw new EmbeddingBridgeError("quote_not_found", "Embedding quote does not exist.");
      if (saved.status !== "quoted" && saved.status !== "executing") throw new EmbeddingBridgeError("quote_unavailable", `Embedding quote is ${saved.status}.`);
      if (Date.parse(saved.quote.expiresAt) <= Date.now()) throw new EmbeddingBridgeError("quote_expired", "Embedding quote expired; request a new quote.");
      const sources = await loadEmbeddableSources(this.projectRoot, saved.quote.sourcePaths);
      const fingerprint = fingerprintSourceSet(sources.map((source) => ({ relativePath: source.relativePath, fingerprint: source.sourceFingerprint })));
      const currentChunks = sources.flatMap((source) => chunkSource(source));
      if (fingerprint !== saved.quote.sourceSetFingerprint || !sameChunkSet(currentChunks, saved.chunks)) {
        throw new EmbeddingBridgeError("requote_required", "One or more selected sources changed after the quote.");
      }
      store.markQuoteStatus(quoteId, "executing");
      const batches = makeBatches(currentChunks);
      for (let ordinal = 0; ordinal < batches.length; ordinal += 1) {
        const batch = batches[ordinal]!;
        let job = store.loadJobBatch(quoteId, ordinal);
        const chunksById = new Map(batch.map((chunk) => [chunk.id, chunk]));
        const requestChunks = job?.chunkIds.length
          ? job.chunkIds.map((chunkId) => chunksById.get(chunkId)).filter((chunk): chunk is EmbeddingChunk => Boolean(chunk))
          : batch.filter((chunk) => !store.hasCurrentVector(chunk));
        if (requestChunks.length === 0 || requestChunks.every((chunk) => store.hasCurrentVector(chunk))) continue;
        if (!job || job.chunkIds.length === 0) {
          job = {
            quoteId,
            batchOrdinal: ordinal,
            requestId: job?.requestId ?? randomUUID(),
            recoveryRequestId: job?.recoveryRequestId,
            chunkIds: requestChunks.map((chunk) => chunk.id),
            actualTokens: job?.actualTokens ?? 0,
            status: job?.status ?? "pending",
          };
          store.saveJobBatch(job);
        }
        let result;
        try {
          result = await this.bridge.embed(this.projectRoot, { requestId: job.requestId, chunks: requestChunks.map((chunk) => chunk.text) });
        } catch (error) {
          if (!(error instanceof EmbeddingBridgeError) || error.code !== "request_already_completed") {
            store.saveJobBatch({ ...job, status: "failed" });
            throw error;
          }
          const recoveryRequestId = job.recoveryRequestId ?? randomUUID();
          job = { ...job, recoveryRequestId, status: "recovery-required" };
          store.saveJobBatch(job);
          result = await this.bridge.embed(this.projectRoot, {
            requestId: recoveryRequestId,
            recoveryOfRequestId: job.requestId,
            chunks: requestChunks.map((chunk) => chunk.text),
          });
        }
        if (result.embeddings.length !== requestChunks.length) throw new Error("Gateway vector count did not match the approved batch.");
        store.persistBatchVectors(job, requestChunks, result.embeddings, result.usage.totalTokens);
      }

      for (const source of sources) {
        const chunks = currentChunks.filter((chunk) => chunk.sourcePath === source.relativePath);
        const vectors = chunks.map((chunk) => store.vectorForChunk(chunk.id));
        if (vectors.some((vector) => !vector)) throw new Error(`A vector is missing for ${source.relativePath}.`);
        store.replaceSourceVectors(source.relativePath, source.sourceFingerprint, chunks, vectors as number[][]);
      }
      const queryAuthorizedUntil = new Date(Date.now() + saved.quote.queryAuthorizationHours * 60 * 60_000).toISOString();
      store.authorizeQueries(queryAuthorizedUntil);
      store.markQuoteStatus(quoteId, "completed");
      const completed = store.completedJobSummary(quoteId);
      return { quoteId, embeddedChunks: completed.chunks, reusedChunks: currentChunks.length - completed.chunks, totalTokens: completed.actualTokens, queryAuthorizedUntil };
    } catch (error) {
      if (error instanceof EmbeddingBridgeError && ["quote_expired", "requote_required"].includes(error.code)) {
        store.markQuoteStatus(quoteId, "failed");
      }
      throw error;
    } finally {
      store.close();
    }
  }

  async embeddingStatus(sourcePaths?: readonly string[]): Promise<EmbeddingStatus> {
    const store = new EmbeddingIndexStore(this.projectRoot);
    try {
      const indexed = store.indexedSources();
      const statusScope = sourcePaths ?? indexed.map((source) => source.sourcePath);
      const sources = statusScope.length > 0 ? await loadEmbeddableSources(this.projectRoot, statusScope).catch(() => []) : [];
      const current = new Map(sources.map((source) => [source.relativePath, source.sourceFingerprint]));
      const staleSources = indexed.filter((source) => current.get(source.sourcePath) !== source.sourceFingerprint).map((source) => source.sourcePath);
      const counts = store.counts();
      return {
        model: embeddingModel,
        indexedSources: counts.sources,
        indexedChunks: counts.chunks,
        staleSources,
        queryAuthorizedUntil: store.queryAuthorizedUntil(),
        accountSnapshot: await readAccountSnapshot(this.projectRoot),
      };
    } finally {
      store.close();
    }
  }

  async semanticSearch(query: string, scope?: readonly string[], limit = 8): Promise<SemanticSearchResult[]> {
    const normalizedQuery = normalizeText(query);
    if (!normalizedQuery || normalizedQuery.length > 4_000) throw new Error("Semantic query must contain between 1 and 4,000 characters.");
    const store = new EmbeddingIndexStore(this.projectRoot);
    try {
      const authorization = store.queryAuthorizedUntil();
      if (!authorization || Date.parse(authorization) <= Date.now()) {
        throw new EmbeddingBridgeError("query_authorization_required", "Query embedding authorization is missing or expired; request a new embedding quote and approval.");
      }
      const candidates = store.allVectors(scope);
      if (candidates.length === 0) {
        throw new EmbeddingBridgeError("no_indexed_sources", "No indexed source chunks match the requested semantic-search scope.");
      }
      const currentScope = scope ?? [...new Set(candidates.map((item) => item.sourcePath))];
      const currentSources = await loadEmbeddableSources(this.projectRoot, currentScope);
      const current = new Map(currentSources.map((source) => [source.relativePath, source.sourceFingerprint]));
      const queryFingerprint = sha256(`${embeddingModel}\0${normalizedQuery}`);
      let queryVector = store.cachedQueryVector(queryFingerprint);
      if (!queryVector) {
        const savedRequest = store.queryRequest(queryFingerprint);
        const requestId = savedRequest?.requestId ?? randomUUID();
        if (!savedRequest) store.saveQueryRequest(queryFingerprint, requestId);
        let result;
        try {
          result = await this.bridge.embed(this.projectRoot, { requestId, chunks: [normalizedQuery] });
        } catch (error) {
          if (!(error instanceof EmbeddingBridgeError) || error.code !== "request_already_completed") throw error;
          const recoveryRequestId = savedRequest?.recoveryRequestId ?? randomUUID();
          store.saveQueryRequest(queryFingerprint, requestId, recoveryRequestId);
          result = await this.bridge.embed(this.projectRoot, { requestId: recoveryRequestId, recoveryOfRequestId: requestId, chunks: [normalizedQuery] });
        }
        queryVector = result.embeddings[0];
        if (!queryVector) throw new Error("Gateway returned no query vector.");
        store.cacheQueryVector(queryFingerprint, queryVector);
      }
      const ranked = rankByCosine(queryVector, candidates.map((item) => ({ item, vector: item.vector })), limit);
      return ranked.map(({ item, score }) => ({
        sourcePath: item.sourcePath,
        sourceFingerprint: item.sourceFingerprint,
        lineStart: item.lineStart,
        lineEnd: item.lineEnd,
        sourceLocations: item.sourceLocations,
        excerpt: item.text.length > 600 ? `${item.text.slice(0, 597)}...` : item.text,
        score,
        stale: current.get(item.sourcePath) !== item.sourceFingerprint,
      }));
    } finally {
      store.close();
    }
  }

  revokeQueryAuthorization(): void {
    const store = new EmbeddingIndexStore(this.projectRoot);
    try { store.revokeQueryAuthorization(); } finally { store.close(); }
  }
}

function sameChunkSet(left: readonly EmbeddingChunk[], right: readonly EmbeddingChunk[]): boolean {
  return left.length === right.length && left.every((chunk, index) => chunk.id === right[index]?.id && chunk.sourceFingerprint === right[index]?.sourceFingerprint);
}

function makeBatches(chunks: readonly EmbeddingChunk[]): EmbeddingChunk[][] {
  const batches: EmbeddingChunk[][] = [];
  let batch: EmbeddingChunk[] = [];
  let characters = 0;
  for (const chunk of chunks) {
    if (batch.length >= 32 || characters + chunk.text.length > 400_000) {
      batches.push(batch);
      batch = [];
      characters = 0;
    }
    batch.push(chunk);
    characters += chunk.text.length;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

async function registeredSourceCount(projectRoot: string): Promise<number> {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  try {
    const registry = JSON.parse(await fs.readFile(path.join(projectRoot, ".editorlm", "state", "source-registry.json"), "utf8")) as { sources?: object };
    return Object.keys(registry.sources ?? {}).length;
  } catch {
    return 0;
  }
}
