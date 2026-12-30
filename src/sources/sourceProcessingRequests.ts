import { restartFingerprint, restartProcessor } from "./sourceReprocessing.js";
import { notebookOutputLimits, type NotebookOutputLimits } from "../shared/visualSourceContract.js";
import { randomUUID } from "node:crypto";
import { validateOcrLanguages } from "../core/languages.js";
import { sourceRevision, publishDomainState, type SourceLifecycle } from "../shared/sourceState.js";
import { readSourceRegistry, saveSourceRegistry, safeProjectFile, fileSha256, withRegistryLock, type RegistryRecord } from "./sourceRegistry.js";

export interface SourceProcessingRequest {
  id: string;
  sourceId: string;
  versionId: string;
  sourceSha256: string;
  requestedAt: string;
  processor?: "ocr" | "extract" | "pdf_inventory" | "convert_doc" | "convert_msg";
  mode: "ocr" | "agent_vision" | "agent_vision_pages";
  languages: string[];
  pages?: string;
  notebookLimits?: NotebookOutputLimits;
  restart?: string;
  operationId?: string;
}
export type SourceProcessingRequestInput = Pick<SourceProcessingRequest, "processor" | "mode" | "languages" | "pages" | "notebookLimits" | "restart">;
const fields = new Set(["processor", "id", "sourceId", "versionId", "sourceSha256", "requestedAt", "mode", "languages", "pages", "operationId", "notebookLimits", "restart"]);

function normalize(input: SourceProcessingRequestInput): SourceProcessingRequestInput {
  if (input.restart !== undefined && (typeof input.restart !== "string" || !/^[a-f0-9]{64}$/.test(input.restart)
    || input.mode !== "ocr" || !["ocr", "extract"].includes(input.processor ?? ""))) throw new Error("Invalid document restart.");
  if (input.processor !== undefined && !["ocr", "extract", "pdf_inventory", "convert_doc", "convert_msg"].includes(input.processor)) throw new Error("Invalid local processor.");
  if (["extract", "pdf_inventory", "convert_doc", "convert_msg"].includes(input.processor ?? "") && (input.mode !== "ocr" || input.pages !== undefined)) throw new Error("Extraction does not accept vision selections.");
  if (input.notebookLimits !== undefined && input.processor !== "extract") throw new Error("Notebook limits require extraction.");
  if (!["ocr", "agent_vision", "agent_vision_pages"].includes(input.mode)) throw new Error("Invalid OCR mode.");
  if (input.mode === "agent_vision_pages") {
    if (typeof input.pages !== "string" || input.pages.length > 4000 || !/^[1-9]\d*(?:-[1-9]\d*)?(?:,[1-9]\d*(?:-[1-9]\d*)?)*$/.test(input.pages)) throw new Error("Invalid OCR page selection.");
    for (const range of input.pages.split(",")) {
      const [start, end = start] = range.split("-").map(Number);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end! < start!) throw new Error("Invalid OCR page range.");
    }
  } else if (input.pages !== undefined) throw new Error("A page selection requires agent_vision_pages mode.");
  return { processor: input.processor ?? "ocr", mode: input.mode, languages: ["extract", "pdf_inventory", "convert_doc", "convert_msg"].includes(input.processor ?? "") && Array.isArray(input.languages) && input.languages.length === 0 ? [] : validateOcrLanguages(input.languages).sort(), ...(input.pages === undefined ? {} : { pages: input.pages }),
    ...(input.restart === undefined ? {} : { restart: input.restart }),
    ...(input.notebookLimits === undefined ? {} : { notebookLimits: notebookOutputLimits(input.notebookLimits) }) };
}

