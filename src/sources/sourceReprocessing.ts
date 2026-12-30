import { createHash } from "node:crypto";
import * as path from "node:path";
import { isEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { assertSourceMigrationReady } from "../project/projectMigrationGate.js";
import { getSourceFormat, isSupportedSourcePath } from "../shared/sourceFormats.js";
import { sourceRevision, type SourceLifecycle } from "../shared/sourceState.js";
import { fileSha256, readSourceRegistry, safeProjectFile, type RegistryRecord } from "./sourceRegistry.js";

export function restartProcessor(source: string): "ocr" | "extract" | undefined {
  // Direct text has no derived extraction. Media, DOC and MSG have different
  // publication contracts (including separate converted sources).
  if (!isSupportedSourcePath(source)) return undefined;
  switch (getSourceFormat(source)) {
    case "pdf": case "image": return "ocr";
    case "docx": case "pptx": case "notebook": case "rtf":
    case "csv": case "excel": case "email": case "html": return "extract";
    default: return undefined;
  }
}

/** Bind the confirmation to one publication, including review decisions not
 * published yet. The Python writer checks the same tuple under the lock. */
export async function restartFingerprint(root: string, source: string, record: RegistryRecord): Promise<string> {
  const current = sourceRevision(record as SourceLifecycle);
  const p = record.lastProcessed;
  if (!p?.canonicalTextSha256 || p.sourceSha256 !== current.sourceSha256 || !p.locationMapSha256
    || !restartProcessor(source) || record.migrationHold || record.relocationRecovery)
    throw new Error("A current processed document is required.");
  const log = record.ocrPending?.correctionsPath ?? (p.ocrManifestPath
    ? path.posix.join(path.posix.dirname(p.ocrManifestPath), "corrections.jsonl") : null);
  const decisions = log ? await fileSha256(await safeProjectFile(root, log)) : null;
  return createHash("sha256").update(JSON.stringify([source, current.sourceId, current.versionId, current.sourceSha256,
    current.canonicalRevision, p.canonicalTextSha256, p.locationMapSha256, record.ocrPending?.reviewQueuePath ?? null,
    log, decisions])).digest("hex");
}

export async function prepareSourceRestart(root: string, source: string) {
  if (!isEvidenceSourcePath(source, await readProjectLayoutVersion(root)) || !restartProcessor(source))
    throw new Error("Select one supported document in sources/.");
  await assertSourceMigrationReady(root, source);
  const registry = await readSourceRegistry(root);
  const record = registry.sources[source];
  if (!record || registry.unresolvedIdentities[source] || record.extractionRequest || record.activeOperations?.extraction
    || record.activeOperations?.completion || await fileSha256(await safeProjectFile(root, source)) !== record.sourceSha256)
    throw new Error("Wait for registration and processing of this document to finish.");
  return { fingerprint: await restartFingerprint(root, source, record), processor: restartProcessor(source)! };
}
