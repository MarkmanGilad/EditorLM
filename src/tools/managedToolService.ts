import { restartFingerprint, restartProcessor } from "../sources/sourceReprocessing.js";
import { transcriptionProviderChoice } from "../transcription/transcriptionSettings.js";
import type { RequestControl } from "../transcription/transcriptionRequests.js";
import { transcriptionAuthorization, TranscriptionToolError, activeTranscriptOutcome, selectActiveTranscript, setDefaultProvider, transcribeSource, transcriptionStatus, type TranscriptionSource } from "../transcription/transcriptionTools.js";
import { TranscriptPublicationError, publishTranscript } from "../transcription/transcriptPublication.js";
import { assertProjectMigrationReady, assertSourceMigrationReady, recordMigrationHold } from "../project/projectMigrationGate.js";
import { isSystemSource } from "../sources/regulationsDescription.js";
import { writeLocalError, localErrorLogNotice } from "../shared/localErrorLog.js";
import { assertCanonicalWriterAvailable } from "../sources/sourceRegistry.js";
import { enqueueAutomaticSourceExtraction } from "../sources/automaticSourceExtraction.js";
import { SourceProcessingQueue } from "../sources/sourceProcessingQueue.js";
import { advanceAzureOcr, recoverAzureOcr, ocrRequestDirectory, SourceProcessingDeferred } from "../sources/azureOcrWork.js";
import { automaticCloudWork } from "../gateway/automaticCloudWork.js";
import { failedOcrJournalRename, failedOcrRoute, registeredProcessingRequest, sourceOcrLanguages, type SourceProcessingRequest } from "../sources/sourceProcessingRequests.js";
import type { SourceOperation } from "../shared/sourceOperations.js";
import { currentExtractionVersion, sourceCoverageComplete, currentXlsxInventoryBinding, coverageDomains, coverageAdapter } from "../shared/sourceCoverage.js";
import { submitSourceCoverage } from "../sources/sourceCoverage.js";
import { inspectCanonicalTextReadiness } from "../sources/canonicalTextReadiness.js";
import { agentMaintenanceTasks, sourceStateSnapshot, sourceRevision, sourceContentBinding, sameSourceContentBinding, maintenanceApprovals, sourceDomains, type SourceApproval, type SourceLifecycle } from "../shared/sourceState.js";
import { notebookOutputLimits, visualCoverageComplete } from "../shared/visualSourceContract.js";
import { getVisualReview, submitVisualReview, getOptionalReview, submitOptionalReview } from "../sources/visualReview.js";
import { getLinkedImageReview } from "../sources/linkedImageReview.js";
import { loadPdfReviewState, publishPdfAppearance } from "../sources/pdfReview.js";
import { projectPdfReview, validPdfInventoryBinding, pdfInventoryNeedsContinuation } from "../shared/pdfReview.js";
import { reviewSubmissionArguments } from "./sourceReviewRequest.js";
import { samePublicationVersion, sourceVersionMismatch, readSourceRegistry, refreshCorpus, withRegistryLock, updateSourceNavigation, currentSourceVersion, type SourceVersion, fileSha256, type RegistryRecord } from "../sources/sourceRegistry.js";
import { resolveSourceIdentity, sourceIdentityInquiry } from "../sources/sourceIdentity.js";
import { processBasicTextSource, processExistingBasicTextSources } from "../sources/basicProcessing.js";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readRenderedImages, type RenderedSourcePage } from "./renderedSourcePage.js";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { readProjectLayoutVersion } from "../core/projectLayout.js";
import { ProjectBoundary, nestedProjectFolder } from "../shared/projectBoundary.js";
import { projectDataPath } from "../shared/sourceFormats.js";
import { collectSourceInventory, readSourcePathCollisions, pathCollisionStatus } from "../sources/sourceDiscovery.js";
import { getSourceFormat, isDirectTextSourcePath } from "../shared/sourceFormats.js";
import { sourceOfTranscriptPath, visibleTranscriptPath } from "../transcription/visibleTranscript.js";
import { selectEmbeddableSources, type SearchSourceExclusion } from "../embedding/projectCorpus.js";
import { chunkApprovedScope, checkedEmbeddingSourceScopes } from "../embedding/scopedChunks.js";
import { evidenceSelectionError, evidencePdfDiagnostic } from "./evidenceSelection.js";
import { workDocumentPaths } from "../core/workDocumentPaths.js";
import { readProjectSettings } from "../core/projectSettings.js";
import { validateOcrLanguages } from "../core/languages.js";
import { readSourceText, getSourceLineMetadata, correctDirectSourceText, type SourceLineMetadataRequest, type SourceTextRequest } from "../sources/sourceText.js";
import { inspectSourceReadiness, refreshSourceReadiness } from "../sources/sourceRegistry.js";
import { checkReferences } from "../sources/referenceChecker.js";
import { assertDeliveryMarkdown } from "../shared/markdownReferences.js";
import { safeProjectFile } from "../sources/sourceRegistry.js";

const execFileAsync = promisify(execFile);
// Keep in sync with the installer runtime pin: runtime_guard checks the exact version.
const pythonVersion = "3.12.10";
const maxOutputBytes = 1_000_000;
// Scanned medical and legal records can legitimately take several minutes.
// The bridge stays open longer than this limit, so a normal long OCR run is
// completed atomically rather than being reported as a failed operation midway.
const sourceOcrTimeoutMs = 15 * 60_000;

export class ManagedToolError extends Error {
  readonly publicMessage = true;
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "ManagedToolError";
  }
}

export interface SourcePageOpener {
  (projectRoot: string, sourcePath: string, page: number): Promise<void>;
}

export interface SourceStatusItem {
  systemSource?: boolean;
  agentMaintenance?: { canonicalTextUsable: boolean; tasks: ReturnType<typeof agentMaintenanceTasks> };
  approvals?: Record<string, SourceApproval>;
  maintenanceScopes?: Record<string, ReturnType<typeof maintenanceApprovals>>;
  sourceState?: ReturnType<typeof sourceStateSnapshot>;
  canonicalText?: { usable: boolean; version?: SourceVersion; verification: "not_assessed"; reviewState?: Awaited<ReturnType<typeof inspectCanonicalTextReadiness>>["reviewState"] };
  path: string; physicalPaths?: string[]; format?: string; state: string;
  unresolvedPages?: number | null; supersededCorrection?: unknown; coverage?: unknown;
  locationMapSha256?: string | null; version?: SourceVersion;
  refreshError?: string; errorCode?: string; error?: string; nextAction?: string;
  nextActionArgs?: Record<string, unknown>; record?: RegistryRecord;
  refreshChanges?: string[];
}

const processingQueues = new Map<string, SourceProcessingQueue>();
const retiringProcessingQueues = new Set<SourceProcessingQueue>();

export function sourceProcessingHasPendingWork(): boolean {
  for (const queue of retiringProcessingQueues) if (!queue.hasPendingWork) retiringProcessingQueues.delete(queue);
  return retiringProcessingQueues.size > 0 || [...processingQueues.values()].some(queue => queue.hasPendingWork);
}

export function disposeSourceProcessingQueues(): void {
  for (const queue of processingQueues.values()) {
    queue.dispose();
    // Abort is a request, not proof that a child/registry finalizer stopped.
    if (queue.hasPendingWork) retiringProcessingQueues.add(queue);
  }
  processingQueues.clear();
}

export class ManagedToolService {
  constructor(private readonly projectRoot: string, private readonly openSourcePage: SourcePageOpener) {}

