import { createHash } from "node:crypto";
import { validCoverage } from "./sourceCoverage.js";

export interface ReadingOrderWarning {
  pageNumber: number;
  lineStart: number;
  lineEnd: number;
  reason: string;
  startColumn?: number;
  length?: number;
}

/** Relative line numbers survive a change to the length of earlier pages. */
export function readingOrderWarnings(entry: Record<string, any>): ReadingOrderWarning[] {
  const issues = entry.pdfTextExtraction?.warnings;
  if (!Array.isArray(issues) || !Number.isSafeInteger(entry.pageNumber)) return [];
  return issues.flatMap(issue => {
    if (!issue || typeof issue.reason !== "string") return [];
    const line = Number.isSafeInteger(issue.line) && issue.line > 0
      ? entry.parsedTextLineStart + issue.line - 1 : undefined;
    return [{ pageNumber: entry.pageNumber, lineStart: line ?? entry.parsedTextLineStart,
      lineEnd: line ?? entry.parsedTextLineEnd, reason: issue.reason,
      ...(line && positive(issue.startColumn) && positive(issue.length)
        ? { startColumn: issue.startColumn, length: issue.length } : {}) }];
  });
}

export interface PdfTableCell {
  pageNumber: number;
  table: number;
  row: number;
  column: number;
  line: number;
  startColumn: number;
  value: string;
  headers: string[];
  rowHeader?: string;
  unit?: string;
  measurements?: Array<{ value: string; unit: string }>;
}

export interface PdfTableContext {
  tableCells?: PdfTableCell[];
  tableCellsTruncated?: true;
}

interface PdfCellRange {
  role: string;
  row: number;
  column: number;
  line: number;
  startColumn: number;
  length: number;
  headers?: number[];
  rowSpan?: number;
  columnSpan?: number;
  rowHeader?: number;
  unitCell?: number;
  measurements?: Array<{ length: number; unit: string }>;
  reason?: string;
  unit?: string;
}

function positive(value: number) { return Number.isSafeInteger(value) && value > 0; }

/** Resolve references only against the bound publication, never an old chunk
 * or a new extraction. Source text stays verbatim, associations are metadata.
 * Line and column coordinates are one-based, columns count UTF-16 code units. */
