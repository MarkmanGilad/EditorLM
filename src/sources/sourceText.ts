import { compactReadingWarnings, pdfTableContext, readingOrderWarnings, type ReadingOrderWarning } from "../shared/pdfReview.js";
import { ensureProjectIdentity } from "../usage/projectIdentity.js";
import { currentDocxPageView, wordPageLimitation } from "./docxPageView.js";
import { assertCanonicalWriterAvailable } from "./sourceRegistry.js";
import { inspectCanonicalTextReadiness } from "./canonicalTextReadiness.js";
import { buildPdfPageLink } from "../integrations/pdfPageNavigation.js";
import { buildSlideLink } from "./slideEvidenceLink.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { isDirectTextSourcePath, isMediaSourcePath } from "../shared/sourceFormats.js";
import { buildMediaRangeLink, transcriptLineLinks } from "../transcription/mediaLink.js";
import { parseTimeLocation } from "../transcription/transcriptModel.js";
import { textLines } from "../shared/textLines.js";
import { responseFitsBudget } from "../shared/responseBudget.js";
import { currentSourceVersion, readSourceRegistry, safeProjectFile, sameVersion, samePublicationVersion, saveSourceRegistry, sourceVersionMismatch, withRegistryLock, type SourceVersion } from "./sourceRegistry.js";

export interface SourceTextRequest {
  line_start?: number; line_end?: number; location?: string; location_end?: string;
  query?: string; context_lines?: number; max_chars?: number; max_lines?: number;
  // Retained only for programmatic callers during the transition; the MCP
  // schema intentionally no longer exposes it.
  numbered?: boolean; version?: SourceVersion; start_column?: number; cursor_line?: number;
}
export type SourceLineRange = number | { start: number; end: number };
export type SourceLineMetadataDetail = "full" | "links";
export interface SourceLineMetadataRequest { version: SourceVersion; line_ranges: SourceLineRange[]; detail?: SourceLineMetadataDetail; }
const hash = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
class SourceTextError extends Error {
  readonly code = "source_text_rejected";
  readonly publicMessage = true;
}
function integer(value: number | undefined, fallback: number, field: string, min = 1): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result)) throw new SourceTextError(`${field} must be an integer.`);
  if (result < min) throw new SourceTextError(`${field}: minimum is ${min}.`);
  return result;
}

type MappingEntry = { sourceLocation: string; parsedTextLineStart: number; parsedTextLineEnd: number; [key: string]: any };

function localCitationProject(root: string) {
  return process.env.EDITORLM_DESKTOP_RUNTIME ? ensureProjectIdentity(root).id : undefined;
}

export function mappedSourceLink(projectId: string | undefined, source: string, version: SourceVersion, entry: MappingEntry, line: number, slideCount?: number): string {
  if (slideCount && /\.pptx$/i.test(source) && entry.unitKind === "slide" && entry.unitIndex <= slideCount) {
    return buildSlideLink({ sourceId: version.sourceId!, versionId: version.versionId!, canonicalRevision: version.canonicalRevision!,
      slide: entry.unitIndex, line }, projectId);
  }
  const time = parseTimeLocation(entry.sourceLocation);
  if (time && isMediaSourcePath(source)) return buildMediaRangeLink({ sourceId: version.sourceId!, versionId: version.versionId! }, time.startMs, time.endMs, projectId);
  return source.toLowerCase().endsWith(".pdf") && /^page\[\d+\]$/.test(entry.sourceLocation)
    ? buildPdfPageLink(source, Number(entry.sourceLocation.slice(5, -1)), { sourceId: version.sourceId!, versionId: version.versionId!, canonicalRevision: version.canonicalRevision! }, projectId)
    : source;
}

function compactReviewState(reviewState: Record<string, any>) {
  const { unverifiedVisualItems, pendingDomains, ...compact } = reviewState;
  return { ...compact, pendingDomainCount: Array.isArray(pendingDomains) ? pendingDomains.length : 0 };
}