export function registeredProcessingRequest(record: RegistryRecord): SourceProcessingRequest | undefined {
  const request = record.extractionRequest;
  if (request === undefined) return undefined;
  if (!request || typeof request !== "object" || Array.isArray(request) || Object.keys(request).some(key => !fields.has(key))
    || ["id", "sourceId"].some(key => typeof request[key] !== "string" || !request[key].trim() || request[key].length > 128)
    || typeof request.versionId !== "string" || !/^v[1-9]\d*$/.test(request.versionId)
    || typeof request.sourceSha256 !== "string" || !/^[a-f0-9]{64}$/.test(request.sourceSha256)
    || typeof request.requestedAt !== "string" || !Number.isFinite(Date.parse(request.requestedAt))
    || request.operationId !== undefined && (typeof request.operationId !== "string" || !request.operationId.trim() || request.operationId.length > 128)) throw new Error("Invalid persisted OCR request; preserve the registry.");
  normalize(request);
  return request;
}

export type OcrRetryRoute = Pick<SourceProcessingRequest, "mode" | "pages" | "languages">;

/** The failed attempt is history, not queued work. Keep its original page routing and language choice. */
export function rememberFailedOcr(record: RegistryRecord, request: SourceProcessingRequest): void {
  if (request.restart || (request.processor ?? "ocr") !== "ocr" || record.lastAttempt?.outcome !== "failed"
    || request.sourceId !== record.sourceId || request.versionId !== record.currentVersion
    || request.sourceSha256 !== record.versions?.[record.currentVersion]?.sourceSha256) return;
  const { sourceId, versionId, sourceSha256, mode, languages, pages } = request;
  record.lastAttempt.ocrRetry = { sourceId, versionId, sourceSha256, mode, languages, ...(pages ? { pages } : {}) };
}

export function failedOcrRoute(record: RegistryRecord): OcrRetryRoute | undefined {
  const attempt = record.lastAttempt, route = attempt?.ocrRetry;
  if (attempt?.outcome !== "failed" || !route || route.sourceId !== record.sourceId || route.versionId !== record.currentVersion
    || route.sourceSha256 !== record.versions?.[record.currentVersion]?.sourceSha256) return undefined;
  const { mode, languages, pages } = normalize({ processor: "ocr", mode: route.mode, languages: route.languages, pages: route.pages });
  return { mode, languages, ...(pages ? { pages } : {}) };
}

/** An existing job-file diagnostic identifies OCR even when its original page routing was not recorded. */
export function failedOcrJournalRename(record: RegistryRecord): boolean {
  const domain = record.versions?.[record.currentVersion]?.domains?.extraction;
  return domain?.status === "failed" && typeof domain.note === "string"
    && /^(?:EPERM|EACCES|EBUSY): [^,\r\n]+, rename '[^\r\n]+' -> '[^\r\n]*[\\/]\.editorlm[\\/]ocr-jobs[\\/][0-9a-f-]{36}[\\/]batch-\d+\.job\.json'$/i.test(domain.note);
}

/** Keep a source's captured selection across retries and source updates. */
export function sourceOcrLanguages(record: RegistryRecord | undefined, defaults: unknown): string[] {
  if (record?.ocrLanguageSelection !== undefined) return validateOcrLanguages(record.ocrLanguageSelection);
  const request = record && registeredProcessingRequest(record);
  if (request && request.sourceId === record!.sourceId && !["extract", "pdf_inventory", "convert_doc", "convert_msg"].includes(request.processor ?? "") && request.mode !== "agent_vision") {
    return validateOcrLanguages(request.languages);
  }
  const prior = record?.lastProcessed?.ocrLanguages ?? record?.ocrPending?.languages;
  if (typeof prior === "string") {
    try { return validateOcrLanguages(prior.split(";")[0]!.split("+")); }
    catch { /* A vision-only publication has no local language selection. */ }
  }
  return validateOcrLanguages(defaults);
}

/** Persist only the latest desired input in the source record, including when
 * an older run is still publishing. This is not a second job ownership store. */
