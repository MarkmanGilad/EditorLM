import { samePublicationVersion, type SourceVersion } from "../sources/sourceRegistry.js";
import { TagError, type Anchor, type Part, type Segment } from "./model.js";
import type { ContentKind } from "./panelContract.js";

export interface Span { start: number; end: number }
export interface Unit extends Span {
  key: string;
  location: string;
  kind: string;
  origin: string;
  type: ContentKind;
  caveats: string[];
  hash: string;
  segment?: Segment;
  // Only a verified transcript may bridge its own generated timestamps and speaker labels.
  continues?: boolean;
  // Boundaries of a generated review header/footer, if verified against publication metadata.
  block?: Span;
  excluded?: Span[];
  values?: Span[];
}

function floorIndex(starts: number[], offset: number): number {
  let lo = 0, hi = starts.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (offset >= starts[mid]!) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function boundary(s: string, n: number) {
  return Number.isSafeInteger(n) && n >= 0 && n <= s.length
    && !(n && /[\ud800-\udbff]/.test(s[n - 1]!) && /[\udc00-\udfff]/.test(s[n] ?? ""));
}

/** All persisted offsets are half-open UTF-16 ranges, with physical line endings mapped to LF. */
export class Positions {
  readonly text: string;
  private readonly skip: number;
  private readonly starts = [0];
  private readonly rawStarts: number[];

  constructor(readonly raw: string) {
    this.skip = Number(raw.startsWith("\uFEFF"));
    this.rawStarts = [this.skip];
    this.text = raw.slice(this.skip).replace(/\r\n?/g, "\n");
    let next = 0;
    for (const m of raw.matchAll(/\r\n?|\n/g)) {
      this.rawStarts.push(m.index + m[0].length);
      next = this.text.indexOf("\n", next) + 1;
      this.starts.push(next);
    }
  }

  line(n: number): number {
    const at = this.starts[n - 1];
    if (at === undefined || !Number.isSafeInteger(n)) throw new TagError("unmapped");
    return at;
  }

  endLine(n: number): number {
    return n === this.starts.length ? this.text.length : this.line(n + 1) - 1;
  }

  point(n: number) {
    if (!boundary(this.text, n)) throw new TagError("invalid");
    const i = floorIndex(this.starts, n);
    return { line: i + 1, column: n - this.starts[i]! + 1 };
  }

  rawOffset(n: number): number {
    const { line, column } = this.point(n);
    return this.rawStarts[line - 1]! + column - 1;
  }

  normalizedOffset(raw: number): number {
    if (!boundary(this.raw, raw) || raw < this.skip || this.raw[raw - 1] === "\r" && this.raw[raw] === "\n") throw new TagError("invalid");
    const i = floorIndex(this.rawStarts, raw);
    return this.starts[i]! + raw - this.rawStarts[i]!;
  }
}

export const overlap = (a: Span, b: Span) => a.start < b.end && b.start < a.end;
export const portion = (text: string, span: Span) => text.slice(span.start, span.end);

export class Content {
  readonly byKey = new Map<string, Unit | undefined>();

  constructor(readonly positions: Positions, readonly version: SourceVersion, readonly mapHash: string | undefined,
    readonly units: Unit[], readonly direct: boolean, readonly editable = false) {
    units.sort((a, b) => a.start - b.start);
    for (const unit of units) this.byKey.set(unit.key, this.byKey.has(unit.key) ? undefined : unit);
  }

  get text() { return this.positions.text; }
}

export function sameContent(a: Pick<Anchor, "version" | "mapHash">, b: Pick<Anchor, "version" | "mapHash">): boolean {
  return a.mapHash === b.mapHash && (a.version.sourceId || b.version.sourceId
    ? samePublicationVersion(a.version, b.version)
    : a.version.sourceSha256 === b.version.sourceSha256 && a.version.canonicalTextSha256 === b.version.canonicalTextSha256);
}

function checkSize(text: string) {
  if (text.length > 64_000) throw new TagError("too_large");
  if (!text.trim() || text.includes("\0")) throw new TagError("invalid");
}

function context({ positions, text }: Content, unit: Unit, { start, end }: Span) {
  const first = positions.point(start), last = positions.point(end);
  let begin = Math.max(unit.start, positions.line(first.line), start - 96);
  let finish = Math.min(unit.end, positions.endLine(last.line), end + 96);
  if (!boundary(text, begin)) ++begin;
  if (!boundary(text, finish)) --finish;
  return { prefix: text.slice(begin, start), suffix: text.slice(end, finish) };
}

function occurrences(text: string, part: string, unit: Unit): 1 | 2 {
  const body = portion(text, unit);
  return body.indexOf(part, body.indexOf(part) + 1) < 0 ? 1 : 2;
}

function selectPart(content: Content, unit: Unit, range: Span, join?: string): Part {
  const { positions, text } = content;
  if (unit.excluded?.some(area => overlap(area, range))) throw new TagError("reading_order");
  if (content.byKey.get(unit.key) !== unit) throw new TagError("unmapped");
  const { start, end } = range, value = portion(text, range);
  checkSize(value);
  const first = positions.point(start), last = positions.point(end);
  const values = unit.values?.filter(area => overlap(area, range))
    .map(area => text.slice(Math.max(start, area.start), Math.min(end, area.end))).filter(v => v.trim());
  if (values && !values.length) throw new TagError("technical");
  const location = content.direct ? "line[" + first.line + (first.line === last.line ? "" : "-" + last.line) + "]" : unit.location;
  return {
    start, end, ...first, endLine: last.line, endColumn: last.column, unit: unit.key, unitHash: unit.hash,
    relativeStart: start - unit.start, text: value, ...context(content, unit, range),
    occurrences: occurrences(text, value, unit), location, kind: unit.kind, origin: unit.origin,
    caveats: unit.caveats, ...(values ? { searchUnits: values } : {}), ...(unit.segment ? { segment: unit.segment } : {}),
    ...(join === undefined ? {} : { join }),
  };
}

function makeAnchor(doc: Content, parts: Part[], kind: ContentKind): Anchor {
  if (parts.length > 2_000) throw new TagError("too_large");
  if (!parts.length) throw new TagError("unmapped");
  const text = parts.map(p => (p.join ?? "") + p.text).join("");
  checkSize(text);
  return { version: doc.version, ...(doc.mapHash ? { mapHash: doc.mapHash } : {}),
    kind, start: parts[0]!.start, end: parts.at(-1)!.end, text, parts };
}

/** Capture exactly the chosen content. Mapped ranges must not omit any intervening source words. */
export function anchorFor(doc: Content, start: number, end: number): Anchor {
  if (end <= start || !boundary(doc.text, start) || !boundary(doc.text, end)) throw new TagError("invalid");
  checkSize(doc.text.slice(start, end));
  const units = doc.units.filter(unit => overlap(unit, { start, end }));
  const first = units[0];
  if (!first || first.start > start || units.at(-1)!.end < end) throw new TagError("unmapped");
  const parts: Part[] = [];
  for (const unit of units) {
    if (unit.type !== first.type || !!unit.segment !== !!first.segment) throw new TagError("mixed");
    const last = parts.at(-1);
    if (last && (unit.start < last.end || unit.segment && !unit.continues)) throw new TagError("unmapped");
    const join = !last ? undefined : unit.segment ? "\n" : doc.text.slice(last.end, unit.start);
    if (join?.trim()) throw new TagError("technical");
    parts.push(selectPart(doc, unit, { start: Math.max(start, unit.start), end: Math.min(end, unit.end) }, join));
  }
  return makeAnchor(doc, parts, first.type);
}

export interface TextChange extends Span { text: string }
export interface EditTrail {
  from: string;
  to: string;
  // A batch is in offsets before that batch. Offsets in later batches are relative to later text.
  batches: TextChange[][];
}

function shifted(part: Span, trail: EditTrail): number | undefined {
  let { start, end } = part;
  for (const changes of trail.batches) {
    let delta = 0;
    for (const change of changes) {
      if (change.end <= start) delta += change.text.length - (change.end - change.start);
      else if (change.start < end) return;
    }
    start += delta;
    end += delta;
  }
  return start;
}

function sameSegment(a?: Segment, b?: Segment) {
  return !a && !b || !!a && !!b && a.id === b.id && a.piece === b.piece && a.provider === b.provider
    && a.startMs === b.startMs && a.endMs === b.endMs && a.speaker === b.speaker;
}

function sameOriginal(doc: Content, a: Anchor) {
  const v = doc.version, old = a.version;
  if (v.sourceId !== old.sourceId) return false;
  return doc.editable && doc.direct && !v.sourceId
    || v.sourceSha256 === old.sourceSha256 && v.versionId === old.versionId;
}

/** A current result is freshly derived from the verified text. No score, nearest match or hidden repair. */
export function locate(doc: Content, a: Anchor, trail?: EditTrail): { active?: Anchor; candidate?: Anchor } {
  if (!sameOriginal(doc, a)) return {};
  const unchanged = sameContent(a, doc);
  const known = doc.direct && doc.editable && trail?.from === a.version.canonicalTextSha256 && trail.to === doc.version.canonicalTextSha256;
  const parts: Part[] = [];
  let certain = true;
  try {
    let lastUnit: Unit | undefined;
    for (const old of a.parts) {
      const unit = doc.byKey.get(old.unit);
      if (!old.text || !unit || unit.type !== a.kind || !sameSegment(old.segment, unit.segment)) return {};
      if (unit.origin !== old.origin && !(unit.key.startsWith("page-body:") && unit.type === "text"
        && [unit.origin, old.origin].every(value => ["original_verified", "ocr", "selectable"].includes(value)))) return {};
      const previous = parts.at(-1);
      if (previous && (!lastUnit || lastUnit.end !== previous.end || old.relativeStart !== 0
        || doc.units[doc.units.indexOf(lastUnit) + 1] !== unit || unit.segment && !unit.continues)) return {};
      const displaced = known && !unchanged ? shifted(old, trail) : undefined;
      const fixed = unchanged || old.unitHash === unit.hash && !known;
      const start = unchanged ? old.start : fixed ? unit.start + old.relativeStart : displaced ?? doc.text.indexOf(old.text, unit.start);
      const end = start + old.text.length;
      if (start < unit.start || end > unit.end || doc.text.slice(start, end) !== old.text) return {};
      const next = selectPart(doc, unit, { start, end }, old.join);
      if (unchanged && (old.end !== next.end || old.relativeStart !== next.relativeStart || old.unitHash !== next.unitHash)) return {};
      if (!fixed) {
        if (displaced === undefined && next.occurrences !== 1) return {};
        if (next.prefix !== old.prefix || next.suffix !== old.suffix || displaced === undefined && (old.occurrences !== 1 || known)) certain = false;
      }
      if (previous && unit.segment && next.join !== "\n") return {};
      if (previous && !unit.segment) {
        const gap = doc.text.slice(lastUnit!.block?.end ?? previous.end, unit.block?.start ?? unit.start);
        if (gap.trim() || next.join !== gap) return {};
      }
      parts.push(next);
      lastUnit = unit;
    }
    const result = makeAnchor(doc, parts, a.kind);
    if (result.text !== a.text || unchanged && (result.start !== a.start || result.end !== a.end)) return {};
    return certain ? { active: result } : { candidate: result };
  } catch (error) {
    if (error instanceof TagError) return {};
    throw error;
  }
}

export function currentAnchor(doc: Content, a: Anchor) {
  return sameContent(a, doc) ? locate(doc, a).active : undefined;
}
