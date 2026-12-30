import { ProjectBoundary } from "../shared/projectBoundary.js";
import { nativePdfScansWithoutText, validPdfPageInventory } from "../shared/pdfReview.js";
import { sourceRevision, type SourceLifecycle } from "../shared/sourceState.js";
import { validateLinkedImageEvidence, validateRetainedVisualEvidence } from "./retainedVisualEvidence.js";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { presentationSlideCount, validPageBounds } from "../shared/locationMap.js";
import { isDirectTextSourcePath } from "../shared/sourceFormats.js";
import { textLines } from "../shared/textLines.js";
import { coverageDomainComplete } from "../shared/sourceCoverage.js";
import { fileSha256, readSourceRegistry, safeProjectFile, sourceVersionMismatch, type RegistryRecord } from "./sourceRegistry.js";

class SourceTextError extends Error {
  readonly code = "source_text_rejected";
  readonly publicMessage = true;
}
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Committed text and original locations are usable independently of review and aggregate completion. This function never writes readiness. */
// Read bytes once: the returned text and map must describe precisely this snapshot.
export async function inspectCanonicalTextReadiness(root: string, source: string, registeredRecord?: RegistryRecord) {
  source = source.normalize("NFC");
  const record = registeredRecord ?? (await readSourceRegistry(root)).sources[source];
  if (!record) throw new SourceTextError("Source is not registered.");
  if (await new ProjectBoundary(root).excludes(source)) throw new SourceTextError("Source is outside the current project.");
  if (record.relocationRecovery?.canonical) throw new SourceTextError("The source identity is retained, but canonical artifacts need recovery. Re-extract the registered original or resume its OCR; do not repair managed artifacts manually.");
  const processed = record.lastProcessed;
  if (!processed?.canonicalTextSha256) throw new SourceTextError("Canonical text is unavailable; process the approved source first.");
  const canonical = processed?.parsedTextPath ?? (isDirectTextSourcePath(source) ? source : undefined);
  if (!canonical) throw new SourceTextError("Canonical text is unavailable; process the approved source first.");
  const bytes = await fs.readFile(await safeProjectFile(root, canonical));
  const canonicalHash = hash(bytes);
  const version = { ...sourceRevision(record as RegistryRecord & SourceLifecycle), sourceSha256: canonical === source ? canonicalHash : await fileSha256(await safeProjectFile(root, source)), canonicalTextSha256: canonicalHash };
  if (sourceVersionMismatch(record, version)) {
    throw new SourceTextError("Source text version changed. Call editorlm_get_source_processing_status with source. If the original changed, wait for EditorLM automatic registration; reopen the project folder if registration remains pending. For converted sources, process the changed approved source with editorlm_extract_source or editorlm_start_source_ocr. Never edit canonical files manually.");
  }
  const text = bytes.toString("utf8");
  if (text.includes("\0")) throw new SourceTextError("Canonical text contains binary data.");
  const lines = textLines(text);
  let entries: Array<{sourceLocation: string; parsedTextLineStart: number; parsedTextLineEnd: number; [key: string]: any}> = [];
  let officeOccurrences: any[] | undefined;
  let pendingPdfImages: number | undefined;
  let slideCount: number | undefined;
  let scansWithoutText = 0;
  let pdfInventoryComplete = false;
  if (processed?.locationMapPath) {
    const mapBytes = await fs.readFile(await safeProjectFile(root, processed.locationMapPath));
    let map;
    try { map = JSON.parse(mapBytes.toString("utf8")); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; throw new SourceTextError("Invalid canonical location map."); }
    if (hash(mapBytes) !== processed.locationMapSha256 || map.sourcePath !== source
      || map.canonicalTextSha256 !== version.canonicalTextSha256 || map.sourceSha256 !== version.sourceSha256
      || !validPageBounds(map)) throw new SourceTextError("Location map does not match canonical text version.");
    entries = map.entries;
    if (record.format === "pptx") slideCount = presentationSlideCount(map);
    if (record.format === "pdf" && validPdfPageInventory(map.pdfInventory, version.sourceSha256)) {
      pdfInventoryComplete = map.pdfInventory.scanComplete;
      pendingPdfImages = map.pdfInventory.pages.filter((page: any) => page.appearanceRequired
        && (page.reviewNeedsRefresh || !["reviewed", "not_material"].includes(map.pdfAppearanceReviews?.[page.elementId]?.status))).length;
      if (!record.ocrPending) scansWithoutText = nativePdfScansWithoutText(map, processed);
    }
    if (record.format === "docx" || processed.sourceContainer === "xlsx") officeOccurrences = map.visualAssets?.flatMap((asset: any) => asset.occurrences);
    if (entries.some(e => typeof e.sourceLocation !== "string" || !Number.isInteger(e.parsedTextLineStart)
      || !Number.isInteger(e.parsedTextLineEnd) || e.parsedTextLineStart < 1 || e.parsedTextLineEnd < e.parsedTextLineStart
      || e.parsedTextLineEnd > lines.length)) throw new SourceTextError("Invalid location map boundaries.");
  }
  if (!processed?.locationMapPath && !isDirectTextSourcePath(source)) throw new SourceTextError("Converted source has no canonical location map.");
  const linkedImages: any[] | undefined = record.format === "markdown" && processed.markdownImageInventory?.sourceSha256 === version.sourceSha256
    ? processed.markdownImageInventory.domains : ["html", "rtf", "email"].includes(record.format) ? processed.coverage?.domains?.filter((d: any) => d.visualKind === "linked-image" || ["img", "image", "input"].includes(d.objectType)) : undefined;
  const pendingLinkedImages: string[] = [];
  if (linkedImages) for (const item of linkedImages) {
    const decision = processed.coverage?.domains?.find((d: any) => d.id === item.id);
    if (!["reviewed", "not_material"].includes(decision?.status)) { pendingLinkedImages.push(item.id); continue; }
    try { await validateLinkedImageEvidence(root, record, item.id); }
    catch { pendingLinkedImages.push(item.id); }
  }
  const unverifiedVisualItems: Array<{ elementId: string; sourceLocation: string; status: string; verification: string }> = [];
  if (officeOccurrences) {
    for (const item of officeOccurrences) {
      let status = item.review?.status ?? "pending", verification = "not_reviewed";
      if (["reviewed", "not_material"].includes(status)) {
        try { await validateRetainedVisualEvidence(root, item.review.mapping, item, version.sourceSha256); verification = "agent_reviewed"; }
        catch { status = "unresolved"; verification = "evidence_unavailable"; }
      }
      if (verification !== "agent_reviewed") unverifiedVisualItems.push({ elementId: item.elementId, sourceLocation: item.sourceLocation, status, verification });
      entries = entries.map(entry => entry.elementId === item.elementId && entry.kind === "visual-review"
        ? { ...entry, reviewStatus: status, verification } : entry);
    }
  }
  const reviewState = {
    verification: "not_assessed" as const,
    ocrReviewStatus: processed?.ocrReviewStatus ?? record.ocrPending?.reviewStatus ?? null,
    pendingOcrPages: processed?.ocrReviewPendingCount ?? 0,
    ...(scansWithoutText ? { scansWithoutText } : {}),
    unresolvedOcrPages: processed?.ocrUnresolvedCount ?? 0,
    pendingVisualItems: record.format === "pdf" && !pdfInventoryComplete ? null : officeOccurrences ? unverifiedVisualItems.length : linkedImages ? pendingLinkedImages.length : pendingPdfImages
      ?? (processed?.visualCoverage ? (processed.visualCoverage.pendingCount ?? 0) + (processed.visualCoverage.unresolvedCount ?? 0) : null),
    ...(record.format === "pdf" ? { knownPendingVisualItems: pendingPdfImages ?? 0, inventoryScanComplete: pdfInventoryComplete } : {}),
    ...(officeOccurrences ? { unverifiedVisualItems } : {}),
    pendingDomains: [...new Set([...(processed?.coverage?.domains ?? []).filter((domain: any) => !coverageDomainComplete(domain, record.format))
      .map((domain: any) => domain.id), ...pendingLinkedImages, ...unverifiedVisualItems.map(item => item.elementId)])],
  };
  return { record, version, lines, entries, slideCount, text, canonicalTextPath: canonical, usableText: Boolean(text.trim()), reviewState };
}
