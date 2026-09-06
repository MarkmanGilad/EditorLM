import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { readProjectLayoutVersion } from "../core/projectLayout.js";
import { collectSourceInventory } from "../sources/sourceDiscovery.js";
import { getSourceFormat, isDirectTextSourcePath } from "../shared/sourceFormats.js";
import { loadEmbeddableSources } from "../embedding/projectCorpus.js";
import { chunkSource } from "../embedding/chunker.js";
import { evidenceSelectionError, evidencePdfDiagnostic } from "./evidenceSelection.js";
import { readProjectSettings } from "../core/projectSettings.js";
import { validateOcrLanguages } from "../core/languages.js";

const execFileAsync = promisify(execFile);
const pythonVersion = "3.12.10";
const maxOutputBytes = 1_000_000;
const maxPageImageBytes = 10_000_000;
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

export interface RenderedSourcePage {
  source: string;
  page: number;
  imageBase64: string;
}

export class ManagedToolService {
  constructor(private readonly projectRoot: string, private readonly openSourcePage: SourcePageOpener) {}

  async sourceProcessingStatus(): Promise<{ sources: Array<{ path: string; format?: string; state: string; nextAction?: string }>; excludedCount: number }> {
    const files = await collectFiles(this.projectRoot);
    const layoutVersion = await readProjectLayoutVersion(this.projectRoot);
    const inventory = collectSourceInventory(files, layoutVersion);
    const registry = await readJson<{ sources?: Record<string, { lastProcessed?: Record<string, unknown>; lastAttempt?: { outcome?: string } }> }>(
      path.join(this.projectRoot, ".editorlm", "state", "source-registry.json"),
      { sources: {} },
    );
    const records = registry.sources ?? {};
    const sources: Array<{ path: string; format?: string; state: string; nextAction?: string }> = await Promise.all(inventory.unprocessed.map(async ({ path: sourcePath }) => {
      const job = await this.ocrJob(sourcePath);
      if (job?.status === "running" && job.pid && processExists(job.pid)) {
        return { path: sourcePath, format: getSourceFormat(sourcePath), state: "processing", nextAction: "editorlm_get_source_processing_status" };
      }
      const record = records[sourcePath];
      const processed = record?.lastProcessed;
      const outcome = record?.lastAttempt?.outcome;
      const ocrStatus = typeof processed?.ocrReviewStatus === "string" ? processed.ocrReviewStatus : undefined;
      if (ocrStatus === "complete" || ocrStatus === "complete-with-limitations") return { path: sourcePath, format: getSourceFormat(sourcePath), state: "canonically_complete" };
      if (outcome === "review-required" || outcome === "review-ready") return { path: sourcePath, format: getSourceFormat(sourcePath), state: "awaiting_review", nextAction: "editorlm_get_source_review_queue" };
      if (processed) return { path: sourcePath, format: getSourceFormat(sourcePath), state: "registered" };
      if (outcome === "failed") return { path: sourcePath, format: getSourceFormat(sourcePath), state: "failed" };
      if (isDirectTextSourcePath(sourcePath)) return { path: sourcePath, format: getSourceFormat(sourcePath), state: "automatic_processing_pending" };
      if ([".pdf", ".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".webp"].some((suffix) => sourcePath.toLowerCase().endsWith(suffix))) {
        return { path: sourcePath, format: getSourceFormat(sourcePath), state: "extractable_or_ocr_required", nextAction: "editorlm_extract_source" };
      }
      return { path: sourcePath, format: getSourceFormat(sourcePath), state: "extractable", nextAction: "editorlm_extract_source" };
    }));
    sources.push(...inventory.unsupported.map(({ path: sourcePath }) => ({ path: sourcePath, state: "unsupported" })));
    sources.push(...inventory.needsPlacementReview.map(({ path: sourcePath }) => ({ path: sourcePath, state: "incorrectly_placed" })));
    return { sources, excludedCount: inventory.excludedCount };
  }

  async extractSource(source: string): Promise<unknown> {
    const sourcePath = this.evidenceSource(source);
    if (await this.hasCanonicalOcr(sourcePath)) {
      throw new ManagedToolError("source_already_processed", "This source already has verified canonical OCR text. Continue with summaries, corpus mapping, and embedding; do not extract it again.");
    }
    return this.run("extract-source.py", ["--source", sourcePath]);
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

  async submitSourcePageReview(source: string, itemId: string, status: "confirmed" | "corrected" | "unresolved", reviewedText?: string, note?: string): Promise<{ itemId: string; status: string }> {
    const root = await this.ocrRoot(this.evidenceSource(source));
    const queue = await this.getSourceReviewQueue(source) as { items?: Array<{ id?: string }> };
    if (!queue.items?.some((item) => item.id === itemId)) throw new ManagedToolError("review_item_not_found", "The review item is not currently queued.");
    if (status === "corrected" && !reviewedText?.trim()) throw new ManagedToolError("invalid_review", "A corrected review requires complete reviewed text.");
    if (status === "unresolved" && !note?.trim()) throw new ManagedToolError("invalid_review", "An unresolved review requires a note.");
    const correctionsPath = path.join(root, "corrections.jsonl");
    const corrections = await this.readCorrections(root);
    if (corrections.has(itemId)) throw new ManagedToolError("review_already_submitted", "A review for this page was already submitted.");
    await fs.appendFile(correctionsPath, `${JSON.stringify({ itemId, status, ...(reviewedText ? { reviewedText } : {}), ...(note ? { note } : {}) })}\n`, "utf8");
    return { itemId, status };
  }

  async completeSourceReview(source: string): Promise<unknown> {
    return this.run("ocr-source.py", ["--source", this.evidenceSource(source), "--complete-review"]);
  }

  async updateCorpusMap(): Promise<{ path: string; mappedSources: string[]; complete: boolean }> {
    const registry = await readJson<{ sources?: Record<string, { lastProcessed?: { parsedTextPath?: string; locationMapPath?: string; ocrReviewStatus?: string }; lastAttempt?: { outcome?: string } }> }>(
      path.join(this.projectRoot, ".editorlm", "state", "source-registry.json"), { sources: {} },
    );
    const records = Object.entries(registry.sources ?? {}).sort(([left], [right]) => left.localeCompare(right));
    const mapped = records.filter(([, record]) => Boolean(record.lastProcessed?.parsedTextPath && record.lastProcessed?.locationMapPath)
      && (record.lastAttempt?.outcome === "processed" || record.lastProcessed?.ocrReviewStatus === "complete" || record.lastProcessed?.ocrReviewStatus === "complete-with-limitations"));
    if (mapped.length === 0) throw new ManagedToolError("no_canonical_sources", "No canonical processed source is available for the corpus map.");
    const complete = mapped.length === records.length;
    const lines = ["# Corpus Map", "", "## Processed Sources", ""];
    for (const [source, record] of mapped) {
      lines.push(`### ${source}`, `- Source: ${source}`, `- Canonical text: ${record.lastProcessed!.parsedTextPath}`, `- Location map: ${record.lastProcessed!.locationMapPath}`, `editorlm_source_processed: ${source}`, "");
    }
    if (complete) lines.push("editorlm_source_processing: complete", "");
    const relative = ".editorlm/knowledge/corpus/CORPUS_MAP.md";
    await fs.mkdir(path.join(this.projectRoot, ".editorlm", "knowledge", "corpus"), { recursive: true });
    await fs.writeFile(path.join(this.projectRoot, ...relative.split("/")), lines.join("\n"), "utf8");
    return { path: relative, mappedSources: mapped.map(([source]) => source), complete };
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
    const registry = await readJson<{ sources?: Record<string, { lastProcessed?: { ocrReviewStatus?: unknown } }> }>(
      path.join(this.projectRoot, ".editorlm", "state", "source-registry.json"),
      { sources: {} },
    );
    const status = registry.sources?.[source]?.lastProcessed?.ocrReviewStatus;
    return status === "complete" || status === "complete-with-limitations";
  }

  async buildEvidencePdf(selectionPath: string): Promise<unknown> {
    const relative = this.projectRelative(selectionPath);
    if (!relative.startsWith(".editorlm/tmp/") || !relative.endsWith(".json")) {
      throw new ManagedToolError("invalid_evidence_selection", "selection_path must be a JSON file under .editorlm/tmp/.");
    }
    let selection: unknown;
    try { selection = JSON.parse(await fs.readFile(path.join(this.projectRoot, relative), "utf8")); }
    catch { throw new ManagedToolError("invalid_evidence_selection", "Cannot read selection_path as JSON. Check that the file exists and contains valid JSON."); }
    const validationError = evidenceSelectionError(selection);
    if (validationError) throw new ManagedToolError("invalid_evidence_selection", validationError);
    return this.run("build-evidence-pdf.py", ["--selection", relative]);
  }

  async finalizeDocument(source: string, output: string, format: "html" | "pdf"): Promise<unknown> {
    return this.run("finalize-document.py", ["--source", this.workPath(source, ".md"), "--output", this.workPath(output, `.${format}`), "--format", format]);
  }

  async finalizeWord(source: string, output?: string, template?: string, openIn: unknown = "word", renderOnly: unknown = false): Promise<unknown> {
    if (openIn !== "word" && openIn !== "none") {
      throw new ManagedToolError("invalid_open_in", "open_in must be word or none.");
    }
    if (typeof renderOnly !== "boolean") throw new ManagedToolError("invalid_render_only", "render_only must be boolean.");
    if (renderOnly && (output !== undefined || template !== undefined)) throw new ManagedToolError("invalid_render_only", "render_only accepts an existing DOCX without output or template.");
    const args = ["--source", this.workPath(source, renderOnly ? ".docx" : [".md", ".html"]), "--open-in", openIn];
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

  async getRenderedPage(source: string, page: number): Promise<RenderedSourcePage> {
    if (!Number.isInteger(page) || page < 1) throw new ManagedToolError("invalid_page", "page must be a positive integer.");
    const sourcePath = this.evidenceSource(source);
    const root = await this.ocrRoot(sourcePath);
    const manifest = await readJson<{ pages?: Array<{ page?: number; imagePath?: string }> }>(path.join(root, "manifest.json"), {});
    const imagePath = manifest.pages?.find((entry) => entry.page === page)?.imagePath;
    if (!imagePath) throw new ManagedToolError("rendered_page_not_found", "No rendered page image is available for this source page.");
    const image = this.projectManagedPath(imagePath);
    let bytes: Buffer;
    try { bytes = await fs.readFile(image); } catch { throw new ManagedToolError("rendered_page_not_found", "The rendered page image is unavailable."); }
    if (bytes.byteLength > maxPageImageBytes) {
      throw new ManagedToolError("rendered_page_too_large", "The rendered page image exceeds the safe transfer limit.");
    }
    return { source: sourcePath, page, imageBase64: bytes.toString("base64") };
  }

  private async run(script: string, args: string[]): Promise<{ stdout: string }> {
    const python = privatePythonPath();
    const scriptPath = path.join(this.projectRoot, ".editorlm", "tools", script);
    await fs.access(scriptPath).catch(() => { throw new ManagedToolError("managed_tool_missing", `EditorLM managed tool ${script} is unavailable. Refresh the project assets.`); });
    try {
      const result = await execFileAsync(python, [scriptPath, "--project-root", this.projectRoot, ...args], {
        cwd: this.projectRoot,
        windowsHide: true,
        timeout: script === "ocr-source.py" ? sourceOcrTimeoutMs : script === "finalize-word.py" ? 240_000 : 120_000,
        maxBuffer: maxOutputBytes,
        env: { ...process.env, EDITORLM_MANAGED_RUNTIME: python, EDITORLM_MANAGED_RUNTIME_VERSION: pythonVersion },
      });
      return { stdout: result.stdout.trim() };
    } catch (error: unknown) {
      const stderr = typeof error === "object" && error !== null && "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
      if (/wrong_runtime/i.test(stderr)) throw new ManagedToolError("wrong_runtime", "EditorLM managed tools require the private EditorLM runtime.");
      if (script === "build-evidence-pdf.py") {
        const diagnostic = evidencePdfDiagnostic(stderr);
        if (diagnostic) throw new ManagedToolError(diagnostic.code, diagnostic.message);
        throw new ManagedToolError("evidence_pdf_failed", "Evidence PDF assembly failed unexpectedly. Request an EditorLM diagnostic check; do not retry unchanged input.");
      }
      throw new ManagedToolError("managed_tool_failed", "The managed EditorLM operation could not be completed.");
    }
  }

  private async startOcrJob(args: string[]): Promise<{ status: "started"; source: string }> {
    const source = this.evidenceSource(String(args[1] ?? ""));
    const existing = await this.ocrJob(source);
    if (existing?.status === "running" && existing.pid && processExists(existing.pid)) {
      throw new ManagedToolError("ocr_in_progress", "OCR is already running for this source.");
    }
    const python = privatePythonPath();
    const scriptPath = path.join(this.projectRoot, ".editorlm", "tools", "ocr-source.py");
    await fs.access(scriptPath).catch(() => { throw new ManagedToolError("managed_tool_missing", "EditorLM managed tool ocr-source.py is unavailable. Refresh the project assets."); });
    const jobPath = this.ocrJobPath(source);
    await fs.mkdir(path.dirname(jobPath), { recursive: true });
    const child = spawn(python, [scriptPath, "--project-root", this.projectRoot, ...args], {
      cwd: this.projectRoot, windowsHide: true, stdio: "ignore",
      env: { ...process.env, EDITORLM_MANAGED_RUNTIME: python, EDITORLM_MANAGED_RUNTIME_VERSION: pythonVersion },
    });
    await fs.writeFile(jobPath, JSON.stringify({ source, status: "running", pid: child.pid, startedAt: new Date().toISOString() }) + "\n", "utf8");
    child.once("error", () => void fs.writeFile(jobPath, JSON.stringify({ source, status: "failed" }) + "\n", "utf8"));
    child.once("exit", (code) => void fs.writeFile(jobPath, JSON.stringify({ source, status: code === 0 ? "completed" : "failed" }) + "\n", "utf8"));
    return { status: "started", source };
  }

  private ocrJobPath(source: string): string {
    return path.join(this.projectRoot, ".editorlm", "state", "ocr-jobs", `${createHash("sha256").update(source).digest("hex")}.json`);
  }

  private async ocrJob(source: string): Promise<{ status?: string; pid?: number } | undefined> {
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
    return value;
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
      if (typeof value.itemId !== "string" || corrections.has(value.itemId)) throw new ManagedToolError("invalid_ocr_state", "OCR review state is invalid.");
      corrections.set(value.itemId, {
        ...(typeof value.status === "string" ? { status: value.status } : {}),
        ...(typeof value.note === "string" ? { note: value.note } : {}),
        ...(typeof value.reviewedText === "string" ? { reviewedText: value.reviewedText } : {}),
      });
    }
    return corrections;
  }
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