function rangesFromLines(lines: Iterable<number>): Array<{ start: number; end: number }> {
  const ordered = [...lines].sort((a, b) => a - b);
  const ranges: Array<{ start: number; end: number }> = [];
  for (const line of ordered) {
    const last = ranges.at(-1);
    if (last && line === last.end + 1) last.end = line;
    else ranges.push({ start: line, end: line });
  }
  return ranges;
}

function mappingLocation(projectId: string | undefined, source: string, version: SourceVersion, entry: MappingEntry, requestedLines: Iterable<number>, slideCount?: number,
  detail: SourceLineMetadataDetail = "full", entryWarnings = readingOrderWarnings(entry)) {
  const requestedRanges = rangesFromLines(requestedLines);
  const warnings = entryWarnings.filter(issue => requestedRanges.some(r => r.start <= issue.lineEnd && r.end >= issue.lineStart));
  const location = {
    requestedRanges, sourceLocation: entry.sourceLocation,
    ...(warnings.length ? { readingOrderWarnings: compactReadingWarnings(warnings) } : {}),
    link: mappedSourceLink(projectId, source, version, entry, requestedRanges[0]!.start, slideCount),
  };
  if (detail === "links") return location;
  return {
    ...location,
    parsedTextLineStart: entry.parsedTextLineStart, parsedTextLineEnd: entry.parsedTextLineEnd,
    ...(entry.pdfTextExtraction ? { pdfTextExtraction: { version: entry.pdfTextExtraction.version, method: entry.pdfTextExtraction.method } } : {}),
    ...(entry.kind ? { kind: entry.kind } : {}), ...(entry.textOrigin ? { textOrigin: entry.textOrigin } : {}),
    ...(entry.verification ? { verification: entry.verification } : {}), ...(entry.reviewStatus ? { reviewStatus: entry.reviewStatus } : {}),
    ...(entry.visualReviewStatus ? { visualReviewStatus: entry.visualReviewStatus } : {}),
    ...(entry.ocrReviewReasons ? { ocrReviewReasons: entry.ocrReviewReasons } : {}), ...(entry.ocrReviewItem ? { ocrReviewItem: entry.ocrReviewItem } : {}),
    ...(entry.unitKind ? { unitKind: entry.unitKind, unitIndex: entry.unitIndex, elementId: entry.elementId,
      ...(entry.outputIndex ? { outputIndex: entry.outputIndex } : {}), ...(entry.cellId ? { cellId: entry.cellId } : {}),
      ...(entry.sourcePart ? { sourcePart: entry.sourcePart, structuralPath: entry.structuralPath, story: entry.story } : {}) } : {}),
  };
}

function sourceWideQualification(record: any): string | undefined {
  if (record.lastProcessed?.textOrigin === "user_supplied_unverified") return "The complete canonical text was supplied by the user and was not visually verified against the original.";
  if (record.supersededCorrection) return "This canonical text is a retained correction whose original source has since changed.";
  return undefined;
}

function lineNeedsQualification(entry: MappingEntry | undefined): boolean {
  if (!entry || !entry.kind) return Boolean(entry);
  if (entry.kind === "alternative-result" && entry.textOrigin === "agent_alternative") return false;
  if (entry.textOrigin === "mime_decoded" && ["email-header", "email-body", "email-attachment-label"].includes(entry.kind)) return false;
  if (entry.visualReviewStatus === "deferred") return false;
  if (entry.kind === "visual-review") return entry.verification !== "agent_reviewed";
  if (["pdf-appearance-review", "embedded_image"].includes(entry.kind)) return false;
  if (entry.visualReviewStatus && !["reviewed", "not_material", "complete"].includes(entry.visualReviewStatus)) return true;
  if (["ocr-high-confidence", "ocr-reviewed-confirmed", "ocr-reviewed-corrected", "agent-vision-transcribed"].includes(entry.kind)) return false;
  if (entry.kind && /(ocr|vision)/i.test(entry.kind)) return !["agent_reviewed", "original_verified", "verified"].includes(entry.verification);
  if (["pdf-selectable", "pdf-page", "metadata-recorded", "text-validated", "direct-text-corrected", "cell", "text", "document", "paragraph", "inline", "xobject", "heading", "list", "blockquote", "code", "pre"].includes(entry.kind)) return false;
  if (/^(?:pdf|docx|pptx|xlsx|csv|markdown|rtf|html|notebook)-extracted$/.test(entry.kind) || /^h[1-6]$/.test(entry.kind)) return false;
  return true;
}

