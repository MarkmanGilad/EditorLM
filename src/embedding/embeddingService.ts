import { compactReadingWarnings, pdfTableContext, readingOrderWarnings } from "../shared/pdfReview.js";
import { snapshotUnits, embeddingAllowance } from "../gateway/accountSnapshot.js";
import { cloudStorageState, type CloudStorageState } from "../gateway/cloudStorage.js";
import { assertProjectMigrationReady, assertSourceMigrationReady } from "../project/projectMigrationGate.js";
import { embeddingFailureState, embeddingMaintenanceEligible, rememberEmbeddingFailure, type EmbeddingFailureContext, type EmbeddingGatewayDiagnostic } from "./embeddingFailure.js";
import { responseFitsBudget } from "../shared/responseBudget.js";
import { withProjectPathCache } from "../shared/projectPaths.js";
import { EmbeddingScopeMappingError, chunkApprovedScope, checkedEmbeddingScope } from "./scopedChunks.js";
import type { EmbeddableSource, EmbeddingScope } from "./models.js";
import type { StoredJobBatch, StoredVectorChunk } from "./indexStore.js";
import { acquireRegisteredSourceOperation, acquireRegisteredEmbeddingOperations, finishRegisteredSourceOperation } from "../sources/sourceOperationRegistry.js";
import { assertSourceOperation, operationMatchesCurrentRevision, type SourceOperation } from "../shared/sourceOperations.js";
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
import { assertInitializedProject, loadSearchSources, type SearchSourceExclusion, selectEmbeddableSources, loadEmbeddableSources, readAccountSnapshot, readCorpusProcessingStatus, writeAccountSnapshot } from "./projectCorpus.js";
import { rankByCosine } from "./semanticRanker.js";
import { recordQueryUsage } from "./queryUsage.js";
import { readSourceRegistry, saveSourceRegistry, withRegistryLock } from "../sources/sourceRegistry.js";
import { sourceRevision, assertSourceRevision, publishDomainState, type SourceLifecycle } from "../shared/sourceState.js";

export interface EmbeddingBridge {
  accountSnapshot(projectRoot: string): Promise<AccountAllowanceSnapshot>;
  embed(projectRoot: string, request: {
    requestId: string;
    chunks: string[];
    recoveryOfRequestId?: string;
  }): Promise<{ embeddings: number[][]; usage: EmbeddingUsage }>;
}

export class EmbeddingBridgeError extends Error {
  constructor(readonly code: string, message: string, readonly publicMessage = true, readonly httpStatus?: number, readonly diagnostic?: EmbeddingGatewayDiagnostic) {
    super(message);
    this.name = "EmbeddingBridgeError";
  }
}

export interface EmbeddingMaintenanceResult {
  status: "skipped" | "pending" | "finished" | "failed";
  reason?: string;
  retryAfterMs?: number;
}

export interface EmbeddingEstimate {
  sourcePaths: string[];
  excludedSources?: SearchSourceExclusion[];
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
  constructor(private readonly projectRoot: string, private readonly bridge: EmbeddingBridge,
    private readonly storage: () => CloudStorageState = cloudStorageState) {}

