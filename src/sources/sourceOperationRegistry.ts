import { registeredProcessingRequest, rememberFailedOcr } from "./sourceProcessingRequests.js";
import { claimSourceOperation, releaseSourceOperation, operationMatchesCurrentRevision, type SourceOperation } from "../shared/sourceOperations.js";
import { publishDomainState, sourceRevision, type SourceDomain, type SourceLifecycle, type SourceRevision } from "../shared/sourceState.js";
import { fileSha256, readSourceRegistry, safeProjectFile, saveSourceRegistry, withRegistryLock, type RegistryRecord, type SourceRegistry } from "./sourceRegistry.js";

export const maximumHeavySourceOperations = 3;
const lifecycle = (record: RegistryRecord) => record as RegistryRecord & SourceLifecycle;

/** A deleted source may still have a running converter. The scheduler uses a
 * snapshot as a hint; acquisition always checks the live limit under lock. */
export function availableExtractionSlots(registry: SourceRegistry): number {
  const records = [...Object.values(registry.sources), ...Object.values(registry.deletedSources).map(item => item.record)];
  return Math.max(0, maximumHeavySourceOperations - records.filter(item => lifecycle(item).activeOperations?.extraction).length);
}

/** The owner is the process that holds the work, not a window title. Unknown
 * liveness (permissions, unsupported PID checks) must retain ownership. */
export function sourceOwnerAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

export async function acquireRegisteredSourceOperation(root: string, source: string, expected: SourceRevision,
  domain: SourceDomain, owner: { ownerId: string; ownerPid: number }, requestId?: string): Promise<SourceOperation | undefined> {
  return withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root);
    const record = registry.sources[source];
    if (!record || registry.unresolvedIdentities[source]) throw new Error("Source identity must be resolved before processing.");
    const request = registeredProcessingRequest(record);
    if (requestId !== undefined && (domain !== 'extraction' || request?.id !== requestId || request.versionId !== expected.versionId || request.sourceId !== expected.sourceId || request.sourceSha256 !== expected.sourceSha256)) return undefined;
    if (domain === "extraction" && !availableExtractionSlots(registry)) return undefined;
    if (await fileSha256(await safeProjectFile(root, source)) !== expected.sourceSha256) throw new Error("Source changed before operation acquisition.");
    const operation = claimSourceOperation(lifecycle(record), expected, domain, owner);
    if (!operation) return undefined;
    if (requestId !== undefined) request!.operationId = operation.operationId;
    if (domain !== "extraction" || request?.processor !== "pdf_inventory") {
      publishDomainState(lifecycle(record), expected, domain, { status: "processing", note: "Local processing is running." });
    }
    await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    return operation;
  });
}

/** A multi-source quote owns its entire scope or none of it. The registry lock
 * is released before provider work, and both manual and maintained embedding
 * use the same per-source slot. */
export async function acquireRegisteredEmbeddingOperations(root: string, sources: Array<{ source: string; revision: SourceRevision }>,
  owner: { ownerId: string; ownerPid: number }): Promise<SourceOperation[] | undefined> {
  await recoverInterruptedSourceOperations(root);
  return withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root), operations: SourceOperation[] = [];
    for (const { source, revision } of sources) {
      const record = registry.sources[source];
      if (!record || registry.unresolvedIdentities[source]
        || await fileSha256(await safeProjectFile(root, source)) !== revision.sourceSha256) throw new Error("Source changed before embedding acquisition.");
      const operation = claimSourceOperation(lifecycle(record), revision, "embedding", owner);
      if (!operation) return undefined; // No partial changes have been saved.
      operations.push(operation);
      publishDomainState(lifecycle(record), revision, "embedding", { status: "processing", note: "Embedding is running." });
    }
    await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    return operations;
  });
}

/** Called from the original owner's close/error handler. Locate by identity so
 * renames and deletions do not leak slots. Never overwrite Python's publication
 * or a new content version with an old process outcome. */
export async function finishRegisteredSourceOperation(root: string, domain: SourceDomain, expected: SourceOperation,
  failure?: string, preserveRequest = false, failureCode?: string): Promise<boolean> {
  return withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root);
    const record = Object.values(registry.sources).find(item => item.sourceId === expected.sourceId)
      ?? registry.deletedSources[expected.sourceId]?.record;
    if (!record) return false;
    const current = lifecycle(record);
    const matches = operationMatchesCurrentRevision(current, expected);
    const held = current.activeOperations?.[domain];
    const publishedMatches = held && operationMatchesCurrentRevision(current, held);
    if (!releaseSourceOperation(current, domain, expected)) return false;
    const request = registeredProcessingRequest(record);
    if (domain === 'extraction' && request?.operationId === expected.operationId) {
      const committed = publishedMatches && ["finished", "not_required", "failed"].includes(current.versions[current.currentVersion]!.domains[domain].status);
      if (preserveRequest && !committed) delete request.operationId;
      else delete record.extractionRequest;
    }
    if (matches && current.versions[current.currentVersion]!.domains[domain].status === "processing") {
      if (domain === "extraction" && failure) {
        record.lastAttempt = { at: new Date().toISOString(), outcome: "failed", error: failure.slice(0, 4000),
          ...(failureCode ? { errorCode: failureCode } : {}) };
      }
      publishDomainState(current, sourceRevision(current), domain, failure
        ? { status: "failed", note: failure.slice(0, 4000) }
        : { status: "pending", note: "The worker exited without a committed domain result; reconcile before retrying." });
    }
    if (domain === "extraction" && publishedMatches && request?.operationId === expected.operationId
      && current.versions[current.currentVersion]!.domains.extraction.status === "failed") rememberFailedOcr(record, request);
    await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    return true;
  });
}

/** Recovery is explicit, never a side effect of status reads. Age alone is not
 * proof of death. A subsequent claim gets a fresh operation ID to fence a late
 * worker even if the old PID has already disappeared. */
export async function recoverInterruptedSourceOperations(root: string): Promise<number> {
  return withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root);
    const records = [...Object.values(registry.sources), ...Object.values(registry.deletedSources).map(item => item.record)];
    let recovered = 0;
    for (const record of records) for (const [domain, operation] of Object.entries(lifecycle(record).activeOperations ?? {})) {
      if (sourceOwnerAlive(operation.ownerPid)) continue;
      const current = lifecycle(record);
      const matches = operationMatchesCurrentRevision(current, operation);
      if (!releaseSourceOperation(current, domain as SourceDomain, operation)) continue;
      const request = registeredProcessingRequest(record);
      const terminal = ['finished', 'failed', 'not_required'].includes(current.versions[current.currentVersion]!.domains[domain as SourceDomain].status);
      if (domain === 'extraction' && matches && terminal && request?.operationId === operation.operationId) {
        if (current.versions[current.currentVersion]!.domains.extraction.status === "failed") rememberFailedOcr(record, request);
        delete record.extractionRequest;
      }
      if (matches && current.versions[current.currentVersion]!.domains[domain as SourceDomain].status === "processing") {
        publishDomainState(current, sourceRevision(current), domain as SourceDomain, { status: "pending", note: "The previous worker exited; resume the uncommitted work." });
      }
      recovered++;
    }
    if (recovered) await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    return recovered;
  });
}
