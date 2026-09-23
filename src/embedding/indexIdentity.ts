import * as fs from "node:fs/promises";
import * as path from "node:path";
import { EmbeddingIndexStore } from "./indexStore.js";
import { inspectCanonicalTextReadiness } from "../sources/canonicalTextReadiness.js";
import { readSourceRegistry, type SourceRegistry } from "../sources/sourceRegistry.js";
import { sourceRevision, type SourceLifecycle, type SourceRevision } from "../shared/sourceState.js";

/** Registry publication is authoritative. Call while holding its lock; retries
 * repair interrupted index-path publication without new vectors or permissions. */
export async function relocateRegisteredIndexSources(root: string, registry: SourceRegistry, openStore?: EmbeddingIndexStore): Promise<void> {
  if (!openStore) {
    try { await fs.access(path.join(root, ".editorlm/index.sqlite")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  }
  const store = openStore ?? new EmbeddingIndexStore(root);
  try {
    const indexed = new Map(store.indexedSources().map(item => [item.sourceRevision.sourceId, item]));
    const registered = new Set(Object.values(registry.sources).map(record => record.sourceId));
    const unresolved = new Set(Object.values(registry.unresolvedIdentities).flatMap(inquiry => inquiry.candidateSourceIds ?? []));
    for (const id of indexed.keys()) if (!registered.has(id) && !unresolved.has(id)) store.removeSource(id);
    for (const [source, record] of Object.entries(registry.sources)) {
      const saved = indexed.get(record.sourceId);
      if (!saved || saved.sourcePath === source || Object.hasOwn(registry.unresolvedIdentities, source)) continue;
      if (Object.values(registry.unresolvedIdentities).some(inquiry => Array.isArray(inquiry.candidateSourceIds) && inquiry.candidateSourceIds.includes(record.sourceId))) continue;
      const revision = sourceRevision(record as SourceLifecycle);
      if (saved.sourceRevision.versionId !== revision.versionId || saved.sourceRevision.sourceSha256 !== revision.sourceSha256
        || saved.sourceRevision.canonicalRevision !== revision.canonicalRevision) continue;
      try {
        const snapshot = await inspectCanonicalTextReadiness(root, source, record);
        if (!snapshot.usableText) continue;
      } catch (error) {
        if (["source_text_rejected", "ENOENT"].includes((error as { code?: string }).code ?? "")) continue;
        throw error;
      }
      store.relocateSource(revision, source);
    }
  } finally { if (!openStore) store.close(); }
}

/** Read-only path projection also covers interruption between registry and index
 * publication. Only an explicit registration refresh persists these paths. */
export async function currentIndexedSourcePaths<T extends { sourcePath: string; sourceRevision: SourceRevision }>(root: string, items: readonly T[]): Promise<T[]> {
  const registry = await readSourceRegistry(root);
  const active = new Map(Object.entries(registry.sources).map(([source, record]) => [record.sourceId, { source, record }]));
  return items.map(item => {
    const found = active.get(item.sourceRevision.sourceId);
    if (!found || Object.hasOwn(registry.unresolvedIdentities, found.source)) return item;
    const revision = sourceRevision(found.record as SourceLifecycle);
    if (revision.versionId !== item.sourceRevision.versionId || revision.sourceSha256 !== item.sourceRevision.sourceSha256
      || revision.canonicalRevision !== item.sourceRevision.canonicalRevision) return item;
    return { ...item, sourcePath: found.source };
  });
}