  async projectStatus(): Promise<{
    sourceStates: Awaited<ReturnType<typeof readCorpusProcessingStatus>>["sourceStates"];
    migrationHolds: Awaited<ReturnType<typeof readCorpusProcessingStatus>>["migrationHolds"];
    initialized: true;
    pathCollisions: PathCollisionStatus[];
    registeredSources: number;
    userSources: number;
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
      migrationHolds: corpus.migrationHolds,
      initialized: true,
      pathCollisions: corpus.pathCollisions,
      registeredSources: corpus.registeredSources,
      userSources: corpus.userSources,
      processedSources: corpus.processedSources,
      corpusMappedSources: corpus.corpusMappedSources,
      sourceProcessingComplete: corpus.sourceProcessingComplete,
      embeddableSources: corpus.embeddableSources,
      accountSnapshot: snapshot,
      embedding,
    };
  }

  async quoteEmbedding(sourcePaths?: readonly string[], sourceScopes?: Record<string, EmbeddingScope>): Promise<EmbeddingQuote> {
    const snapshot = await readAccountSnapshot(this.projectRoot);
    if (!snapshot || Date.parse(snapshot.expiresAt) <= Date.now()) {
      throw new EmbeddingBridgeError("account_snapshot_required", "Call editorlm_project_status before requesting an embedding quote.");
    }
    if (snapshot.accountStatus !== "active") throw new EmbeddingBridgeError("account_inactive", "An active EditorLM account is required.");
    if (snapshot.model !== embeddingModel) throw new Error("The account snapshot uses an unsupported embedding model.");
    const { sources, excluded } = await selectEmbeddableSources(this.projectRoot, sourcePaths);
    if (sourceScopes && Object.keys(sourceScopes).some(source => !sources.some(item => item.relativePath === source))) throw new EmbeddingBridgeError("invalid_embedding_scope", "A location scope must belong to a selected source.");
    const scopes = sourceScopes ? Object.fromEntries(Object.entries(sourceScopes).map(([source, scope]) => [source, checkedEmbeddingScope(scope)])) : undefined;
    const chunks = scopedSourceChunks(sources, scopes);
    await assertProjectMigrationReady(this.projectRoot);
    const store = new EmbeddingIndexStore(this.projectRoot);
    try {
      const changed = chunks.filter((chunk) => !store.reusableVectorForChunk(chunk));
      const inputTokens = changed.reduce((total, chunk) => total + chunk.inputTokens, 0);
      const available = snapshotUnits(snapshot, "available");
      if (!snapshot.unmeteredAccess && (snapshot.balanceUnit === "microcredits" ? inputTokens > 0 && available === 0n : BigInt(inputTokens) > available)) throw new EmbeddingBridgeError("allowance_exhausted", "The embedding scope exceeds the current allowance snapshot.");
      const quote: EmbeddingQuote = {
        ...(scopes ? { sourceScopes: scopes } : {}),
        quoteId: randomUUID(),
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        sourcePaths: sources.map((source) => source.relativePath),
        excludedSources: excluded,
        sourceSetFingerprint: fingerprintSourceSet(sources.map((source) => ({ relativePath: source.relativePath, fingerprint: source.sourceFingerprint }))),
        chunkCount: chunks.length,
        changedChunkCount: changed.length,
        reusedChunkCount: chunks.length - changed.length,
        inputTokens,
        ...embeddingAllowance(snapshot, inputTokens),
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

  async embedSources(quoteId: string) { return this.executeEmbeddingQuote(quoteId); }

  private async executeEmbeddingQuote(quoteId: string, assertAuthorization?: () => Promise<void>, maintainedOperation?: SourceOperation): Promise<{
    quoteId: string;
    embeddedChunks: number;
    reusedChunks: number;
    totalTokens: number | null;
    chargedTokens: number;
  }> {
    await assertProjectMigrationReady(this.projectRoot);
    const store = new EmbeddingIndexStore(this.projectRoot);
    const owned: SourceOperation[] = [];
    // One admitted invocation may finish. An existing exact request or paid
    // vector is recovery, not permission to add new material on a later call.
    let newMaterialAdmitted = false;
    const failureContext: EmbeddingFailureContext = { stage: "validation" };
    try {
      await assertAuthorization?.();
      const saved = store.loadQuote(quoteId);
      if (!saved) throw new EmbeddingBridgeError("quote_not_found", "Embedding quote does not exist.");
      if (saved.status !== "quoted" && saved.status !== "executing") throw new EmbeddingBridgeError("quote_unavailable", `Embedding quote is ${saved.status}.`);
      if (Date.parse(saved.quote.expiresAt) <= Date.now()) throw new EmbeddingBridgeError("quote_expired", "Embedding quote expired; request a new quote.");
      const sources = await loadEmbeddableSources(this.projectRoot, saved.quote.sourcePaths);
      const fingerprint = fingerprintSourceSet(sources.map((source) => ({ relativePath: source.relativePath, fingerprint: source.sourceFingerprint })));
      const currentChunks = scopedSourceChunks(sources, saved.quote.sourceScopes);
      if (fingerprint !== saved.quote.sourceSetFingerprint || !sameChunkSet(currentChunks, saved.chunks)) {
        throw new EmbeddingBridgeError("requote_required", "One or more selected sources changed after the quote.");
      }
      const remaining = currentChunks.filter(chunk => !store.reusableVectorForChunk(chunk));
      if (remaining.reduce((total, chunk) => total + chunk.inputTokens, 0) > saved.quote.inputTokens) {
        throw new EmbeddingBridgeError("requote_required", "Reusable vectors changed after the quote; request a new quote.");
      }
      if (maintainedOperation) {
        if (sources.length !== 1 || sources[0]!.sourceRevision?.sourceId !== maintainedOperation.sourceId) throw new Error("Maintenance ownership must match the quote scope.");
      } else {
        const acquired = await acquireRegisteredEmbeddingOperations(this.projectRoot,
          sources.map(source => ({ source: source.relativePath, revision: source.sourceRevision! })), { ownerId: randomUUID(), ownerPid: process.pid });
        if (!acquired) throw new EmbeddingBridgeError("embedding_in_progress", "Embedding is already running for a selected source. Wait for its current operation before retrying this quote.");
        owned.push(...acquired);
        assertAuthorization = async () => {
          const registry = await readSourceRegistry(this.projectRoot);
          for (const [index, source] of sources.entries()) {
            const record = registry.sources[source.relativePath] as SourceLifecycle | undefined;
            if (!record || registry.unresolvedIdentities[source.relativePath] || !operationMatchesCurrentRevision(record, owned[index]!)) {
              throw new EmbeddingBridgeError("requote_required", "The selected source changed during embedding.");
            }
            assertSourceOperation(record, "embedding", owned[index]!);
          }
        };
      }
      store.markQuoteStatus(quoteId, "executing");
      const batches = makeBatches(currentChunks);
      let recoveredChunks = 0, recoveredCharges = 0, recoveredTokens: number | null = 0;
      priorRequests: for (const prior of store.unsettledInputs()) {
        if (prior.job.quoteId === quoteId || prior.chunks.every(chunk => store.reusableVectorForChunk(chunk))) continue;
        const missing = prior.chunks.filter(chunk => !store.reusableVectorForChunk(chunk));
        if (!missing.some(chunk => currentChunks.some(current => current.text === chunk.text))) continue;
        // The existing same-batch path retains its receipt under the current quote.
        if (batches.some(batch => {
          const needed = batch.filter(chunk => !store.reusableVectorForChunk(chunk));
          return needed.length === prior.chunks.length && needed.every((chunk, i) => chunk.text === prior.chunks[i]!.text);
        })) continue;
        const available = currentChunks.map(chunk => chunk.text);
        for (const chunk of prior.chunks) {
          const index = available.indexOf(chunk.text);
          // A narrowed scope must not resend excluded text. Start a fresh
          // request for current missing inputs; a small duplicate charge is
          // accepted instead of adding a separate recovery approval workflow.
          if (index < 0) continue priorRequests;
          available.splice(index, 1);
        }
        failureContext.requestId = prior.job.requestId;
        failureContext.recoveryRequestId = prior.job.recoveryRequestId;
        const usage = await this.executeBatch(store, prior.job, prior.chunks, assertAuthorization);
        recoveredChunks += currentChunks.filter(chunk => missing.some(old => old.text === chunk.text)).length;
        recoveredCharges += usage.chargedTokens;
        recoveredTokens = recoveredTokens === null || usage.totalTokens === null ? null : recoveredTokens + usage.totalTokens;
      }
      for (let ordinal = 0; ordinal < batches.length; ordinal += 1) {
        const batch = batches[ordinal]!;
        let job = store.loadJobBatch(quoteId, ordinal);
        const chunksById = new Map(batch.map((chunk) => [chunk.id, chunk]));
        const requestChunks = job?.chunkIds.length
          ? job.chunkIds.map((chunkId) => chunksById.get(chunkId)).filter((chunk): chunk is EmbeddingChunk => Boolean(chunk))
          : batch.filter((chunk) => !store.reusableVectorForChunk(chunk));
        if (requestChunks.length === 0 || requestChunks.every((chunk) => store.reusableVectorForChunk(chunk))) continue;
        if (!job || job.chunkIds.length === 0) {
          const unsettled = store.findUnsettledBatch(requestChunks);
          if (!unsettled && !newMaterialAdmitted) {
            let state: string;
            try { state = this.storage().state; } catch { state = "unknown"; }
            if (state !== "available") throw new EmbeddingBridgeError(
              state === "full" ? "storage_quota_exceeded" : "storage_policy_unavailable",
              state === "full" ? "Cloud storage is at its limit. Remove files or increase storage before embedding new material."
                : "Cloud storage availability cannot be verified. Retry when the account service is available.");
            newMaterialAdmitted = true;
          }
          job = {
            quoteId,
            batchOrdinal: ordinal,
            requestId: unsettled?.requestId ?? job?.requestId ?? randomUUID(),
            recoveryRequestId: unsettled?.recoveryRequestId ?? job?.recoveryRequestId,
            chunkIds: requestChunks.map((chunk) => chunk.id),
            actualTokens: job?.actualTokens ?? null,
            usageBasis: job?.usageBasis,
            chargedTokens: job?.chargedTokens ?? 0,
            status: job?.status ?? "pending",
          };
          failureContext.stage = "request_checkpoint";
          store.saveJobBatch(job);
          failureContext.stage = "validation";
        }
        failureContext.requestId = job.requestId;
        failureContext.recoveryRequestId = job.recoveryRequestId;
        await this.executeBatch(store, job, requestChunks, assertAuthorization);
      }

      failureContext.stage = "publication";
      // A fully cached quote has no provider request ID to recover by.
      failureContext.quoteId = quoteId;
      // A provider call may outlive a source edit. Never report completion or
      // replace the committed source index with an outdated set of locations.
      await withRegistryLock(this.projectRoot, async () => {
        await assertAuthorization?.();
        const latest = await loadEmbeddableSources(this.projectRoot, saved.quote.sourcePaths);
        if (!sameChunkSet(currentChunks, scopedSourceChunks(latest, saved.quote.sourceScopes))) {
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
          store.replaceSourceVectors(source.relativePath, source.sourceFingerprint, chunks, vectors as number[][], source.sourceRevision!, saved.quote.sourceScopes?.[source.relativePath]);
          publishDomainState(registry.sources[source.relativePath] as SourceLifecycle, source.sourceRevision!, "embedding",
            { status: "finished", note: "The selected canonical chunks are indexed with the current embedding model." });
        }
        // If this publication fails, the durable vectors remain usable and the
        // executing quote can reconcile the domain on retry without recharging.
        await saveSourceRegistry(this.projectRoot, registry);
        store.markQuoteStatus(quoteId, "completed");
      });
      const completed = store.completedJobSummary(quoteId);
      return { quoteId, embeddedChunks: completed.chunks + recoveredChunks, reusedChunks: currentChunks.length - completed.chunks - recoveredChunks, totalTokens: completed.actualTokens === null || recoveredTokens === null ? null : completed.actualTokens + recoveredTokens, chargedTokens: completed.chargedTokens + recoveredCharges };
    } catch (error) {
      rememberEmbeddingFailure(error, failureContext);
      const failure = embeddingFailureState(error, failureContext);
      if (owned.length) await withRegistryLock(this.projectRoot, async () => {
        const registry = await readSourceRegistry(this.projectRoot);
        let changed = false;
        for (const operation of owned) {
          const record = Object.values(registry.sources).find(record => record.sourceId === operation.sourceId) as SourceLifecycle | undefined;
          if (!record || !operationMatchesCurrentRevision(record, operation)
            || record.activeOperations?.embedding?.operationId !== operation.operationId
            || record.versions[record.currentVersion]!.domains.embedding.status !== "processing") continue;
          publishDomainState(record, sourceRevision(record), "embedding", { status: failure.status, note: failure.note });
          changed = true;
        }
        if (changed) await saveSourceRegistry(this.projectRoot, registry, { reconcileProcessing: false });
      });
      if (error instanceof EmbeddingBridgeError && ["quote_expired", "requote_required"].includes(error.code)) {
        store.markQuoteStatus(quoteId, "failed");
      }
      throw error;
    } finally {
      store.close();
      const released = await Promise.allSettled(owned.map(operation => finishRegisteredSourceOperation(this.projectRoot, "embedding", operation)));
      const failed = released.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failed) throw failed.reason;
    }
  }

  private async executeBatch(store: EmbeddingIndexStore, job: StoredJobBatch, requestChunks: EmbeddingChunk[], assertAuthorization?: () => Promise<void>): Promise<EmbeddingUsage> {
    const context: EmbeddingFailureContext = { stage: "gateway_request", requestId: job.requestId,
      ...(job.recoveryRequestId ? { recoveryRequestId: job.recoveryRequestId } : {}) };
    try {
      let result;
      try {
        await assertAuthorization?.();
        result = await this.bridge.embed(this.projectRoot, { requestId: job.requestId, chunks: requestChunks.map((chunk) => chunk.text) });
      } catch (error) {
        if (!(error instanceof EmbeddingBridgeError) || error.code !== "request_already_completed") {
          // Preserve the original error if recording the failed batch also fails.
          try { store.saveJobBatch({ ...job, status: "failed" }); } catch { /* The pending checkpoint is already durable. */ }
          throw error;
        }
        const recoveryRequestId = job.recoveryRequestId ?? randomUUID();
        job = { ...job, recoveryRequestId, status: "recovery-required" };
        context.recoveryRequestId = recoveryRequestId;
        context.stage = "request_checkpoint";
        store.saveJobBatch(job);
        context.stage = "gateway_request";
        await assertAuthorization?.();
        result = await this.bridge.embed(this.projectRoot, {
          requestId: recoveryRequestId, recoveryOfRequestId: job.requestId,
          chunks: requestChunks.map((chunk) => chunk.text),
        });
      }
      context.stage = "vector_checkpoint";
      if (result.embeddings.length !== requestChunks.length) throw new EmbeddingBridgeError("invalid_vector_count", "Gateway vector count did not match the approved batch.");
      store.persistBatchVectors(job, requestChunks, result.embeddings, result.usage);
      return result.usage;
    } catch (error) {
      rememberEmbeddingFailure(error, context);
      throw error;
    }
  }

  /** Automatic whole-source maintenance, gated by installation consent in the caller. */
  async maintainSourceEmbedding(source: string, canContinue: () => Promise<boolean> = async () => true,
    allowPreparationRecovery = false): Promise<EmbeddingMaintenanceResult> {
    await assertSourceMigrationReady(this.projectRoot, source);
    if (!await canContinue()) return { status: "skipped" };
    const registry = await readSourceRegistry(this.projectRoot), record = registry.sources[source] as SourceLifecycle | undefined;
    if (!record || registry.unresolvedIdentities[source] || !embeddingMaintenanceEligible(record.versions[record.currentVersion]!.domains.embedding, allowPreparationRecovery)) return { status: "skipped" };
    if (!(await loadSearchSources(this.projectRoot, [source])).sources.length) return { status: "skipped", reason: "Canonical text is not usable yet." };
    const revision = sourceRevision(record);
    const previousNote = record.versions[record.currentVersion]!.domains.embedding.note;
    const failureContext: EmbeddingFailureContext = { stage: "account_snapshot" };
    const operation = await acquireRegisteredSourceOperation(this.projectRoot, source, revision, "embedding", { ownerId: randomUUID(), ownerPid: process.pid });
    if (!operation) return { status: "skipped" };
    const assertAuthorization = async () => {
      if (!await canContinue()) throw new EmbeddingBridgeError("maintenance_paused", "Local maintenance is no longer enabled.");
      const latest = await readSourceRegistry(this.projectRoot), current = latest.sources[source] as SourceLifecycle | undefined;
      if (!current || latest.unresolvedIdentities[source] || !operationMatchesCurrentRevision(current, operation)) {
        throw new EmbeddingBridgeError("requote_required", "The maintained source changed; wait for its current canonical publication.");
      }
      assertSourceOperation(current, "embedding", operation);
    };
    try {
      await assertAuthorization();
      const snapshot = await this.bridge.accountSnapshot(this.projectRoot);
      failureContext.stage = "snapshot_write";
      await writeAccountSnapshot(this.projectRoot, snapshot);
      await assertAuthorization();
      failureContext.stage = "quote";
      const quote = await this.quoteEmbedding([source]);
      failureContext.stage = "validation";
      await this.executeEmbeddingQuote(quote.quoteId, assertAuthorization, operation);
      return { status: "finished" };
    } catch (error) {
      const { status, note: reason, retryAfterMs } = embeddingFailureState(error, failureContext, previousNote);
      await withRegistryLock(this.projectRoot, async () => {
        const latest = await readSourceRegistry(this.projectRoot), current = latest.sources[source] as SourceLifecycle | undefined;
        if (!current || !operationMatchesCurrentRevision(current, operation)) return;
        assertSourceOperation(current, "embedding", operation);
        publishDomainState(current, revision, "embedding", { status, note: reason });
        await saveSourceRegistry(this.projectRoot, latest, { reconcileProcessing: false });
      });
      return { status, reason, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
    } finally {
      await finishRegisteredSourceOperation(this.projectRoot, "embedding", operation);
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
      // The search reader isolates ordinary readiness failures per source. A single
      // changed document must not invalidate the other current publications.
      const { sources, requestedSourcePaths } = await withProjectPathCache(() => loadSearchSources(this.projectRoot, statusScope));
      const selected = new Set(requestedSourcePaths);
      const scoped = indexed.filter(source => selected.has(source.sourcePath));
      const counts = store.indexedVectorStatus(sourcePaths && scoped.map(source => source.sourceRevision.sourceId));
      const current = new Map(sources.map((source) => [source.relativePath, source.sourceFingerprint]));
      const stale = new Set<string>();
      for (const source of scoped) {
        const published = counts.get(source.sourceRevision.sourceId);
        if (!published?.complete || current.get(source.sourcePath) !== published.fingerprint) stale.add(source.sourcePath);
      }
      return {
        model: embeddingModel,
        indexedSources: counts.size,
        indexedChunks: [...counts.values()].reduce((count, source) => count + source.vectors, 0),
        staleSources: [...stale],
        accountSnapshot: await readAccountSnapshot(this.projectRoot),
      };
    } finally {
      store.close();
    }
  }

  async semanticSearch(query: string, scope?: readonly string[], limit = 12, offset = 0, expectedGeneration?: number): Promise<{ indexGeneration: number; indexChanged?: true; hasMore: boolean; nextOffset: number | null; truncatedByBudget?: true; status: "ok" | "no_eligible_candidates"; results: SemanticSearchResult[]; excludedSources: SearchSourceExclusion[]; searchedSourcePaths: string[]; partialSources?: Array<{ sourcePath: string; reasons: string[] }> }> {
    await assertProjectMigrationReady(this.projectRoot);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("Semantic result limit must be between 1 and 50.");
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 50) throw new Error("Semantic offset must be between 0 and 50.");
    if (expectedGeneration !== undefined && (!Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0)) throw new Error("Invalid indexGeneration.");
    const normalizedQuery = normalizeText(query);
    if (!normalizedQuery || normalizedQuery.length > 4_000) throw new Error("Semantic query must contain between 1 and 4,000 characters.");
    await assertProjectMigrationReady(this.projectRoot);
    const store = new EmbeddingIndexStore(this.projectRoot);
    try {
      const projected = await currentIndexedSourcePaths(this.projectRoot, store.allVectors());
      const currentScope = scope ?? [...new Set(projected.map(item => item.sourcePath))];
      const initial = await loadSearchSources(this.projectRoot, currentScope);
      const current = new Map(initial.sources.map(source => [source.relativePath, source.sourceFingerprint]));
      const identities = new Map(initial.sources.map(source => [source.relativePath, source.sourceRevision?.sourceId]));
      const indexGeneration = store.indexGeneration();
      const continuation = { indexGeneration, ...(expectedGeneration !== undefined && expectedGeneration !== indexGeneration ? { indexChanged: true as const } : {}) };
      const excluded = new Map(initial.excluded.map(item => [item.sourcePath, item]));
      // The reader canonicalizes Windows separators and Unicode before matching.
      const eligible = projected.filter(item => item.model === embeddingModel
        && current.has(item.sourcePath) && identities.get(item.sourcePath) === item.sourceRevision.sourceId);
      for (const source of initial.sources) {
        if (!eligible.some(item => item.sourcePath === source.relativePath)) {
          excluded.set(source.relativePath, { sourcePath: source.relativePath,
            reason: "not_indexed" });
        }
      }
      const empty = () => ({ ...continuation, hasMore: false, nextOffset: null, status: "no_eligible_candidates" as const, results: [],
        excludedSources: [...excluded.values()].sort((a, b) => a.sourcePath.localeCompare(b.sourcePath)), searchedSourcePaths: [] });
      if (!eligible.length) return empty();
      const queryFingerprint = sha256(`${embeddingModel}\0${normalizedQuery}`);
      const currentDocuments = new Map(initial.sources.filter(source => source.format !== "media"
        && source.canonicalTextPath !== source.relativePath).map(source => [source.relativePath, source]));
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
        // A restart may finish while the provider computes an uncached query.
        // Recheck ownership without opening every document a second time.
        if (currentDocuments.size) {
          const latest = await readSourceRegistry(this.projectRoot);
          for (const [sourcePath, document] of currentDocuments) {
            const record = latest.sources[sourcePath], revision = document.sourceRevision;
            if (!revision || !record || latest.unresolvedIdentities[sourcePath]
              || record.sourceId !== revision.sourceId || record.currentVersion !== revision.versionId
              || record.versions[record.currentVersion]?.sourceSha256 !== revision.sourceSha256
              || (record.observedSourceSha256 && record.observedSourceSha256 !== revision.sourceSha256)) {
              excluded.set(sourcePath, { sourcePath, reason: "not_ready" });
            } else if (record.versions[record.currentVersion].canonicalRevision !== revision.canonicalRevision) {
              current.delete(sourcePath);
            }
          }
        }
      }
      const survivors = eligible.filter(item => !excluded.has(item.sourcePath));
      if (!survivors.length) return empty();
      const ranked = rankByCosine(queryVector, survivors.map((item) => ({ item, vector: item.vector })), 50);
      const suggestions = new Map(initial.sources.map(source => [source.relativePath, source.reviewSuggestions ?? []]));
      const reviewStates = new Map(initial.sources.map(source => [source.relativePath, source.reviewState]));
      // A corrected transcript must not be served from its older wording while it is re-embedded:
      // the current text of the same time ranges replaces the stale excerpt, or the excerpt is withheld.
      const currentMedia = new Map(initial.sources.filter(source => source.format === "media").map(source => [source.relativePath, source]));
      const pdfLines = new Map<string, string[]>();
      const currentExcerpt = (item: { sourcePath: string; lineStart: number; lineEnd: number; sourceLocations: string[]; text: string }, stale: boolean) => {
        const document = currentDocuments.get(item.sourcePath);
        if (document) {
          // A reprocessed document can reuse the same path and line numbers
          // for different text. Never return the old wording as a quotation.
          if (stale) return { excerpt: "", excerptWithheld: true as const,
            sourceLocations: [], pageStart: undefined, pageEnd: undefined, pages: undefined, pageSpans: undefined };
          if (document.format === "pdf") {
            const entries = document.locations.filter(e => e.parsedTextLineEnd >= item.lineStart && e.parsedTextLineStart <= item.lineEnd);
            let warnings = entries.flatMap(readingOrderWarnings).filter(w => w.lineEnd >= item.lineStart && w.lineStart <= item.lineEnd);
            if (!warnings.length && !entries.some(e => e.pdfTextExtraction?.tables?.length))
              return { excerpt: item.text };
            const lines = pdfLines.get(item.sourcePath) ?? document.text.split(/\r?\n/);
            pdfLines.set(item.sourcePath, lines);
            // A chunk may include only part of a flattened page. Attribute only
            // whole values inside an unambiguous occurrence of the excerpt.
            const span = lines.slice(item.lineStart - 1, item.lineEnd).join("\n");
            const offset = span.indexOf(item.text);
            const columns = new Map<number, number>();
            if (offset >= 0 && offset === span.lastIndexOf(item.text)) {
              let at = 0;
              for (let line = item.lineStart; line <= item.lineEnd; line++) {
                columns.set(line, at);
                at += (lines[line - 1]?.length ?? 0) + 1;
              }
            }
            if (columns.size) warnings = warnings.filter(w => {
              if (!w.startColumn || !w.length) return true;
              const at = (columns.get(w.lineStart) ?? NaN) + w.startColumn - 1 - offset;
              return at < item.text.length && at + w.length > 0;
            });
            const table = pdfTableContext(entries, lines, (line, column, length) => {
              const at = (columns.get(line) ?? NaN) + column - 1 - offset;
              return at >= 0 && at + length <= item.text.length;
            }, 12);
            return { excerpt: item.text, ...table,
              ...(warnings.length ? { readingOrderWarnings: compactReadingWarnings(warnings),
                readingOrderNote: "Verify the marked passages against the PDF before quoting or assigning a value to a header." } : {}) };
          }
        }
        const media = stale ? currentMedia.get(item.sourcePath) : undefined;
        if (!media) return { excerpt: item.text };
        const locations = [...new Set(media.locations.filter(entry => entry.parsedTextLineEnd >= item.lineStart && entry.parsedTextLineStart <= item.lineEnd)
          .map(entry => entry.sourceLocation))];
        if (JSON.stringify(locations) !== JSON.stringify(item.sourceLocations)) return { excerpt: "", excerptWithheld: true as const };
        return { excerpt: media.text.split("\n").slice(item.lineStart - 1, item.lineEnd).join("\n").trim(), excerptFromCurrentText: true as const };
      };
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
        ...currentExcerpt(item, current.get(item.sourcePath) !== item.sourceFingerprint),
        score,
        ...(current.get(item.sourcePath) !== item.sourceFingerprint ? { stale: true as const } : {}),
        reviewState: current.has(item.sourcePath) ? reviewStates.get(item.sourcePath) : undefined,
        ...(current.get(item.sourcePath) === item.sourceFingerprint && suggestions.get(item.sourcePath)?.length ? { reviewSuggestions: suggestions.get(item.sourcePath)!
          .filter(proposal => item.pages?.includes(proposal.pageNumber)
            || item.sourceLocations.includes(proposal.sourceLocation)) } : {}),
      }));
      const survivingPaths = [...new Set(survivors.map(item => item.sourcePath))].sort();
      const incompleteIds = store.incompleteSourceIds();
      const limitedPaths = new Set(survivors.filter(item => item.embeddingScope?.kind === "source_locations").map(item => item.sourcePath));
      const incompletePaths = new Set(survivors.filter(item => incompleteIds.has(item.sourceRevision.sourceId)).map(item => item.sourcePath));
      const partialSources = survivingPaths.flatMap(sourcePath => {
        // An excluded occurrence is not an excluded source when current passages survive.
        excluded.delete(sourcePath);
        const reasons: string[] = [];
        if (limitedPaths.has(sourcePath)) reasons.push("approved_locations_only");
        if (incompletePaths.has(sourcePath)) reasons.push("missing_current_chunks");
        return reasons.length ? [{ sourcePath, reasons }] : [];
      });
      const base = { ...continuation, status: "ok" as const, ...(partialSources.length ? { partialSources } : {}),
        excludedSources: [...excluded.values()].sort((a, b) => a.sourcePath.localeCompare(b.sourcePath)), searchedSourcePaths: survivingPaths };
      const end = Math.min(offset + limit, results.length);
      const page: SemanticSearchResult[] = [];
      const response = (next: number, truncated = false) => ({ ...base, results: page,
        hasMore: next < results.length, nextOffset: next < results.length ? next : null,
        ...(truncated ? { truncatedByBudget: true as const } : {}) });
      for (let next = offset; next < end; next++) {
        const hit: SemanticSearchResult = { ...results[next]! };
        page.push(hit);
        // Full table details remain available through the source reader. Do
        // not lose an otherwise valid first result to optional cell context.
        while (page.length === 1 && hit.tableCells?.length && !responseFitsBudget(response(next + 1, true))) {
          hit.tableCells = hit.tableCells.slice(0, Math.floor(hit.tableCells.length / 2));
          hit.tableCellsTruncated = true;
        }
        // Reserve the budget-stop field even on a tentative result.
        if (!responseFitsBudget(response(next + 1, true))) {
          page.pop();
          if (!page.length) throw new Error("Search result metadata exceeds the response budget. Narrow the source scope.");
          return response(next, true);
        }
      }
      const completed = response(Math.min(end, results.length));
      if (!responseFitsBudget(completed)) throw new Error("Search coverage metadata exceeds the response budget. Narrow the source scope.");
      return completed;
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

export function sameChunkSet(left: readonly EmbeddingChunk[], right: readonly EmbeddingChunk[]): boolean {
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


function scopedSourceChunks(sources: readonly EmbeddableSource[], scopes?: Record<string, EmbeddingScope>): EmbeddingChunk[] {
  return sources.flatMap(source => {
    const scope = scopes?.[source.relativePath];
    const chunks = scope ? chunkApprovedScope(source, scope) : chunkSource(source);
    if (scope?.kind === "source_locations" && !chunks.length) throw new EmbeddingScopeMappingError("The approved locations have no usable text; inspect the current scope.");
    return chunks;
  });
}
