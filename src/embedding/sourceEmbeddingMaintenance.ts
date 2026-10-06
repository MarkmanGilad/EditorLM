import { projectMigrationReady, recordMigrationHold } from "../project/projectMigrationGate.js";
import { loadSearchSources } from "./projectCorpus.js";
import { readSourceRegistry } from "../sources/sourceRegistry.js";
import { sourceRevision, type SourceLifecycle } from "../shared/sourceState.js";
import type { EmbeddingMaintenanceResult } from "./embeddingService.js";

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

/** Coalesces publication/account events, with a one-shot cooldown after a rate rejection. */
export class SourceEmbeddingMaintenance {
  private serial: Promise<void> = Promise.resolve();
  private stopped = false;
  private accountEpoch = 0;
  private readonly attempted = new Map<string, string>();
  private cancelRetry?: () => void;
  private retryNotBefore = 0;
  private rateLimitDelayMs = 65_000;
  constructor(private readonly root: string, private readonly enabled: () => Promise<boolean>,
    private readonly run: (source: string, enabled: () => Promise<boolean>) => Promise<EmbeddingMaintenanceResult>,
    private readonly onError: (error: unknown) => void = () => {},
    private readonly clock: RetryClock = retryClock) {}

  dispose(): void {
    this.stopped = true;
    this.cancelRetry?.();
    this.cancelRetry = undefined;
  }
  private canRun = async () => !this.stopped && await projectMigrationReady(this.root) && await this.enabled();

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

  wake(accountChanged = false): Promise<void> {
    if (accountChanged) this.accountEpoch++;
    const result = this.serial.then(async () => {
      if (this.clock.now() < this.retryNotBefore || !await this.canRun()) return;
      // Chunker changes alone do not invalidate paid vectors. Canonical publication
      // determines pending work; unchanged sources keep their indexed passages.
      const registry = await readSourceRegistry(this.root);
      const alive = new Set(Object.values(registry.sources).map(record => record.sourceId));
      for (const id of this.attempted.keys()) if (!alive.has(id)) this.attempted.delete(id);
      let failure: unknown;
      for (const [source, record] of Object.entries(registry.sources)) {
        const lifecycle = record as SourceLifecycle, version = lifecycle.versions[lifecycle.currentVersion]!;
        if (recordMigrationHold(record)) continue;
        if (registry.unresolvedIdentities[source] || version.domains.embedding.status !== "pending" || !version.canonicalTextSha256
          || lifecycle.activeOperations?.embedding) continue;
        if (!(await loadSearchSources(this.root, [source])).sources.length) continue;
        const key = JSON.stringify([sourceRevision(lifecycle), this.accountEpoch]);
        if (this.attempted.get(lifecycle.sourceId) === key) continue;
        if (!await this.canRun()) break;
        this.attempted.set(lifecycle.sourceId, key);
        try {
          const result = await this.run(source, this.canRun);
          if (result.status === "pending" && result.retryAfterMs !== undefined) {
            this.deferRateLimitedSource(lifecycle.sourceId, result.retryAfterMs);
            // The gateway limit belongs to the account, so do not immediately
            // send the next source or let registry/account events bypass it.
            break;
          }
          if (result.status === "finished") this.rateLimitDelayMs = 65_000;
        }
        catch (error) { failure ??= error; }
      }
      if (failure) throw failure;
    });
    this.serial = result.catch(() => undefined);
    return result;
  }
}
