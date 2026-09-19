import type { PathCollisionStatus } from "../sources/sourceDiscovery.js";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { EmbeddingUsage } from "../gateway/embeddingInput.js";
import { maximumEmbeddingChunks, maximumEmbeddingRequestCharacters } from "../gateway/embeddingInput.js";

import { chunkSource } from "./chunker.js";
import { fingerprintSourceSet, normalizeText, sha256 } from "./fingerprints.js";
import { EmbeddingIndexStore } from "./indexStore.js";
import { currentIndexedSourcePaths } from "./indexIdentity.js";
import { embeddingModel, type AccountAllowanceSnapshot, type EmbeddingChunk, type EmbeddingQuote, type EmbeddingStatus, type SemanticSearchResult } from "./models.js";
import { assertInitializedProject, loadSearchSources, type SearchSourceExclusion, loadEmbeddableSources, readAccountSnapshot, readCorpusProcessingStatus, writeAccountSnapshot } from "./projectCorpus.js";
import { rankByCosine } from "./semanticRanker.js";
import { recordQueryUsage } from "./queryUsage.js";
import { readSourceRegistry, saveSourceRegistry, withRegistryLock } from "../sources/sourceRegistry.js";
import { assertSourceRevision, publishDomainState, type SourceLifecycle } from "../shared/sourceState.js";

export interface EmbeddingBridge {
  accountSnapshot(projectRoot: string): Promise<AccountAllowanceSnapshot>;
  embed(projectRoot: string, request: {
    requestId: string;
    chunks: string[];
    recoveryOfRequestId?: string;
  }): Promise<{ embeddings: number[][]; usage: EmbeddingUsage }>;
}

export class EmbeddingBridgeError extends Error {
  constructor(readonly code: string, message: string, readonly publicMessage = true) {
    super(message);
    this.name = "EmbeddingBridgeError";
  }
}

export interface EmbeddingEstimate {
  sourcePaths: string[];
  chunkCount: number;
  inputTokens: number;
}

/** Select the local estimate before invoking any account/index-dependent quote work. */
export async function embeddingQuoteRequest(mode: unknown, operations: {
  estimate(): Promise<EmbeddingEstimate>;
  quote(): Promise<EmbeddingQuote>;
}) {
  if (mode === "estimate") {
    const estimate = await operations.estimate();
    return { ...estimate, mode: "estimate" as const, tokenBasis: "total" as const, totalInputTokens: estimate.inputTokens };
  }
  if (mode === undefined || mode === "quote") {
    const quote = await operations.quote();
    return { ...quote, mode: "quote" as const, tokenBasis: "changed" as const, changedInputTokens: quote.inputTokens };
  }
  throw new EmbeddingBridgeError("invalid_embedding_mode", "Use estimate or quote for the embedding mode.");
}

export class EditorLmEmbeddingService {
  constructor(private readonly projectRoot: string, private readonly bridge: EmbeddingBridge) {}