  async sourceProcessingStatus(source?: string, options: { detail?: unknown; refresh?: unknown } = {}): Promise<{ sources: Array<SourceStatusItem>; excludedCount: number }> {
    await assertProjectMigrationReady(this.projectRoot);
    const detail = options.detail === undefined ? "summary" : options.detail;
    const refresh = options.refresh === undefined ? false : options.refresh;
    if (!["summary", "record"].includes(detail as string) || typeof refresh !== "boolean") throw new ManagedToolError("invalid_status_options", "Use detail summary or record and a boolean refresh.");
    if (detail === "record" && source === undefined) throw new ManagedToolError("source_required", "Record detail requires one source.");
    const selected = source === undefined ? undefined : this.evidenceSource(source);
    if (selected && await new ProjectBoundary(this.projectRoot).excludes(selected))
      throw new ManagedToolError("invalid_project_file", "Choose a source in the current project.");
    const files = selected ? [selected] : await collectFiles(this.projectRoot);
    const layoutVersion = await readProjectLayoutVersion(this.projectRoot);
    const inventory = collectSourceInventory(files, layoutVersion);
    const collisions = selected
      ? (await readSourcePathCollisions(this.projectRoot, layoutVersion)).filter(item => item.path === selected)
      : inventory.pathCollisions.map(pathCollisionStatus);
    const blocked = new Set(collisions.map(item => item.path));
    inventory.unprocessed = inventory.unprocessed.filter(item => !blocked.has(item.path));
    inventory.unsupported = inventory.unsupported.filter(item => !blocked.has(item.path));
    const registry = await readSourceRegistry(this.projectRoot);
    const records = registry.sources ?? {};
    const inquiries = Object.entries(registry.unresolvedIdentities).filter(([source]) => !selected || source === selected);
    for (const [source] of inquiries) blocked.add(source);
    inventory.unprocessed = inventory.unprocessed.filter(item => !blocked.has(item.path));
    if (detail === "record" && selected && !records[selected] && !blocked.has(selected)) throw new ManagedToolError("source_not_registered", "Source is not registered.");
    const sources: Array<SourceStatusItem> = await Promise.all(inventory.unprocessed.map(async ({ path: sourcePath }) => {
      const job = await this.ocrJob(sourcePath);
      if (job?.status === "running" && job.pid && processExists(job.pid)) {
        return { path: sourcePath, format: getSourceFormat(sourcePath), state: "processing", nextAction: "editorlm_get_source_processing_status" };
      }
      if (job?.status === "queued") return { path: sourcePath, format: getSourceFormat(sourcePath), state: "queued", nextAction: "editorlm_get_source_processing_status" };
      const record = records[sourcePath];
      const processed = record?.lastProcessed;
      const outcome = record?.lastAttempt?.outcome;
      const ocrStatus = typeof processed?.ocrReviewStatus === "string" ? processed.ocrReviewStatus : undefined;
      if (ocrStatus === "complete" || ocrStatus === "complete-with-limitations") {
        const count = processed?.ocrUnresolvedCount;
        const unresolvedPages = typeof count === "number" && Number.isInteger(count) && count >= 0 ? count : ocrStatus === "complete" ? 0 : null;
        return { path: sourcePath, format: getSourceFormat(sourcePath), state: "canonically_complete", unresolvedPages,
          ...(ocrStatus === "complete-with-limitations" || unresolvedPages ? { nextAction: "editorlm_get_source_review_queue", nextActionArgs: { status: "unresolved" } } : {}) };
      }
      if (ocrStatus === "required" || ocrStatus === "ready-to-complete" || outcome === "review-required" || outcome === "review-ready") return { path: sourcePath, format: getSourceFormat(sourcePath), state: "awaiting_review", nextAction: "editorlm_get_source_review_queue", nextActionArgs: { status: "pending" } };
      const hasText = processed?.canonicalTextSha256 && (processed.parsedTextPath || isDirectTextSourcePath(sourcePath));
      if (hasText) return { path: sourcePath, format: getSourceFormat(sourcePath), state: "registered" };
      if (outcome === "failed") {
        const diagnostic = sourceProcessingDiagnostic(record?.lastAttempt?.error ?? "");
        return { path: sourcePath, format: getSourceFormat(sourcePath), state: "failed",
          ...(diagnostic ? { errorCode: diagnostic.code, error: diagnostic.message } : {}),
          nextAction: diagnostic?.code === "source_ocr_required" || getSourceFormat(sourcePath) === "image" ? "editorlm_start_source_ocr" : "editorlm_extract_source" };
      }
      if (isDirectTextSourcePath(sourcePath)) return { path: sourcePath, format: getSourceFormat(sourcePath), state: "automatic_processing_pending" };
      if (getSourceFormat(sourcePath) === "media") return { path: sourcePath, format: "media", state: "transcription_required", nextAction: "editorlm_transcribe_source" };
      if (getSourceFormat(sourcePath) === "image") return { path: sourcePath, format: "image", state: "extractable_or_ocr_required", nextAction: "editorlm_start_source_ocr" };
      if ([".pdf", ".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".webp"].some((suffix) => sourcePath.toLowerCase().endsWith(suffix))) {
        return { path: sourcePath, format: getSourceFormat(sourcePath), state: "extractable_or_ocr_required", nextAction: "editorlm_extract_source" };
      }
      return { path: sourcePath, format: getSourceFormat(sourcePath), state: "extractable", nextAction: "editorlm_extract_source" };
    }));
    sources.push(...inventory.unsupported.map(({ path: sourcePath }) => ({ path: sourcePath, state: "unsupported" })));
    sources.push(...inventory.needsPlacementReview.map(({ path: sourcePath }) => ({ path: sourcePath, state: "incorrectly_placed" })));
    for (const item of sources) {
      const job = await this.ocrJob(item.path);
      if (job?.refreshError) item.refreshError = job.refreshError;
      if (job?.errorCode) { item.errorCode = job.errorCode; item.error = job.error; }
      let record = records[item.path];
      if (record) {
        const hold = recordMigrationHold(record);
        if (hold) {
          item.state = "migration_hold"; item.errorCode = "source_migration_hold"; item.error = hold.reason;
          item.nextAction = hold.nextAction; item.systemSource = isSystemSource(item.path, record);
          item.sourceState = sourceStateSnapshot(record as RegistryRecord & SourceLifecycle);
          if (detail === "record") item.record = record;
          continue;
        }
        const before = record;
        let evaluated: Awaited<ReturnType<typeof inspectSourceReadiness>>;
        if (refresh) {
          try {
            const result = await refreshSourceReadiness(this.projectRoot, item.path, record, Boolean(selected));
            evaluated = result;
            if (result.refreshError) item.refreshError = result.refreshError;
            item.refreshChanges = result.changed ? Object.keys(result.record).filter(key => JSON.stringify(before[key]) !== JSON.stringify(result.record[key])) : [];
          } catch {
            evaluated = await inspectSourceReadiness(this.projectRoot, item.path, record, Boolean(selected), false);
            item.refreshError = "Source readiness refresh failed; the returned readiness is a read-only calculation.";
            item.refreshChanges = [];
          }
        } else evaluated = await inspectSourceReadiness(this.projectRoot, item.path, record, Boolean(selected), false);
        record = evaluated.record;
        item.systemSource = isSystemSource(item.path, record);
        if (isSystemSource(item.path, record)) {
          item.systemSource = true; item.state = "system_source";
          item.nextAction = "Managed system reference is ready; no corpus embedding or source review is required.";
          delete item.nextActionArgs;
          if (detail === "record") item.record = record;
          continue;
        }

        item.sourceState = sourceStateSnapshot(record as RegistryRecord & SourceLifecycle);
        const textReadiness = await inspectCanonicalTextReadiness(this.projectRoot, item.path, record).catch(() => undefined);
        item.canonicalText = { usable: textReadiness?.usableText ?? false, verification: "not_assessed",
          ...(textReadiness ? { version: textReadiness.version, reviewState: textReadiness.reviewState } : {}) };
        const tasks = agentMaintenanceTasks(record as RegistryRecord & SourceLifecycle, registry.approvals);
        if (tasks.length) item.agentMaintenance = { canonicalTextUsable: textReadiness?.usableText ?? false, tasks };
        if (detail === "record") {
          item.record = record;
          item.approvals = Object.fromEntries(Object.entries(registry.approvals).filter(([, approval]) => approval.sourceId === record!.sourceId));
          item.maintenanceScopes = Object.fromEntries(sourceDomains.map(domain => [domain, maintenanceApprovals(record as RegistryRecord & SourceLifecycle, registry.approvals, domain)]));
        }
        item.format = record.format;
        const outdatedHtml = record.format === "html" && record.lastProcessed?.coverage
          && record.lastProcessed.coverage.adapter !== coverageAdapter("html");
        item.coverage = { complete: !textReadiness?.reviewState.scansWithoutText && sourceCoverageComplete(record, item.path), report: outdatedHtml ? { adapter: record.lastProcessed.coverage.adapter, invalidated: true, requiresReextraction: true, domainCount: record.lastProcessed.coverage.domains?.length ?? 0 } : record.lastProcessed?.coverage ?? null, requiredDomains: coverageDomains[record.format] ?? coverageDomains.opaque };
        item.locationMapSha256 = record.lastProcessed?.locationMapSha256 ?? null;
        if (record.supersededCorrection) item.supersededCorrection = record.supersededCorrection;
        item.version = evaluated.version ?? (selected ? undefined : record.sourceSha256 ? { ...sourceRevision(record as RegistryRecord & SourceLifecycle), sourceSha256: record.sourceSha256, canonicalTextSha256: record.lastProcessed?.canonicalTextSha256 ?? null } : undefined);
        const expected = (record as RegistryRecord).sourceSha256;
        if (expected && (!item.version || sourceVersionMismatch(record, item.version)) && item.state !== "processing") {
          item.state = "stale";
          item.nextAction = isDirectTextSourcePath(item.path)
            ? "Re-register the changed source, then check its current selected work and report with editorlm_update_source_record."
            : getSourceFormat(item.path) === "image"
              ? "Reprocess the changed image with editorlm_start_source_ocr, then check its current selected work."
              : "Reprocess the changed source with editorlm_extract_source or editorlm_start_source_ocr, then check its current selected work.";
        } else if (!currentXlsxInventoryBinding(record, item.path) && item.state !== "processing") {
          item.state = "partial";
          item.nextAction = "Re-extract this XLSX source with editorlm_extract_source to rebuild its current visual inventory before reporting completion or submitting coverage.";
        } else if (!currentExtractionVersion(record) && item.state !== "processing") {
          item.state = "partial";
          item.nextAction = `Re-extract this ${record.format.toUpperCase()} source with editorlm_extract_source before submitting coverage; its canonical text was produced by an obsolete extractor.`;
        } else if (outdatedHtml && item.state !== "processing") {
          item.state = "partial";
          item.nextAction = "Re-extract this HTML source with editorlm_extract_source to rebuild its current compact coverage inventory; do not resubmit the obsolete coverage rows.";
        } else if (record.format === "pdf" && validPdfInventoryBinding(record)
          && record.lastProcessed?.visualCoverage?.inventoryScanComplete === false && item.state !== "processing") {
          item.state = "partial";
          item.nextAction = "Usable text is available. PDF structural mapping remains incomplete after its bounded processing; inspect the technical inventory gap separately from any known review items.";
        } else if ((["pptx", "notebook", "docx"].includes(record.format) || validPdfInventoryBinding(record) || record.lastProcessed?.sourceContainer === 'xlsx') && record.lastProcessed?.canonicalTextSha256
          && !visualCoverageComplete(record, item.path) && item.state !== "processing") {
          item.state = record.format === "pptx" ? "partial" : "awaiting_visual_review";
          item.nextAction = record.lastProcessed.visualCoverage ? "editorlm_get_source_review_queue" : "editorlm_extract_source";
          if (record.lastProcessed.visualCoverage) item.nextActionArgs = { item_type: record.format === "pdf" ? "all" : "visual", status: "all" };
        } else if (!sourceCoverageComplete(record, item.path) && !item.nextAction && item.state !== "processing") {
          item.state = "partial";
          item.nextAction = "Within the approved scope, inspect missing coverage and submit verified coverage through editorlm_submit_source_coverage, or request focused user input. Registration is not format support.";
        } else if (record.lastAttempt?.outcome === "processed" && record.lastProcessed?.canonicalTextSha256
          && !evaluated.canonicalCurrent && !item.nextAction && item.state !== "processing") {
          item.state = record.format === "docx" ? "awaiting_visual_review" : "partial";
          item.nextAction = record.format === "docx"
            ? "Inspect editorlm_get_source_review_queue and renew stale visual decisions against current evidence. If canonical artifacts or retained evidence are missing or corrupt, repair through approved source processing before reporting completion."
            : "Inspect and repair canonical text, locations and review evidence through approved source processing before reporting completion.";
          if (record.format === "docx") item.nextActionArgs = { item_type: "visual", status: "all" };
        } else if (record.lastAttempt?.outcome === "processed" && record.lastProcessed?.canonicalTextSha256
          && !item.nextAction && item.state !== "processing") {
          const complete = evaluated.complete;
          item.state = complete ? "complete" : "canonically_complete";
          item.nextAction = complete ? "editorlm_embed_sources"
            : "Read enough current canonical text to record a source description, then report completion with editorlm_update_source_record.";
        }
        const ocrRetry = failedOcrRoute(record);
        if (item.version && !sourceVersionMismatch(record, item.version) && !record.extractionRequest && !record.activeOperations?.extraction) {
          if (ocrRetry && job?.status === "failed" && item.errorCode !== "source_review_route_conflict") {
            item.state = "failed";
            item.nextAction = "editorlm_start_source_ocr";
            item.nextActionArgs = { source: item.path, ...ocrRetry };
          } else if (job?.status === "failed" && failedOcrJournalRename(record)) {
            item.state = "failed";
            item.nextAction = "Resume OCR with editorlm_start_source_ocr after checking the original page routing and languages. This OCR job stopped while saving a batch journal. Its submission is unconfirmed.";
            delete item.nextActionArgs;
          } else if (textReadiness?.reviewState.scansWithoutText && !job?.errorCode) {
            item.state = "partial";
            item.nextAction = "editorlm_start_source_ocr";
            item.nextActionArgs = { source: item.path, mode: "ocr" };
          }
        }
        if (record.relocationRecovery) {
          item.state = "processing_recovery_needed";
          item.errorCode = "source_artifacts_need_recovery";
          item.error = "Source identity and existing artifacts are retained; restore only missing or invalid processing artifacts.";
          item.nextAction = ocrRetry || record.ocrPending || record.lastProcessed?.ocrManifestPath || record.lastProcessed?.ocrReviewStatus ? "editorlm_start_source_ocr" : "editorlm_extract_source";
          if (ocrRetry) item.nextActionArgs = { source: item.path, ...ocrRetry };
          else delete item.nextActionArgs;
        }
        if (["azure_ocr_payload_missing", "azure_ocr_receipt_missing", "azure_ocr_result_missing", "azure_ocr_result_invalid"].includes(item.errorCode ?? "")) {
          item.nextAction = "Wait for folder sync or restore the matching OCR files from backup. Contact support if this persists. Do not resubmit the source.";
          delete item.nextActionArgs;
        } else if (item.errorCode === "azure_ocr_submission_unknown" || item.errorCode === "azure_ocr_result_expired") {
          item.nextAction = "Contact support to reconcile the existing OCR job before retrying.";
          delete item.nextActionArgs;
        } else if (item.errorCode === "source_review_route_conflict") {
          const queue = await this.getSourceReviewQueue(item.path, "all", { limit: 1 }).catch(() => undefined);
          delete item.nextActionArgs;
          if (queue?.items.length) {
            item.nextAction = "editorlm_get_source_review_queue";
            item.nextActionArgs = { status: "all" };
          } else item.nextAction = "Preserve existing text and decisions. No supported route change is available; do not repeat the preparation request.";
        }
      }
    }
    for (const item of sources) {
      if (item.nextAction) continue;
      if (item.state === "registered") item.nextAction = "Record a short source description through editorlm_update_source_record.";
      else if (item.state === "automatic_processing_pending") item.nextAction = "Wait for automatic local registration, then check status once more. If still pending, report the delay; do not poll repeatedly or start duplicate processing.";
      else if (item.state === "unsupported" || item.state === "partial") item.nextAction = "Within the approved scope, provide verified coverage using editorlm_submit_source_coverage when supported, or request focused input for the missing content. Do not claim format support from registration.";
      else if (item.state === "incorrectly_placed") item.nextAction = "Move this source into a regular evidence folder under sources/, outside reserved starter, examples and templates subtrees.";
    }
    sources.push(...collisions);
    sources.push(...inquiries.map(([source, inquiry]) => ({ path: source, state: "identity_unresolved", errorCode: "source_identity_unresolved", error: "Source identity needs a user decision before inheriting approvals or opening it as evidence.", identityCandidates: inquiry.candidateSourceIds, identityInquiry: sourceIdentityInquiry(registry, source), nextAction: "editorlm_update_source_record" })));
    return { sources, excludedCount: inventory.excludedCount };
  }

  async extractSource(source: string, limits?: unknown): Promise<unknown> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    const sourcePath = this.evidenceSource(source);
    if (getSourceFormat(sourcePath) === "media") {
      throw new ManagedToolError("source_transcription_required", "Recordings are transcribed with editorlm_transcribe_source; editorlm_extract_source does not support audio or video.");
    }
    if (getSourceFormat(sourcePath) === "image") {
      throw new ManagedToolError("source_ocr_required", "Images require editorlm_start_source_ocr with OCR or agent vision, followed by visual review; editorlm_extract_source does not support images.");
    }
    await this.ensureSourceRegistration(sourcePath);
    if (await this.hasCanonicalOcr(sourcePath)) {
      throw new ManagedToolError("source_already_processed", "This source already has current canonical OCR text. Check its pending reviews; do not replace it with basic extraction.");
    }
    if (limits !== undefined && getSourceFormat(sourcePath) !== "notebook") {
      throw new ManagedToolError("invalid_notebook_limits", "notebook_output_limits requires a notebook source.");
    }
    if (getSourceFormat(sourcePath) === "pdf") {
      const record = (await readSourceRegistry(this.projectRoot)).sources[sourcePath];
      if (record?.lastProcessed?.kind === "pdf-extracted" && !record.relocationRecovery
        && !record.ocrPending && !record.extractionRequest && !record.activeOperations?.extraction
        && !failedOcrRoute(record) && !failedOcrJournalRename(record) && validPdfInventoryBinding(record)) {
        const current = await inspectCanonicalTextReadiness(this.projectRoot, sourcePath, record);
        if (current.usableText) {
          await this.schedulePdfInventory(sourcePath);
          return { status: "reused", source: sourcePath, version: current.version };
        }
      }
    }
    let notebookLimits: ReturnType<typeof notebookOutputLimits> | undefined;
    if (getSourceFormat(sourcePath) === "notebook") {
      try { notebookLimits = notebookOutputLimits(limits); }
      catch { throw new ManagedToolError("invalid_notebook_limits", "Invalid notebook output limits."); }
    }
    return this.processingQueue().submit(sourcePath, { processor: sourcePath.toLowerCase().endsWith(".msg") ? "convert_msg" : sourcePath.toLowerCase().endsWith(".doc") ? "convert_doc" : "extract", mode: "ocr", languages: [],
      ...(notebookLimits === undefined ? {} : { notebookLimits }) });
  }