export function pdfTableContext(entries: ReadonlyArray<Record<string, any>>, lines: readonly string[],
  selected: (line: number, startColumn: number, length: number) => boolean, limit = 24,
  query?: string): PdfTableContext {
  const tableCells: PdfTableCell[] = [];
  let available = Math.min(3600, limit * 160);
  let limited = false;
  for (const entry of entries) {
    const tables = entry.pdfTextExtraction?.tables;
    if (entry.pdfTextExtraction?.version !== 2 || !Array.isArray(tables) || !positive(entry.pageNumber)
        || !positive(entry.parsedTextLineStart) || !positive(entry.parsedTextLineEnd)) continue;
    const lineOf = (cell: PdfCellRange) => entry.parsedTextLineStart + cell.line - 1;
    function literal(cell: PdfCellRange | undefined, role: string) {
      if (!cell || cell.role !== role || cell.reason || !positive(cell.row) || !positive(cell.column) || !positive(cell.line) ||
        !positive(cell.startColumn) || !positive(cell.length) || lineOf(cell) > entry.parsedTextLineEnd) return;
      const line = lines[lineOf(cell) - 1];
      const begin = cell.startColumn - 1;
      if (!line || begin + cell.length > line.length) return;
      const part = line.slice(begin, begin + cell.length);
      if (part.trim() && !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(part)) return part;
    }
    for (const [index, table] of tables.entries()) {
      if (!Array.isArray(table?.cells)) continue;
      const cells: PdfCellRange[] = table.cells;
      for (const cell of cells) {
        if (cell?.role !== "value" || cell.reason || (cell.rowSpan ?? 1) !== 1 || (cell.columnSpan ?? 1) !== 1
            || !positive(cell.line) || !positive(cell.startColumn) || !positive(cell.length)
            || !selected(lineOf(cell), cell.startColumn, cell.length)) continue;
        const value = literal(cell, "value");
        if (!value || !Array.isArray(cell.headers) || !cell.headers.length || cell.headers.length > 16) continue;
        // The path must descend through this column, including merged group
        // headings. A valid string at an unrelated cell is not a valid link.
        let nextRow = 1;
        const headers = cell.headers.map(i => {
          const h = Number.isSafeInteger(i) ? cells[i] : undefined;
          if (!h || h.row !== nextRow || !positive(h.rowSpan ?? 1) || !positive(h.columnSpan ?? 1)
              || h.column > cell.column || h.column + (h.columnSpan ?? 1) <= cell.column) return;
          nextRow += h.rowSpan ?? 1;
          if (nextRow <= cell.row) return literal(h, "column-header");
        });
        if (!headers.every((h): h is string => !!h)) continue;
        const sameRow = (i: number | undefined, role: string) => {
          const ref = i !== undefined && Number.isSafeInteger(i) ? cells[i] : undefined;
          if (ref && ref.column !== cell.column && (ref.columnSpan ?? 1) === 1 && ref.row >= nextRow
              && positive(ref.rowSpan ?? 1) && ref.row <= cell.row && ref.row + (ref.rowSpan ?? 1) > cell.row)
            return literal(ref, role);
        };
        const rowHeader = sameRow(cell.rowHeader, "row-header");
        if (cell.rowHeader !== undefined && !rowHeader) continue;
        const unitCell = sameRow(cell.unitCell, "unit");
        if (cell.unitCell !== undefined && !unitCell) continue;
        const text = [value, ...headers, rowHeader ?? "", unitCell ?? ""];
        if (query && !text.some(t => t.includes(query))) continue;
        const unit = cell.unit;
        if (unit !== undefined && (typeof unit !== "string" || !unit || !text.some(t => t.includes(unit)))) continue;
        if (unitCell !== undefined && !unit) continue;
        let measurements: PdfTableCell["measurements"];
        if (cell.measurements !== undefined) {
          if (unit || unitCell || !Array.isArray(cell.measurements)
              || cell.measurements.length < 2 || cell.measurements.length > 3) continue;
          measurements = [];
          let start = 0;
          for (const part of cell.measurements) {
            if (!part || !positive(part.length) || typeof part.unit !== "string" || !part.unit) break;
            const literal = value.slice(start, start + part.length);
            if (literal.length !== part.length || !literal.endsWith(part.unit)) break;
            measurements.push({ value: literal, unit: part.unit });
            start += part.length + 1;
          }
          if (measurements.length !== cell.measurements.length
              || measurements.map(m => m.value).join(" ") !== value) continue;
        }
        const size = text.reduce((n, t) => n + t.length, 0) + (measurements ? value.length : 0);
        if (tableCells.length >= limit || size > available) {
          limited = true;
          if (tableCells.length >= limit) break;
          continue;
        }
        available -= size;
        tableCells.push({ pageNumber: entry.pageNumber, table: index + 1, row: cell.row, column: cell.column,
          line: lineOf(cell), startColumn: cell.startColumn, value, headers,
          ...(rowHeader ? { rowHeader } : {}), ...(unit ? { unit } : {}), ...(measurements ? { measurements } : {}) });
      }
      if (limited && tableCells.length >= limit) break;
    }
    if (limited && tableCells.length >= limit) break;
  }
  return { ...(tableCells.length ? { tableCells } : {}), ...(limited ? { tableCellsTruncated: true } : {}) };
}

/** A dense page of unresolved cells must remain readable within the tool
 * budget. Coalesce by page and reason without dropping any affected line. */
