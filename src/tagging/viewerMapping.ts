import type { ViewerSnapshot, ViewerSelection, ViewerFragment } from "./viewerContract.js";

type Entry = ViewerSnapshot["canonical"]["entries"][number];
type Mark = ViewerSnapshot["highlights"][number];
export type Unit = { entry: Entry; start: number; end: number; text: string };
type Span = { start: number; end: number };
export type Paint = Span & Pick<Mark, "id" | "color" | "label"> & { first: boolean };
export type Part = Span & { page: number; key: string; quads?: number[][] };
export type DrawGroup = { key: string; text: string; joins?: number[] };
export type WordPosition = { key: string; page: number };
export const maxGroupSize = 128 * 1024;
export const maxPageItems = 8192;
const positive = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 1000000;
const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });

export function unitLocations({ text, lines, entries }: ViewerSnapshot["canonical"]): Unit[] {
  const starts = [0];
  for (const br of text.matchAll(/\r\n|\r|\n/g)) starts.push(br.index! + br[0].length);
  const result: Unit[] = [];
  for (const entry of entries) {
    const from = entry.parsedTextLineStart - 1;
    const to = entry.parsedTextLineEnd - 1;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= lines.length) continue;
    const start = starts[from];
    const end = starts[to] + lines[to].length;
    if (end > start && end <= text.length) result.push({ entry, start, end, text: text.slice(start, end) });
  }
  return result;
}

export function physicalPage({ entry }: Unit): number | undefined {
  const n = Number(/^page\[(\d+)\]$/.exec(entry.sourceLocation)?.[1]);
  return positive(n) && (entry.pageNumber === undefined || entry.pageNumber === n) ? n : undefined;
}

function* characters(text: string) {
  let space = -1;
  for (const { index, segment } of segmenter.segment(text)) {
    if (/^\s+$/u.test(segment)) { if (space < 0) space = index; continue; }
    if (space >= 0) {
      yield { start: space, end: index, value: " " };
      space = -1;
    }
    yield { start: index, end: index + segment.length, value: segment.normalize("NFC") };
  }
}

type Match = { a: number; b: number; c: number; d: number; space: boolean };
/** Compare a whole, already located paragraph or physical page. Never text-search for a quote.
 * PDF.js sometimes emits a new positioned span without a space at a word boundary.
 * Only that explicit boundary may account for missing whitespace. */
function align(text: string, offset: number, shown: DrawGroup): Match[] | undefined {
  const left = characters(text.trimEnd());
  const right = characters(shown.text.trimEnd());
  const joins = new Set(shown.joins ?? []);
  const matches: Match[] = [];
  let a = left.next().value, b = right.next().value;
  if (a && a.value === " ") a = left.next().value;
  if (b && b.value === " ") b = right.next().value;
  while (a && b) {
    if (a.value !== b.value) {
      if (a.value !== " " || !joins.has(b.start)) return;
      a = left.next().value;
      continue;
    }
    matches.push({ a: a.start + offset, b: a.end + offset, c: b.start, d: b.end, space: a.value === " " });
    a = left.next().value;
    b = right.next().value;
  }
  return !a && !b && matches.length ? matches : undefined;
}

function lowerBound(matches: Match[], axis: "b" | "d", position: number) {
  let l = 0, r = matches.length;
  while (l < r) {
    const mid = (l + r) >>> 1;
    if (matches[mid][axis] <= position) l = mid + 1;
    else r = mid;
  }
  return l;
}

/** Per-view projection. Stored offsets are always offsets in the original, unmodified text. */
export class Projection {
  private constructor(
    readonly unit: Unit, readonly shown: DrawGroup, private matches: Match[],
    private words?: ReadonlySet<number>
  ) {}

  static create(unit: Unit, shown: DrawGroup, wordBoundaries?: ReadonlySet<number>): Projection | undefined {
    if (typeof shown?.text !== "string" || !shown.text || shown.text.length > maxGroupSize
        || unit.text.length > maxGroupSize || (shown.joins !== undefined && (!Array.isArray(shown.joins)
          || shown.joins.length > maxPageItems || !shown.joins.every(i => Number.isSafeInteger(i) && i > 0 && i < shown.text.length)))) return;
    let matches = align(unit.text, unit.start, shown);
    if (!matches && unit.entry.kind === "paragraph") {
      const header = /^#{1,6} /.exec(unit.text);
      if (header) matches = align(unit.text.slice(header[0].length), unit.start + header[0].length, shown);
    }
    if (!matches) return;
    return new Projection(unit, shown, matches, wordBoundaries);
  }

  private completeWords(start: number, end: number) {
    return !this.words || (this.words.has(start) && this.words.has(end));
  }

