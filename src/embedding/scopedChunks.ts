import { chunkSource } from "./chunker.js";
import { embeddingChunkerVersion } from "./models.js";
import { sha256 } from "./fingerprints.js";
import { textLines } from "../shared/textLines.js";
import type { SourceApproval } from "../shared/sourceState.js";
import type { EmbeddableSource, EmbeddingChunk } from "./models.js";

export class EmbeddingScopeMappingError extends Error {
  readonly code = "scope_mapping_required";
  readonly publicMessage = true;
}

/** Exact location selection before chunking: overlap cannot pull in unapproved
 * neighbouring text. Keep absolute canonical coordinates in every result. */
export function chunkApprovedScope(source: EmbeddableSource, scope: SourceApproval["scope"]): EmbeddingChunk[] {
  if (scope.kind === "whole_source") return chunkSource(source);
  if (!source.sourceRevision || scope.versionId !== source.sourceRevision.versionId) throw new EmbeddingScopeMappingError("Limited scope requires mapping to the current source version.");
  const lines = textLines(source.text), selected = new Set(scope.locations);
  if (!selected.size) throw new EmbeddingScopeMappingError("An approved location scope cannot be empty.");
  const locations = source.locations.filter(location => selected.has(location.sourceLocation));
  for (const name of selected) if (!locations.some(location => location.sourceLocation === name)) throw new EmbeddingScopeMappingError("An approved source location is absent from the current canonical map.");
  const intervals = locations.map(location => ({ start: location.parsedTextLineStart, end: location.parsedTextLineEnd }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const ranges: typeof intervals = [];
  for (const interval of intervals) {
    if (!Number.isSafeInteger(interval.start) || !Number.isSafeInteger(interval.end) || interval.start < 1 || interval.end < interval.start || interval.end > lines.length) throw new EmbeddingScopeMappingError("Approved location has invalid canonical bounds.");
    const prior = ranges.at(-1);
    if (prior && interval.start <= prior.end + 1) prior.end = Math.max(prior.end, interval.end);
    else ranges.push({ ...interval });
  }
  // A shared line with another semantic location cannot safely be split from
  // line-only provenance. Require a more precise map instead of broadening scope.
  if (source.locations.some(location => !selected.has(location.sourceLocation)
    && ranges.some(range => location.parsedTextLineStart <= range.end && location.parsedTextLineEnd >= range.start))) {
    throw new EmbeddingScopeMappingError("Approved locations overlap unapproved content; a precise scope mapping is required.");
  }
  const result: EmbeddingChunk[] = [];
  for (const range of ranges) {
    const offset = range.start - 1;
    const fragment = { ...source, text: lines.slice(offset, range.end).join("\n"),
      locations: locations.filter(location => location.parsedTextLineStart <= range.end && location.parsedTextLineEnd >= range.start)
        .map(location => ({ ...location, parsedTextLineStart: Math.max(location.parsedTextLineStart, range.start) - offset,
          parsedTextLineEnd: Math.min(location.parsedTextLineEnd, range.end) - offset })) };
    for (const chunk of chunkSource(fragment)) {
      const ordinal = result.length, lineStart = chunk.lineStart + offset, lineEnd = chunk.lineEnd + offset;
      const pageSpans = chunk.pageSpans?.map(span => ({ ...span, lineStart: span.lineStart + offset, lineEnd: span.lineEnd + offset }));
      result.push({ ...chunk, ordinal, lineStart, lineEnd, pageSpans,
        id: sha256(JSON.stringify(["bounded", embeddingChunkerVersion, source.sourceRevision, ordinal, lineStart, lineEnd, chunk.textFingerprint, pageSpans ?? []])) });
    }
  }
  return result;
}


export function checkedEmbeddingScope(value: unknown): SourceApproval["scope"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid stored embedding scope.");
  const scope = value as Record<string, unknown>;
  if (scope.kind === "whole_source" && Object.keys(scope).length === 1) return { kind: "whole_source" };
  if (scope.kind !== "source_locations" || typeof scope.versionId !== "string" || !/^v[1-9]\d*$/.test(scope.versionId)
    || Object.keys(scope).some(key => !["kind", "versionId", "locations"].includes(key))
    || !Array.isArray(scope.locations) || !scope.locations.length || scope.locations.length > 10000
    || scope.locations.some(location => typeof location !== "string" || !location.trim() || location.length > 4000)
    || new Set(scope.locations).size !== scope.locations.length) throw new Error("Invalid stored embedding scope.");
  return { kind: "source_locations", versionId: scope.versionId, locations: [...scope.locations] as string[] };
}

/** Public tool selection must spell out every selected source when locations
 * are supplied; a missing entry must not silently mean whole-source consent. */
export function checkedEmbeddingSourceScopes(value: unknown, sources?: readonly string[]): Record<string, SourceApproval["scope"]> | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value) || !sources?.length
    || sources.length > 1000 || new Set(sources).size !== sources.length
    || Object.keys(value).length !== sources.length || sources.some(source => !Object.hasOwn(value, source))) {
    throw new EmbeddingScopeMappingError("source_scopes requires an explicit sources list and exactly one scope for every selected source.");
  }
  try { return Object.fromEntries(Object.entries(value).map(([source, scope]) => [source, checkedEmbeddingScope(scope)])); }
  catch { throw new EmbeddingScopeMappingError("Use whole_source or source_locations with the current versionId and exact source locations."); }
}
