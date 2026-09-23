import { access } from "node:fs/promises";
import { join } from "node:path";
import { EmbeddingIndexStore } from "./indexStore.js";
import { readSourceRegistry, saveSourceRegistry, withRegistryLock } from "../sources/sourceRegistry.js";
import { publishDomainState, sourceRevision, type SourceLifecycle } from "../shared/sourceState.js";

/** Rebuild the current derived index at maintenance time, never during search. */
export async function reconcileChunkerVersion(root: string): Promise<void> {
  try { await access(join(root, ".editorlm/index.sqlite")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  await withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root), store = new EmbeddingIndexStore(root);
    let changed = false;
    try {
      const indexed = new Set(store.indexedSources().map(item => item.sourceRevision.sourceId));
      for (const [source, record] of Object.entries(registry.sources)) {
        const version = record.versions[record.currentVersion]!;
        if (!indexed.has(record.sourceId) || store.sourceChunkerCurrent(record.sourceId)
          || registry.unresolvedIdentities[source] || record.activeOperations?.embedding
          || version.domains.embedding.status !== "finished") continue;
        publishDomainState(record as SourceLifecycle, sourceRevision(record as SourceLifecycle), "embedding", { status: "pending", note: "Passage size changed; refreshing the local index." });
        changed = true;
      }
    } finally { store.close(); }
    if (changed) await saveSourceRegistry(root, registry, { reconcileProcessing: false });
  });
}
