import { notebookOutputLimits, visualCoverageComplete } from "../shared/visualSourceContract.js";
import { getVisualReview, submitVisualReview } from "../sources/visualReview.js";
import { sourceVersionMismatch, reconcileSourceVersion, readSourceRegistry, refreshCorpus, withRegistryLock, updateSourceNavigation, currentSourceVersion, type SourceVersion, fileSha256, type RegistryRecord } from "../sources/sourceRegistry.js";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readRenderedImages, type RenderedSourcePage } from "./renderedSourcePage.js";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { readProjectLayoutVersion } from "../core/projectLayout.js";
import { collectSourceInventory, readSourcePathCollisions, pathCollisionStatus } from "../sources/sourceDiscovery.js";
import { getSourceFormat, isDirectTextSourcePath } from "../shared/sourceFormats.js";
import { loadEmbeddableSources } from "../embedding/projectCorpus.js";
import { chunkSource } from "../embedding/chunker.js";
import { evidenceSelectionError, evidencePdfDiagnostic } from "./evidenceSelection.js";
import { readProjectSettings } from "../core/projectSettings.js";
import { validateOcrLanguages } from "../core/languages.js";
import { readSourceText, correctDirectSourceText, type SourceTextRequest } from "../sources/sourceText.js";
import { sourceSummaryDirectory, validateContextSummaries, registeredComplete, sourceComplete } from "../sources/sourceRegistry.js";
import { currentSummaryRequirement, summaryWaived, type SummaryRequirement } from "../sources/summaryPolicy.js";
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

export class ManagedToolService {
  constructor(private readonly projectRoot: string, private readonly openSourcePage: SourcePageOpener) {}

