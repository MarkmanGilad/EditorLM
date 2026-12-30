import { projectMigrationReady, recordMigrationHold } from "../project/projectMigrationGate.js";
import { ProjectBoundary } from "../shared/projectBoundary.js";
import { isEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { readProjectSettings } from "../core/projectSettings.js";
import { getSourceFormat, isDirectTextSourcePath, isMediaSourcePath, isSupportedSourcePath } from "../shared/sourceFormats.js";
import { sourceRevision, type SourceLifecycle } from "../shared/sourceState.js";
import { fileSha256, readSourceRegistry, safeProjectFile, saveSourceRegistry, withRegistryLock, type RegistryRecord } from "./sourceRegistry.js";
import { registeredProcessingRequest, setProcessingRequest, sourceOcrLanguages } from "./sourceProcessingRequests.js";

function needsExtraction(record: RegistryRecord & SourceLifecycle): boolean {
  if (recordMigrationHold(record)) return false;
  const current = sourceRevision(record);
  const previous = registeredProcessingRequest(record);
  if (previous?.versionId === current.versionId && previous.sourceId === current.sourceId) return false;
  if (record.versions[current.versionId]!.domains.extraction.status !== "pending") return false;
  const processed = record.lastProcessed;
  return !(processed?.sourceSha256 === current.sourceSha256 && processed.canonicalTextSha256 && !record.relocationRecovery?.canonical);
}

/** Registration runs first. This only records local extraction needs; review
 * and paid embedding remain with their existing owners. */
export async function enqueueAutomaticSourceExtraction(root: string): Promise<number> {
  if (!await projectMigrationReady(root)) return 0;
  const layout = await readProjectLayoutVersion(root);
  const registry = await readSourceRegistry(root);
  const defaults = (await readProjectSettings(root))?.ocrLanguages ?? ["eng", "heb"];
  let queued = 0;
  // Scan outside the writer lock. Dispatch rechecks the actual bytes after
  // the quiet period and again at acquisition. Commit a bounded batch at a
  // time, never replacing a concurrent explicit page selection or result.
  const batch = new Map<string, ReturnType<typeof sourceRevision>>();
  const flush = async () => {
    if (!batch.size) return;
    await withRegistryLock(root, async () => {
      const latest = await readSourceRegistry(root);
      let added = 0;
      for (const [source, expected] of batch) {
        const record = latest.sources[source] as RegistryRecord & SourceLifecycle;
        if (!record || latest.unresolvedIdentities[source] || !needsExtraction(record)) continue;
        const current = sourceRevision(record);
        if (expected.sourceId !== current.sourceId || expected.versionId !== current.versionId
          || expected.sourceSha256 !== current.sourceSha256 || expected.canonicalRevision !== current.canonicalRevision) continue;
        const format = getSourceFormat(source);
        const processor = source.toLowerCase().endsWith(".msg") ? "convert_msg" : source.toLowerCase().endsWith(".doc")
          ? "convert_doc" : format === "pdf" || format === "image" ? "ocr" : "extract";
        setProcessingRequest(record, { processor, mode: "ocr", languages: sourceOcrLanguages(record, defaults) });
        added++;
      }
      if (added) await saveSourceRegistry(root, latest, { reconcileProcessing: false });
      queued += added;
    });
    batch.clear();
  };
  const boundary = new ProjectBoundary(root);
  for (const [source, record] of Object.entries(registry.sources)) {
    if (!isEvidenceSourcePath(source, layout) || !isSupportedSourcePath(source) || isDirectTextSourcePath(source) || isMediaSourcePath(source)
      || registry.unresolvedIdentities[source]) continue;
    if (!needsExtraction(record as RegistryRecord & SourceLifecycle) || await boundary.excludes(source)) continue;
    const current = sourceRevision(record as SourceLifecycle);
    try {
      if (await fileSha256(await safeProjectFile(root, source)) === current.sourceSha256) batch.set(source, current);
    } catch (error) {
      if (!["ENOENT", "EACCES", "EPERM", "EBUSY", "ENOTDIR", "EISDIR", "source_registry_rejected"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      // One changing source must not delay unrelated registered work.
    }
    if (batch.size >= 32) await flush();
  }
  await flush();
  return queued;
}


/** Host boundary: a project may change while initialization is being checked. */
export async function resumeAutomaticSourceWork(root: string, environment: {
  trustedRoot(): string | undefined;
  initialized(root: string): Promise<boolean>;
  resume(root: string): Promise<void>;
}): Promise<boolean> {
  if (environment.trustedRoot() !== root || !await environment.initialized(root) || environment.trustedRoot() !== root) return false;
  await environment.resume(root);
  return true;
}