  /** UI-only, after confirmation of the selected publication. No MCP flag
   * can turn an ordinary extraction or review request into a destructive reset. */
  async restartSource(source: string, fingerprint: string) {
    const sourcePath = this.evidenceSource(source);
    await assertSourceMigrationReady(this.projectRoot, sourcePath);
    const processor = restartProcessor(sourcePath);
    if (!processor) throw new Error("This source has no replaceable document extraction.");
    const record = (await readSourceRegistry(this.projectRoot)).sources[sourcePath];
    const languages = processor === "ocr" ? sourceOcrLanguages(record,
      (await readProjectSettings(this.projectRoot))?.ocrLanguages ?? ["eng", "heb"]) : [];
    return this.processingQueue().submit(sourcePath, { processor, mode: "ocr", languages, restart: fingerprint });
  }

  async startSourceOcr(source: string, mode: "ocr" | "agent_vision" | "agent_vision_pages", pages?: string, languages?: unknown): Promise<unknown> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    const sourcePath = this.evidenceSource(source);
    await this.ensureSourceRegistration(sourcePath);
    const selected = languages !== undefined ? validateOcrLanguages(languages)
      : sourceOcrLanguages((await readSourceRegistry(this.projectRoot)).sources[sourcePath],
        (await readProjectSettings(this.projectRoot))?.ocrLanguages ?? ["eng", "heb"]);
    return this.processingQueue().submit(sourcePath, { mode, languages: selected, ...(pages === undefined ? {} : { pages }) });
  }

  async transcriptionStatus(): Promise<unknown> {
    await assertProjectMigrationReady(this.projectRoot);
    return transcriptionStatus(this.projectRoot);
  }

  async setTranscriptionProvider(provider: unknown, control: RequestControl = {}): Promise<unknown> {
    const authorized = transcriptionAuthorization(control);
    await assertProjectMigrationReady(this.projectRoot);
    return this.transcriptionCall(() => setDefaultProvider(this.projectRoot, provider, authorized));
  }

  /** Transcribes one registered recording, then publishes the active transcript as canonical text. */
  async transcribeSource(source: string, options: RequestControl & { provider?: unknown; purpose?: unknown; confirmCost?: unknown; language?: unknown }): Promise<unknown> {
    const authorized = transcriptionAuthorization(options);
    if (options.provider === undefined) {
      await assertProjectMigrationReady(this.projectRoot);
      return transcriptionProviderChoice(this.projectRoot);
    }
    const recording = await this.transcriptionSource(source);
    if (options.language !== undefined && (typeof options.language !== "string" || !/^[a-z]{2}$/.test(options.language))) {
      throw new ManagedToolError("invalid_transcription_language", "Use a two-letter language code such as he or en, or omit it for automatic detection.");
    }
    return this.transcriptionCall(() => transcribeSource(recording, { ...options, authorized, language: options.language as string | undefined },
      result => this.publishActiveTranscript(recording, result)));
  }

  async selectActiveTranscript(source: string, provider: unknown): Promise<unknown> {
    const recording = await this.transcriptionSource(source);
    const result = await this.transcriptionCall(() => selectActiveTranscript(recording, provider)) as Record<string, unknown>;
    return { ...result, ...await this.publishActiveTranscript(recording, { ...result, status: result.status === "selected" ? "transcribed" : result.status }) };
  }

  /**
   * Publishes the user's saved corrections of an active visible transcript as canonical text, so
   * search and citations follow the saved wording. Sends nothing to any provider.
   */
  async applyTranscriptEdits(transcriptPath: string): Promise<Record<string, unknown>> {
    const relative = transcriptPath.replace(/\\/g, "/");
    const source = sourceOfTranscriptPath(relative);
    if (!source || getSourceFormat(source) !== "media" || visibleTranscriptPath(source) !== relative) return { status: "not_active_transcript" };
    const registry = await readSourceRegistry(this.projectRoot);
    if (!registry.sources[source]?.sourceSha256) return { status: "not_active_transcript" };
    const recording = await this.transcriptionSource(source);
    const outcome = await activeTranscriptOutcome(recording);
    if (!outcome) return { status: "not_transcribed" };
    if (outcome.rejectedEdits.length) return { status: "edits_rejected", visibleTranscript: outcome.visiblePath, rejectedEdits: outcome.rejectedEdits };
    const result: Record<string, unknown> = { status: "applied", ...(outcome.previousVersionCopy ? { previousVersionCopy: outcome.previousVersionCopy } : {}) };
    if (!outcome.canonical.text.trim()) return { ...result, publication: { status: "no_speech_yet" } };
    try { return { ...result, publication: await publishTranscript(this.projectRoot, source, outcome.transcript, outcome.canonical) }; }
    catch (error) {
      if (error instanceof TranscriptPublicationError) throw new ManagedToolError(error.code, error.message);
      throw error;
    }
  }

  private async publishActiveTranscript(recording: TranscriptionSource, result: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (result.status !== "transcribed" && result.status !== "partial") return {};
    const outcome = await activeTranscriptOutcome(recording);
    if (!outcome?.canonical.text.trim()) return { publication: { status: "no_speech_yet" } };
    try { return { publication: await publishTranscript(this.projectRoot, recording.sourcePath, outcome.transcript, outcome.canonical) }; }
    catch (error) {
      if (error instanceof TranscriptPublicationError) throw new ManagedToolError(error.code, error.message);
      throw error;
    }
  }

  private async transcriptionSource(source: string): Promise<TranscriptionSource> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    const sourcePath = this.evidenceSource(source);
    if (getSourceFormat(sourcePath) !== "media") throw new ManagedToolError("source_not_media", "Only audio and video sources are transcribed.");
    await this.ensureSourceRegistration(sourcePath);
    const record = (await readSourceRegistry(this.projectRoot)).sources[sourcePath];
    if (!record?.sourceId || !record.sourceSha256) throw new ManagedToolError("source_registration_pending", "Wait for the recording to finish registering, then retry.");
    const settings = await readProjectSettings(this.projectRoot);
    return { projectRoot: this.projectRoot, sourcePath, sourceId: record.sourceId, mediaSha256: record.sourceSha256,
      locale: settings?.artifact === "Hebrew" ? "he" : "en" };
  }

  private async transcriptionCall<T>(action: () => Promise<T>): Promise<T> {
    try { return await action(); }
    catch (error) {
      if (error instanceof TranscriptionToolError) throw new ManagedToolError(error.code, error.message);
      if (error instanceof Error && error.message === "invalid_transcription_provider") throw new ManagedToolError("invalid_transcription_provider", "Use openai or azure.");
      throw error;
    }
  }

  private async ensureSourceRegistration(source: string): Promise<void> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    const registry = await readSourceRegistry(this.projectRoot);
    if (registry.unresolvedIdentities[source]) throw new ManagedToolError("source_identity_unresolved", "Resolve the source identity before extraction.");
    if (registry.sources[source]) return;
    const result = await processBasicTextSource(this.projectRoot, source);
    if (result.outcome === "deferred") throw new ManagedToolError("source_registration_deferred", "Source registration is waiting for funded cloud work to become available; retry after funding resumes.");
    if (result.outcome === "identity-unresolved") throw new ManagedToolError("source_identity_unresolved", "Resolve the source identity before extraction.");
    if (result.outcome !== "processed" || result.refreshError) throw new ManagedToolError("source_registration_failed", "EditorLM could not register this source. Check that the local file is available and retry.");
  }

  private processingQueue(): SourceProcessingQueue {
    const key = path.resolve(this.projectRoot);
    let queue = processingQueues.get(key);
    if (!queue) {
      queue = new SourceProcessingQueue(this.projectRoot,
        (source, request, operation, signal, ocrSignal) => this.runQueuedSource(source, request, operation, signal, ocrSignal, false),
        error => console.warn("Local source processing queue:", error instanceof Error ? error.message : String(error)),
        2000, automaticCloudWork,
        (source, request, operation, signal, ocrSignal) => this.runQueuedSource(source, request, operation, signal, ocrSignal, true));
      processingQueues.set(key, queue);
    }
    return queue;
  }

  async resumeSourceProcessing(): Promise<void> {
    // Capture the current queue before yielding: workspace disposal must also
    // stop a resumption that is still recording its pending requests.
    const queue = this.processingQueue();
    await assertProjectMigrationReady(this.projectRoot);
    await enqueueAutomaticSourceExtraction(this.projectRoot);
    await queue.wake();
  }
  private async withSourceReviewLock<T>(source: string, action: () => Promise<T>): Promise<T> {
    source = this.evidenceSource(source);
    const lockRoot = path.join(this.projectRoot, ".editorlm/ocr-review-locks", createHash("sha256").update(source).digest("hex"));
    // Same per-source lock as Python; acquire before the registry lock, never after it.
    return withRegistryLock(lockRoot, action);
  }

  private async withOcrReview<T>(source: string, action: (root: string, state: any) => Promise<T>): Promise<T> {
    source = this.evidenceSource(source);
    return this.withSourceReviewLock(source, async () => {
      const record = (await readSourceRegistry(this.projectRoot)).sources[source];
      if (!record) throw new ManagedToolError("ocr_not_started", "Source is no longer registered.");
      const root = await this.ocrRoot(source, record);
      const manifest = JSON.parse(await fs.readFile(path.join(root, "manifest.json"), "utf8"));
      const queue = JSON.parse(await fs.readFile(path.join(root, "review-queue.json"), "utf8"));
      const invalid = () => { throw new ManagedToolError("invalid_ocr_state", "OCR manifest, queue or correction identity is invalid."); };
      if (manifest.sourcePath !== source || queue.sourcePath !== source || !Array.isArray(manifest.pages) || !Array.isArray(queue.items)) invalid();
      if (manifest.sourceFingerprint !== await fileSha256(path.join(this.projectRoot, this.canonicalPath(source, "sources")))) {
        throw new ManagedToolError("stale_ocr_state", "OCR source changed; prepare its review again.");
      }
      const binding = sourceContentBinding(record as RegistryRecord & SourceLifecycle);
      if (!sameSourceContentBinding(manifest.sourceBinding, binding) || !sameSourceContentBinding(queue.sourceBinding, binding)) {
        throw new ManagedToolError("stale_ocr_state", "OCR source identity or content version changed; prepare its review again.");
      }
      const version = { ...await currentSourceVersion(this.projectRoot, source, record),
        reviewRevision: createHash("sha256").update(JSON.stringify(manifest)).digest("hex") };
      const pages = new Map<string, { page: number; mode: string }>();
      for (const page of manifest.pages) {
        const id = `page-${String(page.page).padStart(4, "0")}`;
        if (!Number.isSafeInteger(page.page) || page.page < 1 || pages.has(id) || !["ocr", "agent-vision", "selectable"].includes(page.mode)) invalid();
        pages.set(id, page);
      }
      const ids = new Set<string>();
      for (const item of queue.items) {
        const page = pages.get(item.id);
        if (!page || ids.has(item.id) || item.page !== page.page || page.mode === "selectable") invalid();
        ids.add(item.id);
      }
      const corrections = await this.readCorrections(root, pages, binding);
      return action(root, { manifest, queue, pages, corrections, version, binding });
    });
  }

  async getSourceReviewQueue(source: string, status: unknown = "pending", options: { item_type?: unknown; view?: unknown; cursor?: unknown; limit?: unknown; context_id?: unknown } = {}): Promise<any> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    const requested = options.limit ?? 20;
    if (!Number.isSafeInteger(requested) || Number(requested) < 1) throw new ManagedToolError("invalid_review_filter", "limit must be an integer of at least 1.");
    const limit = Math.min(Number(requested), 50);
    const result = await this.getSourceReviewQueueWithinBudget(source, status, { ...options, limit });
    return { ...result, ...(Number(requested) > limit ? { appliedLimits: { limit } } : {}) };
  }

  private async getSourceReviewQueueWithinBudget(source: string, status: unknown, options: { item_type?: unknown; view?: unknown; cursor?: unknown; limit?: unknown; context_id?: unknown }): Promise<any> {
    if (options.item_type !== "all") return this.getSourceReviewItems(source, status, options);
    const sourcePath = this.evidenceSource(source), registry = await readSourceRegistry(this.projectRoot), record = registry.sources[sourcePath];
    if (!record || record.format === "pdf" || record.optionalReviewItems === undefined) return this.getSourceReviewItems(source, status, options);
    if (!Number.isSafeInteger(options.limit ?? 20) || Number(options.limit ?? 20) < 1 || Number(options.limit ?? 20) > 50) throw new ManagedToolError("invalid_review_filter", "Use limit 1-50.");
    const baseOptions = { ...options, cursor: undefined };
    const proposals = await getOptionalReview(this.projectRoot, sourcePath, { ...baseOptions, status, limit: 1 });
    const plain = ["text", "code", "structured-text", "csv", "opaque"].includes(record.format);
    const loadCore = async (cursor: unknown, limit: unknown) => {
      if (plain) {
        if (cursor !== undefined) throw new ManagedToolError("invalid_review_cursor", "Empty source review has no continuation.");
        return { source: sourcePath, version: proposals.version, items: [], nextCursor: null };
      }
      return this.getSourceReviewItems(sourcePath, status, { ...baseOptions, cursor, limit });
    };
    // Bind both phases, including projections affected by missing retained evidence.
    const firstCore = await loadCore(undefined, 1);
    if (!samePublicationVersion(firstCore.version, proposals.version)) throw new ManagedToolError("stale_review_cursor", "Source changed while reading the combined review queue.");
    const binding = createHash("sha256").update(JSON.stringify([proposals.queueRevision, firstCore.version, firstCore.items, firstCore.nextCursor])).digest("hex");
    let phase = "p", inner: string | undefined;
    if (options.cursor !== undefined) {
      const match = typeof options.cursor === "string" && /^combined:([a-f0-9]{64}):([pr]):([a-f0-9]{64}:[0-9]{1,10})?$/.exec(options.cursor);
      if (!match || match[1] !== binding) throw new ManagedToolError("stale_review_cursor", "Combined review queue changed; restart without a cursor.");
      phase = match[2]!; inner = match[3] || undefined;
    }
    const wrap = (nextPhase: string, cursor?: string | null) => `combined:${binding}:${nextPhase}:${cursor ?? ""}`;
    if (phase === "p") {
      const page = await getOptionalReview(this.projectRoot, sourcePath, { ...baseOptions, status, cursor: inner });
      if (page.queueRevision !== proposals.queueRevision) throw new ManagedToolError("stale_review_cursor", "Review proposals changed during reading.");
      if (page.items.length) return { ...page, itemType: "all", items: page.items.map(item => ({ ...item, itemType: "proposal" })),
        nextCursor: page.nextCursor ? wrap("p", page.nextCursor) : firstCore.items.length || firstCore.nextCursor ? wrap("r") : null };
      inner = undefined;
    }
    const page = await loadCore(inner, options.limit ?? 20);
    if (!samePublicationVersion(page.version, firstCore.version)) throw new ManagedToolError("stale_review_cursor", "Source changed during review pagination.");
    return { ...page, itemType: "all", nextCursor: page.nextCursor ? wrap("r", page.nextCursor) : null };
  }

  private async getSourceReviewItems(source: string, status: unknown = "pending", options: { item_type?: unknown; view?: unknown; cursor?: unknown; limit?: unknown; context_id?: unknown } = {}): Promise<any> {
    const itemType = options.item_type ?? "page", view = options.view ?? "work", limit = options.limit ?? 20;
    if (!["page", "visual", "all", "proposal"].includes(itemType as string) || !["work", "history"].includes(view as string)
      || !["pending", "unresolved", "all"].includes(status as string) || !Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 50)
      throw new ManagedToolError("invalid_review_filter", "Use page, visual or all; work or history; pending, unresolved or all; and limit 1-50.");
    const sourcePath = this.evidenceSource(source);
    if (itemType === "proposal") return getOptionalReview(this.projectRoot, sourcePath, { ...options, status });
    // Only a routing hint: the PDF loader validates the full committed state.
    // Legacy OCR supports its old registry pointers without a new-schema read.
    const record = (await readJson<{ sources?: Record<string, RegistryRecord> }>(path.join(this.projectRoot, ".editorlm/state/source-registry.json"), {})).sources?.[sourcePath];
    if (record?.format === "pdf" && record.lastProcessed?.pdfInventoryVersion !== undefined) {
      const project = async (ocrState?: any) => {
        const state = await loadPdfReviewState(this.projectRoot, sourcePath);
        const rows = projectPdfReview(state.map.pdfInventory, state.canonicalPages, state.map.pdfAppearanceReviews ?? {}, ocrState ? {
          sourceSha256: ocrState.manifest.sourceFingerprint, pages: ocrState.manifest.pages,
          queued: new Set<string>(ocrState.queue.items.map((i: any) => i.id)), corrections: ocrState.corrections,
        } : undefined);
        const visualStatus = (row: typeof rows[number]) => row.appearance.status === "not_required" && row.appearance.suggestion
          ? "suggested" : row.appearance.status;
        const queueStatus = (row: typeof rows[number]) => itemType === "visual" ? visualStatus(row) : itemType === "page"
          ? row.transcription.status === "requires_processing" ? "pending" : row.transcription.status : row.status;
        const selected = rows.filter(row => {
          if (!row.hasReviewItem || itemType === "visual" && visualStatus(row) === "not_required") return false;
          if (itemType === "page" && !["pending", "requires_processing", "unresolved", "reviewed"].includes(row.transcription.status)) return false;
          const current = queueStatus(row);
          const resolved = ["resolved", "reviewed", "not_material", "deferred"].includes(current);
          return view === "history" ? resolved : !resolved && (status === "all" || current === status || status === "pending" && current === "suggested");
        });
        const revision = createHash("sha256").update(JSON.stringify([state.p.locationMapSha256, rows, itemType, view, status])).digest("hex");
        let offset = 0;
        if (options.cursor !== undefined) {
          if (typeof options.cursor !== "string" || !/^[a-f0-9]{64}:\d{1,10}$/.test(options.cursor)) throw new ManagedToolError("invalid_review_cursor", "Invalid PDF review cursor.");
          const [version, index] = options.cursor.split(":");
          if (version !== revision) throw new ManagedToolError("stale_review_cursor", "PDF review queue changed; restart without a cursor.");
          offset = Number(index);
          if (offset > selected.length) throw new ManagedToolError("invalid_review_cursor", "PDF review cursor is outside its bounds.");
        }
        const items = []; let bytes = 0;
        for (const row of selected.slice(offset, offset + Number(limit))) {
          const evidence = ocrState?.queue.items.find((item: any) => item.page === row.page);
          const item = { ...row, itemType: itemType === "visual" ? "visual" : "page",
            ...(evidence ? { viewRequest: evidence.viewRequest, lowConfidenceRegions: evidence.lowConfidenceRegions } : {}),
            status: queueStatus(row) };
          const size = Buffer.byteLength(JSON.stringify(item));
          if (items.length && bytes + size > 250000) break;
          items.push(item); bytes += size;
        }
        const next = offset + items.length;
        const vectorProposals = rows.filter(row => !row.appearance.required && row.appearance.suggestion
          && !["reviewed", "not_material"].includes(row.appearance.status));
        return { source: sourcePath, version: { ...state.version, ...(ocrState ? { reviewRevision: ocrState.version.reviewRevision } : {}) }, locationMapSha256: state.p.locationMapSha256,
          itemType, status, view, items, nextCursor: next < selected.length ? `${revision}:${next}` : null,
          inventory: { scanStatus: state.map.pdfInventory.scanStatus ?? "complete", scanComplete: state.map.pdfInventory.scanComplete,
            unknownPageCount: state.map.pdfInventory.pages.filter((p: any) => p.scanStatus && p.scanStatus !== "complete").length },
          optionalSuggestions: { kind: "vector_drawing", unreviewedPageCount: vectorProposals.length,
            offeredPageCount: vectorProposals.filter(row => !row.appearance.suggestion!.deferred).length,
            deferredPageCount: vectorProposals.filter(row => row.appearance.suggestion!.deferred).length } };
      };
      return record.ocrPending || record.lastProcessed?.ocrManifestPath || record.lastProcessed?.ocrReviewStatus
        ? this.withOcrReview(sourcePath, async (_root, state) => project(state))
        : this.withSourceReviewLock(sourcePath, () => project());
    }
    if (["markdown", "html", "rtf", "email"].includes(getSourceFormat(sourcePath))) return getLinkedImageReview(this.projectRoot, sourcePath,
      { itemType: itemType as string, view: view as string, status: status as string, cursor: options.cursor, limit: Number(limit) });
    const visual = ["pptx", "notebook", "docx"].includes(getSourceFormat(sourcePath)) || sourcePath.toLowerCase().endsWith('.xlsx');
    if (itemType === "visual" && !visual || itemType === "page" && visual) {
      const record = (await readSourceRegistry(this.projectRoot)).sources[sourcePath];
      if (!record) throw new ManagedToolError("source_not_registered", "Source is not registered.");
      if (options.cursor !== undefined) throw new ManagedToolError("invalid_review_cursor", "Empty review queue has no cursor.");
      return { source: sourcePath, itemType, view, status, version: await currentSourceVersion(this.projectRoot, sourcePath, record), items: [], nextCursor: null };
    }
    if (visual) {
      const queue = await getVisualReview(this.projectRoot, sourcePath, options.cursor, limit,
        { status: status as "pending" | "unresolved" | "all", view: view as "work" | "history" });
      return { ...queue, itemType, view, status, items: queue.items.map((item: any) => ({ ...item, itemType: "visual", itemId: item.elementId })) };
    }
    return this.getPageReviewQueue(sourcePath, status, { ...options, item_type: itemType, view, limit });
  }

  private async getPageReviewQueue(source: string, status: unknown, options: { item_type?: unknown; view?: unknown; cursor?: unknown; limit?: unknown }): Promise<any> {
    if (!["pending", "unresolved", "all"].includes(status as string)) throw new ManagedToolError("invalid_review_filter", "Use pending, unresolved or all for the review queue.");
    return this.withOcrReview(source, async (_root, { manifest, queue, pages, corrections, version }) => {
      const items: any[] = [];
      if (options.view !== "history" && status !== "unresolved") {
        for (const item of queue.items) {
          const page = pages.get(item.id);
          const correction = corrections.get(item.id);
          if (!correctionResolvesPage(correction, page.mode)) items.push({ ...item, itemId: item.id,
            mode: page.mode, status: "pending", ...(correction?.status === "confirmed" ? { invalidPreviousReview: true } : {}) });
        }
      }
      if (options.view !== "history" && status !== "pending") {
        for (const [itemId, correction] of corrections as Map<string, any>) {
          if (correction.status === "unresolved") items.push({ id: itemId, itemId, page: pages.get(itemId).page,
            mode: pages.get(itemId).mode, status: "unresolved", note: correction.note,
            ...(correction.agentInitiated ? { agentInitiated: true, decisionHash: correction.decisionHash } : {}),
            hasReviewedText: Boolean(correction.reviewedText?.trim()) });
        }
      }
      if (options.view === "history") {
        for (const [itemId, correction] of corrections as Map<string, any>) {
          const page = pages.get(itemId);
          if (correction.status === "corrected" || correction.status === "confirmed" && page.mode === "ocr")
            items.push({ id: itemId, itemId, page: page.page, mode: page.mode, status: correction.status, note: correction.note,
              ...(correction.agentInitiated ? { agentInitiated: true, decisionHash: correction.decisionHash } : {}),
              hasReviewedText: Boolean(correction.reviewedText?.trim()) });
        }
      }
      items.sort((a, b) => a.page - b.page);
      const cursorVersion = createHash("sha256").update(JSON.stringify([version, manifest, queue, [...corrections], status, options.view, options.item_type])).digest("hex");
      let offset = 0;
      if (options.cursor !== undefined) {
        if (typeof options.cursor !== "string" || !/^[a-f0-9]{64}:\d{1,10}$/.test(options.cursor)) throw new ManagedToolError("invalid_review_cursor", "Invalid page review cursor.");
        const [version, index] = options.cursor.split(":");
        if (version !== cursorVersion) throw new ManagedToolError("stale_review_cursor", "Review queue changed; restart without a cursor.");
        offset = Number(index);
        if (offset > items.length) throw new ManagedToolError("invalid_review_cursor", "Review cursor is outside its bounds.");
      }
      const selected = items.slice(offset, offset + Number(options.limit)).map(item => ({ ...item, itemType: "page" }));
      const next = offset + selected.length;
      return { ...queue, source: manifest.sourcePath, status,
        version,
        itemType: options.item_type, view: options.view, items: selected, nextCursor: next < items.length ? `${cursorVersion}:${next}` : null };
    });
  }

  async getSourceUnresolvedPages(source: string): Promise<{ source: string; items: Array<{ itemId: string; page: number; note: string; hasReviewedText: boolean }> }> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    const items = [];
    let cursor: string | undefined;
    let canonicalSource = source;
    do {
      const result = await this.getSourceReviewQueue(source, "unresolved", { item_type: "all", cursor, limit: 50 });
      canonicalSource = result.source;
      items.push(...result.items.map(({ itemId, page, note, hasReviewedText }: any) => ({ itemId, page, note, hasReviewedText })));
      cursor = result.nextCursor ?? undefined;
    } while (cursor);
    return { source: canonicalSource, items };
  }

  async submitSourcePageReview(source: string, itemId: string, status: "confirmed" | "corrected" | "unresolved", reviewedText?: string, note?: string, textOrigin = "original_verified", version?: SourceVersion & { reviewRevision?: string }, supersedes?: string): Promise<{ itemId: string; status: string; decisionHash: string }> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    if (!["original_verified", "user_supplied_unverified"].includes(textOrigin) || (textOrigin === "user_supplied_unverified" && status !== "corrected")) throw new ManagedToolError("invalid_review", "User-supplied text requires a complete corrected transcription.");
    return this.withOcrReview(source, async (root, { queue, pages, corrections, version: actual, binding }) => withRegistryLock(this.projectRoot, async () => {
      if (typeof version?.reviewRevision !== "string") throw new ManagedToolError("review_revision_missing", "Page review requires version.reviewRevision. Copy the complete version object returned by editorlm_get_source_review_queue for this source; no queue refresh is needed if you already have it.");
      if (!/^[a-f0-9]{64}$/.test(version.reviewRevision)) throw new ManagedToolError("invalid_review_version", "version.reviewRevision must be 64 lowercase hexadecimal characters.");
      const record = (await readSourceRegistry(this.projectRoot)).sources[source];
      if (!record || !samePublicationVersion(version, await currentSourceVersion(this.projectRoot, source, record))
        || !samePublicationVersion(version, actual) || version?.reviewRevision !== actual.reviewRevision) {
        throw new ManagedToolError("stale_ocr_state", "OCR review version changed; refresh the queue before submitting.");
      }
      assertCanonicalWriterAvailable(record);
      const queued = queue.items.some((item: any) => item.id === itemId);
      if (!pages.has(itemId) || pages.get(itemId).mode === "selectable") throw new ManagedToolError("review_item_not_found", "Use an OCR or agent-vision physical page ID from the current manifest; selectable pages cannot be corrected here.");
      if (!queued && (status === "confirmed" || !note?.trim())) throw new ManagedToolError("invalid_review", "A non-queued page requires corrected or unresolved status and an error note.");
      const mode = pages.get(itemId).mode;
      if (!["confirmed", "corrected", "unresolved"].includes(status) || status === "confirmed" && mode !== "ocr") throw new ManagedToolError("invalid_review", "Agent-vision requires complete corrected text or an unresolved note.");
      if (status === "corrected" && !reviewedText?.trim()) throw new ManagedToolError("invalid_review", "A corrected review requires complete reviewed text.");
      if (status === "unresolved" && !note?.trim()) throw new ManagedToolError("invalid_review", "An unresolved review requires a note.");
      const previous = corrections.get(itemId);
      const repair = previous?.status === "confirmed" && mode === "agent-vision";
      if (previous?.textOrigin === "user_supplied_unverified") throw new ManagedToolError("review_decision_user_supplied", "A user-supplied transcription cannot be replaced by the agent.");
      if (supersedes !== undefined && (typeof supersedes !== "string" || !/^[a-f0-9]{64}$/.test(supersedes) || supersedes !== previous?.decisionHash)) throw new ManagedToolError("review_decision_stale", "supersedes must match the latest decision hash; inspect the current review decision before replacing it.");
      if (supersedes !== undefined && (!note?.trim() || status === "confirmed")) throw new ManagedToolError("invalid_review", "Replacing a decision requires corrected or unresolved status and an error note.");
      if (previous && supersedes === undefined && !(previous.status === "unresolved" && status === "corrected") && !repair) throw new ManagedToolError("review_already_submitted", `A review for this page was already submitted. Latest decision hash: ${previous.decisionHash}. To correct an error, send this hash as supersedes with an error note.`);
      const line = JSON.stringify({ sourceBinding: binding, itemId, status, textOrigin, ...(!queued || previous?.agentInitiated ? { agentInitiated: true } : {}), ...(supersedes ? { supersedes } : {}), ...(repair ? { replacesInvalidConfirmed: true } : {}), ...(reviewedText ? { reviewedText } : {}), ...(note ? { note } : {}) });
      const logPath = path.join(root, "corrections.jsonl");
      const existingLog = await fs.readFile(logPath, "utf8").catch(error => { if (error.code === "ENOENT") return ""; throw error; });
      await fs.appendFile(logPath, `${existingLog && !existingLog.endsWith("\n") ? "\n" : ""}${line}\n`, "utf8");
      return { itemId, status, decisionHash: createHash("sha256").update(line, "utf8").digest("hex") };
    }));
  }

  async submitSourceReview(source: string, request: Record<string, unknown>): Promise<unknown> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    const { source: selected, item_type = "page", ...fields } = reviewSubmissionArguments({ ...request, source: this.evidenceSource(source) });
    if (item_type === "proposal") return submitOptionalReview(this.projectRoot, selected as string, fields);
    if (item_type === "visual") {
      if (["markdown", "html", "rtf", "email"].includes(getSourceFormat(selected as string))) throw new ManagedToolError("coverage_review_required", "For linked-image occurrences, publish the located visual result with editorlm_submit_source_coverage and preserve all other coverage items.");
      if (getSourceFormat(selected as string) === "pdf") {
        const batch = fields.items !== undefined;
        const allowed = ["version", "location_map_sha256", ...(batch ? ["items"] : ["element_id", "status", "note", "reviewed_text", "text_origin", "mapping"])];
        if (Object.keys(fields).some(k => !allowed.includes(k))) throw new ManagedToolError("invalid_review", "Invalid PDF appearance fields.");
        const items: any = batch ? fields.items : [Object.fromEntries(["element_id", "status", "note", "reviewed_text", "text_origin", "mapping"].filter(k => fields[k] !== undefined).map(k => [k, fields[k]]))];
        if (!Array.isArray(items) || !items.length || items.length > 50) throw new ManagedToolError("invalid_review", "Submit 1-50 PDF appearance decisions.");
        return this.withSourceReviewLock(selected as string, async () => {
          const state = await loadPdfReviewState(this.projectRoot, selected as string);
          const decisions = items.map((item: any) => {
            if (!item || Object.keys(item).some(k => !["element_id", "status", "note", "reviewed_text", "text_origin", "mapping"].includes(k))) throw new ManagedToolError("invalid_review", "Invalid PDF appearance fields.");
            const page = state.map.pdfInventory.pages.find((p: any) => p.elementId === item.element_id);
            const mapping = item.mapping;
            if (!page || (["unresolved", "deferred"].includes(item.status) ? mapping !== undefined : !mapping
              || Object.keys(mapping).some(k => !["kind", "page", "source_sha256", "basis", "review_scope"].includes(k))
              || mapping.kind !== "original_pdf" || mapping.page !== page.pageNumber || mapping.source_sha256 !== state.version.sourceSha256
              || mapping.review_scope !== "whole_physical_page")) throw new ManagedToolError("invalid_review", "PDF appearance requires the same original page/hash and whole-page review basis.");
            return { sourceSha256: state.version.sourceSha256, elementId: item.element_id, pageNumber: page.pageNumber,
              status: item.status, note: item.note, ...(mapping ? { basis: mapping.basis, reviewScope: mapping.review_scope } : {}),
              ...(item.reviewed_text !== undefined ? { text: item.reviewed_text } : {}), ...(item.text_origin !== undefined ? { textOrigin: item.text_origin } : {}) };
          });
          return publishPdfAppearance(this.projectRoot, selected as string, { version: fields.version as SourceVersion,
            locationMapSha256: fields.location_map_sha256 as string, decisions });
        });
      }
      return submitVisualReview(this.projectRoot, selected as string, fields);
    }
    return this.submitSourcePageReview(selected as string, fields.item_id as string,
      fields.status as "confirmed" | "corrected" | "unresolved", fields.reviewed_text as string | undefined,
      fields.note as string | undefined, fields.text_origin as string | undefined, fields.version as SourceVersion & { reviewRevision?: string }, fields.supersedes as string | undefined);
  }

  async completeSourceReview(source: string): Promise<unknown> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    // Release the review lock before starting Python, which acquires the same lock.
    await this.withOcrReview(source, async (_root, { queue, corrections }) => {
      const missing = queue.items.filter((item: any) => !corrections.has(item.id)).map((item: any) => item.id);
      if (missing.length) throw new ManagedToolError("ocr_review_incomplete", `OCR review is incomplete; ${missing.length} decisions missing: ${missing.slice(0, 20).join(", ")}. Submit these decisions before completion.`);
    });
    const result = await this.run("ocr-source.py", ["--source", this.evidenceSource(source), "--complete-review"]);
    return { result, ...await this.getSourceRecord(source) as object };
  }

  async readSourceText(source: string, request: SourceTextRequest): Promise<unknown> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    return readSourceText(this.projectRoot, this.evidenceSource(source), request);
  }

  async getSourceLineMetadata(source: string, request: SourceLineMetadataRequest): Promise<unknown> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    const evidence = this.evidenceSource(source);
    let result = await getSourceLineMetadata(this.projectRoot, evidence, request);
    if (evidence.toLowerCase().endsWith(".docx") && result.versionStatus === "current" && result.pagination?.status === "unavailable") {
      try { await this.run("docx_page_view.py", ["--source", evidence]); }
      catch { return result; } // Explicit unavailable status; never guess a page after a render failure.
      result = await getSourceLineMetadata(this.projectRoot, evidence, request);
    }
    return result;
  }

  async correctDirectSourceText(source: string, version: SourceVersion, text: string, origin: string): Promise<unknown> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    return correctDirectSourceText(this.projectRoot, this.evidenceSource(source), version, text, origin);
  }

  async getSourceRecord(source: string): Promise<unknown> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    const sourcePath = this.evidenceSource(source);
    const status = await this.sourceProcessingStatus(sourcePath, { detail: "record", refresh: true });
    const item = status.sources[0];
    if (!item?.record) throw new ManagedToolError("source_not_registered", "Source is not registered.");
    return { source: sourcePath, record: item.record, version: item.version, sourceState: item.sourceState,
      refreshChanges: item.refreshChanges, ...(item.refreshError ? { refreshError: item.refreshError } : {}) };
  }

  async updateSourceRecord(source: string, version: SourceVersion | undefined, fields: Record<string, unknown>): Promise<unknown> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    if (fields && Object.hasOwn(fields, "identityResolution")) {
      if (version !== undefined || Object.keys(fields).length !== 1) throw new ManagedToolError("invalid_identity_resolution", "Report identityResolution alone, using its inquiry revision rather than a source version.");
      source = this.evidenceSource(source);
      const result = await resolveSourceIdentity(this.projectRoot, source, fields.identityResolution);
      const registration = await processBasicTextSource(this.projectRoot, source);
      return { ...result, registration };
    }
    if (!version) throw new ManagedToolError("source_version_required", "Copy the complete source version from the source record before reporting results or approvals.");
    return updateSourceNavigation(this.projectRoot, this.evidenceSource(source), version, fields);
  }

  async updateCorpusMap(): Promise<unknown> {
    await assertProjectMigrationReady(this.projectRoot);
    return withRegistryLock(this.projectRoot, () => refreshCorpus(this.projectRoot));
  }

  async estimateEmbeddingTokens(sourcePaths?: string[], sourceScopes?: unknown): Promise<{ sourcePaths: string[]; excludedSources: SearchSourceExclusion[]; chunkCount: number; inputTokens: number }> {
    await assertProjectMigrationReady(this.projectRoot);
    const scopes = checkedEmbeddingSourceScopes(sourceScopes, sourcePaths);
    const { sources, excluded } = await selectEmbeddableSources(this.projectRoot, sourcePaths);
    const chunks = sources.flatMap((source) => chunkApprovedScope(source, scopes?.[source.relativePath] ?? { kind: "whole_source" }));
    return {
      sourcePaths: sources.map((source) => source.relativePath),
      excludedSources: excluded,
      chunkCount: chunks.length,
      inputTokens: chunks.reduce((total, chunk) => total + chunk.inputTokens, 0),
    };
  }

  private async hasCanonicalOcr(source: string): Promise<boolean> {
    const registry = await readSourceRegistry(this.projectRoot);
    const record = registry.sources?.[source] as RegistryRecord | undefined;
    const processed = record?.lastProcessed;
    if (!processed?.ocrReviewStatus || !["required", "ready-to-complete", "complete", "complete-with-limitations"].includes(processed.ocrReviewStatus)) return false;
    // Even damaged OCR artifacts must be repaired through the OCR route,
    // rather than overwritten by the basic selectable-text extractor.
    return Boolean(processed.sourceSha256 && processed.sourceSha256 === await fileSha256(await safeProjectFile(this.projectRoot, source)));
  }

  async buildEvidencePdf(selectionPath: string): Promise<unknown> {
    await assertProjectMigrationReady(this.projectRoot);
    const relative = this.projectRelative(selectionPath);
    if (!relative.startsWith(".editorlm/tmp/") || !relative.endsWith(".json")) {
      throw new ManagedToolError("invalid_evidence_selection", "selection_path must be a JSON file under .editorlm/tmp/.");
    }
    let selection: unknown;
    try { selection = JSON.parse(await fs.readFile(await safeProjectFile(this.projectRoot, relative), "utf8")); }
    catch { throw new ManagedToolError("invalid_evidence_selection", "Cannot read selection_path as JSON. Check that the file exists and contains valid JSON."); }
    const validationError = evidenceSelectionError(selection);
    if (validationError) throw new ManagedToolError("invalid_evidence_selection", validationError);
    return this.run("build-evidence-pdf.py", ["--selection", relative]);
  }

  async finalizeDocument(source: string, output: string | undefined, format: "html" | "pdf", mode: unknown = "create"): Promise<unknown> {
    await assertProjectMigrationReady(this.projectRoot);
    if (mode !== "create" && mode !== "validate") throw new ManagedToolError("invalid_finalize_mode", "mode must be create or validate.");
    if (format !== "html" && format !== "pdf") throw new ManagedToolError("invalid_finalize_format", "format must be html or pdf.");
    if (mode === "validate") {
      if (output !== undefined) throw new ManagedToolError("invalid_finalize_output", "validate mode does not accept output.");
      return this.run("finalize-document.py", ["--source", this.workPath(source, `.${format}`), "--format", format, "--mode", "validate"]);
    }
    if (output === undefined) throw new ManagedToolError("invalid_finalize_output", "create mode requires output.");
    await this.checkDeliveryInput(source);
    return this.run("finalize-document.py", ["--source", this.workPath(source, ".md"), "--output", this.workPath(output, `.${format}`), "--format", format]);
  }

  async finalizeWord(source: string, output?: string, template?: string, openIn?: unknown, renderOnly: unknown = false, prepareTemplate: unknown = false): Promise<unknown> {
    await assertProjectMigrationReady(this.projectRoot);
    openIn = openIn === undefined ? (renderOnly || prepareTemplate || process.platform === "linux" ? "none" : "word") : openIn;
    if (openIn !== "word" && openIn !== "none") {
      throw new ManagedToolError("invalid_open_in", "open_in must be word or none.");
    }
    if (typeof prepareTemplate !== "boolean") throw new ManagedToolError("invalid_prepare_template", "prepare_template must be boolean.");
    if (prepareTemplate) {
      if (renderOnly || template || !output) throw new ManagedToolError("invalid_prepare_template", "prepare_template requires source template and output, without render_only or template.");
      return this.run("finalize-word.py", ["--prepare-template", "--source", this.projectRelative(source), "--output", this.workPath(output, ".docx"), "--open-in", "none"]);
    }
    if (typeof renderOnly !== "boolean") throw new ManagedToolError("invalid_render_only", "render_only must be boolean.");
    if (renderOnly && output !== undefined) throw new ManagedToolError("invalid_render_only", "render_only accepts an existing DOCX without output; template is optional for validation.");
    const documentStem = renderOnly ? undefined : await this.checkDeliveryInput(source);
    const args = ["--source", this.workPath(source, renderOnly ? ".docx" : ".md"), "--open-in", openIn];
    if (renderOnly) args.push("--render-only");
    if (!renderOnly) args.push("--output", this.workPath(output ?? `${documentStem}.docx`, ".docx"));
    if (template) args.push("--template", this.projectRelative(template));
    return this.run("finalize-word.py", args);
  }

  /** Read, edit or create a work/ Office document in place (live through Office on Windows, else the file). */
  async officeLive(request: unknown): Promise<unknown> {
    await assertProjectMigrationReady(this.projectRoot);
    if (!request || typeof request !== "object" || Array.isArray(request)) throw new ManagedToolError("invalid_office_request", "Office request must be an object.");
    const directory = path.join(this.projectRoot, ".editorlm", "tmp", "office");
    await fs.mkdir(directory, { recursive: true });
    const name = `${randomUUID()}.json`;
    const requestFile = path.join(directory, name);
    await fs.writeFile(requestFile, JSON.stringify(request), { encoding: "utf8", flag: "wx" });
    let output: { stdout: string };
    try {
      output = await this.run("office-live.py", ["--request-file", requestFile]);
    } finally {
      await fs.unlink(requestFile).catch(() => undefined);
    }
    let response: { ok?: boolean; result?: unknown; error?: { code?: string; message?: string } };
    try { response = JSON.parse(output.stdout); }
    catch { throw new ManagedToolError("office_automation_failed", "The Office tool returned an unreadable response."); }
    if (!response.ok) throw new ManagedToolError(response.error?.code ?? "office_automation_failed", response.error?.message ?? "The Office operation failed.");
    return response.result;
  }

  async openPage(source: string, page: number): Promise<{ path: string; page: number }> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    if (!Number.isInteger(page) || page < 1) throw new ManagedToolError("invalid_page", "page must be a positive integer.");
    const sourcePath = this.evidenceSource(source);
    if (!sourcePath.toLowerCase().endsWith(".pdf")) throw new ManagedToolError("invalid_source_page", "Only PDF sources support exact page opening.");
    if (Object.hasOwn((await readSourceRegistry(this.projectRoot)).unresolvedIdentities, sourcePath)) throw new ManagedToolError("source_identity_unresolved", "Resolve the source identity before opening it as evidence.");
    await this.openSourcePage(this.projectRoot, sourcePath, page);
    return { path: sourcePath, page };
  }

  async checkReferences(documents: string[]): Promise<unknown> {
    await assertProjectMigrationReady(this.projectRoot);
    return checkReferences(this.projectRoot, documents);
  }

  private async checkDeliveryInput(source: string): Promise<string> {
    const artifact = (await readProjectSettings(this.projectRoot))?.artifact;
    const suffix = workDocumentPaths(artifact).delivery.slice("work/<document-id>".length);
    const relative = this.workPath(source, suffix);
    try { assertDeliveryMarkdown(await fs.readFile(await safeProjectFile(this.projectRoot, relative), "utf8")); }
    catch (error) { throw new ManagedToolError("invalid_delivery_input", String(error)); }
    return relative.slice(0, -suffix.length);
  }

  async getRenderedPage(source: string, page: number | undefined, options: Record<string, unknown> = {}): Promise<RenderedSourcePage> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    return this.renderSource({ ...options, kind: "page", source: this.evidenceSource(source), ...(page === undefined ? {} : { page }) });
  }

  async submitSourceCoverage(source: string, request: unknown): Promise<unknown> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    return submitSourceCoverage(this.projectRoot, this.evidenceSource(source), request);
  }

  async getSourceVisualReview(source: string, cursor?: unknown, limit?: unknown): Promise<unknown> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    return getVisualReview(this.projectRoot, this.evidenceSource(source), cursor, limit);
  }

  async submitSourceVisualReview(source: string, request: Record<string, unknown>): Promise<unknown> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    return submitVisualReview(this.projectRoot, this.evidenceSource(source), request);
  }

  async getSourceContactSheet(source: string, pageStart: number, pageEnd: number, options: Record<string, unknown> = {}): Promise<RenderedSourcePage> {
    await assertSourceMigrationReady(this.projectRoot, this.evidenceSource(source));
    return this.renderSource({ ...options, kind: "sheet", source: this.evidenceSource(source), page_start: pageStart, page_end: pageEnd });
  }

  private async renderSource(request: Record<string, unknown>): Promise<RenderedSourcePage> {
    const lease = randomUUID();
    try {
      const output = await this.run("render-source-page.py", ["--request", JSON.stringify(request), "--lease", lease, "--owner-pid", String(process.pid)]);
      return await readRenderedImages(this.projectRoot, output.stdout);
    } finally {
      const relative = `.editorlm/tmp/render/.leases/${lease}.json`;
      const file = await safeProjectFile(this.projectRoot, relative).catch(() => undefined);
      if (file) await fs.unlink(file).catch(() => undefined);
    }
  }

  private async run(script: string, args: string[]): Promise<{ stdout: string; version?: SourceVersion; refreshError?: string }> {
    await assertProjectMigrationReady(this.projectRoot);
    const changesRegistry = ["extract-source.py", "ocr-source.py"].includes(script);
    try {
      if (changesRegistry) await readSourceRegistry(this.projectRoot);
      const python = privatePythonPath();
      const runtimeVersion = await privatePythonVersion(python);
      const scriptPath = path.join(this.projectRoot, ".editorlm", "tools", script);
      await fs.access(scriptPath).catch(() => { throw new ManagedToolError("managed_tool_missing", `EditorLM managed tool ${script} is unavailable. Refresh the project assets.`); });
      // A signed desktop installation must remain unchanged when a tool
      // imports bundled Python modules, including on its first use.
      const command = pythonToolLaunch(this.projectRoot, scriptPath, args);
      const result = await execFileAsync(python, command.argv, {
        cwd: command.cwd,
        windowsHide: true,
        timeout: script === "ocr-source.py" ? sourceOcrTimeoutMs : script === "finalize-word.py" ? 240_000 : 120_000,
        maxBuffer: maxOutputBytes,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", EDITORLM_MANAGED_RUNTIME: python, EDITORLM_MANAGED_RUNTIME_VERSION: runtimeVersion,
          EDITORLM_PROCESS_DEADLINE: String((Date.now() + (script === "ocr-source.py" ? sourceOcrTimeoutMs : 120_000)) / 1000) },
      });
      const source = changesRegistry ? args[args.indexOf("--source") + 1] : undefined;
      if (source) await this.schedulePdfInventory(source);
      const record = source ? (await readSourceRegistry(this.projectRoot)).sources[source] : undefined;
      const version = source && record ? await currentSourceVersion(this.projectRoot, source, record) : undefined;
      const refresh = changesRegistry ? await withRegistryLock(this.projectRoot, () => refreshCorpus(this.projectRoot)) : undefined;
      return { stdout: result.stdout.trim(), ...(version ? { version } : {}), ...(refresh?.refreshError ? { refreshError: refresh.refreshError } : {}) };
    } catch (error: unknown) {
      const log = await writeLocalError(this.projectRoot, {
        operation: script, phase: "managed_tool_run",
        capture: { maxBufferBytes: maxOutputBytes, outputMayBeTruncated: (error as NodeJS.ErrnoException | null)?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" },
      }, error);
      const loggedError = (code: string, message: string) => new ManagedToolError(code, message.slice(0, 700) + localErrorLogNotice(log));
      if (error instanceof ManagedToolError) throw loggedError(error.code, error.message);
      const stderr = typeof error === "object" && error !== null && "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
      if (script === "render-source-page.py") {
        let diagnostic: { code?: unknown; message?: unknown } = {};
        try { diagnostic = JSON.parse(stderr.trim()); } catch { /* Runtime failures use a bounded generic message. */ }
        if (typeof diagnostic.code === "string" && typeof diagnostic.message === "string") {
          throw loggedError(diagnostic.code, diagnostic.message);
        }
        const fallback = managedProcessDiagnostic(script, error);
        throw loggedError(fallback.code, fallback.message);
      }
      let refreshError: string | undefined;
      if (changesRegistry) {
        try { refreshError = (await withRegistryLock(this.projectRoot, () => refreshCorpus(this.projectRoot))).refreshError; }
        catch { refreshError = "Corpus refresh failed; the last map was retained."; }
      }
      if (script === "build-evidence-pdf.py") {
        const diagnostic = evidencePdfDiagnostic(stderr);
        if (diagnostic) throw loggedError(diagnostic.code, diagnostic.message);
      }
      const diagnostic = managedProcessDiagnostic(script, error);
      throw loggedError(diagnostic.code, diagnostic.message + (refreshError ? ` ${refreshError}` : ""));
    }
  }

  private async runQueuedSource(source: string, request: SourceProcessingRequest, operation: SourceOperation,
    signal: AbortSignal, ocrSignal: AbortSignal, recovery: boolean): Promise<void> {
    signal.throwIfAborted();
    if (request.processor === "pdf_inventory") {
      await this.continuePdfInventory(source, operation, signal);
      return;
    }
    const python = privatePythonPath();
    const script = request.processor === "convert_msg" ? "convert-msg.py" : request.processor === "convert_doc" ? "convert-doc.py" : request.processor === "extract" ? "extract-source.py" : "ocr-source.py";
    const scriptPath = path.join(this.projectRoot, ".editorlm", "tools", script);
    await fs.access(scriptPath).catch(() => { throw new ManagedToolError("managed_tool_missing", `EditorLM managed tool ${script} is unavailable. Refresh the project assets.`); });
    const args = ["--source", source];
    if (request.restart) args.push("--restart-document");
    if (request.notebookLimits !== undefined) args.push("--notebook-output-limits", JSON.stringify(request.notebookLimits));
    if (script === "ocr-source.py") args.push("--languages", request.languages.join("+"));
    if (request.mode === "agent_vision") args.push("--agent-vision");
    if (request.mode === "agent_vision_pages") args.push("--agent-vision-pages", request.pages!);
    const advance = async () => {
      signal.throwIfAborted();
      if (request.restart) {
        const current = (await readSourceRegistry(this.projectRoot)).sources[source];
        if (!current || current.extractionRequest?.id !== request.id || await restartFingerprint(this.projectRoot, source, current) !== request.restart)
          throw new Error("The document or its review changed before OCR. Reprocessing stopped.");
      }
      if (recovery) await recoverAzureOcr(this.projectRoot, request, ocrSignal);
      else await advanceAzureOcr(this.projectRoot, request, ocrSignal, undefined,
        () => !signal.aborted && automaticCloudWork.canStart());
      // Finish saving the receipt before handing publication to the new path.
      signal.throwIfAborted();
    };
    if (script === "ocr-source.py") {
      const descriptor = path.join(ocrRequestDirectory(this.projectRoot, request), "request.json");
      const exists = await fs.stat(descriptor).then(() => true, error => {
        if (error.code === "ENOENT") return false; throw error;
      });
      if (exists || recovery) await advance();
    }
    const runtimeVersion = await privatePythonVersion(python);
    const conversion = script === "convert-msg.py" || script === "convert-doc.py";
    let receipt: string | undefined = "";
    try {
    await new Promise<void>((resolve, reject) => {
      const command = pythonToolLaunch(this.projectRoot, scriptPath, args);
      // spawn's own timeout can stay referenced for the entire deadline if
      // Windows fails before a PID exists. An abort deadline also covers a
      // running child without keeping the extension host alive after failure.
      const timeoutMs = script === "ocr-source.py" ? sourceOcrTimeoutMs : 120_000;
      const child = spawn(python, command.argv, {
        cwd: command.cwd, windowsHide: true, stdio: ["ignore", conversion ? "pipe" : "ignore", "pipe"],
        killSignal: "SIGKILL", signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", EDITORLM_MANAGED_RUNTIME: python, EDITORLM_MANAGED_RUNTIME_VERSION: runtimeVersion,
          EDITORLM_NODE_EXECUTABLE: process.execPath,
          EDITORLM_SOURCE_OPERATION: JSON.stringify({ domain: "extraction", operation }), OMP_THREAD_LIMIT: "1", EDITORLM_OCR_REQUEST_ID: request.id,
          EDITORLM_PROCESS_DEADLINE: String((Date.now() + timeoutMs) / 1000) },
      });
      // Metadata only, bounded to the current conversion. Never write it to the diagnostics log.
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        if (receipt !== undefined) receipt = receipt.length + chunk.length <= 1024 * 1024 ? receipt + chunk : undefined;
      });
      let stderrTail = "";
      let launchError: NodeJS.ErrnoException | undefined;
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string) => { stderrTail = (stderrTail + chunk).slice(-65_536); });
      // A Windows launch failure can arrive separately on the process and
      // either output pipe. Keep the first failure until the worker closes.
      const failed = (error: NodeJS.ErrnoException) => { launchError ??= error; };
      child.on("error", failed);
      child.stdout?.on("error", failed);
      child.stderr?.on("error", failed);
      child.once("close", code => {
        if (code === 0 && !launchError) resolve();
        else {
          const diagnostic = managedProcessDiagnostic(script, { code: launchError?.code ?? code, killed: child.killed, stderr: stderrTail });
          reject(new ManagedToolError(diagnostic.code, diagnostic.message));
        }
      });
    });
    } catch (error) {
      if (script !== "ocr-source.py" || !(error instanceof ManagedToolError)) throw error;
      if (error.code !== "azure_ocr_pending") {
        // The OS move may precede both the watcher and the next queue scan.
        // Preserve the journal and let normal registration and stability
        // checks resolve the path before another attempt at publication.
        if (error.code === "managed_file_missing" || error.code === "managed_tool_failed") {
          const missing = await safeProjectFile(this.projectRoot, source).then(() => false,
            cause => cause.code === "ENOENT" || cause.code === "ENOTDIR");
          if (missing) throw new SourceProcessingDeferred(Date.now());
        }
        throw error;
      }
      await advance();
      return this.runQueuedSource(source, request, operation, signal, ocrSignal, recovery);
    }
    if (script === "convert-msg.py") {
      // The body and each attachment use ordinary source registration/extraction.
      await processExistingBasicTextSources(this.projectRoot);
      await enqueueAutomaticSourceExtraction(this.projectRoot);
    } else if (script === "convert-doc.py") {
      // Register through the ordinary identity path and immediately enqueue the
      // DOCX. Do not depend on filesystem watcher delivery for the next step.
      const converted = source.slice(0, -4) + ".docx";
      const result = await processBasicTextSource(this.projectRoot, converted);
      if (result.outcome !== "processed") throw new ManagedToolError("docx_registration_failed", "DOCX conversion succeeded but registration needs a source refresh.");
      await enqueueAutomaticSourceExtraction(this.projectRoot);
    } else if (!signal.aborted) await this.continuePdfInventory(source, operation, signal);
    if (conversion && receipt && !signal.aborted) {
      try {
        const { followConversion } = await import("../tagging/conversion.js");
        if (!signal.aborted) await followConversion(this.projectRoot, source, operation, receipt);
      } catch { /* Keep the old assignment for review. A tag conflict cannot fail a completed source conversion. */ }
    }
  }

  private async schedulePdfInventory(source: string): Promise<void> {
    if (!source.toLowerCase().endsWith(".pdf")) return;
    try {
      const record = (await readSourceRegistry(this.projectRoot)).sources[source];
      if (!record || !validPdfInventoryBinding(record)) return;
      const state = await loadPdfReviewState(this.projectRoot, source);
      if (!pdfInventoryNeedsContinuation(state.map.pdfInventory) || state.map.pdfInventory.continuationAttempted) return;
      await this.processingQueue().submit(source, { processor: "pdf_inventory", mode: "ocr", languages: [] });
    } catch (error) {
      await writeLocalError(this.projectRoot, { operation: "pdf-inventory-job.py", phase: "inventory_schedule" }, error);
    }
  }

  private async continuePdfInventory(source: string, operation?: SourceOperation, signal?: AbortSignal): Promise<void> {
    if (!source.toLowerCase().endsWith(".pdf")) return;
    try {
      const record = (await readSourceRegistry(this.projectRoot)).sources[source];
      if (!record || !validPdfInventoryBinding(record)) return;
      const state = await loadPdfReviewState(this.projectRoot, source);
      if (!pdfInventoryNeedsContinuation(state.map.pdfInventory) || state.map.pdfInventory.continuationAttempted) return;
      const python = privatePythonPath();
      const runtimeVersion = await privatePythonVersion(python);
      const command = pythonToolLaunch(this.projectRoot, path.join(this.projectRoot, ".editorlm/tools/pdf-inventory-job.py"),
        ["--source", source]);
      await execFileAsync(python, command.argv, {
        cwd: command.cwd, windowsHide: true, timeout: 90_000, maxBuffer: maxOutputBytes, signal,
        env: { ...process.env, EDITORLM_MANAGED_RUNTIME: python, EDITORLM_MANAGED_RUNTIME_VERSION: runtimeVersion,
          EDITORLM_PROCESS_DEADLINE: String((Date.now() + 90_000) / 1000),
          ...(operation ? { EDITORLM_SOURCE_OPERATION: JSON.stringify({ domain: "extraction", operation }) } : {}) },
      });
    } catch (error) {
      // Text was already committed. A failed continuation cannot mark it failed.
      await writeLocalError(this.projectRoot, { operation: "pdf-inventory-job.py", phase: "inventory_continuation" }, error);
    }
  }

  private async ocrJob(source: string): Promise<{ status?: string; pid?: number; refreshError?: string; errorCode?: string; error?: string } | undefined> {
    const record = (await readSourceRegistry(this.projectRoot)).sources[source];
    if (!record) return undefined;
    const active = record.activeOperations?.extraction as SourceOperation | undefined;
    if (active) return { status: "running", pid: active.ownerPid };
    if (registeredProcessingRequest(record)) return { status: "queued" };
    const state = (record as RegistryRecord & SourceLifecycle).versions[record.currentVersion]!.domains.extraction;
    if (state.status === "failed") {
      const diagnostic = sourceProcessingDiagnostic(state.note);
      const savedCode = record.lastAttempt?.outcome === "failed" && record.lastAttempt.error === state.note
        && typeof record.lastAttempt.errorCode === "string" && /^[a-z][a-z0-9_]{1,79}$/.test(record.lastAttempt.errorCode)
        ? record.lastAttempt.errorCode : undefined;
      return { status: "failed", errorCode: savedCode ?? diagnostic?.code ?? "source_processing_failed", error: diagnostic?.message ?? state.note };
    }
    return undefined;
  }
  private evidenceSource(value: string): string {
    return this.canonicalPath(value, "sources");
  }

  private workPath(value: string, suffix: string | string[]): string {
    const normalized = this.canonicalPath(value, "work");
    const allowed = Array.isArray(suffix) ? suffix : [suffix];
    if (!allowed.some((item) => normalized.toLowerCase().endsWith(item))) throw new ManagedToolError("invalid_work_file", "The work-file extension is not supported for this operation.");
    return normalized;
  }

  private projectRelative(value: string): string {
    if (typeof value !== "string" || !value || value.includes("\\") || value.split("/").some((part) => !part || part === "." || part === "..")) throw new ManagedToolError("invalid_project_file", "Use a non-empty workspace-relative path without traversal.");
    return value.normalize("NFC");
  }

  private canonicalPath(value: string, root: "sources" | "work"): string {
    const relative = this.projectRelative(value);
    if (projectDataPath(relative) || !relative.startsWith(`${root}/`)) throw new ManagedToolError("invalid_project_file", `The path must be beneath ${root}/.`);
    return relative;
  }

  private async ocrRoot(source: string, suppliedRecord?: RegistryRecord): Promise<string> {
    const record = suppliedRecord ?? (await readSourceRegistry(this.projectRoot)).sources[source];
    let statePath = record?.ocrPending?.reviewQueuePath ?? record?.lastProcessed?.ocrManifestPath;
    // Completed reviews from earlier versions retain the manifest in the location map.
    if (!statePath && record?.lastProcessed?.locationMapPath) {
      const locationMap = await readJson<{ sourcePath?: string; ocrManifestPath?: string }>(this.projectManagedPath(record.lastProcessed.locationMapPath), {});
      if (locationMap.ocrManifestPath) {
        if (locationMap.sourcePath !== source) throw new ManagedToolError("invalid_ocr_state", "OCR location map belongs to another source.");
        statePath = locationMap.ocrManifestPath;
        const manifest = await readJson<{ sourcePath?: string }>(this.projectManagedPath(statePath), {});
        if (manifest.sourcePath !== source) throw new ManagedToolError("invalid_ocr_state", "OCR manifest does not match this source.");
      }
    }
    if (!statePath) {
      const job = await this.ocrJob(source);
      if (record?.activeOperations?.completion || job?.status === "running" || job?.status === "queued") throw new ManagedToolError("ocr_in_progress", "Source processing is in progress; wait and check editorlm_get_source_processing_status before reading the review queue.");
      if (job?.status === "failed" || record?.lastAttempt?.outcome === "failed") throw new ManagedToolError("ocr_failed", "Source processing failed; inspect editorlm_get_source_processing_status before retrying OCR preparation.");
      throw new ManagedToolError("ocr_not_started", "OCR review has not been prepared for this source.");
    }
    const absolute = this.projectManagedPath(statePath);
    return path.dirname(absolute);
  }

  private projectManagedPath(relative: string): string {
    if (typeof relative !== "string" || !relative.startsWith(".editorlm/processed/") || relative.includes("\\")) {
      throw new ManagedToolError("invalid_ocr_state", "Rendered-page state is invalid.");
    }
    const target = path.resolve(this.projectRoot, ...relative.split("/"));
    const processedRoot = path.resolve(this.projectRoot, ".editorlm", "processed");
    if (!target.startsWith(`${processedRoot}${path.sep}`)) throw new ManagedToolError("invalid_ocr_state", "Rendered-page state is invalid.");
    return target;
  }

  private async readCorrections(root: string, pages: Map<string, { page: number; mode: string }>, binding: ReturnType<typeof sourceContentBinding>): Promise<Map<string, any>> {
    const content = await fs.readFile(path.join(root, "corrections.jsonl"), "utf8").catch(error => { if (error.code === "ENOENT") return ""; throw error; });
    const corrections = new Map<string, any>();
    for (const line of content.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let value: { sourceBinding?: unknown; itemId?: unknown; status?: unknown; note?: unknown; reviewedText?: unknown; replacesInvalidConfirmed?: unknown; textOrigin?: unknown; supersedes?: unknown; agentInitiated?: unknown };
      try { value = JSON.parse(line) as typeof value; } catch { throw new ManagedToolError("invalid_ocr_state", "OCR review state is invalid."); }
      const origin = value?.textOrigin === undefined ? "original_verified" : value.textOrigin;
      if (!["original_verified", "user_supplied_unverified"].includes(origin as string)
        || origin === "user_supplied_unverified" && value.status !== "corrected")
        throw new ManagedToolError("invalid_ocr_state", "OCR correction has invalid text origin.");
      if (!sameSourceContentBinding(value?.sourceBinding, binding)) throw new ManagedToolError("invalid_ocr_state", "OCR correction belongs to another source identity or content version.");
      if (!value || typeof value.itemId !== "string" || !pages.has(value.itemId)
        || !["confirmed", "corrected", "unresolved"].includes(value.status as string)
        || value.status === "corrected" && !(typeof value.reviewedText === "string" && value.reviewedText.trim())
        || value.status === "unresolved" && !(typeof value.note === "string" && value.note.trim())
        || pages.get(value.itemId)?.mode === "selectable") throw new ManagedToolError("invalid_ocr_state", "Invalid OCR correction identity or content.");
      const previous = corrections.get(value.itemId);
      const repair = previous?.status === "confirmed" && pages.get(value.itemId)?.mode === "agent-vision"
        && value.replacesInvalidConfirmed === true && ["corrected", "unresolved"].includes(value.status as string);
      const replacement = value.supersedes !== undefined;
      if (value.agentInitiated !== undefined && (value.agentInitiated !== true || value.status === "confirmed" || typeof value.note !== "string" || !value.note.trim())) throw new ManagedToolError("invalid_ocr_state", "Invalid agent-initiated OCR correction.");
      if (replacement && (typeof value.supersedes !== "string" || !/^[a-f0-9]{64}$/.test(value.supersedes) || value.supersedes !== previous?.decisionHash || typeof value.note !== "string" || !value.note.trim() || value.status === "confirmed")) throw new ManagedToolError("invalid_ocr_state", "Invalid OCR correction replacement chain.");
      if (previous?.textOrigin === "user_supplied_unverified" || previous && !replacement && !(previous.status === "unresolved" && value.status === "corrected") && !repair)
        throw new ManagedToolError("invalid_ocr_state", "Invalid or duplicate OCR correction.");
      corrections.set(value.itemId, {
        decisionHash: createHash("sha256").update(line, "utf8").digest("hex"), textOrigin: origin,
        ...(value.agentInitiated ? { agentInitiated: true } : {}), ...(replacement ? { supersedes: value.supersedes } : {}),
        ...(typeof value.status === "string" ? { status: value.status } : {}),
        ...(typeof value.note === "string" ? { note: value.note } : {}),
        ...(typeof value.reviewedText === "string" ? { reviewedText: value.reviewedText } : {}),
      });
    }
    return corrections;
  }
}