function prefixFor(line: number, column: number, qualified: boolean): string {
  return `[${line}${column > 1 ? `:${column}` : ""}${qualified ? "?" : ""}] `;
}

function normaliseLineRanges(value: unknown, maxCoverage: number): Array<{ start: number; end: number }> {
  if (!Array.isArray(value) || !value.length || value.length > 20) throw new SourceTextError("line_ranges must contain 1–20 line numbers or ranges.");
  const ranges = value.map((item): { start: number; end: number } => {
    if (Number.isSafeInteger(item) && (item as number) > 0) return { start: item as number, end: item as number };
    if (item && typeof item === "object" && Number.isSafeInteger((item as any).start) && Number.isSafeInteger((item as any).end)
      && (item as any).start > 0 && (item as any).end >= (item as any).start) return { start: (item as any).start, end: (item as any).end };
    throw new SourceTextError("Each line range must be a positive line number or { start, end } with start no greater than end.");
  }).sort((a, b) => a.start - b.start || a.end - b.end);
  const normalized: Array<{ start: number; end: number }> = [];
  for (const range of ranges) {
    const previous = normalized.at(-1);
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else normalized.push({ ...range });
  }
  const coverage = normalized.reduce((sum, range) => sum + range.end - range.start + 1, 0);
  if (coverage > maxCoverage) throw new SourceTextError(`Requested coverage is ${coverage.toLocaleString("en-US")} lines; the maximum is ${maxCoverage}${maxCoverage === 100 ? ' because versionStatus is "changed"; refresh the relied-on reading instead of retrieving more lines.' : ' per request. Split the ranges into several requests, or request passage endpoints only.'}`);
  return normalized;
}

function metadataDetail(value: unknown): SourceLineMetadataDetail {
  if (value === undefined || value === "full" || value === "links") return value ?? "full";
  throw new SourceTextError("detail must be full or links.");
}

