import { projectMigrationReady, recordMigrationHold } from "../project/projectMigrationGate.js";
import { loadSearchSources } from "./projectCorpus.js";
import { readSourceRegistry } from "../sources/sourceRegistry.js";
import { sourceRevision, type SourceLifecycle } from "../shared/sourceState.js";

/** Coalesces local publication/account events. No polling or second job store. */
export class SourceEmbeddingMaintenance {
  private serial: Promise<void> = Promise.resolve();
  private stopped = false;
  private accountEpoch = 0;
  private readonly attempted = new Map<string, string>();
  constructor(private readonly root: string, private readonly enabled: () => Promise<boolean>,
    private readonly run: (source: string, enabled: () => Promise<boolean>) => Promise<unknown>) {}

  dispose(): void { this.stopped = true; }
  private canRun = async () => !this.stopped && await projectMigrationReady(this.root) && await this.enabled();

  wake(accountChanged = false): Promise<void> {
    if (accountChanged) this.accountEpoch++;
    const result = this.serial.then(async () => {
      if (!await this.canRun()) return;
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
        try { await this.run(source, this.canRun); }
        catch (error) { failure ??= error; }
      }
      if (failure) throw failure;
    });
    this.serial = result.catch(() => undefined);
    return result;
  }
}