export function sourceProcessingDiagnostic(stderr: string): { code: string; message: string } | undefined {
  const docErrors: Record<string, string> = {
    doc_converter_missing: "LibreOffice is unavailable. Repair the EditorLM installation and retry DOC conversion.",
    msg_converter_missing: "The local MSG converter is unavailable. Refresh the EditorLM project tools and retry.",
    msg_conversion_timeout: "MSG conversion timed out. The original was retained.",
    msg_conversion_conflict: "The email output folder already exists or has changed. Rename the MSG source and retry; existing files were preserved.",
    msg_conversion_invalid: "The MSG body or an attachment could not be safely converted. The original was retained.",
    msg_conversion_changed: "The MSG changed during conversion. Wait for current registration and retry.",
    msg_conversion_archive_changed: "The retained MSG or conversion receipt changed. Preserve the archive and request recovery.",
    doc_conversion_timeout: "DOC conversion timed out. The original was retained.",
    doc_conversion_render_failed: "LibreOffice could not convert this DOC. The original was retained.",
    doc_conversion_conflict: "The target DOCX already exists or has changed. Rename one source and retry; existing files were preserved.",
    doc_conversion_invalid: "DOC conversion did not produce a readable DOCX. The original was retained.",
    doc_conversion_changed: "The DOC changed during conversion. Wait for registration of its current version and retry.",
    doc_conversion_archive_changed: "The retained original or conversion receipt changed. Preserve the archive and request recovery.",
  };
  for (const [code, message] of Object.entries(docErrors)) if (stderr.startsWith(code + ":")) return { code, message };
  if (/azure_ocr_image_dimensions_unsupported/.test(stderr)) return { code: "azure_ocr_image_dimensions_unsupported", message: "Azure OCR requires image dimensions from 50 to 10000 pixels on each axis. The original is preserved; no provider request was sent." };
  if (/azure_ocr_page_too_large/.test(stderr)) return { code: "azure_ocr_page_too_large", message: "One OCR page exceeds the configured upload limit. The original is preserved; request a supported size or a product limit adjustment before retrying." };
  if (/azure_ocr_language_unsupported/.test(stderr)) return { code: "azure_ocr_language_unsupported", message: "This explicit OCR language hint is not mapped. Use languages: ['auto'] for automatic recognition of Azure supported languages; no local language package is needed." };
  if (/^EDITORLM_DIAGNOSTIC azure_ocr_pending$/m.test(stderr)) return {
    code: "azure_ocr_pending", message: "OCR is waiting for its saved cloud operation." };
  if (/^EDITORLM_DIAGNOSTIC ocr_review_incomplete$/m.test(stderr)) return { code: "ocr_review_incomplete", message: "OCR review is incomplete. Read the pending page queue and submit the missing decisions before completion." };
  if (/^EDITORLM_DIAGNOSTIC source_review_route_conflict$/m.test(stderr)) {
    return { code: "source_review_route_conflict", message: "The requested review route would replace protected text or decisions. Existing results are preserved. Check processing status and the existing review queue; do not repeat the preparation request. To correct OCR text on a page, submit it with editorlm_submit_source_page_review; do not change its route." };
  }
  if (/^EDITORLM_DIAGNOSTIC source_registration_pending$/m.test(stderr) || /Source is not registered at this content version;/.test(stderr)) {
    return { code: "source_registration_pending", message: "Wait for local registration of the current source, then process that registered version. Existing processing results are preserved." };
  }
  if (/Unsupported source registry schema\./.test(stderr)) {
    return { code: "source_registry_rejected", message: "This registry format is unsupported. Use a new test project; existing project data is unchanged. No migration is available." };
  }
  if (/wrong_runtime/i.test(stderr)) {
    return { code: "wrong_runtime", message: "The tool rejected its Python runtime. Repair the EditorLM private runtime before retrying." };
  }
  if (/ModuleNotFoundError:|ImportError:/m.test(stderr)) {
    return { code: "managed_dependency_unavailable", message: "A Python dependency could not be loaded. Repair the EditorLM runtime; repeating source processing will not install the missing dependency." };
  }
  if (/FileNotFoundError:/m.test(stderr)) {
    return { code: "managed_file_missing", message: "A file required by the operation was not found. Check that the requested source still exists at its registered path and that managed tool files are installed. A registry entry alone does not prove the source exists." };
  }
  if (/This source format has no local extractor\./.test(stderr)) {
    return { code: "source_extraction_unsupported", message: "This source format is not supported by the local extractor. For images use editorlm_start_source_ocr with OCR or agent vision; do not repeat the same extraction request." };
  }
  if (/PermissionError:|\[WinError (?:5|32|33)\]/i.test(stderr)) {
    return { code: "source_file_access_failed", message: "A local source or processing file could not be accessed or replaced. Check file permissions and applications holding the file open before retrying; processing completion has not been confirmed." };
  }
  if (/registry_busy:|Source registry is busy;/i.test(stderr)) {
    return { code: "registry_busy", message: "The source registry is busy. Wait for the current operation, then retry; existing processing results are preserved." };
  }
  if (/No selectable text was extracted from this PDF\./.test(stderr)) {
    return { code: "source_ocr_required", message: "This PDF has no selectable text. Continue the approved source scope with editorlm_start_source_ocr and review the queued pages before summarizing." };
  }
  if (/Source changed during processing|OCR artifacts are stale because the source changed/i.test(stderr)) {
    return { code: "source_changed_during_processing", message: "The source changed during processing. Check the source version and repeat only the affected approved processing; do not report the old output as current." };
  }
  return undefined;
}

