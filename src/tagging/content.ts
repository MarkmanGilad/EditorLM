import { readingOrderWarnings } from "../shared/pdfReview.js";
import type { SourceVersion } from "../sources/sourceRegistry.js";
import type { inspectCanonicalTextReadiness } from "../sources/canonicalTextReadiness.js";
import { Content, Positions, portion, type Span, type Unit } from "./anchors.js";
import { sha, TagError, validHash, type Segment, type Anchor } from "./model.js";
import type { ContentKind } from "./panelContract.js";

export type Canonical = Awaited<ReturnType<typeof inspectCanonicalTextReadiness>>;
type Entry = Canonical["entries"][number];
export interface TranscriptPart {
  segment: Segment;
  prefix: string;
  continues: boolean;
}
export type TranscriptParts = Map<number, TranscriptPart>;

export function added(a: Anchor) { return a.kind === "description" || a.kind === "alternative"; }
export function searchable(a: Anchor): string[] {
  return a.kind === "uncertain" ? [] : a.parts.flatMap(p => p.searchUnits ?? [p.text]);
}

export function directContent(raw: string, version: SourceVersion, editable = false, caveats: string[] = []) {
  const positions = new Positions(raw);
  return new Content(positions, version, undefined, [{
    key: "direct", start: 0, end: positions.text.length, kind: "direct", type: "text", origin: "direct",
    location: "direct", hash: sha(positions.text), caveats,
  }], true, editable);
}

const pageBody = /^(?:pdf-page|pdf-selectable|ocr-(?:unreviewed|high-confidence|reviewed-(?:confirmed|corrected|unresolved))|agent-vision-(?:transcribed|unresolved)|user-supplied-transcription)$/;
const plain = new Set(["text", "speaker-notes", "smartart-text", "table", "paragraph", "rtf-text", "email-header", "email-body", "stored-visual-label"]);
const technical = new Set(["slide", "worksheet", "cell", "visual-marker", "visual-candidate", "image", "heading", "separator", "email-attachment-label"]);
const reviewHeadings: Record<string, [string, string]> = {
  "ocr-reviewed-confirmed": ["confirmed", "[Visual OCR review completed: OCR confirmed against the original page.]"],
  "ocr-reviewed-corrected": ["corrected", "[Visual OCR review completed: text corrected against the original page.]"],
  "agent-vision-transcribed": ["corrected", "[Visual review completed: page transcribed against the original.]"],
  "user-supplied-transcription": ["user-supplied-unverified", "[User-supplied text; not visually verified against the original.]"],
};

function reviewSpan(entry: Entry, raw: string): Span | undefined {
  const heading = reviewHeadings[entry.kind];
  const unresolved = ["agent-vision-unresolved", "ocr-reviewed-unresolved"].includes(entry.kind);
  if (!heading && !unresolved) return { start: 0, end: raw.length };
  if (!entry.ocrReviewItem || !validHash(entry.reviewDecisionHash)) return;
  if (heading) {
    if (entry.visualReviewStatus !== heading[0] || !raw.startsWith(heading[1] + "\n")) return;
    return { start: heading[1].length + 1, end: raw.length };
  }
  const prefix = entry.kind === "agent-vision-unresolved" ? "[Visual review attempted: unresolved — " : "[Visual OCR review attempted: unresolved — ";
  const end = raw.indexOf("]\n");
  if (entry.visualReviewStatus !== "unresolved" || !raw.startsWith(prefix) || end < prefix.length) return;
  const tail = "\n[OCR uncertainty: " + raw.slice(prefix.length, end) + "]";
  return raw.endsWith(tail) ? { start: end + 2, end: raw.length - tail.length } : undefined;
}

function unsafeText(entry: Entry, positions: Positions): Span[] {
  return readingOrderWarnings(entry).map(w => {
    const start = positions.line(w.lineStart);
    const end = positions.endLine(w.lineEnd);
    if (w.startColumn && w.length && start + w.startColumn - 1 + w.length <= end) {
      return { start: start + w.startColumn - 1, end: start + w.startColumn - 1 + w.length };
    }
    return { start, end };
  });
}

/** Row data carries a row address, never an inferred cell address or inferred column. */
function rowValues(raw: string, start: number, spreadsheet: boolean): Span[] {
  const values: Span[] = [];
  let at = 0;
  for (const cell of raw.split(" | ")) {
    let lo = at, hi = at + cell.length;
    const open = "Formula expression: ", close = " [cached result not extracted]";
    if (spreadsheet && cell.startsWith(open) && cell.endsWith(close)) {
      lo += open.length;
      hi -= close.length;
    }
    if (lo < hi) values.push({ start: start + lo, end: start + hi });
    at += cell.length + 3;
  }
  return values;
}

