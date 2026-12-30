import * as fs from "node:fs/promises";
import * as path from "node:path";
import { projectMigrationReady, recordMigrationHold } from "../project/projectMigrationGate.js";
import { automaticCloudWork } from "../gateway/automaticCloudWork.js";
import type { AutomaticWorkAdmission } from "../core/automaticWorkAdmission.js";
import { ProjectBoundary } from "../shared/projectBoundary.js";
import { isRegisterableSourcePath } from "../shared/sourceFormats.js";
import { loadSearchSources } from "./projectCorpus.js";
import { readSourceRegistry, saveSourceRegistry, withRegistryLock } from "../sources/sourceRegistry.js";
import { publishDomainState, sourceRevision, type SourceLifecycle } from "../shared/sourceState.js";
import { embeddingMaintenanceEligible, readEmbeddingFailure } from "./embeddingFailure.js";
import { EmbeddingIndexStore } from "./indexStore.js";
import { sameChunkSet, type EmbeddingMaintenanceResult } from "./embeddingService.js";
import { chunkSource } from "./chunker.js";

interface RetryClock {
  now(): number;
  schedule(callback: () => void, delayMs: number): () => void;
}
const retryClock: RetryClock = {
  now: () => Date.now(),
  schedule: (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

function publicationFailed(record: SourceLifecycle): boolean {
  const domain = record.versions[record.currentVersion]!.domains.embedding;
  return !record.activeOperations?.embedding && domain.status === "failed" && readEmbeddingFailure(domain.note)?.stage === "publication";
}

/** Coalesces events; account rate limits pause all sources, transient failures only their source. */
export class SourceEmbeddingMaintenance {
  private serial: Promise<void> = Promise.resolve();
  private nextWake?: Promise<void>;
  private stopped = false;
  private accountEpoch = 0;
  private readonly attempted = new Map<string, string>();
  private cancelRetry?: () => void;
  private cancelTransientRetry?: () => void;
  private readonly transientRetries = new Map<string, { revision: string; due: number }>();
  private retryNotBefore = 0;
  private rateLimitDelayMs = 65_000;
  private queuedWakes = 0;
  private waitingForFunding = false;
  private activeWorkers = 0;
  get hasPendingWork(): boolean {
    return this.activeWorkers > 0 || !this.waitingForFunding
      && (this.queuedWakes > 0 || !!this.cancelRetry || !!this.cancelTransientRetry || this.transientRetries.size > 0);
  }
  constructor(private readonly root: string, private readonly enabled: () => Promise<boolean>,
    private readonly run: (source: string, enabled: () => Promise<boolean>, allowPreparationRecovery: boolean) => Promise<EmbeddingMaintenanceResult>,
    private readonly onError: (error: unknown) => void = () => {},
    private readonly clock: RetryClock = retryClock,
    private readonly admission: AutomaticWorkAdmission = automaticCloudWork) {}

  dispose(): void {
    this.stopped = true;
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    this.cancelTransientRetry?.();
    this.cancelTransientRetry = undefined;
    this.transientRetries.clear();
  }
  private canRun = async () => !this.stopped && await projectMigrationReady(this.root) && await this.enabled();

  private async reconcilePublication(source: string): Promise<boolean> {
    return withRegistryLock(this.root, async () => {
      const registry = await readSourceRegistry(this.root);
      const record = registry.sources[source];
      if (!record || !publicationFailed(record as SourceLifecycle) || recordMigrationHold(record) || registry.unresolvedIdentities[source]) return false;
      const [canonical] = (await loadSearchSources(this.root, [source])).sources;
      if (!canonical || !await this.canRun()) return false;
      try { await fs.access(path.join(this.root, ".editorlm/index.sqlite")); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
      const revision = sourceRevision(record as SourceLifecycle);
      const failure = readEmbeddingFailure(record.versions[record.currentVersion]!.domains.embedding.note);
      const store = new EmbeddingIndexStore(this.root, true);
      try {
        if (!store.hasCompletePublication(source, canonical.sourceFingerprint, revision)) {
          // The file can move before the watcher reconciles it, leaving paid
          // inputs on disk but no published occurrences. Never send a retry.
          if (failure?.code !== "ENOENT") return false;
          const saved = store.interruptedPublication(failure.quoteId, failure.requestId);
          if (!saved || saved.quote.sourcePaths[0] === source) return false;
          const chunks = chunkSource(canonical);
          if (!chunks.length || !sameChunkSet(chunks, saved.chunks)) return false;
          const vectors: number[][] = [];
          for (const chunk of chunks) {
            const vector = store.reusableVectorForChunk(chunk);
            if (!vector?.length || vectors.length && vector.length !== vectors[0]!.length) return false;
            vectors.push(vector);
          }
          const writer = new EmbeddingIndexStore(this.root);
          try {
            writer.replaceSourceVectors(source, canonical.sourceFingerprint, chunks, vectors, revision);
            if (!writer.hasCompletePublication(source, canonical.sourceFingerprint, revision)) return false;
            writer.markQuoteStatus(saved.quote.quoteId, "completed");
          } finally { writer.close(); }
        }
      } finally { store.close(); }
      publishDomainState(record as SourceLifecycle, revision, "embedding", {
        status: "finished", note: "Verified the complete saved search index for the current source revision.",
      });
      await saveSourceRegistry(this.root, registry, { reconcileProcessing: false });
      return true;
    });
  }

  private deferRateLimitedSource(sourceId: string, retryAfterMs: number): void {
    this.attempted.delete(sourceId);
    if (this.stopped) return;
    const delay = Math.max(retryAfterMs, this.rateLimitDelayMs);
    this.rateLimitDelayMs = Math.min(delay * 2, 300_000);
    this.retryNotBefore = this.clock.now() + delay;
    this.cancelRetry?.();
    this.cancelRetry = this.clock.schedule(() => {
      this.cancelRetry = undefined;
      this.retryNotBefore = 0;
      void this.wake().catch(this.onError);
    }, delay);
  }

  private forgetTransientRetry(sourceId: string): void {
    if (this.transientRetries.delete(sourceId)) this.attempted.delete(sourceId);
  }

  private scheduleTransientWake(): void {
    this.cancelTransientRetry?.();
    this.cancelTransientRetry = undefined;
    if (this.stopped || !this.transientRetries.size) return;
    const due = Math.min(...[...this.transientRetries.values()].map(retry => retry.due));
    // A source retry cannot spin a zero-delay timer during an account cooldown.
    const delay = Math.max(0, due - this.clock.now(), this.retryNotBefore - this.clock.now());
    this.cancelTransientRetry = this.clock.schedule(() => {
      this.cancelTransientRetry = undefined;
      void this.wake().catch(this.onError);
    }, delay);
  }

  wake(accountChanged = false): Promise<void> {
    if (accountChanged) this.accountEpoch++;
    if (this.nextWake) return this.nextWake;
    this.queuedWakes++;
    const result = this.serial.then(async () => {
      this.nextWake = undefined;
      this.waitingForFunding = !this.admission.canStart();
      if (!await this.canRun()) return;
      // Chunker changes alone do not invalidate paid vectors. Canonical publication
      // determines pending work; unchanged sources keep their indexed passages.
      const registry = await readSourceRegistry(this.root);
      const alive = new Set(Object.values(registry.sources).map(record => record.sourceId));
      for (const id of this.attempted.keys()) if (!alive.has(id)) this.attempted.delete(id);
      for (const id of this.transientRetries.keys()) if (!alive.has(id)) this.transientRetries.delete(id);
      let failure: unknown;
      const boundary = new ProjectBoundary(this.root);
      for (const [source, record] of Object.entries(registry.sources)) {
        if (!isRegisterableSourcePath(source) || await boundary.excludes(source)) continue;
        const lifecycle = record as SourceLifecycle, version = lifecycle.versions[lifecycle.currentVersion]!;
        // Registry publication can fail after SQLite committed. Check independently
        // of provider retry eligibility, funding and this session's attempted set.
        if (publicationFailed(lifecycle)) {
          const release = this.waitingForFunding ? this.admission.beginRecovery?.() : this.admission.begin();
          if (!release) continue;
          this.activeWorkers++;
          try {
            if (await this.reconcilePublication(source)) {
              this.forgetTransientRetry(lifecycle.sourceId);
              continue;
            }
          } catch (error) {
            this.forgetTransientRetry(lifecycle.sourceId);
            failure ??= error;
            continue;
          } finally { this.activeWorkers--; release(); }
        }
        if (this.waitingForFunding || this.clock.now() < this.retryNotBefore) continue;
        if (recordMigrationHold(record) || registry.unresolvedIdentities[source]
          || !embeddingMaintenanceEligible(version.domains.embedding, true) || !version.canonicalTextSha256
          || lifecycle.activeOperations?.embedding || !(await loadSearchSources(this.root, [source])).sources.length) {
          // Wait for a new publication/owner-release event instead of spinning
          // an already-due timer for work that is no longer eligible.
          this.forgetTransientRetry(lifecycle.sourceId);
          continue;
        }
        const revision = JSON.stringify(sourceRevision(lifecycle));
        const deferred = this.transientRetries.get(lifecycle.sourceId);
        if (deferred?.revision === revision && this.clock.now() < deferred.due) continue;
        if (deferred) {
          this.transientRetries.delete(lifecycle.sourceId);
          this.attempted.delete(lifecycle.sourceId);
        }
        const key = JSON.stringify([source, sourceRevision(lifecycle), this.accountEpoch]);
        if (this.attempted.get(lifecycle.sourceId) === key) continue;
        if (!await this.canRun()) break;
        const release = this.admission.begin();
        if (!release) { this.waitingForFunding = true; break; }
        this.activeWorkers++;
        this.attempted.set(lifecycle.sourceId, key);
        try {
          const result = await this.run(source, this.canRun, true);
          if (result.status === "pending" && result.retryAfterMs !== undefined) {
            this.deferRateLimitedSource(lifecycle.sourceId, result.retryAfterMs);
            // The gateway limit belongs to the account, so do not immediately
            // send the next source or let registry/account events bypass it.
            break;
          }
          if (result.status === "failed" && result.retryAfterMs !== undefined) {
            this.transientRetries.set(lifecycle.sourceId, { revision, due: this.clock.now() + result.retryAfterMs });
          }
          if (result.status === "skipped") this.attempted.delete(lifecycle.sourceId);
          if (result.status === "finished") this.rateLimitDelayMs = 65_000;
        }
        catch (error) {
          // An unknown provider failure can include a completed billable
          // request. Only release the local attempt for a file/registry lock.
          if (["EBUSY","EPERM","EACCES","EAGAIN","registry_busy"].includes((error as NodeJS.ErrnoException)?.code ?? ""))
            this.attempted.delete(lifecycle.sourceId);
          failure ??= error;
        }
        finally { this.activeWorkers--; release(); }
      }
      if (!this.waitingForFunding) this.scheduleTransientWake();
      if (failure) throw failure;
    });
    const settled = result.finally(() => { this.queuedWakes--; });
    this.nextWake = settled;
    this.serial = settled.catch(() => undefined);
    return settled;
  }
}