function wordProcessDiagnostic(stderr: string): { code: string; message: string } | undefined {
  // Only authored messages cross the public boundary; never echo source text or paths.
  // Template, style, list, layout, output-name and validation mismatches are
  // resolved by the tool and returned in `resolutions`; only cases with no
  // technically possible document remain errors here.
  const cases: Array<[RegExp, string, string]> = [
    [/Template must contain EditorLMContent or EDITORLM_CONTENT\./, "word_template_insertion_point_missing", "The template needs an EditorLMContent content control or an EDITORLM_CONTENT bookmark. Prepare a separate compatible template copy; preserve the original."],
    [/DOCX validation failed; no output was published/, "word_validation_failed", "Neither Microsoft Word nor the Pandoc fallback produced a readable DOCX package. Check the delivery source and the EditorLM runtime; the source was preserved."],
    [/Pandoc could not create the intermediate HTML:/, "word_html_conversion_failed", "The document could not be converted to intermediate HTML. Check delivery formatting and the installed Pandoc runtime."],
    [/Microsoft Word could not import the HTML and create the DOCX:/, "word_import_failed", "Microsoft Word could not create the document and the Pandoc fallback was unavailable. Repair or update the EditorLM installation; the source was preserved."],
    [/Output already exists; choose a new DOCX filename\./, "word_output_exists", "The output DOCX already exists. Choose a new filename; the existing document was preserved."],
  ];
  const match = cases.find(([pattern]) => pattern.test(stderr));
  return match ? { code: match[1], message: match[2] } : undefined;
}