export function compactReadingWarnings(warnings: ReadingOrderWarning[]): ReadingOrderWarning[] {
  if (warnings.length <= 16) return warnings;
  const groups = new Map<string, ReadingOrderWarning>();
  for (const { pageNumber, lineStart, lineEnd, reason } of warnings) {
    const key = pageNumber + "/" + reason;
    const existing = groups.get(key);
    groups.set(key, { pageNumber, reason, lineStart: Math.min(existing?.lineStart ?? lineStart, lineStart),
      lineEnd: Math.max(existing?.lineEnd ?? lineEnd, lineEnd) });
  }
  return [...groups.values()];
}

/** Page text includes accepted, bound transcription alternatives. Appearance descriptions have a separate role. */
export function canonicalPdfTextPages(entries: ReadonlyArray<Record<string, any>>, processed: Record<string, any>,
  version: { sourceSha256: string; canonicalTextSha256: string | null }): Set<number> {
  const pages = new Set<number>(), coverage = processed.coverage;
  const currentCoverage = validCoverage(coverage, "pdf") && coverage.scope.kind === "whole"
    && coverage.sourceSha256 === version.sourceSha256 && coverage.canonicalTextSha256 === version.canonicalTextSha256
    && coverage.locationMapSha256 === processed.locationMapSha256;
  for (const entry of entries) {
    const match = /^page\[(\d+)\]$/.exec(entry.sourceLocation);
    if (!match || ["pdf-appearance-review", "visual-review"].includes(entry.kind)) continue;
    if (entry.kind === "alternative-result" && !(currentCoverage && processed.coverageSubmissions?.[entry.provenance?.submissionId]
      && coverage.domains.some((d: any) => d.id === entry.provenance?.domain_id && d.domain === "text"
        && d.status === "reviewed" && d.presence === "present" && d.scanned))) continue;
    pages.add(Number(match[1]));
  }
  return pages;
}