  async sourceProcessingStatus(source?: string): Promise<{ sources: Array<{ path: string; physicalPaths?: string[]; format?: string; state: string; unresolvedPages?: number | null; supersededCorrection?: unknown; version?: SourceVersion; summaryRequirement?: SummaryRequirement; refreshError?: string; errorCode?: string; error?: string; nextAction?: string }>; excludedCount: number }> {
    const selected = source === undefined ? undefined : this.evidenceSource(source);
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
    const sources: Array<{ path: string; physicalPaths?: string[]; format?: string; state: string; unresolvedPages?: number | null; supersededCorrection?: unknown; version?: SourceVersion; summaryRequirement?: SummaryRequirement; refreshError?: string; errorCode?: string; error?: string; nextAction?: string }> = await Promise.all(inventory.unprocessed.map(async ({ path: sourcePath }) => {
      const job = await this.ocrJob(sourcePath);
      if (job?.status === "running" && job.pid && processExists(job.pid)) {
        return { path: sourcePath, format: getSourceFormat(sourcePath), state: "processing", nextAction: "editorlm_get_source_processing_status" };
      }
      const record = records[sourcePath];
      const processed = record?.lastProcessed;
      const outcome = record?.lastAttempt?.outcome;
      const ocrStatus = typeof processed?.ocrReviewStatus === "string" ? processed.ocrReviewStatus : undefined;
      if (ocrStatus === "complete" || ocrStatus === "complete-with-limitations") {
        const count = processed?.ocrUnresolvedCount;
        const unresolvedPages = typeof count === "number" && Number.isInteger(count) && count >= 0 ? count : ocrStatus === "complete" ? 0 : null;
        return { path: sourcePath, format: getSourceFormat(sourcePath), state: "canonically_complete", unresolvedPages,
          ...(ocrStatus === "complete-with-limitations" || unresolvedPages ? { nextAction: "editorlm_get_source_unresolved_pages" } : {}) };
      }
      if (outcome === "review-required" || outcome === "review-ready") return { path: sourcePath, format: getSourceFormat(sourcePath), state: "awaiting_review", nextAction: "editorlm_get_source_review_queue" };
      const hasText = processed?.canonicalTextSha256 && (processed.parsedTextPath || isDirectTextSourcePath(sourcePath));
      if (hasText) return { path: sourcePath, format: getSourceFormat(sourcePath), state: "registered" };
      if (outcome === "failed") {
        const diagnostic = sourceProcessingDiagnostic(record?.lastAttempt?.error ?? "");
        return { path: sourcePath, format: getSourceFormat(sourcePath), state: "failed",
          ...(diagnostic ? { errorCode: diagnostic.code, error: diagnostic.message } : {}),
          nextAction: diagnostic?.code === "source_ocr_required" || getSourceFormat(sourcePath) === "image" ? "editorlm_start_source_ocr" : "editorlm_extract_source" };
      }
      if (isDirectTextSourcePath(sourcePath)) return { path: sourcePath, format: getSourceFormat(sourcePath), state: "automatic_processing_pending" };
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
      const record = records[item.path];
      if (record) {
        if (record.supersededCorrection) item.supersededCorrection = record.supersededCorrection;
        item.version = selected
          ? await currentSourceVersion(this.projectRoot, item.path, record).catch(() => undefined)
          : (record as RegistryRecord).sourceSha256 ? { sourceSha256: (record as RegistryRecord).sourceSha256!, canonicalTextSha256: (record as RegistryRecord).lastProcessed?.canonicalTextSha256 ?? null } : undefined;
        if (selected && item.version) {
          const refreshError = await reconcileSourceVersion(this.projectRoot, item.path, record, item.version);
          if (refreshError) item.refreshError = refreshError;
        }
        const expected = (record as RegistryRecord).sourceSha256;
        if (expected && (!item.version || sourceVersionMismatch(record, item.version)) && item.state !== "processing") {
          item.state = "stale";
          item.nextAction = isDirectTextSourcePath(item.path)
            ? "Re-register the changed source, then check its current summary policy and report with editorlm_update_source_record."
            : getSourceFormat(item.path) === "image"
              ? "Reprocess the changed image with editorlm_start_source_ocr, then check its current summary policy."
              : "Reprocess the changed source with editorlm_extract_source or editorlm_start_source_ocr, then check its current summary policy.";
        } else if (["pptx", "notebook"].includes(record.format) && record.lastProcessed?.canonicalTextSha256
          && !visualCoverageComplete(record) && item.state !== "processing") {
          item.state = record.format === "pptx" ? "partial" : "awaiting_visual_review";
          item.nextAction = record.lastProcessed.visualCoverage ? "editorlm_get_source_visual_review" : "editorlm_extract_source";
        } else if (record.lastAttempt?.outcome === "processed" && record.lastProcessed?.canonicalTextSha256
          && !item.nextAction && item.state !== "processing") {
          const complete = selected ? await sourceComplete(this.projectRoot, item.path, record) : registeredComplete(record);
          item.state = complete ? "complete" : "canonically_complete";
          item.nextAction = complete ? "editorlm_embed_sources"
            : summaryWaived(record)
              ? currentSummaryRequirement(record)?.reason === "managed_source"
                ? "Check this source with editorlm_get_source_processing_status using source to reconcile managed readiness; no summary is required."
                : "Check canonical readiness and report a current description, version and complete with editorlm_update_source_record; no summary is required."
              : "Read the canonical text and finish or recheck the combined summary and description; report with editorlm_update_source_record.";
        }
        item.summaryRequirement = currentSummaryRequirement(selected ? (await readSourceRegistry(this.projectRoot)).sources[item.path] ?? record : record);
      }
    }
    sources.push(...collisions);
    return { sources, excludedCount: inventory.excludedCount };
  }

  async extractSource(source: string, limits?: unknown): Promise<unknown> {
    const sourcePath = this.evidenceSource(source);
    if (getSourceFormat(sourcePath) === "image") {
      throw new ManagedToolError("source_ocr_required", "Images require editorlm_start_source_ocr with OCR or agent vision, followed by visual review; editorlm_extract_source does not support images.");
    }
    if (await this.hasCanonicalOcr(sourcePath)) {
      throw new ManagedToolError("source_already_processed", "This source already has verified canonical OCR text. Continue with its registered summary policy, corpus mapping, and embedding; do not extract it again.");
    }
    if (limits !== undefined && getSourceFormat(sourcePath) !== "notebook") {
      throw new ManagedToolError("invalid_notebook_limits", "notebook_output_limits requires a notebook source.");
    }
    let args: string[] = [];
    if (getSourceFormat(sourcePath) === "notebook") {
      try { args = ["--notebook-output-limits", JSON.stringify(notebookOutputLimits(limits))]; }
      catch { throw new ManagedToolError("invalid_notebook_limits", "Invalid notebook output limits."); }
    }
    return this.run("extract-source.py", ["--source", sourcePath, ...args]);
  }

  async startSourceOcr(source: string, mode: "ocr" | "agent_vision" | "agent_vision_pages", pages?: string, languages?: unknown): Promise<unknown> {
    const args = ["--source", this.evidenceSource(source)];
    const selected = validateOcrLanguages(languages ?? (await readProjectSettings(this.projectRoot))?.ocrLanguages ?? ["eng", "heb"]);
    args.push("--languages", selected.join("+"));
    if (mode === "agent_vision") args.push("--agent-vision");
    if (mode === "agent_vision_pages") {
      if (!pages) throw new ManagedToolError("invalid_ocr_request", "agent_vision_pages requires a page selection.");
      args.push("--agent-vision-pages", pages);
    }
    return this.startOcrJob(args);
  }

  async getSourceReviewQueue(source: string): Promise<unknown> {
    const root = await this.ocrRoot(this.evidenceSource(source));
    const queue = await readJson<{ sourcePath?: string; items?: Array<{ id?: string }> }>(path.join(root, "review-queue.json"), { items: [] });
    const corrections = await this.readCorrections(root);
    return {
      ...queue,
      items: (queue.items ?? []).filter((item) => !item.id || !correctionResolvesPage(corrections.get(item.id))),
    };
  }

  async getSourceUnresolvedPages(source: string): Promise<{ source: string; items: Array<{ itemId: string; page: number; note: string; hasReviewedText: boolean }> }> {
    const sourcePath = this.evidenceSource(source);
    const root = await this.ocrRoot(sourcePath);
    const manifest = await readJson<{ pages?: Array<{ page?: number }> }>(path.join(root, "manifest.json"), {});
    const pageByItemId = new Map<string, number>((manifest.pages ?? []).flatMap((page) => Number.isInteger(page.page) ? [[`page-${String(page.page).padStart(4, "0")}`, page.page] as [string, number]] : []));
    const corrections = await this.readCorrections(root);
    const items = [...corrections.entries()]
      .filter(([, correction]) => correction.status === "unresolved")
      .flatMap(([itemId, correction]) => {
        const page = pageByItemId.get(itemId);
        return page === undefined ? [] : [{ itemId, page, note: correction.note ?? "", hasReviewedText: Boolean(correction.reviewedText?.trim()) }];
      });
    return { source: sourcePath, items };
  }

  async submitSourcePageReview(source: string, itemId: string, status: "confirmed" | "corrected" | "unresolved", reviewedText?: string, note?: string, textOrigin = "original_verified"): Promise<{ itemId: string; status: string }> {
    if (!["original_verified", "user_supplied_unverified"].includes(textOrigin) || (textOrigin === "user_supplied_unverified" && status !== "corrected")) throw new ManagedToolError("invalid_review", "User-supplied text requires a complete corrected transcription.");
    const root = await this.ocrRoot(this.evidenceSource(source));
    const queue = await readJson<{ items?: Array<{ id?: string }> }>(path.join(root, "review-queue.json"), { items: [] });
    if (!queue.items?.some((item) => item.id === itemId)) throw new ManagedToolError("review_item_not_found", "The review item is not currently queued.");
    if (status === "corrected" && !reviewedText?.trim()) throw new ManagedToolError("invalid_review", "A corrected review requires complete reviewed text.");
    if (status === "unresolved" && !note?.trim()) throw new ManagedToolError("invalid_review", "An unresolved review requires a note.");
    const correctionsPath = path.join(root, "corrections.jsonl");
    const corrections = await this.readCorrections(root);
    if (corrections.has(itemId) && !(corrections.get(itemId)?.status === "unresolved" && status === "corrected")) throw new ManagedToolError("review_already_submitted", "A review for this page was already submitted.");
    await fs.appendFile(correctionsPath, `${JSON.stringify({ itemId, status, textOrigin, ...(reviewedText ? { reviewedText } : {}), ...(note ? { note } : {}) })}\n`, "utf8");
    return { itemId, status };
  }

  async completeSourceReview(source: string): Promise<unknown> {
    const result = await this.run("ocr-source.py", ["--source", this.evidenceSource(source), "--complete-review"]);
    return { result, ...await this.getSourceRecord(source) as object };
  }

  async readSourceText(source: string, request: SourceTextRequest): Promise<unknown> {
    return readSourceText(this.projectRoot, this.evidenceSource(source), request);
  }

  async correctDirectSourceText(source: string, version: SourceVersion, text: string, origin: string): Promise<unknown> {
    return correctDirectSourceText(this.projectRoot, this.evidenceSource(source), version, text, origin);
  }

  async getSourceRecord(source: string): Promise<unknown> {
    const sourcePath = this.evidenceSource(source);
    const record = (await readSourceRegistry(this.projectRoot)).sources[sourcePath];
    if (!record) throw new ManagedToolError("source_not_registered", "Source is not registered.");
    const version = await currentSourceVersion(this.projectRoot, sourcePath, record);
    const refreshError = await reconcileSourceVersion(this.projectRoot, sourcePath, record, version);
    await validateContextSummaries(this.projectRoot, sourcePath, record);
    const current = (await readSourceRegistry(this.projectRoot)).sources[sourcePath]!;
    return { source: sourcePath, record: current, version,
      summaryPaths: summaryWaived(current) ? {} : { combined: `${sourceSummaryDirectory(sourcePath)}/GENERAL_SUMMARY.md`, contexts: `${sourceSummaryDirectory(sourcePath)}/contexts/<id>.md` },
      ...(refreshError ? { refreshError } : {}) };
  }

  async updateSourceRecord(source: string, version: SourceVersion, fields: Record<string, unknown>): Promise<unknown> {
    return updateSourceNavigation(this.projectRoot, this.evidenceSource(source), version, fields);
  }

  async updateCorpusMap(): Promise<unknown> {
    return withRegistryLock(this.projectRoot, () => refreshCorpus(this.projectRoot));
  }

  async estimateEmbeddingTokens(sourcePaths?: string[]): Promise<{ sourcePaths: string[]; chunkCount: number; inputTokens: number }> {
    const sources = await loadEmbeddableSources(this.projectRoot, sourcePaths);
    const chunks = sources.flatMap((source) => chunkSource(source));
    return {
      sourcePaths: sources.map((source) => source.relativePath),
      chunkCount: chunks.length,
      inputTokens: chunks.reduce((total, chunk) => total + chunk.inputTokens, 0),
    };
  }

  private async hasCanonicalOcr(source: string): Promise<boolean> {
    const registry = await readSourceRegistry(this.projectRoot);
    const status = registry.sources?.[source]?.lastProcessed?.ocrReviewStatus;
    if (status !== "complete" && status !== "complete-with-limitations") return false;
    const record = registry.sources?.[source] as RegistryRecord | undefined;
    if (record?.lastProcessed?.sourceSha256) return record.lastProcessed.sourceSha256 === await fileSha256(path.join(this.projectRoot, source));
    return false;
  }

  async buildEvidencePdf(selectionPath: string): Promise<unknown> {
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

  async finalizeDocument(source: string, output: string, format: "html" | "pdf"): Promise<unknown> {
    await this.checkDeliveryInput(source);
    return this.run("finalize-document.py", ["--source", this.workPath(source, ".md"), "--output", this.workPath(output, `.${format}`), "--format", format]);
  }

  async finalizeWord(source: string, output?: string, template?: string, openIn: unknown = "word", renderOnly: unknown = false): Promise<unknown> {
    if (openIn !== "word" && openIn !== "none") {
      throw new ManagedToolError("invalid_open_in", "open_in must be word or none.");
    }
    if (typeof renderOnly !== "boolean") throw new ManagedToolError("invalid_render_only", "render_only must be boolean.");
    if (renderOnly && (output !== undefined || template !== undefined)) throw new ManagedToolError("invalid_render_only", "render_only accepts an existing DOCX without output or template.");
    if (!renderOnly) await this.checkDeliveryInput(source);
    const args = ["--source", this.workPath(source, renderOnly ? ".docx" : ".delivery.md"), "--open-in", openIn];
    if (renderOnly) args.push("--render-only");
    if (output) args.push("--output", this.workPath(output, ".docx"));
    if (template) args.push("--template", this.projectRelative(template));
    return this.run("finalize-word.py", args);
  }

  async openPage(source: string, page: number): Promise<{ path: string; page: number }> {
    if (!Number.isInteger(page) || page < 1) throw new ManagedToolError("invalid_page", "page must be a positive integer.");
    const sourcePath = this.evidenceSource(source);
    if (!sourcePath.toLowerCase().endsWith(".pdf")) throw new ManagedToolError("invalid_source_page", "Only PDF sources support exact page opening.");
    await this.openSourcePage(this.projectRoot, sourcePath, page);
    return { path: sourcePath, page };
  }

  async checkReferences(documents: string[]): Promise<unknown> {
    return checkReferences(this.projectRoot, documents);
  }

  private async checkDeliveryInput(source: string): Promise<void> {
    const relative = this.workPath(source, ".delivery.md");
    try { assertDeliveryMarkdown(await fs.readFile(await safeProjectFile(this.projectRoot, relative), "utf8")); }
    catch (error) { throw new ManagedToolError("invalid_delivery_input", String(error)); }
  }

  async getRenderedPage(source: string, page: number | undefined, options: Record<string, unknown> = {}): Promise<RenderedSourcePage> {
    return this.renderSource({ ...options, kind: "page", source: this.evidenceSource(source), ...(page === undefined ? {} : { page }) });
  }

  async getSourceVisualReview(source: string, cursor?: unknown, limit?: unknown): Promise<unknown> {
    return getVisualReview(this.projectRoot, this.evidenceSource(source), cursor, limit);
  }

  async submitSourceVisualReview(source: string, request: Record<string, unknown>): Promise<unknown> {
    return submitVisualReview(this.projectRoot, this.evidenceSource(source), request);
  }

  async getSourceContactSheet(source: string, pageStart: number, pageEnd: number, options: Record<string, unknown> = {}): Promise<RenderedSourcePage> {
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
    const changesRegistry = ["extract-source.py", "extract-html.py", "ocr-source.py"].includes(script);
    if (changesRegistry) await readSourceRegistry(this.projectRoot);
    const python = privatePythonPath();
    const scriptPath = path.join(this.projectRoot, ".editorlm", "tools", script);
    await fs.access(scriptPath).catch(() => { throw new ManagedToolError("managed_tool_missing", `EditorLM managed tool ${script} is unavailable. Refresh the project assets.`); });
    try {
      const result = await execFileAsync(python, [...(script === "render-source-page.py" ? ["-B"] : []), scriptPath, "--project-root", this.projectRoot, ...args], {
        cwd: this.projectRoot,
        windowsHide: true,
        timeout: script === "ocr-source.py" ? sourceOcrTimeoutMs : script === "finalize-word.py" ? 240_000 : 120_000,
        maxBuffer: maxOutputBytes,
        env: { ...process.env, EDITORLM_MANAGED_RUNTIME: python, EDITORLM_MANAGED_RUNTIME_VERSION: pythonVersion },
      });
      const source = changesRegistry ? args[args.indexOf("--source") + 1] : undefined;
      const record = source ? (await readSourceRegistry(this.projectRoot)).sources[source] : undefined;
      const version = source && record ? await currentSourceVersion(this.projectRoot, source, record) : undefined;
      const refresh = changesRegistry ? await withRegistryLock(this.projectRoot, () => refreshCorpus(this.projectRoot)) : undefined;
      return { stdout: result.stdout.trim(), ...(version ? { version } : {}), ...(refresh?.refreshError ? { refreshError: refresh.refreshError } : {}) };
    } catch (error: unknown) {
      const stderr = typeof error === "object" && error !== null && "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
      if (script === "render-source-page.py") {
        let diagnostic: { code?: unknown; message?: unknown } = {};
        try { diagnostic = JSON.parse(stderr.trim()); } catch { /* Runtime failures use a bounded generic message. */ }
        if (typeof diagnostic.code === "string" && typeof diagnostic.message === "string") {
          throw new ManagedToolError(diagnostic.code, diagnostic.message);
        }
        const fallback = managedProcessDiagnostic(script, error);
        throw new ManagedToolError(fallback.code, fallback.message);
      }
      let refreshError: string | undefined;
      if (changesRegistry) {
        try { refreshError = (await withRegistryLock(this.projectRoot, () => refreshCorpus(this.projectRoot))).refreshError; }
        catch { refreshError = "Corpus refresh failed; the last map was retained."; }
      }
      if (script === "build-evidence-pdf.py") {
        const diagnostic = evidencePdfDiagnostic(stderr);
        if (diagnostic) throw new ManagedToolError(diagnostic.code, diagnostic.message);
      }
      const diagnostic = managedProcessDiagnostic(script, error);
      throw new ManagedToolError(diagnostic.code, diagnostic.message + (refreshError ? ` ${refreshError}` : ""));
    }
  }

  private async startOcrJob(args: string[]): Promise<{ status: "started"; source: string }> {
    const source = this.evidenceSource(String(args[1] ?? ""));
    const existing = await this.ocrJob(source);
    if (existing?.status === "running" && existing.pid && processExists(existing.pid)) {
      throw new ManagedToolError("ocr_in_progress", "OCR is already running for this source.");
    }
    await readSourceRegistry(this.projectRoot);
    const python = privatePythonPath();
    const scriptPath = path.join(this.projectRoot, ".editorlm", "tools", "ocr-source.py");
    await fs.access(scriptPath).catch(() => { throw new ManagedToolError("managed_tool_missing", "EditorLM managed tool ocr-source.py is unavailable. Refresh the project assets."); });
    const jobPath = this.ocrJobPath(source);
    await fs.mkdir(path.dirname(jobPath), { recursive: true });
    const child = spawn(python, [scriptPath, "--project-root", this.projectRoot, ...args], {
      cwd: this.projectRoot, windowsHide: true, stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, EDITORLM_MANAGED_RUNTIME: python, EDITORLM_MANAGED_RUNTIME_VERSION: pythonVersion },
    });
    await fs.writeFile(jobPath, JSON.stringify({ source, status: "running", pid: child.pid, startedAt: new Date().toISOString() }) + "\n", "utf8");
    let stderrTail = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => { stderrTail = (stderrTail + chunk).slice(-65_536); });
    child.once("error", (error) => { stderrTail = (stderrTail + error.message).slice(-65_536); });
    child.once("close", (code) => {
      void (async () => {
        let refreshError: string | undefined;
        try { refreshError = (await withRegistryLock(this.projectRoot, () => refreshCorpus(this.projectRoot))).refreshError; }
        catch { refreshError = "Corpus refresh failed; check the registry before retrying generation."; }
        const diagnostic = code === 0 ? undefined : managedProcessDiagnostic("ocr-source.py", { code, stderr: stderrTail });
        await fs.writeFile(jobPath, JSON.stringify({ source, status: code === 0 ? "completed" : "failed", ...(stderrTail ? { stderrTail } : {}), ...(diagnostic ? { errorCode: diagnostic.code, error: diagnostic.message } : {}), ...(refreshError ? { refreshError } : {}) }) + "\n", "utf8");
      })().catch(() => console.warn("Could not save OCR completion status."));
    });
    return { status: "started", source };
  }

  private ocrJobPath(source: string): string {
    return path.join(this.projectRoot, ".editorlm", "state", "ocr-jobs", `${createHash("sha256").update(source).digest("hex")}.json`);
  }

  private async ocrJob(source: string): Promise<{ status?: string; pid?: number; refreshError?: string; errorCode?: string; error?: string } | undefined> {
    return readJson<{ status?: string; pid?: number } | undefined>(this.ocrJobPath(source), undefined);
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
    if (!relative.startsWith(`${root}/`)) throw new ManagedToolError("invalid_project_file", `The path must be beneath ${root}/.`);
    return relative;
  }

  private async ocrRoot(source: string): Promise<string> {
    const registry = await readJson<{ sources?: Record<string, { ocrPending?: { reviewQueuePath?: string }; lastProcessed?: { ocrManifestPath?: string; locationMapPath?: string } }> }>(path.join(this.projectRoot, ".editorlm", "state", "source-registry.json"), {});
    const record = registry.sources?.[source];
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
    if (!statePath) throw new ManagedToolError("ocr_not_started", "OCR review has not been prepared for this source.");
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

  private async readCorrections(root: string): Promise<Map<string, { status?: string; note?: string; reviewedText?: string }>> {
    const content = await fs.readFile(path.join(root, "corrections.jsonl"), "utf8").catch(() => "");
    const corrections = new Map<string, { status?: string; note?: string; reviewedText?: string }>();
    for (const line of content.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let value: { itemId?: unknown; status?: unknown; note?: unknown; reviewedText?: unknown };
      try { value = JSON.parse(line) as typeof value; } catch { throw new ManagedToolError("invalid_ocr_state", "OCR review state is invalid."); }
      if (typeof value.itemId !== "string" || (corrections.has(value.itemId) && !(corrections.get(value.itemId)?.status === "unresolved" && value.status === "corrected" && typeof value.reviewedText === "string" && value.reviewedText.trim()))) throw new ManagedToolError("invalid_ocr_state", "OCR review state is invalid.");
      corrections.set(value.itemId, {
        ...(typeof value.status === "string" ? { status: value.status } : {}),
        ...(typeof value.note === "string" ? { note: value.note } : {}),
        ...(typeof value.reviewedText === "string" ? { reviewedText: value.reviewedText } : {}),
      });
    }
    return corrections;
  }
}

export function sourceProcessingDiagnostic(stderr: string): { code: string; message: string } | undefined {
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
    diagnostic = sourceProcessingDiagnostic(stderr) ?? {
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

function correctionResolvesPage(correction: { status?: string } | undefined): boolean {
  return correction?.status === "confirmed" || correction?.status === "corrected" || correction?.status === "unresolved";
}

function privatePythonPath(): string {
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) throw new ManagedToolError("private_runtime_missing", "EditorLM private runtime location is unavailable.");
    return path.join(localAppData, "EditorLM", "runtime", `python-${pythonVersion}`, "Scripts", "python.exe");
  }
  if (process.platform === "darwin") return path.join(process.env.HOME ?? "", "Library", "Application Support", "EditorLM", "runtime", `python-${pythonVersion}`, "bin", "python3");
  throw new ManagedToolError("private_runtime_missing", "EditorLM managed tools are not available on this platform.");
}

async function collectFiles(root: string): Promise<string[]> {
  const output: string[] = [];
  async function visit(directory: string, relative: string): Promise<void> {
    let entries: import("node:fs").Dirent[];
    try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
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