/** Report actionable causes without returning source text or raw Python tracebacks. */
export function managedProcessDiagnostic(script: string, error: unknown): { code: string; message: string } {
  const failure = (typeof error === "object" && error !== null ? error : {}) as { code?: unknown; killed?: unknown; stderr?: unknown };
  const stderr = typeof failure.stderr === "string" ? failure.stderr : "";
  let diagnostic: { code: string; message: string };
  if (failure.code === "ENOENT") {
    diagnostic = { code: "private_runtime_missing", message: "The Python process could not start because its executable or working directory was not found. Check the project folder and repair the EditorLM runtime." };
  } else if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    diagnostic = { code: "managed_output_limit", message: "The process exceeded the captured-output limit. Completion is unconfirmed; check source status before retrying and request an EditorLM diagnostic check." };
  } else if (failure.killed === true) {
    diagnostic = { code: "managed_process_terminated", message: "The process was terminated, possibly after reaching its time limit. Check processing status before retrying; completion has not been confirmed." };
  } else if (["EPERM", "EACCES", "EBUSY"].includes(String(failure.code))) {
    diagnostic = { code: "source_file_access_failed", message: "The operation was denied access to a local file or process. Check permissions and applications holding files open before retrying." };
  } else {
    diagnostic = (script === "finalize-word.py" ? wordProcessDiagnostic(stderr) : undefined) ?? sourceProcessingDiagnostic(stderr) ?? {
      code: "managed_tool_failed",
      message: `The process failed${typeof failure.code === "number" ? ` with exit code ${failure.code}` : ""}; no recognized cause was reported. Check processing status and request an EditorLM diagnostic check before repeating the operation.`,
    };
  }
  // The operation name is authored by the caller, never copied from stderr.
  return { code: diagnostic.code, message: `${script}: ${diagnostic.message}` };
}