export async function readSourceText(root: string, source: string, request: SourceTextRequest = {}): Promise<{ lines: Array<{ line: number; column: number; text: string; match: boolean; locations: unknown[] }>; reviewState: any; [key: string]: any }> {
  source = source.normalize("NFC");
  const { record, version, lines, entries, reviewState, slideCount } = await inspectCanonicalTextReadiness(root, source);
  if (request.version && !samePublicationVersion(request.version, version)) throw new SourceTextError("Source text version changed; restart the reading against the current version.");
  let start = integer(request.line_start, 1, "line_start");
  const requestedEnd = integer(request.line_end, Math.max(1, lines.length), "line_end");
  if (request.line_end !== undefined && requestedEnd < start) throw new SourceTextError("line_end must be at least line_start.");
  let end = Math.min(requestedEnd, lines.length);
  if (request.location_end && !request.location) throw new SourceTextError("location_end requires location.");
  if (request.location) {
    if (!entries.length) throw new SourceTextError("Source location lookup unavailable: this source has no conversion map. Use canonical line numbers.");
    const first = entries.filter(e => e.sourceLocation === request.location);
    const last = entries.filter(e => e.sourceLocation === (request.location_end ?? request.location));
    if (!first.length || !last.length) throw new SourceTextError("Exact source location was not found; approximate matching is not supported.");
    start = Math.max(start, Math.min(...first.map(e => e.parsedTextLineStart)));
    end = Math.min(end, Math.max(...last.map(e => e.parsedTextLineEnd)));
  }
  if (start > end && !(lines.length === 0 && start === 1)) throw new SourceTextError("Source text range is outside the selected source or location.");
  const maxChars = Math.min(integer(request.max_chars, 20000, "max_chars", 1000), 40000), maxLines = Math.min(integer(request.max_lines, 300, "max_lines"), 1000);
  const appliedLimits = { ...(request.max_chars !== undefined && request.max_chars > maxChars ? { max_chars: maxChars } : {}), ...(request.max_lines !== undefined && request.max_lines > maxLines ? { max_lines: maxLines } : {}) };
  const column = integer(request.start_column, 1, "start_column");
  const cursor = integer(request.cursor_line, start, "cursor_line");
  const context = request.context_lines ?? 2;
  if (!Number.isInteger(context) || context < 0 || context > 10) throw new SourceTextError("context_lines must be between 0 and 10.");
  if (request.query !== undefined && (typeof request.query !== "string" || !request.query.length || request.query.length > 500)) throw new SourceTextError("Search requires a literal query of 1–500 characters.");
  const matches: number[] = [];
  const selected = new Set<number>();
  for (let n = start; n <= end; n++) {
    if (request.query === undefined) selected.add(n);
    else if (lines[n - 1]!.includes(request.query)) {
      matches.push(n);
      for (let c = Math.max(start, n - context); c <= Math.min(end, n + context); c++) selected.add(c);
    }
  }
  const selectedLines = [...selected].sort((a, b) => a - b).filter(n => n >= cursor);
  const body: string[] = [];
  const returned: number[] = [];
  const returnedSegments = new Map<number, { column: number; length: number }>();
  let next: { line_start: number; start_column: number } | null = null;
  const qualification = sourceWideQualification(record);
  const warnings = new Map<string, ReadingOrderWarning>();
  const warningCache = new Map<MappingEntry, ReadingOrderWarning[]>();
  const warningsFor = (entry: MappingEntry) => {
    if (!warningCache.has(entry)) warningCache.set(entry, readingOrderWarnings(entry));
    return warningCache.get(entry)!;
  };
  const resultFor = (text: string, truncated: boolean, continuation: unknown) => ({
    source, version, totalLines: lines.length, range: { start, end }, rangeClipped: request.line_end !== undefined && requestedEnd > end,
    ...(Object.keys(appliedLimits).length ? { appliedLimits } : {}),
    returned: returned.length ? { line_start: returned[0], line_end: returned.at(-1), lineCount: returned.length } : { line_start: null, line_end: null, lineCount: 0 },
    ...(request.query === undefined ? {} : { matches }), text, reviewState: compactReviewState(reviewState),
    textOrigin: record.lastProcessed?.textOrigin ?? (entries.length ? "mapped_per_location" : "original"),
    ...(record.supersededCorrection ? { supersededCorrection: record.supersededCorrection } : {}),
    ...(qualification ? { qualification: { scope: "all", message: qualification } } : {}),
    ...(warnings.size ? { readingOrderWarnings: compactReadingWarnings([...warnings.values()]),
      readingOrderNote: "Check the marked passages against the original page before quoting or associating a value with a header." } : {}),
    legend: "[line] marks canonical text; ? marks a passage requiring qualification.",
    limitation: entries.length ? "Use editorlm_get_source_line_metadata with this version and the cited line range for exact source locations." : "No conversion map; line numbers refer only to canonical text.",
    truncated, continuation,
  });
  for (const n of selectedLines) {
    const offset = n === cursor ? column - 1 : 0;
    if (offset > lines[n - 1]!.length) throw new SourceTextError("start_column exceeds the line length.");
    if (returned.length >= maxLines || body.join("\n").length >= maxChars) { next = { line_start: n, start_column: offset + 1 }; break; }
    const raw = lines[n - 1]!.slice(offset);
    const entry = entries.find(e => e.parsedTextLineStart <= n && e.parsedTextLineEnd >= n);
    const issues = entry ? warningsFor(entry).filter(w => w.lineStart <= n && n <= w.lineEnd) : [];
    const addedWarnings: string[] = [];
    // Direct extraction flattens a page to a single line. A continuation
    // must carry only qualifications that intersect its own UTF-16 slice.
    function markSegment(size: number) {
      for (const key of addedWarnings) warnings.delete(key);
      addedWarnings.length = 0;
      let marked = false;
      for (const issue of issues) {
        if (issue.startColumn && issue.length && (issue.startColumn + issue.length <= offset + 1
            || issue.startColumn > offset + size)) continue;
        marked = true;
        const key = JSON.stringify(issue);
        if (!warnings.has(key)) { warnings.set(key, issue); addedWarnings.push(key); }
      }
      return prefixFor(n, offset + 1, !qualification && (marked || lineNeedsQualification(entry)));
    }
    const space = maxChars - body.join("\n").length - (body.length ? 1 : 0);
    let length = Math.min(raw.length, Math.max(0, space - prefixFor(n, offset + 1, false).length));
    let prefix = markSegment(length);
    const fits = () => responseFitsBudget(resultFor([...body, prefix + raw.slice(0, length)].join("\n"), length < raw.length, { ...request, cursor_line: n, start_column: offset + length + 1, version }));
    while (length && (prefix.length + length > space || !fits())) {
      length = prefix.length + length > space ? Math.max(0, space - prefix.length) : Math.floor(length / 2);
      prefix = markSegment(length);
    }
    if (raw.length && !length) {
      for (const key of addedWarnings) warnings.delete(key);
      next = { line_start: n, start_column: offset + 1 };
      break;
    }
    body.push(prefix + raw.slice(0, length));
    returned.push(n);
    returnedSegments.set(n, { column: offset + 1, length });
    if (length < raw.length) { next = { line_start: n, start_column: offset + length + 1 }; break; }
  }
  if (next && !body.length) throw new SourceTextError("Output budget cannot hold one numbered line; request a smaller range or shorter line.");
  const continuation = next ? { ...request, cursor_line: next.line_start, start_column: next.start_column, version } : null;
  const base = resultFor(body.join("\n"), next !== null, continuation);
  const contextForTables = pdfTableContext(entries, lines, (line, start, length) => {
    const span = returnedSegments.get(line);
    return !!span && start >= span.column && start + length <= span.column + span.length;
  }, 24, request.query);
  const result = { ...base, ...contextForTables };
  // Never lose text or a warning to a large table. Details remain available by range.
  while (result.tableCells?.length && !responseFitsBudget(result)) {
    result.tableCells.splice(Math.floor(result.tableCells.length / 2));
    result.tableCellsTruncated = true;
  }
  if (result.tableCellsTruncated && !responseFitsBudget(result)) {
    delete result.tableCells;
    delete result.tableCellsTruncated;
  }
  if (!responseFitsBudget(result)) throw new SourceTextError("Output exceeds the response budget; request a smaller range.");
  // Keep the direct TypeScript helper usable by in-process callers while the
  // MCP result remains compact: non-enumerable properties are not serialized.
  const projectId = localCitationProject(root);
  const legacyLines = returned.map(n => {
    const segment = returnedSegments.get(n)!;
    const entryLocations = entries.filter(entry => entry.parsedTextLineStart <= n && entry.parsedTextLineEnd >= n)
      .map(entry => mappingLocation(projectId, source, version, entry, [n], slideCount, "full",
        warningsFor(entry).filter(w => !w.startColumn || !w.length || (w.startColumn < segment.column + segment.length
          && w.startColumn + w.length > segment.column))));
    return { line: n, column: segment.column, text: `${request.numbered === false ? "" : `${n}: `}${lines[n - 1]!.slice(segment.column - 1, segment.column - 1 + segment.length)}`,
      match: matches.includes(n), locations: entryLocations };
  });
  Object.defineProperty(result, "lines", { value: legacyLines, enumerable: false });
  Object.defineProperties(result.reviewState, {
    pendingVisualItems: { value: reviewState.pendingVisualItems, enumerable: false },
    unverifiedVisualItems: { value: reviewState.unverifiedVisualItems, enumerable: false },
    pendingDomains: { value: reviewState.pendingDomains, enumerable: false },
  });
  return result as typeof result & { lines: typeof legacyLines };
}

