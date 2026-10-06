import { assertCanonicalWriterAvailable } from "./sourceRegistry.js";
import * as fs from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import * as path from "node:path";
import { canonicalEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { validPageBounds } from "../shared/locationMap.js";
import { validCoverage } from "../shared/sourceCoverage.js";
import { projectPdfReview, validPdfPageInventory, validPdfAppearanceDecision, type PdfAppearanceDecision } from "../shared/pdfReview.js";
import { samePublicationVersion, currentSourceVersion, fileSha256, readSourceRegistry, RegistryError, safeProjectFile, saveSourceRegistry, withRegistryLock, type SourceVersion } from "./sourceRegistry.js";

const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const reject = (): never => { throw new RegistryError("PDF review inputs changed or are invalid; refresh processing before review."); };

/** Load the committed snapshot, not a caller-authored inventory. Publication and
 * queue routing use this under the existing per-source OCR / registry locks.
 */
export async function loadPdfReviewState(root: string, source: string) {
  if (canonicalEvidenceSourcePath(source, await readProjectLayoutVersion(root)) !== source) reject();
  const registry = await readSourceRegistry(root), record = registry.sources[source], p = record?.lastProcessed;
  if (record?.format !== "pdf" || !p?.locationMapPath?.startsWith(".editorlm/processed/") || !p.parsedTextPath?.startsWith(".editorlm/processed/")) reject();
  const version = await currentSourceVersion(root, source, record!);
  if (version.sourceSha256 !== record!.sourceSha256 || version.sourceSha256 !== p.sourceSha256
    || version.canonicalTextSha256 !== p.canonicalTextSha256) reject();
  const mapPath = await safeProjectFile(root, p.locationMapPath), canonicalPath = await safeProjectFile(root, p.parsedTextPath);
  const bytes = await fs.readFile(mapPath), canonical = await fs.readFile(canonicalPath, "utf8");
  if (hash(bytes) !== p.locationMapSha256 || hash(canonical) !== version.canonicalTextSha256) reject();
  const map = JSON.parse(bytes.toString("utf8"));
  if (!validPageBounds(map) || map.format !== "pdf" || map.sourcePath !== source || map.parsedTextPath !== p.parsedTextPath
    || map.sourceSha256 !== version.sourceSha256 || map.canonicalTextSha256 !== version.canonicalTextSha256
    || !validPdfPageInventory(map.pdfInventory, version.sourceSha256) || map.pdfInventory.pageCount !== map.pageCount) reject();
  const lines = canonical.replace(/\n$/, "").split("\n"), canonicalPages = new Set<number>();
  const coverage = p.coverage;
  const currentCoverage = validCoverage(coverage, "pdf") && coverage.scope.kind === "whole"
    && coverage.sourceSha256 === version.sourceSha256 && coverage.canonicalTextSha256 === version.canonicalTextSha256
    && coverage.locationMapSha256 === p.locationMapSha256;
  for (const entry of map.entries) {
    if (!Number.isSafeInteger(entry.parsedTextLineStart) || !Number.isSafeInteger(entry.parsedTextLineEnd)
      || entry.parsedTextLineStart < 1 || entry.parsedTextLineEnd < entry.parsedTextLineStart || entry.parsedTextLineEnd > lines.length) reject();
    const match = /^page\[(\d+)\]$/.exec(entry.sourceLocation);
    if (match && !["pdf-appearance-review", "visual-review", "alternative-result"].includes(entry.kind)) canonicalPages.add(Number(match[1]));
    // A published, explicitly accepted text alternative can satisfy the text
    // obligation. Chart descriptions and document-level results cannot. Active
    // OCR obligations still override this set in projectPdfReview.
    if (match && entry.kind === "alternative-result" && currentCoverage
      && coverage.domains.some((domain: any) => domain.id === entry.provenance?.domain_id
        && domain.domain === "text" && domain.status === "reviewed" && domain.presence === "present"
        && domain.scanned) && p.coverageSubmissions?.[entry.provenance?.submissionId]) {
      canonicalPages.add(Number(match[1]));
    }
  }
  const decisions = map.pdfAppearanceReviews ?? {};
  const items = projectPdfReview(map.pdfInventory, canonicalPages, decisions);
  // A resolved visual decision must refer to the text actually published in
  // this immutable canonical generation. A draft decision is not completion.
  for (const row of items) {
    const decision = row.appearance.decision;
    const entries = map.entries.filter((entry: any) => entry.kind === "pdf-appearance-review" && entry.elementId === row.elementId);
    if (decision?.status === "reviewed") {
      if (entries.length !== 1) reject();
      const entry = entries[0];
      if (entry.sourceLocation !== row.sourceLocation || entry.textOrigin !== decision.textOrigin
        || lines.slice(entry.parsedTextLineStart - 1, entry.parsedTextLineEnd).join("\n") !== decision.text) reject();
    } else if (entries.length) reject();
  }
  if (map.entries.some((entry: any) => entry.kind === "pdf-appearance-review"
    && !items.some(row => row.elementId === entry.elementId))) reject();
  if (await fileSha256(mapPath) !== p.locationMapSha256 || await fileSha256(canonicalPath) !== version.canonicalTextSha256
    || await fileSha256(await safeProjectFile(root, source)) !== version.sourceSha256) reject();
  return { registry, record: record!, p, version, map, mapPath, canonicalPath, canonical, canonicalPages, items };
}

/** Internal publisher; the public review router must validate routing fields and
 * coordinate OCR under its per-source lock before exposing this operation. */
export async function publishPdfAppearance(root: string, source: string, request: {
  version: SourceVersion; locationMapSha256: string; decisions: PdfAppearanceDecision[];
}) {
  if (!request || Object.keys(request).some(k => !["version", "locationMapSha256", "decisions"].includes(k))
    || !Array.isArray(request.decisions) || !request.decisions.length || request.decisions.length > 50) reject();
  return withRegistryLock(root, async () => {
    const s = await loadPdfReviewState(root, source);
    assertCanonicalWriterAvailable(s.record!);
    if (!samePublicationVersion(request.version, s.version)
      || request.locationMapSha256 !== s.p.locationMapSha256) reject();
    const decisions = { ...(s.map.pdfAppearanceReviews ?? {}) }, seen = new Set<string>();
    const refreshing = request.decisions.some(decision => s.map.pdfInventory.pages.some((p: any) => p.elementId === decision.elementId && p.reviewNeedsRefresh));
    for (const decision of request.decisions) {
      const page = s.map.pdfInventory.pages.find((p: any) => p.elementId === decision?.elementId);
      if (!page || decision.status === "deferred" && (page.appearanceRequired || !page.vectorReviewSuggested) || seen.has(decision.elementId) || !validPdfAppearanceDecision(decision, page, s.version.sourceSha256)) reject();
      page.reviewNeedsRefresh = false;
      seen.add(decision.elementId); decisions[decision.elementId] = { ...decision,
        ...(decision.text !== undefined ? { text: decision.text.replace(/\r\n?/g, "\n") } : {}) };
    }
    if (!refreshing && JSON.stringify(decisions) === JSON.stringify(s.map.pdfAppearanceReviews ?? {})) {
      return { source, version: s.version, locationMapSha256: s.p.locationMapSha256, unchanged: true };
    }
    // Rebuild only our own review ranges. Retain subsequent coverage results,
    // OCR text and unrelated entries; never revert to an old extraction base.
    const originalLines = s.canonical.replace(/\n$/, "").split("\n"), removed = new Set<number>();
    for (const entry of s.map.entries.filter((e: any) => e.kind === "pdf-appearance-review")) {
      for (let line = entry.parsedTextLineStart; line <= entry.parsedTextLineEnd; line++) {
        if (removed.has(line)) reject();
        removed.add(line);
      }
    }
    const lines: string[] = [], translated = new Map<number, number>();
    originalLines.forEach((line, index) => {
      if (!removed.has(index + 1)) { lines.push(line); translated.set(index + 1, lines.length); }
    });
    const entries = s.map.entries.filter((e: any) => e.kind !== "pdf-appearance-review").map((entry: any) => {
      for (let line = entry.parsedTextLineStart; line <= entry.parsedTextLineEnd; line++) if (!translated.has(line)) reject();
      return { ...entry, parsedTextLineStart: translated.get(entry.parsedTextLineStart), parsedTextLineEnd: translated.get(entry.parsedTextLineEnd) };
    });
    for (const page of s.map.pdfInventory.pages) {
      const decision = decisions[page.elementId];
      if (decision?.status !== "reviewed") continue;
      lines.push("");
      const start = lines.length + 1;
      lines.push(...decision.text.split("\n"));
      entries.push({ kind: "pdf-appearance-review", elementId: page.elementId, sourceLocation: page.sourceLocation,
        pageNumber: page.pageNumber, textOrigin: decision.textOrigin, parsedTextLineStart: start, parsedTextLineEnd: lines.length });
    }
    const canonical = lines.join("\n") + "\n", canonicalSha = hash(canonical), id = randomUUID();
    const directory = path.dirname(s.mapPath), canonicalPath = path.join(directory, `parsed-text.${id}.txt`), mapPath = path.join(directory, `location-map.${id}.json`);
    const relative = (file: string) => path.relative(root, file).split(path.sep).join("/");
    const map = { ...s.map, entries, pdfAppearanceReviews: decisions, parsedTextPath: relative(canonicalPath), canonicalTextSha256: canonicalSha };
    const mapText = JSON.stringify(map, null, 2) + "\n", mapSha = hash(mapText);
    await fs.writeFile(canonicalPath, canonical, { encoding: "utf8", flag: "wx" });
    await fs.writeFile(mapPath, mapText, { encoding: "utf8", flag: "wx" });
    if (await fileSha256(await safeProjectFile(root, source)) !== s.version.sourceSha256
      || await fileSha256(s.mapPath) !== s.p.locationMapSha256 || await fileSha256(s.canonicalPath) !== s.version.canonicalTextSha256) reject();
    Object.assign(s.p, { parsedTextPath: relative(canonicalPath), locationMapPath: relative(mapPath),
      canonicalTextSha256: canonicalSha, locationMapSha256: mapSha, characterCount: canonical.length,
      lineCount: lines.length, estimatedTokenCount: Math.max(1, Math.ceil(canonical.length / 4)) });
    const requiredPages = s.map.pdfInventory.pages.filter((page: any) => page.appearanceRequired);
    const statuses = requiredPages.map((page: any) => page.reviewNeedsRefresh ? "pending" : decisions[page.elementId]?.status ?? "pending");
    s.p.visualCoverage = { sourceSha256: s.version.sourceSha256, canonicalTextSha256: canonicalSha, locationMapSha256: mapSha,
      occurrenceCount: statuses.length, resolvedCount: statuses.filter((status: string) => ["reviewed", "not_material"].includes(status)).length,
      pendingCount: statuses.filter((status: string) => status === "pending").length, unresolvedCount: statuses.filter((status: string) => status === "unresolved").length, inventoryScanComplete: s.map.pdfInventory.scanComplete };
    if (s.p.coverage?.sourceSha256 === s.version.sourceSha256) {
      const complete = s.map.pdfInventory.scanComplete && requiredPages.every((page: any) => !page.reviewNeedsRefresh && ["reviewed", "not_material"].includes(decisions[page.elementId]?.status));
      const retainDomain = (domain: any) => {
        if (!domain.canonicalRanges) return domain;
        const ranges: number[][] = [];
        for (const range of domain.canonicalRanges) {
          if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger)
            || range[0] < 1 || range[1] < range[0] || range[1] > originalLines.length) reject();
          for (let line = range[0]; line <= range[1]; line++) {
            if (!translated.has(line)) {
              const { canonicalRanges, basis, ...rest } = domain;
              return { ...rest, status: "pending", note: "Previously checked canonical text changed during PDF appearance publication; renew this domain's evidence." };
            }
          }
          ranges.push([translated.get(range[0])!, translated.get(range[1])!]);
        }
        return { ...domain, canonicalRanges: ranges };
      };
      s.p.coverage = { ...s.p.coverage, canonicalTextSha256: canonicalSha, locationMapSha256: mapSha,
        domains: s.p.coverage.domains.map((domain: any) => domain.id !== "appearance" ? retainDomain(domain) : {
          ...domain, status: !s.map.pdfInventory.scanComplete ? "pending" : !requiredPages.length ? "not_material" : complete ? "reviewed" : "pending", scanned: s.map.pdfInventory.scanComplete,
          presence: requiredPages.length ? "present" : s.map.pdfInventory.scanComplete ? "absent" : "unknown", occurrenceCount: requiredPages.length,
          capabilities: complete && requiredPages.length ? ["detect", "verify"] : ["detect"],
          basis: requiredPages.length ? "Explicit whole-physical-page appearance decisions with published visual text."
            : "No independent raster image review obligations; scan classification is not visual verification.",
          reviewSuggestionCount: s.map.pdfInventory.pages.filter((p: any) => p.vectorReviewSuggested && !["reviewed", "not_material"].includes(decisions[p.elementId]?.status)).length,
          reviewSuggestions: s.map.pdfInventory.pages.filter((page: any) => page.vectorReviewSuggested
            && !["reviewed", "not_material"].includes(decisions[page.elementId]?.status)).slice(0, 20).map((page: any) => ({
              pageNumber: page.pageNumber, sourceLocation: page.sourceLocation, deferred: decisions[page.elementId]?.status === "deferred",
              note: `Page ${page.pageNumber}: vector drawing, not reviewed`,
            })),
          note: "Transcription and attachment obligations remain independent of appearance review.",
        }) };
    }
    const refreshError = await saveSourceRegistry(root, s.registry);
    return { source, version: await currentSourceVersion(root, source, s.record), locationMapSha256: mapSha,
      ...(refreshError ? { refreshError } : {}) };
  });
}