export async function enqueueSourceProcessingRequest(root: string, source: string, input: SourceProcessingRequestInput): Promise<SourceProcessingRequest> {
  const normalized = normalize(input);
  return withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root);
    const record = registry.sources[source] as RegistryRecord & SourceLifecycle;
    if (registry.unresolvedIdentities[source]) throw Object.assign(new Error("Resolve the source identity before extraction."), { code: "source_identity_unresolved" });
    if (!record) throw Object.assign(new Error("Register the source before extraction."), { code: "source_not_registered" });
    if (normalized.processor === "convert_doc" && !source.toLowerCase().endsWith(".doc")) throw new Error("DOC conversion requires a DOC source.");
    if (normalized.processor === "convert_msg" && !source.toLowerCase().endsWith(".msg")) throw new Error("MSG conversion requires a MSG source.");
    const revision = sourceRevision(record);
    if (await fileSha256(await safeProjectFile(root, source)) !== revision.sourceSha256) throw Object.assign(new Error("Source changed; wait for current registration before extraction."), { code: "source_registration_pending" });
    const previous = registeredProcessingRequest(record);
    if (normalized.restart && (previous || record.activeOperations?.extraction || record.activeOperations?.completion
      || restartProcessor(source) !== normalized.processor || await restartFingerprint(root, source, record) !== normalized.restart))
      throw new Error("The document or its review changed. Check it and confirm reprocessing again.");
    if (previous?.restart && normalized.processor !== "pdf_inventory")
      throw new Error("The document is already queued for reprocessing.");
    if (normalized.processor === "extract" && (failedOcrRoute(record) || failedOcrJournalRename(record))) {
      throw Object.assign(new Error("The failed operation was OCR preparation. Check editorlm_get_source_processing_status and use its OCR or page-review action; basic extraction can omit scanned pages."),
        { code: "source_ocr_retry_required", publicMessage: true });
    }
    // Inventory maintenance must never replace an explicit extraction/OCR request.
    if (normalized.processor === "pdf_inventory" && previous) return structuredClone(previous);
    if (normalized.processor === "pdf_inventory" && record.format !== "pdf") throw new Error("PDF inventory requires a PDF source.");
    if (previous && previous.sourceId === revision.sourceId && previous.versionId === revision.versionId && previous.sourceSha256 === revision.sourceSha256
      && JSON.stringify(normalize(previous)) === JSON.stringify(normalized)) return structuredClone(previous);
    const request = setProcessingRequest(record, normalized);
    await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    return structuredClone(request);
  });
}

/** Called only after choosing the current record under the registry lock. */
export function setProcessingRequest(record: RegistryRecord & SourceLifecycle, input: SourceProcessingRequestInput): SourceProcessingRequest {
  const normalized = normalize(input);
  const revision = sourceRevision(record);
  const { canonicalRevision: _, ...binding } = revision;
  const request: SourceProcessingRequest = { ...binding, ...normalized, id: randomUUID(), requestedAt: new Date().toISOString() };
  if (normalized.processor === "ocr" && normalized.mode !== "agent_vision") {
    record.ocrLanguageSelection = [...normalized.languages];
  }
  record.extractionRequest = request;
  if (!record.activeOperations?.extraction && normalized.processor !== "pdf_inventory")
    publishDomainState(record, revision, "extraction", { status: "pending", note: "Extraction is queued for local processing." });
  return request;
}

/** A bounded preparation failure cannot delete a replacement request or alter
 * a newer version; an active worker remains the owner of its own outcome. */
export async function failQueuedProcessingRequest(root: string, source: string, expected: SourceProcessingRequest, note: string): Promise<void> {
  await withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root);
    const record = registry.sources[source] as RegistryRecord & SourceLifecycle;
    if (!record || record.activeOperations?.extraction) return;
    const request = registeredProcessingRequest(record);
    if (request?.id !== expected.id || record.sourceId !== expected.sourceId || record.currentVersion !== expected.versionId) return;
    delete record.extractionRequest;
    if (request.processor !== "pdf_inventory") {
      record.lastAttempt = { at: new Date().toISOString(), outcome: "failed", error: note.slice(0, 4000), errorCode: "source_file_unstable" };
      rememberFailedOcr(record, request);
      publishDomainState(record, sourceRevision(record), "extraction", { status: "failed", note: note.slice(0, 4000) });
    }
    await saveSourceRegistry(root, registry, { reconcileProcessing: false });
  });
}