  async projectStatus(): Promise<{
    sourceStates: Awaited<ReturnType<typeof readCorpusProcessingStatus>>["sourceStates"];
    initialized: true;
    pathCollisions: PathCollisionStatus[];
    registeredSources: number;
    processedSources: number;
    corpusMappedSources: number;
    sourceProcessingComplete: boolean;
    embeddableSources: number;
    accountSnapshot: AccountAllowanceSnapshot;
    embedding: EmbeddingStatus;
  }> {
    await assertInitializedProject(this.projectRoot);
    const snapshot = await this.bridge.accountSnapshot(this.projectRoot);
    await writeAccountSnapshot(this.projectRoot, snapshot);
    const corpus = await readCorpusProcessingStatus(this.projectRoot);
    const embedding = await this.embeddingStatus();
    return {
      sourceStates: corpus.sourceStates,
      initialized: true,
      pathCollisions: corpus.pathCollisions,
      registeredSources: corpus.registeredSources,
      processedSources: corpus.processedSources,
      corpusMappedSources: corpus.corpusMappedSources,
      sourceProcessingComplete: corpus.sourceProcessingComplete,
      embeddableSources: corpus.embeddableSources,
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
      const changed = chunks.filter((chunk) => !store.reusableVectorForChunk(chunk));
      const inputTokens = changed.reduce((total, chunk) => total + chunk.inputTokens, 0);
      const available = snapshot.allowanceTokens - snapshot.usedTokens - snapshot.reservedTokens;
      if (inputTokens > available) throw new EmbeddingBridgeError("allowance_exhausted", "The embedding scope exceeds the current allowance snapshot.");
      const quote: EmbeddingQuote = {
        quoteId: randomUUID(),
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        sourcePaths: sources.map((source) => source.relativePath),
        sourceSetFingerprint: fingerprintSourceSet(sources.map((source) => ({ relativePath: source.relativePath, fingerprint: source.sourceFingerprint }))),
        chunkCount: chunks.length,
        changedChunkCount: changed.length,
        reusedChunkCount: chunks.length - changed.length,
        inputTokens,
        allowanceRemainingBefore: available,
        allowanceRemainingAfterMaximum: available - inputTokens,
        model: embeddingModel,
        pricingVersion: snapshot.pricingVersion,
        estimatedProviderMicrousd: snapshot.inputMicrousdPerMillionTokens === undefined ? undefined
          : Math.ceil(inputTokens * snapshot.inputMicrousdPerMillionTokens / 1_000_000),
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
    totalTokens: number | null;
    chargedTokens: number;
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
      const remaining = currentChunks.filter(chunk => !store.reusableVectorForChunk(chunk));
      if (remaining.reduce((total, chunk) => total + chunk.inputTokens, 0) > saved.quote.inputTokens) {
        throw new EmbeddingBridgeError("requote_required", "Reusable vectors changed after the quote; request a new quote.");
      }
      store.markQuoteStatus(quoteId, "executing");
      const batches = makeBatches(currentChunks);
      for (let ordinal = 0; ordinal < batches.length; ordinal += 1) {
        const batch = batches[ordinal]!;
        let job = store.loadJobBatch(quoteId, ordinal);
        const chunksById = new Map(batch.map((chunk) => [chunk.id, chunk]));
        const requestChunks = job?.chunkIds.length
          ? job.chunkIds.map((chunkId) => chunksById.get(chunkId)).filter((chunk): chunk is EmbeddingChunk => Boolean(chunk))
          : batch.filter((chunk) => !store.reusableVectorForChunk(chunk));
        if (requestChunks.length === 0 || requestChunks.every((chunk) => store.reusableVectorForChunk(chunk))) continue;
        if (!job || job.chunkIds.length === 0) {
          job = {
            quoteId,
            batchOrdinal: ordinal,
            requestId: job?.requestId ?? randomUUID(),
            recoveryRequestId: job?.recoveryRequestId,
            chunkIds: requestChunks.map((chunk) => chunk.id),
            actualTokens: job?.actualTokens ?? null,
            usageBasis: job?.usageBasis,
            chargedTokens: job?.chargedTokens ?? 0,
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
        store.persistBatchVectors(job, requestChunks, result.embeddings, result.usage);
      }

      // A provider call may outlive a source edit. Never report completion or
      // replace the committed source index with an outdated set of locations.
      await withRegistryLock(this.projectRoot, async () => {
        const latest = await loadEmbeddableSources(this.projectRoot, saved.quote.sourcePaths);
        if (!sameChunkSet(currentChunks, latest.flatMap(source => chunkSource(source)))) {
          throw new EmbeddingBridgeError("requote_required", "One or more selected sources changed during embedding.");
        }
        const registry = await readSourceRegistry(this.projectRoot);
        for (const source of sources) {
          const record = registry.sources[source.relativePath];
          if (!record || !source.sourceRevision) throw new Error("Source identity is unavailable for embedding publication.");
          assertSourceRevision(record as SourceLifecycle, source.sourceRevision);
        }
        // Resolve reuse before deleting old occurrences: another selected source
        // may depend on the same exact vector input.
        const publications = sources.map(source => {
          const chunks = currentChunks.filter((chunk) => chunk.sourcePath === source.relativePath);
          const vectors = chunks.map((chunk) => store.reusableVectorForChunk(chunk));
          if (vectors.some((vector) => !vector)) throw new Error(`A vector is missing for ${source.relativePath}.`);
          return { source, chunks, vectors };
        });
        for (const { source, chunks, vectors } of publications) {
          store.replaceSourceVectors(source.relativePath, source.sourceFingerprint, chunks, vectors as number[][], source.sourceRevision!);
          publishDomainState(registry.sources[source.relativePath] as SourceLifecycle, source.sourceRevision!, "embedding",
            { status: "finished", note: "The selected canonical chunks are indexed with the current embedding model." });
        }
        // If this publication fails, the durable vectors remain usable and the
        // executing quote can reconcile the domain on retry without recharging.
        await saveSourceRegistry(this.projectRoot, registry);
        store.markQuoteStatus(quoteId, "completed");
      });
      const completed = store.completedJobSummary(quoteId);
      return { quoteId, embeddedChunks: completed.chunks, reusedChunks: currentChunks.length - completed.chunks, totalTokens: completed.actualTokens, chargedTokens: completed.chargedTokens };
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
    try { await fs.access(path.join(this.projectRoot, ".editorlm/index.sqlite")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { model: embeddingModel, indexedSources: 0, indexedChunks: 0, staleSources: [], accountSnapshot: await readAccountSnapshot(this.projectRoot) };
    }
    const store = new EmbeddingIndexStore(this.projectRoot, true);
    try {
      const indexed = await currentIndexedSourcePaths(this.projectRoot, store.indexedSources());
      const statusScope = sourcePaths ?? indexed.map((source) => source.sourcePath);
      const sources = statusScope.length > 0 ? await loadEmbeddableSources(this.projectRoot, statusScope).catch(() => []) : [];
      const current = new Map(sources.map((source) => [source.relativePath, source.sourceFingerprint]));
      const staleSources = [...new Set(indexed.filter((source) => current.get(source.sourcePath) !== source.sourceFingerprint).map((source) => source.sourcePath))];
      const counts = store.counts();
      return {
        model: embeddingModel,
        indexedSources: counts.sources,
        indexedChunks: counts.chunks,
        staleSources,
        accountSnapshot: await readAccountSnapshot(this.projectRoot),
      };
    } finally {
      store.close();
    }
  }

  async semanticSearch(query: string, scope?: readonly string[], limit = 8): Promise<{ status: "ok" | "no_eligible_candidates"; results: SemanticSearchResult[]; excludedSources: SearchSourceExclusion[]; searchedSourcePaths: string[] }> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error("Semantic result limit must be between 1 and 20.");
    const normalizedQuery = normalizeText(query);
    if (!normalizedQuery || normalizedQuery.length > 4_000) throw new Error("Semantic query must contain between 1 and 4,000 characters.");
    const store = new EmbeddingIndexStore(this.projectRoot);
    try {
      const projected = await currentIndexedSourcePaths(this.projectRoot, store.allVectors());
      const candidates = scope?.length ? projected.filter(item => scope.includes(item.sourcePath)) : projected;
      const currentScope = scope ?? [...new Set(candidates.map(item => item.sourcePath))];
      const initial = await loadSearchSources(this.projectRoot, currentScope);
      const current = new Map(initial.sources.map(source => [source.relativePath, source.sourceFingerprint]));
      const initialChunks = new Map(initial.sources.flatMap(source => chunkSource(source)).map(chunk => [chunk.id, chunk]));
      const excluded = new Map(initial.excluded.map(item => [item.sourcePath, item]));
      const eligible = candidates.filter(item => item.model === embeddingModel
        && current.get(item.sourcePath) === item.sourceFingerprint && sameSearchChunk(item, initialChunks.get(item.id)));
      for (const source of initial.sources) {
        if (!eligible.some(item => item.sourcePath === source.relativePath)) {
          excluded.set(source.relativePath, { sourcePath: source.relativePath,
            reason: candidates.some(item => item.sourcePath === source.relativePath) ? "stale_index" : "not_indexed" });
        }
      }
      const empty = () => ({ status: "no_eligible_candidates" as const, results: [],
        excludedSources: [...excluded.values()].sort((a, b) => a.sourcePath.localeCompare(b.sourcePath)), searchedSourcePaths: [] });
      if (!eligible.length) return empty();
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
        await recordQueryUsage(this.projectRoot, requestId, result.usage);
        store.cacheQueryVector(queryFingerprint, queryVector);
      }
      // Recheck after the potentially remote query; rank only survivors so a
      // newly stale top candidate cannot consume the caller's result limit.
      const final = await loadSearchSources(this.projectRoot, [...new Set(eligible.map(item => item.sourcePath))]);
      for (const item of final.excluded) excluded.set(item.sourcePath, item);
      const finalFingerprints = new Map(final.sources.map(source => [source.relativePath, source.sourceFingerprint]));
      const finalChunks = new Map(final.sources.flatMap(source => chunkSource(source)).map(chunk => [chunk.id, chunk]));
      const survivors = eligible.filter(item => {
        if (finalFingerprints.get(item.sourcePath) === item.sourceFingerprint && sameSearchChunk(item, finalChunks.get(item.id))) return true;
        if (!excluded.has(item.sourcePath)) excluded.set(item.sourcePath, { sourcePath: item.sourcePath, reason: "changed_during_search" });
        return false;
      });
      if (!survivors.length) return empty();
      const ranked = rankByCosine(queryVector, survivors.map((item) => ({ item, vector: item.vector })), limit);
      const suggestions = new Map(final.sources.map(source => [source.relativePath, source.reviewSuggestions ?? []]));
      const reviewStates = new Map(final.sources.map(source => [source.relativePath, source.reviewState]));
      const results = ranked.map(({ item, score }) => ({
        sourceRevision: item.sourceRevision,
        sourcePath: item.sourcePath,
        sourceFingerprint: item.sourceFingerprint,
        lineStart: item.lineStart,
        lineEnd: item.lineEnd,
        sourceLocations: item.sourceLocations,
        pageStart: item.pageStart,
        pageEnd: item.pageEnd,
        pages: item.pages,
        pageSpans: item.pageSpans,
        excerpt: item.text.length > 600 ? `${item.text.slice(0, 597)}...` : item.text,
        score,
        stale: false,
        reviewState: reviewStates.get(item.sourcePath),
        ...(suggestions.get(item.sourcePath)?.length ? { reviewSuggestions: suggestions.get(item.sourcePath)!
          .filter(proposal => item.pages?.includes(proposal.pageNumber)
            || item.sourceLocations.includes(proposal.sourceLocation)) } : {}),
      }));
      return { status: "ok", results,
        excludedSources: [...excluded.values()].sort((a, b) => a.sourcePath.localeCompare(b.sourcePath)),
        searchedSourcePaths: [...new Set(survivors.map(item => item.sourcePath))].sort() };
    } finally {
      store.close();
    }
  }

}

function sameSearchChunk(indexed: EmbeddingChunk, current: EmbeddingChunk | undefined): boolean {
  return !!current && indexed.id === current.id && indexed.text === current.text
    && indexed.lineStart === current.lineStart && indexed.lineEnd === current.lineEnd
    && JSON.stringify(indexed.sourceLocations) === JSON.stringify(current.sourceLocations)
    && JSON.stringify(indexed.pageSpans ?? []) === JSON.stringify(current.pageSpans ?? []);
}

function sameChunkSet(left: readonly EmbeddingChunk[], right: readonly EmbeddingChunk[]): boolean {
  return left.length === right.length && left.every((chunk, index) => sameSearchChunk(chunk, right[index]) && chunk.sourceFingerprint === right[index]?.sourceFingerprint);
}

function makeBatches(chunks: readonly EmbeddingChunk[]): EmbeddingChunk[][] {
  const batches: EmbeddingChunk[][] = [];
  let batch: EmbeddingChunk[] = [];
  let characters = 0;
  for (const chunk of chunks) {
    if (batch.length >= maximumEmbeddingChunks || characters + chunk.text.length > maximumEmbeddingRequestCharacters) {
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
