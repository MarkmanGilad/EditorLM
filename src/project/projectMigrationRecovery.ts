import { assertProjectMigrationReady, recordMigrationHold } from "./projectMigrationGate.js";
import { readSourceRegistry, saveSourceRegistry, withRegistryLock } from "../sources/sourceRegistry.js";
import { sourceRevision, type SourceLifecycle } from "../shared/sourceState.js";

/** Explicit UI decision only. Keep all artifact bytes and previous pointers as historical evidence. */
export async function reprocessMigrationHeldSource(root: string, source: string, expectedOperationId: string, requestQuote: string): Promise<void> {
  await assertProjectMigrationReady(root);
  if (!requestQuote.trim()) throw new Error("An explicit reprocessing decision is required.");
  await withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root), record = registry.sources[source];
    const hold = recordMigrationHold(record);
    if (!record || !hold || hold.operationId !== expectedOperationId) throw new Error("Source hold changed; check status before deciding.");
    if (Object.values(record.activeOperations ?? {}).some(Boolean)) throw new Error("Source processing is active.");
    record.migrationRetainedProcessing = { previous: record.migrationRetainedProcessing, operationId: hold.operationId, hold, lastProcessed: record.lastProcessed,
      ocrPending: record.ocrPending, extractionRequest: record.extractionRequest, navigation: record.navigation,
      requestQuote, decidedAt: new Date().toISOString() };
    delete record.lastProcessed; delete record.ocrPending; delete record.extractionRequest; delete record.migrationHold;
    if (record.navigation) { record.navigation.complete = false; record.navigation.stale = true; }
    record.relocationRecovery = { ...record.relocationRecovery, canonical: true };
    const revision = sourceRevision(record as SourceLifecycle), version = record.versions[revision.versionId];
    version.domains.extraction = { status: "pending", note: "Explicitly requested reprocessing; earlier corrections retained." };
    version.domains.completion = { status: "pending", note: "Newly processed pages require ordinary review." };
    const refreshError = await saveSourceRegistry(root, registry);
    if (refreshError) throw new Error(refreshError);
  });
}