/** Called with the current, validated physical-page inventory. */
export function nativePdfScansWithoutText(map: Record<string, any>, processed: Record<string, any>): number {
  if (processed.kind !== "pdf-extracted" || processed.ocrManifestPath) return 0;
  const pages = canonicalPdfTextPages(map.entries, processed, {
    sourceSha256: map.sourceSha256, canonicalTextSha256: map.canonicalTextSha256,
  });
  return map.pdfInventory.pages.filter((page: any) => page.scanPage && !pages.has(page.pageNumber)).length;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const object = (value: any): value is Record<string, any> => Boolean(value && typeof value === "object" && !Array.isArray(value));
export const pdfInventoryVersion = 4;
export function pdfInventoryNeedsContinuation(inventory: any): boolean {
  return !inventory.scanComplete || inventory.gaps.some((gap: any) => gap.reason === "attachment_scan_time_limit");
}
const ocrReasons = new Set(["empty-output", "character-noise", "low-confidence-rate", "azure-low-confidence", "azure-handwriting-low-confidence", "layout-association-review", "layout-overlap", "layout-column-order-review", "layout-merged-cells-review", "layout-image-alignment-review", "medication-status-review"]);

type Point = [number, number];
const area = (p: Point[]) => p.reduce((sum, a, i) => { const b = p[(i + 1) % p.length]!; return sum + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;
const polygon = (p: any): p is Point[] => Array.isArray(p) && p.length >= 3
  && p.every(v => Array.isArray(v) && v.length === 2 && v.every(n => typeof n === "number" && Number.isFinite(n)))
  && Math.abs(area(p)) > 1e-12;
function contains(boundary: Point[], points: Point[]): boolean {
  const oriented = area(boundary) < 0 ? [...boundary].reverse() : boundary;
  return oriented.every((a, i) => {
    const b = oriented[(i + 1) % oriented.length]!;
    return points.every(p => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
      >= -1e-7 * Math.hypot(b[0] - a[0], b[1] - a[1]));
  });
}
function validScanEvidence(page: any, images: any[]): boolean {
  const candidate = page.scanCandidateEvidence !== undefined;
  if (candidate && (page.scanStatus === "complete" || page.scanPage || page.scanEvidence !== undefined)) return false;
  if (!page.scanPage && !candidate) return page.scanEvidence === undefined;
  const proof = candidate ? page.scanCandidateEvidence : page.scanEvidence;
  if (!object(proof) || !Array.isArray(proof.maskElementIds) || typeof proof.baseElementId !== "string"
    || proof.maskElementIds.some((id: any) => typeof id !== "string")) return false;
  const ids = [proof.baseElementId, ...proof.maskElementIds];
  if (ids.length !== images.length || new Set(ids).size !== ids.length || images.some(image => !ids.includes(image.elementId)
    || image.regionStatus !== "known" || image.role !== (candidate ? "page_scan_candidate" : "page_scan") || !polygon(image.visiblePolygon))) return false;
  const base = images.find(image => image.elementId === proof.baseElementId);
  if (!base || !["absent", "false"].includes(base.imageMaskStatus)) return false;
  const p: Point[] = base.visiblePolygon, crop = page.cropBox;
  if (!Array.isArray(crop) || crop.length !== 4 || !crop.every(Number.isFinite) || crop[2] <= crop[0] || crop[3] <= crop[1]) return false;
  const cropPolygon: Point[] = [[crop[0], crop[1]], [crop[2], crop[1]], [crop[2], crop[3]], [crop[0], crop[3]]];
  if (!contains(cropPolygon, p) || !contains(p, p)) return false;
  const xs = p.map(v => v[0]), ys = p.map(v => v[1]);
  const coverage = [Math.abs(area(p)) / ((crop[2] - crop[0]) * (crop[3] - crop[1])),
    (Math.max(...xs) - Math.min(...xs)) / (crop[2] - crop[0]), (Math.max(...ys) - Math.min(...ys)) / (crop[3] - crop[1])];
  return coverage.every(value => value + 1e-12 >= .95) && images.every(image => image === base
    || image.imageMaskStatus === "true" && contains(image.visiblePolygon, image.visiblePolygon) && contains(p, image.visiblePolygon));
}

/** Physical identity is verified independently of any claimed visual decision. */
export function validPdfPageInventory(value: any, sourceSha256: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(sourceSha256) || !object(value) || ![3, pdfInventoryVersion].includes(value.inventoryVersion)
    || value.sourceSha256 !== sourceSha256 || value.inventoryVersion === 3 && value.scanComplete !== true
    || !Number.isSafeInteger(value.pageCount) || value.pageCount < 1 || value.pageCount > 10000
    || !Array.isArray(value.pages) || value.pages.length !== value.pageCount
    || !Array.isArray(value.images) || !Array.isArray(value.gaps)) return false;
  const v4 = value.inventoryVersion === 4;
  if (v4) {
    const complete = value.pages.every((p: any) => p?.scanStatus === "complete");
    const status = complete ? "complete" : value.pages.some((p: any) => p?.scanStatus !== "not_started") ? "partial" : "not_started";
    if (typeof value.scanComplete !== "boolean" || value.scanComplete !== complete || value.scanStatus !== status) return false;
  }
  const imageIds = new Set<string>();
  if (value.images.some((image: any) => {
    if (!object(image) || !Number.isSafeInteger(image.pageNumber) || image.pageNumber < 1 || image.pageNumber > value.pageCount
      || image.sourceLocation !== `page[${image.pageNumber}]` || typeof image.structuralPath !== "string"
      || !image.structuralPath.startsWith(`${image.sourceLocation}/`)
      || image.elementId !== `pdf-image-${hash(`${sourceSha256}:${image.structuralPath}`)}` || imageIds.has(image.elementId)
      || !["absent", "false", "true", "invalid"].includes(image.imageMaskStatus)
      || !["known", "unknown", "outside_crop"].includes(image.regionStatus)) return true;
    imageIds.add(image.elementId); return false;
  })) return false;
  return value.pages.every((page: any, index: number) => {
    const location = `page[${index + 1}]`;
    const images = value.images.filter((image: any) => image.pageNumber === index + 1 && image.regionStatus !== "outside_crop");
    const full = !v4 || page?.scanStatus === "complete";
    if (full && page?.scanCandidateEvidence !== undefined) return false;
    if (v4 && (!object(page) || !["complete", "partial", "not_started"].includes(page.scanStatus)
      || !Number.isSafeInteger(page.operationsSeen) || page.operationsSeen < 0
      || page.vectorPresence !== (page.vectorPaintOperations ? "present" : full ? "absent" : "unknown")
      || !full && page.scanPage
      || page.scanStatus === "not_started" && (images.length || page.operationsSeen || page.vectorPaintOperations || page.textShowingOperations))) return false;
    return object(page) && page.pageNumber === index + 1 && page.sourceLocation === location
      && page.elementId === `pdf-page-${hash(`${sourceSha256}:${location}`)}`
      && page.reviewScope === "whole_physical_page" && page.componentCoverage === "unknown"
      && typeof page.appearanceRequired === "boolean" && typeof page.scanPage === "boolean"
      && Number.isSafeInteger(page.imageCount) && page.imageCount >= 0
      && (!v4 || Number.isSafeInteger(page.textShowingOperations) && page.textShowingOperations >= 0)
      && Number.isSafeInteger(page.vectorPaintOperations) && page.vectorPaintOperations >= 0
      && page.vectorReviewSuggested === (page.vectorPaintOperations > 0)
      && page.appearanceStatus === (page.appearanceRequired ? "pending" : "not_required")
      && page.appearanceBasis === (!full ? "inventory_incomplete" : page.scanPage ? "page_scan_ocr_route" : page.imageCount ? "independent_raster_images" : "no_visual_components_detected")
      && page.appearanceRequired === (page.imageCount > 0 && !page.scanPage && page.scanCandidateEvidence === undefined)
      && page.imageCount === images.length && validScanEvidence(page, images)
      && [page.mediaBox, page.cropBox].every(box => Array.isArray(box) && box.length === 4
        && box.every(n => typeof n === "number" && Number.isFinite(n)) && box[0] < box[2] && box[1] < box[3])
      && Number.isSafeInteger(page.rotation) && page.rotation % 90 === 0;
  });
}

export type PdfAppearanceDecision = {
  sourceSha256: string;
  elementId: string;
  pageNumber: number;
  status: "reviewed" | "not_material" | "unresolved" | "deferred";
  note: string;
  basis?: string;
  reviewScope?: "whole_physical_page";
  text?: string;
  textOrigin?: "visual_description" | "visual_transcription";
};

export function validPdfAppearanceDecision(value: any, page: any, sourceSha256: string): value is PdfAppearanceDecision {
  const text = (v: any, max: number) => typeof v === "string" && !!v.trim() && v.length <= max;
  if (!object(value) || Object.keys(value).some(k => !["sourceSha256", "elementId", "pageNumber", "status", "note", "basis", "reviewScope", "text", "textOrigin"].includes(k))
    || value.sourceSha256 !== sourceSha256 || value.elementId !== page.elementId || value.pageNumber !== page.pageNumber
    || !["reviewed", "not_material", "unresolved", "deferred"].includes(value.status) || !text(value.note, 4000)) return false;
  if (value.status === "deferred" && !page.reviewNeedsRefresh && (page.appearanceRequired || !page.vectorReviewSuggested)) return false;
  if (["unresolved", "deferred"].includes(value.status)) return value.basis === undefined && value.reviewScope === undefined && value.text === undefined && value.textOrigin === undefined;
  if (!text(value.basis, 4000) || value.reviewScope !== "whole_physical_page") return false;
  return value.status === "not_material" ? value.text === undefined && value.textOrigin === undefined
    : text(value.text, 16000) && ["visual_description", "visual_transcription"].includes(value.textOrigin);
}

/** One physical row: OCR reasons, independent images, and optional vectors.
 * Scan classification is not a claim of visual review. This projection is
 * read-only: pending/unresolved/history are derived, never persisted by a read.
 */
export function projectPdfReview(inventory: any, canonicalPages: ReadonlySet<number>, appearance: Partial<Record<string, PdfAppearanceDecision>>,
  ocr?: { sourceSha256: string; pages: Array<{ page: number; mode: string; ocrReviewReasons?: string[] }>; queued: ReadonlySet<string>; corrections: ReadonlyMap<string, any> }) {
  const fail = (detail = "PDF page inventory, source identity or review state is inconsistent."): never => {
    throw Object.assign(new Error(`Invalid PDF review state. ${detail} Preserve the source and saved review evidence; report this diagnostic to the EditorLM operator.`),
      { code: "pdf_review_state_invalid", publicMessage: true });
  };
  if (!validPdfPageInventory(inventory, inventory?.sourceSha256)) fail("The saved PDF page inventory fails structural validation.");
  if ([...canonicalPages].some(page => !Number.isSafeInteger(page) || page < 1 || page > inventory.pageCount)) fail();
  const ids = new Set<string>(inventory.pages.map((p: any) => p.elementId));
  if (!object(appearance) || Object.keys(appearance).some(id => !ids.has(id))) fail();
  const modes = new Map<number, string>();
  const reasons = new Map<number, string[]>();
  if (ocr) {
    if (ocr.sourceSha256 !== inventory.sourceSha256) fail("OCR and PDF inventory belong to different source versions.");
    if (ocr.pages.length !== inventory.pageCount) fail("OCR and PDF inventory have different physical page counts.");
    for (const page of ocr.pages) {
      if (!Number.isSafeInteger(page.page) || page.page < 1 || page.page > inventory.pageCount
        || modes.has(page.page) || !["selectable", "ocr", "agent-vision"].includes(page.mode)) fail();
      modes.set(page.page, page.mode);
      if (page.mode === "ocr") {
        if (!Array.isArray(page.ocrReviewReasons)) fail(`Page ${page.page}: OCR review reasons are missing or malformed.`);
        for (const reason of page.ocrReviewReasons!) if (!ocrReasons.has(reason)) {
          const label = typeof reason === "string" && /^[a-z][a-z0-9-]{0,79}$/.test(reason) ? reason : "invalid reason value";
          fail(`Page ${page.page}: unsupported OCR review reason (${label}). The OCR producer and review reader must support the same reasons.`);
        }
        reasons.set(page.page, page.ocrReviewReasons!);
        const id = `page-${String(page.page).padStart(4, "0")}`;
        if (page.ocrReviewReasons!.length && !ocr.queued.has(id) && !ocr.corrections.has(id)) fail(`Page ${page.page}: required OCR review is absent from both the queue and saved decisions.`);
        if (!page.ocrReviewReasons!.length && ocr.queued.has(id)) fail(`Page ${page.page}: OCR queue item has no recorded review reason.`);
      }
    }
    for (const id of new Set([...ocr.queued, ...ocr.corrections.keys()])) {
      const match = /^page-(\d{4,5})$/.exec(id);
      const page = match ? Number(match[1]) : 0;
      if (!modes.has(page) || id !== `page-${String(page).padStart(4, "0")}` || ocr.queued.has(id) && modes.get(page) === "selectable") fail();
    }
  }
  return (inventory.pages as Array<any>).map(page => {
    const itemId = `page-${String(page.pageNumber).padStart(4, "0")}`;
    const mode = modes.get(page.pageNumber), correction = ocr?.corrections.get(itemId);
    let transcription = canonicalPages.has(page.pageNumber) ? "published" : "requires_processing";
    if (correction) {
      if (!["confirmed", "corrected", "unresolved"].includes(correction.status)) fail();
      if (correction.status === "corrected" && (typeof correction.reviewedText !== "string" || !correction.reviewedText.trim())) fail();
      if (correction.status === "unresolved" && (typeof correction.note !== "string" || !correction.note.trim())) fail();
      transcription = correction.status === "unresolved" ? "unresolved"
        : correction.status === "confirmed" && mode !== "ocr" ? "pending" : "reviewed";
    } else if (ocr?.queued.has(itemId)) transcription = "pending";
    else if (mode === "ocr") transcription = canonicalPages.has(page.pageNumber) ? "published" : "extracted";
    else if (mode === "agent-vision") fail();
    const decision = appearance[page.elementId];
    if (decision && !validPdfAppearanceDecision(decision, page, inventory.sourceSha256)) fail();
    const visual = page.reviewNeedsRefresh ? "pending" : decision?.status ?? (page.appearanceRequired ? "pending" : "not_required");
    const suggested = !decision && page.vectorReviewSuggested && !page.appearanceRequired;
    const statuses = [transcription, visual];
    const status = statuses.some(s => s === "pending" || s === "requires_processing") ? "pending"
      : statuses.includes("unresolved") ? "unresolved" : visual === "deferred" ? "deferred" : suggested ? "suggested" : "resolved";
    return { itemId, page: page.pageNumber, sourceLocation: page.sourceLocation, elementId: page.elementId,
      sourceSha256: inventory.sourceSha256, inventoryStatus: page.scanStatus ?? "complete", ...(mode ? { mode } : {}), status,
      ...(correction?.agentInitiated ? { agentInitiated: true, decisionHash: correction.decisionHash } : {}),
      ...((transcription === "unresolved" || visual === "unresolved") ? {
        note: [transcription === "unresolved" ? correction?.note : undefined, visual === "unresolved" ? decision?.note : undefined].filter(Boolean).join("; "),
        hasReviewedText: Boolean(correction?.reviewedText?.trim() || decision?.text?.trim()),
      } : {}),
      hasReviewItem: Boolean(decision || correction || reasons.get(page.pageNumber)?.length || page.appearanceRequired
        || page.vectorReviewSuggested || ["pending", "requires_processing", "unresolved"].includes(transcription)),
      transcription: { status: transcription, reviewReasons: reasons.get(page.pageNumber) ?? [] },
      appearance: { status: visual, required: page.appearanceRequired, basis: page.appearanceBasis,
        ...(page.vectorReviewSuggested ? { suggestion: { kind: "vector_drawing", sourceLocation: page.sourceLocation,
          deferred: decision?.status === "deferred",
          note: `Page ${page.pageNumber}: vector drawing, ${decision && ["reviewed", "not_material"].includes(decision.status) ? "reviewed" : "not reviewed"}` } } : {}),
        ...(decision ? { decision } : {}) } };
  });
}

/** Registry summaries carry binding and counts; full maps are validated by readers. */
export function validPdfInventoryBinding(record: any): boolean {
  const p = record?.lastProcessed, c = p?.visualCoverage;
  return record?.format === "pdf" && [3, 4].includes(p?.pdfInventoryVersion) && object(c)
    && c.sourceSha256 === record.sourceSha256 && c.canonicalTextSha256 === p.canonicalTextSha256
    && c.locationMapSha256 === p.locationMapSha256 && /^[a-f0-9]{64}$/.test(c.locationMapSha256 ?? "")
    && [c.occurrenceCount, c.resolvedCount, c.pendingCount, c.unresolvedCount].every(n => Number.isSafeInteger(n) && n >= 0)
    && c.resolvedCount + c.pendingCount + c.unresolvedCount === c.occurrenceCount
    && (p.pdfInventoryVersion === 3 || typeof c.inventoryScanComplete === "boolean");
}
