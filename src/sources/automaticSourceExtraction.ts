import { projectMigrationReady, recordMigrationHold } from "../project/projectMigrationGate.js";
import { isEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { readProjectSettings } from "../core/projectSettings.js";
import { getSourceFormat, isDirectTextSourcePath, isMediaSourcePath, isSupportedSourcePath } from "../shared/sourceFormats.js";
import { sourceRevision, type SourceLifecycle } from "../shared/sourceState.js";
import { readSourceRegistry } from "./sourceRegistry.js";
import { enqueueSourceProcessingRequest, registeredProcessingRequest, sourceOcrLanguages } from "./sourceProcessingRequests.js";

/** Registration runs first. This only records local extraction needs; review
 * and paid embedding remain with their existing owners. */
export async function enqueueAutomaticSourceExtraction(root: string): Promise<number> {
  if (!await projectMigrationReady(root)) return 0;
  const layout = await readProjectLayoutVersion(root);
  const registry = await readSourceRegistry(root);
  const defaults = (await readProjectSettings(root))?.ocrLanguages ?? ["eng", "heb"];
  let queued = 0;
  for (const [source, record] of Object.entries(registry.sources)) {
    if (recordMigrationHold(record)) continue;
    if (!isEvidenceSourcePath(source, layout) || !isSupportedSourcePath(source) || isDirectTextSourcePath(source) || isMediaSourcePath(source)
      || registry.unresolvedIdentities[source]) continue;
    const current = sourceRevision(record as SourceLifecycle);
    const previous = registeredProcessingRequest(record);
    if (previous?.versionId === current.versionId && previous.sourceId === current.sourceId) continue;
    const domain = (record as SourceLifecycle).versions[current.versionId]!.domains.extraction;
    if (domain.status !== "pending") continue;
    const processed = record.lastProcessed;
    if (processed?.sourceSha256 === current.sourceSha256 && processed.canonicalTextSha256
      && !record.relocationRecovery?.canonical) continue;
    const languages = sourceOcrLanguages(record, defaults);
    const format = getSourceFormat(source);
    try {
      await enqueueSourceProcessingRequest(root, source, { processor: source.toLowerCase().endsWith(".msg") ? "convert_msg" : source.toLowerCase().endsWith(".doc") ? "convert_doc" : format === "pdf" || format === "image" ? "ocr" : "extract", mode: "ocr", languages });
      queued++;
    } catch (error) {
      if (!["ENOENT", "EACCES", "EPERM", "EBUSY", "source_registration_pending"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      // One changing source must not delay unrelated registered work.
    }
  }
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