export async function getSourceLineMetadata(root: string, source: string, request: SourceLineMetadataRequest) {
  source = source.normalize("NFC");
  const { record, version, lines, entries, slideCount } = await inspectCanonicalTextReadiness(root, source);
  if (!request.version || request.version.sourceId !== version.sourceId) throw new SourceTextError("The requested version belongs to a different source.");
  const detail = metadataDetail(request.detail);
  const versionStatus = samePublicationVersion(request.version, version) ? "current" : "changed";
  const ranges = normaliseLineRanges(request.line_ranges, versionStatus === "changed" ? 100 : 500);
  const wanted = new Set<number>();
  const unavailable = new Set<number>();
  for (const range of ranges) for (let line = range.start; line <= range.end; line++) (line <= lines.length ? wanted : unavailable).add(line);
  const mapped = new Map<MappingEntry, Set<number>>();
  const unmapped = new Set<number>();
  for (const line of wanted) {
    const matches = entries.filter(entry => entry.parsedTextLineStart <= line && entry.parsedTextLineEnd >= line);
    if (!matches.length) unmapped.add(line);
    for (const entry of matches) {
      let entryLines = mapped.get(entry);
      if (!entryLines) { entryLines = new Set(); mapped.set(entry, entryLines); }
      entryLines.add(line);
    }
  }
  const projectId = localCitationProject(root);
  const locations: any[] = [...mapped].map(([entry, requestedLines]) => mappingLocation(projectId, source, version, entry, requestedLines, slideCount, detail));
  if (detail === "full") {
    [...mapped].forEach(([entry, requestedLines], i) => {
      Object.assign(locations[i], pdfTableContext([entry], lines, line => requestedLines.has(line)));
    });
  }
  if (isMediaSourcePath(source)) {
    // A recording quote carries two links: the moment in the recording and the line in the visible transcript.
    const segments = [...mapped.keys()].map(entry => entry.segmentId).filter((id): id is number => Number.isSafeInteger(id));
    const transcriptLinks = await transcriptLineLinks(root, source, segments);
    [...mapped.keys()].forEach((entry, index) => {
      const link = transcriptLinks.get(entry.segmentId);
      if (link) locations[index].transcriptLink = link;
    });
  }
  let pagination: { status: string; limitation: string; renderId?: string } | undefined;
  if (source.toLowerCase().endsWith(".docx")) {
    pagination = { status: "unavailable", limitation: "No verified page mapping is available. The source link opens the Word file without a page target." };
    const view = await currentDocxPageView(root, version, record).catch(() => undefined);
    if (view) {
      pagination = { status: "available", renderId: view.renderId, limitation: wordPageLimitation };
      for (const location of locations) {
        const match = view.locations.find(item => item.sourceLocation === location.sourceLocation
          && location.requestedRanges.every((range: { start: number; end: number }) => range.start >= item.lineStart && range.end <= item.lineEnd));
        if (match?.status === "matched") {
          location.originalLink = source;
          location.link = buildPdfPageLink(view.pdfPath, match.pageStart!, { sourceId: version.sourceId!, versionId: version.versionId!,
            canonicalRevision: version.canonicalRevision!, renderId: view.renderId }, projectId);
          location.pageStart = match.pageStart;
          location.pageEnd = match.pageEnd;
          location.pageBasis = view.pageBasis;
          location.mappingBasis = match.basis;
        } else location.pageMappingStatus = "unresolved";
      }
    }
  }
  if (unmapped.size) {
    const location = { requestedRanges: rangesFromLines(unmapped), sourceLocation: null, link: source };
    locations.push(detail === "links" ? location : { ...location, parsedTextLineStart: null, parsedTextLineEnd: null });
  }
  const result = {
    source, requestedVersion: request.version, version, versionStatus, detail, requestedRanges: ranges,
    ...(pagination ? { pagination } : {}),
    ...(unavailable.size ? { unavailableRanges: rangesFromLines(unavailable) } : {}), locations,
    ...(versionStatus === "changed" ? {
      currentLineTexts: [...wanted].sort((a, b) => a - b).map(line => ({ line, text: lines[line - 1] })),
      limitation: "The requested version is no longer current. The returned locations and currentLineTexts describe the current lines with the same numbers and may not match the passage relied on. Do not cite through them: refresh the relied-on reading, then look up again.",
    } : {}),
  };
  // Keep the source locations available even when the selected pages have
  // more structured cells than one tool response can contain.
  while (!responseFitsBudget(result)) {
    const withTables = locations.filter(location => location.tableCells?.length);
    if (!withTables.length) throw new SourceTextError("Metadata exceeds the response budget. Request fewer line ranges.");
    for (const location of withTables) {
      location.tableCells.splice(Math.floor(location.tableCells.length / 2));
      location.tableCellsTruncated = true;
      if (!location.tableCells.length) delete location.tableCells;
    }
  }
  return result;
}