  read({ start, end }: Span): Span | undefined {
    const text = this.shown.text;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > text.length) return;
    while (start < end && /\s/u.test(text[start])) start++;
    while (end > start && /\s/u.test(text[end - 1])) end--;
    if (start === end || !this.completeWords(start, end)) return;
    const l = this.matches[lowerBound(this.matches, "d", start)];
    const r = this.matches[lowerBound(this.matches, "d", end - 1)];
    if (l?.c === start && r?.d === end) return { start: l.a, end: r.b };
    return;
  }

  paint(mark: Mark): Paint | undefined {
    if (mark.end <= this.unit.start || mark.start >= this.unit.end) return;
    const l = this.matches[lowerBound(this.matches, "b", Math.max(mark.start, this.unit.start))];
    const r = this.matches[lowerBound(this.matches, "b", Math.min(mark.end, this.unit.end) - 1)];
    if (!l || !r || l.a !== Math.max(mark.start, this.unit.start) || r.b !== Math.min(mark.end, this.unit.end)
      || !this.completeWords(l.c, r.d)) return;
    return { id: mark.id, start: l.c, end: r.d, first: mark.start === l.a, color: mark.color,
      ...(typeof mark.label === "string" ? { label: mark.label.slice(0, 140) } : {}) };
  }
}

function validQuad(v: number[]): boolean {
  if (!Array.isArray(v) || v.length !== 8 || !v.every(n => Number.isFinite(n) && Math.abs(n) <= 1e7)) return false;
  // Consecutive cross products must have the same non-zero sign. Reject flat or crossed boxes.
  const turns = [0, 2, 4, 6].map(i => {
    const b = (i + 2) % 8, c = (i + 4) % 8;
    return (v[b] - v[i]) * (v[c + 1] - v[b + 1]) - (v[b + 1] - v[i + 1]) * (v[c] - v[b]);
  });
  return turns.every(n => n > 0) || turns.every(n => n < 0);
}

export function matchSelection(snapshot: ViewerSnapshot, parts: Part[], find: (page: number, key: string) => Projection | undefined): ViewerSelection | undefined {
  if (!Array.isArray(parts) || !parts.length || parts.length > 512) return;
  const { text, version, record } = snapshot.canonical;
  const locationMapSha256 = record?.lastProcessed?.locationMapSha256;
  if (!version.sourceId || !version.versionId || !Number.isSafeInteger(version.canonicalRevision)
    || typeof locationMapSha256 !== "string" || !/^[0-9a-f]{64}$/.test(locationMapSha256)) return;
  const ranges: Span[] = [], fragments: ViewerFragment[] = [];
  let boxes = 0;
  for (const part of parts) {
    if (!part || !positive(part.page) || typeof part.key !== "string") return;
    const projection = find(part.page, part.key);
    const range = projection?.read(part);
    if (!projection || !range) return;
    ranges.push(range);
    const unit = projection.unit;
    if (part.key === "pdf" || part.key === "scan") {
      if (physicalPage(unit) !== part.page) return;
      if (part.quads !== undefined) {
        if (!Array.isArray(part.quads) || !part.quads.length || (boxes += part.quads.length) > 4096
            || !part.quads.every(validQuad)) return;
        fragments.push({ ...range, kind: "pdf", page: part.page, basis: "pdf-user-space", quads: part.quads });
      }
    } else if (storyKey(unit)) {
      const { sourcePart, elementId, structuralPath } = unit.entry;
      fragments.push({ ...range, kind: "docx", sourcePart, elementId, structuralPath,
        from: range.start - unit.start, to: range.end - unit.start });
    }
  }
  ranges.sort((a, b) => a.start - b.start);
  const start = ranges[0].start;
  let end = ranges[0].end;
  for (const r of ranges.slice(1)) {
    // Never bridge an omitted word, visual, heading or a second copy of a repeating header.
    if (r.start < end || /\S/u.test(text.slice(end, r.start))) return;
    end = r.end;
  }
  // A partial layout is not a verified representation of the whole selection.
  return { uri: snapshot.uri, start, end, quote: text.slice(start, end),
    ...(fragments.length === ranges.length ? { fragments: fragments.sort((a, b) => a.start - b.start) } : {}),
    sourceId: version.sourceId, versionId: version.versionId, canonicalRevision: version.canonicalRevision,
    canonicalTextSha256: version.canonicalTextSha256, sourceSha256: version.sourceSha256, locationMapSha256 };
}