function mappedUnit(entry: Entry, positions: Positions, format: string, transcript?: TranscriptParts): Unit | undefined {
  const block = { start: positions.line(entry.parsedTextLineStart), end: positions.endLine(entry.parsedTextLineEnd) };
  let { start, end } = block;
  const body = portion(positions.text, block);
  let location = entry.sourceLocation;
  let kind = typeof entry.kind === "string" ? entry.kind : "unclassified";
  if (!location || !body.trim() || technical.has(kind)) return;
  let type: ContentKind = "text";
  let origin = typeof entry.textOrigin === "string" ? entry.textOrigin : "extracted";
  let key: string | undefined;
  const details: Partial<Pick<Unit, "values" | "segment" | "continues" | "excluded" | "block">> = {};
  const caveats: string[] = [];

  if (entry.segmentId !== undefined || format === "media") {
    const data = transcript?.get(entry.segmentId);
    if (!data || !body.startsWith(data.prefix) || entry.segmentId !== data.segment.id) return;
    start += data.prefix.length;
    kind = "transcript";
    key = "audio:" + data.segment.id;
    details.segment = data.segment;
    details.continues = data.continues;
    caveats.push("segment_time");
    if (origin === "user_supplied") caveats.push("corrected");
    if (!data.segment.speaker) caveats.push("unknown_speaker");
  } else if (pageBody.test(kind)) {
    const range = reviewSpan(entry, body);
    if (!range) return;
    ({ start, end } = { start: block.start + range.start, end: block.start + range.end });
    key = "page-body:" + location;
    details.block = block;
    details.excluded = unsafeText(entry, positions);
    if (origin === "extracted") origin = kind.startsWith("ocr-") ? "ocr" : "selectable";
    if (kind === "user-supplied-transcription" || origin === "user_supplied_unverified") type = "uncertain";
    if (kind.startsWith("ocr-")) caveats.push("ocr");
    if (kind === "ocr-unreviewed" || entry.visualReviewStatus === "pending") caveats.push("pending_review");
    if (entry.visualReviewStatus === "unresolved") caveats.push("unresolved");
    if (entry.visualReviewStatus === "corrected") caveats.push("corrected");
    if (kind.startsWith("agent-vision-")) caveats.push("visual_transcription");
  } else if (kind === "worksheet-row" || kind === "csv-row") {
    if (kind === "worksheet-row") {
      const row = /^(.*)![a-z]+([1-9]\d*)$/i.exec(location);
      if (!row?.[1]) return;
      location = "sheet[" + row[1] + "]/row[" + row[2] + "]";
    }
    type = "row";
    details.values = rowValues(body, start, kind === "worksheet-row");
    caveats.push("row_only");
    if (body.includes("Formula expression: ")) caveats.push("formula");
  } else if (kind === "chart-data") {
    const label = "Chart cached values (visual interpretation pending):\n";
    if (!body.startsWith(label)) return;
    start += label.length;
    type = "uncertain";
    caveats.push("cached");
  } else if (kind === "visual-review" || kind === "pdf-appearance-review") {
    const words = origin === "visual_transcription";
    if (kind === "visual-review") {
      const label = "[Agent visual " + (words ? "transcription" : "description") + ": " + location + "]\n";
      if (!body.startsWith(label)) return;
      start += label.length;
    }
    if (words) caveats.push("visual_transcription");
    else type = origin === "visual_description" ? "description" : "uncertain";
    if (entry.verification === "evidence_unavailable") { type = "uncertain"; caveats.push("unresolved"); }
  } else if (kind === "alternative-result") {
    const label = "[Agent alternative result: " + location + "]\n";
    const proof = entry.provenance;
    const tail = "\n[Verification basis: " + proof?.verification + "; limitations: " + proof?.limitations + "]";
    if (!body.startsWith(label) || !proof || !body.endsWith(tail)) return;
    start += label.length;
    end -= tail.length;
    type = origin === "agent_alternative" ? "alternative" : "uncertain";
    caveats.push("limitations");
  } else if (format === "html") {
    const prefix = /^(\[Inactive template\] |\[Alternative noscript\] )?/.exec(body)![0];
    if (prefix) { start += prefix.length; caveats.push("conditional"); }
    const mark = /^h[1-6]$/.test(kind) ? "#".repeat(Number(kind[1])) + " " : kind === "li" ? "- " : kind === "blockquote" ? "> " : "";
    if (!body.slice(prefix.length).startsWith(mark)) return;
    start += mark.length;
  } else if (plain.has(kind)) {
    if (kind === "stored-visual-label") caveats.push("stored_label");
    if (kind === "speaker-notes") caveats.push("speaker_notes");
    if (kind === "paragraph") start += /^#{1,6} /.exec(body)?.[0].length ?? 0;
  } else type = "uncertain";

  if (origin === "visual_description") type = "description";
  if (origin === "agent_alternative") type = "alternative";
  if (origin === "user_supplied_unverified") type = "uncertain";
  if (type === "uncertain") caveats.push("uncertain");
  if (end <= start || !positions.text.slice(start, end).trim()) return;
  // A structural target and its role identify a unit. Generated line numbers are not part of that identity.
  key ??= kind + ":" + sha(JSON.stringify([location, entry.elementId, entry.story, entry.sourcePart, entry.structuralPath, entry.provenance?.domain_id]));
  return { key, location, kind, origin, type, start, end, hash: sha(positions.text.slice(start, end)), caveats, ...details };
}

export function mappedContent(raw: string, version: SourceVersion, mapHash: string, format: string,
  entries: readonly Entry[], transcript?: TranscriptParts): Content {
  const positions = new Positions(raw);
  const units = entries.map(entry => mappedUnit(entry, positions, format, transcript)).filter((unit): unit is Unit => !!unit);
  return new Content(positions, version, mapHash, units, false);
}

export function canonicalContent(canonical: Canonical, source: string, transcript?: TranscriptParts) {
  if (!canonical.usableText) throw new TagError("unavailable");
  const { record, version, entries, text, canonicalTextPath } = canonical;
  const mapHash = record.lastProcessed?.locationMapSha256;
  if (mapHash) return mappedContent(text, version, mapHash, record.format, entries, transcript);
  return directContent(text, version, false, canonicalTextPath === source ? [] : ["corrected"]);
}