export async function correctDirectSourceText(root: string, source: string, version: SourceVersion, text: string, origin: string) {
  source = source.normalize("NFC");
  if (!isDirectTextSourcePath(source)) throw new SourceTextError("This correction tool accepts direct text sources only; use page review for OCR.");
  if (typeof text !== "string" || !text.trim() || text.includes("\0") || text.length > 2_000_000) throw new SourceTextError("Supply complete corrected source text.");
  if (!["original_verified", "user_supplied_unverified"].includes(origin)) throw new SourceTextError("Invalid text origin.");
  return withRegistryLock(root, async () => {
    const current = await inspectCanonicalTextReadiness(root, source);
    if (!version || !samePublicationVersion(version, current.version)) throw new SourceTextError("Source text version changed; correction rejected.");
    const registry = await readSourceRegistry(root);
    const record = registry.sources[source]!;
    assertCanonicalWriterAvailable(record);
    // Immutable artifacts + one registry pointer commit: readers never pair generations.
    const stem = path.posix.parse(source).name;
    const slug = stem.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "source";
    // Match project_layout.artifact_id and keep the digest inside the 255-character limit.
    const relative = `.editorlm/processed/${slug.slice(0, 241)}--${hash(source).slice(0, 12)}/corrections/${randomUUID()}`;
    const directory = path.join(root, relative);
    let ancestor = path.dirname(directory);
    while (true) {
      try { ancestor = await fs.realpath(ancestor); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        ancestor = path.dirname(ancestor);
      }
    }
    const ancestorRelative = path.relative(await fs.realpath(root), ancestor);
    if (ancestorRelative.startsWith("..") || path.isAbsolute(ancestorRelative)) throw new SourceTextError("Correction directory must remain inside the project.");
    await fs.mkdir(directory, { recursive: true });
    const resolved = await fs.realpath(directory);
    if (path.relative(await fs.realpath(root), resolved).startsWith("..")) throw new SourceTextError("Correction directory must remain inside the project.");
    const marked = origin === "user_supplied_unverified" ? `[User-supplied text; not visually verified against the original.]\n${text}` : text;
    await fs.writeFile(path.join(directory, "parsed-text.txt"), marked, "utf8");
    const updatedVersion = { sourceSha256: version.sourceSha256, canonicalTextSha256: hash(marked) };
    if (!sameVersion(await currentSourceVersion(root, source, record), version)) throw new SourceTextError("Source changed during correction; no correction published.");
    record.lastProcessed = { ...record.lastProcessed, parsedTextPath: `${relative}/parsed-text.txt`,
      canonicalTextSha256: updatedVersion.canonicalTextSha256, textOrigin: origin, kind: "direct-text-corrected",
      lineCount: textLines(marked).length, characterCount: marked.length };
    delete record.lastProcessed.locationMapPath;
    delete record.lastProcessed.locationMapSha256;
    if (record.lastProcessed.coverage) {
      record.lastProcessed.supersededCoverage = record.lastProcessed.coverage;
      delete record.lastProcessed.coverage;
    }
    // A new correction for the current original resolves any retained superseded correction.
    delete record.supersededCorrection;
    if (record.navigation) { record.navigation.complete = false; record.navigation.stale = true; }
    const refreshError = await saveSourceRegistry(root, registry);
    return { source, version: await currentSourceVersion(root, source, record), textOrigin: origin, limitation: "Corrected direct text has no exact original line mapping.", ...(refreshError ? { refreshError } : {}) };
  });
}