export function currentMarks(snapshot: ViewerSnapshot): Mark[] {
  const { text } = snapshot.canonical;
  return snapshot.highlights.filter(m => typeof m.id === "string" && m.id.length > 0 && m.id.length <= 256
    && Number.isSafeInteger(m.start) && Number.isSafeInteger(m.end) && m.end <= text.length
    && m.start >= 0 && m.start < m.end && text.slice(m.start, m.end) === m.quote && /^#[\da-f]{6}$/i.test(m.color));
}

export function pdfUnits(units: Unit[]) {
  const pdf = new Map<number, Unit>();
  const seen = new Set<number>();
  for (const unit of units) {
    const page = physicalPage(unit);
    if (!page || !/^(pdf-(page|selectable)|ocr-(high-confidence|unreviewed|reviewed-(confirmed|corrected)))$/.test(unit.entry.kind)) continue;
    if (seen.has(page)) pdf.delete(page);
    else pdf.set(page, unit);
    seen.add(page);
  }
  return pdf;
}

export type WordLocation = { unit: Unit; page: number };
const pathKey = /^(body:body|(?:header|footer):(?:default|first|even)|(?:footnote|endnote):\d+):(\d{1,7}(?:\.\d{1,7}){0,24})$/;

function storyKey({ entry: { story, sourcePart, structuralPath, elementId, visualParent } }: Unit) {
  if (visualParent || typeof structuralPath !== "string" || !/^docx-[\da-f]{64}$/.test(elementId)) return;
  if (story === "body" && sourcePart === "word/document.xml" && structuralPath.startsWith("document[1]/body[1]/")) return "body:body";
  const hf = /^body\/section\[\d+\]\/(header|footer)\[(default|first|even)\]$/.exec(story);
  if (hf && new RegExp("^word/" + hf[1] + "[0-9]+\\.xml$").test(sourcePart)) return hf[1] + ":" + hf[2];
  const note = /^body\/(footnote|endnote)\[(\d+)\]\/reference\[docx-[a-f0-9]{64}\]$/.exec(story);
  if (note && sourcePart === "word/" + note[1] + "s.xml") return note[1] + ":" + note[2];
  return;
}

function comparePaths(a: number[], b: number[]) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

function compatibleParagraph(unit: Unit, path: number[], precedingTables: number) {
  const xml = unit.entry.structuralPath as string;
  const suffix = xml.replace(/^(?:document\[1\]\/body\[1\]|ftr\[1\]|hdr\[1\]|(?:end|foot)notes\[1\]\/(?:end|foot)note\[\d+\])\//, "");
  if (!/^(?:tbl\[\d+\]\/tr\[\d+\]\/tc\[\d+\]\/)*p\[\d+\]$/.test(suffix)) return false;
  const parts = [...suffix.matchAll(/\[(\d+)\]/g)].map(row => Number(row[1]) - 1);
  if (path.length !== parts.length) return false;
  // Silurus counts tables and paragraphs in one sequence; XML ordinals count like siblings.
  if (path.length === 1) return parts[0] + precedingTables === path[0];
  for (let i = 0; i < path.length - 1; i += 3) {
    if (parts[i] > path[i] || parts[i + 1] !== path[i + 1] || parts[i + 2] !== path[i + 2]) return false;
  }
  return parts.at(-1) === path.at(-1);
}

/** Distinct rendered paths in logical order, never rendered page numbers as an identity.
 * Multiple physical occurrences of one header share one key. A section collision
 * or a missing paragraph invalidates only this story. Check text separately on every draw. */
export function wordLocations(units: Unit[], positions: WordPosition[]): Map<string, WordLocation> {
  const result = new Map<string, WordLocation>();
  if (!Array.isArray(positions) || positions.length > 100000) return result;
  const byStory = new Map<string, Unit[]>();
  const paths = new Map<string, Map<string, { path: number[]; page: number }>>();
  for (const unit of units) {
    if (unit.entry.kind !== "paragraph") continue;
    const name = storyKey(unit);
    if (!name) continue;
    if (!byStory.has(name)) byStory.set(name, []);
    byStory.get(name)!.push(unit);
  }
  for (const p of positions) {
    if (!p || typeof p.key !== "string" || !positive(p.page)) return result;
    const match = pathKey.exec(p.key);
    if (!match) return result;
    const [, name, indices] = match;
    if (!paths.has(name)) paths.set(name, new Map());
    const story = paths.get(name)!;
    if (story.has(p.key)) return result;
    story.set(p.key, { path: indices.split(".").map(Number), page: p.page });
  }
  for (const [name, items] of byStory) {
    const story = paths.get(name);
    if (story?.size !== items.length || new Set(items.map(u => u.entry.story)).size > 1
        || new Set(items.map(u => u.entry.elementId)).size !== items.length) continue;
    const sorted = [...story].sort((a, b) => comparePaths(a[1].path, b[1].path));
    let tables = 0;
    const tableBlocks = new Map<number, number>();
    for (let i = 0; i < items.length; i++) {
      const unit = items[i], [key, { path, page }] = sorted[i];
      const table = Number(/\/tbl\[(\d+)\]/.exec(unit.entry.structuralPath)?.[1]);
      if (table) {
        tables = Math.max(tables, table);
        if (tableBlocks.has(table) && tableBlocks.get(table) !== path[0]) continue;
        tableBlocks.set(table, path[0]);
      }
      if (compatibleParagraph(unit, path, tables)) result.set(key, { unit, page });
    }
  }
  return result;
}