function processExists(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function correctionResolvesPage(correction: { status?: string } | undefined, mode: string): boolean {
  return correction?.status === "confirmed" && mode === "ocr" || correction?.status === "corrected" || correction?.status === "unresolved";
}

// Windows can reject a long working directory before a child can start.
// At MAX_PATH Python can also omit the script directory from sys.path.
// Pass the absolute project and script as separate arguments. PYTHONPATH
// would split a valid folder name containing a semicolon.
function pythonToolLaunch(projectRoot: string, script: string, args: string[]) {
  const root = path.resolve(projectRoot);
  const file = path.resolve(script);
  const tail = ["--project-root", root, ...args];
  if (process.platform !== "win32" || file.length < 260) {
    return { cwd: root, argv: ["-B", file, ...tail] };
  }
  const launch = [
    "import runpy, sys",
    "sys.path.insert(0, sys.argv.pop(1))",
    "runpy.run_path(sys.argv.pop(1), run_name='__main__')",
  ].join("\n");
  return { cwd: undefined, argv: ["-B", "-P", "-c", launch, path.dirname(file), file, ...tail] };
}

const desktopPythonVersions = new Map<string, Promise<string>>();

/**
 * The version the runtime guard must see. Installed editions use the pinned
 * private runtime; the desktop pilot bundles its own Python, recorded at build
 * time in editorlm-runtime/python/editorlm-python.json. A desktop base built
 * before that receipt existed is asked once for its own version.
 */
export async function privatePythonVersion(python: string): Promise<string> {
  const desktop = process.env.EDITORLM_DESKTOP_SESSION_FILE && process.env.EDITORLM_DESKTOP_PYTHON;
  if (!desktop || path.resolve(python) !== path.resolve(process.env.EDITORLM_DESKTOP_PYTHON!)) return pythonVersion;
  let version = desktopPythonVersions.get(python);
  if (!version) {
    version = (async () => {
      const runtime = process.env.EDITORLM_DESKTOP_RUNTIME;
      if (runtime) {
        try {
          const receipt = JSON.parse(await fs.readFile(path.join(runtime, "python", "editorlm-python.json"), "utf8")) as { version?: unknown };
          if (typeof receipt.version === "string" && /^\d+\.\d+\.\d+$/.test(receipt.version)) return receipt.version;
        } catch { /* Older desktop base without a receipt. */ }
      }
      const { stdout } = await execFileAsync(python, ["-I", "-B", "-c", "import sys; print(sys.version.split()[0])"], { windowsHide: true, timeout: 30_000 });
      const reported = stdout.trim();
      if (!/^\d+\.\d+\.\d+$/.test(reported)) throw new ManagedToolError("private_runtime_missing", "The EditorLM desktop Python runtime could not report its version. Reinstall EditorLM.");
      return reported;
    })();
    version.catch(() => desktopPythonVersions.delete(python));
    desktopPythonVersions.set(python, version);
  }
  return version;
}

function privatePythonPath(): string {
  if (process.env.EDITORLM_DESKTOP_SESSION_FILE && process.env.EDITORLM_DESKTOP_PYTHON) return process.env.EDITORLM_DESKTOP_PYTHON;
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) throw new ManagedToolError("private_runtime_missing", "EditorLM private runtime location is unavailable.");
    return path.join(localAppData, "EditorLM", "runtime", `python-${pythonVersion}`, "Scripts", "python.exe");
  }
  if (process.platform === "darwin") return path.join(process.env.HOME ?? "", "Library", "Application Support", "EditorLM", "runtime", `python-${pythonVersion}`, "bin", "python3");
  if (process.platform === "linux") return path.join(process.env.XDG_DATA_HOME || path.join(process.env.HOME ?? "", ".local", "share"), "EditorLM", "runtime", `python-${pythonVersion}`, "bin", "python3");
  throw new ManagedToolError("private_runtime_missing", "EditorLM managed tools are not available on this platform.");
}

async function collectFiles(root: string): Promise<string[]> {
  const output: string[] = [];
  async function visit(directory: string, relative: string): Promise<void> {
    let entries: import("node:fs").Dirent[];
    try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
    if (relative && await nestedProjectFolder(directory, entries)) return;
    for (const entry of entries) {
      if (projectDataPath(entry.name)) continue;
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await visit(path.join(directory, entry.name), child);
      else if (entry.isFile()) output.push(child);
    }
  }
  await visit(root, "");
  return output;
}

async function readJson<T>(target: string, fallback: T): Promise<T> {
  try { return JSON.parse(await fs.readFile(target, "utf8")) as T; } catch { return fallback; }
}
