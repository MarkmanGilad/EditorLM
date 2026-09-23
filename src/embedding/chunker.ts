import { countEmbeddingInputTokens, maximumEmbeddingInputTokens } from "../gateway/embeddingContract.js";
import { maximumEmbeddingChunkCharacters } from "../gateway/embeddingInput.js";
import { sha256 } from "./fingerprints.js";
import { textLines } from "../shared/textLines.js";
import { embeddingChunkerVersion } from "./models.js";
import type { EmbeddableSource, EmbeddingChunk, PageSpan } from "./models.js";

export interface ChunkingOptions {
  targetCharacters?: number;
  maximumCharacters?: number;
  overlapCharacters?: number;
}

interface TextUnit {
  text: string;
  lineStart: number;
  lineEnd: number;
}

const defaultTargetCharacters = 1_500;
const defaultMaximumCharacters = 1_800;
const defaultOverlapCharacters = 200;

export function chunkSource(source: EmbeddableSource, options: ChunkingOptions = {}): EmbeddingChunk[] {
  const target = options.targetCharacters ?? defaultTargetCharacters;
  const maximum = Math.min(options.maximumCharacters ?? defaultMaximumCharacters, maximumEmbeddingChunkCharacters);
  const overlap = options.overlapCharacters ?? defaultOverlapCharacters;
  if (!Number.isInteger(target) || !Number.isInteger(maximum) || !Number.isInteger(overlap)
    || target < 256 || maximum < target || overlap < 0 || overlap >= target) {
    throw new Error("Invalid EditorLM chunking options.");
  }

  // Split at page boundaries before paragraph grouping; unlocated text remains
  // covered, and no overlap can cross a page boundary.
  const lines = textLines(source.text.replace(/\r\n?/g, "\n"));
  const boundaries = new Set<number>([1, lines.length + 1]);
  for (const location of source.locations) {
    if (!Number.isInteger(location.pageNumber) || location.pageNumber! < 1) continue;
    boundaries.add(Math.max(1, location.parsedTextLineStart));
    boundaries.add(Math.min(lines.length + 1, location.parsedTextLineEnd + 1));
  }
  const cuts = [...boundaries].filter(n => n >= 1 && n <= lines.length + 1).sort((a, b) => a - b);
  const allGroups: TextUnit[][] = [];
  for (let section = 0; section < cuts.length - 1; section++) {
  const start = cuts[section]!, end = cuts[section + 1]!;
  const units = splitIntoUnits(lines.slice(start - 1, end - 1).join("\n"), maximum)
    .map(unit => ({ ...unit, lineStart: unit.lineStart + start - 1, lineEnd: unit.lineEnd + start - 1 }));
  const groups: TextUnit[][] = [];
  let current: TextUnit[] = [];
  let length = 0;
  for (const unit of units) {
    const separator = current.length > 0 ? 2 : 0;
    if (current.length > 0 && (length + separator + unit.text.length > target
      || countEmbeddingInputTokens([[...current, unit].map(item => item.text).join("\n\n")]) > maximumEmbeddingInputTokens)) {
      groups.push(current);
      current = overlapUnits(current, overlap);
      length = joinedLength(current);
    }
    // Overlap is useful only when it still leaves room for the next full unit.
    while (current.length && (joinedLength(current) + 2 + unit.text.length > maximum
      || countEmbeddingInputTokens([[...current, unit].map(item => item.text).join("\n\n")]) > maximumEmbeddingInputTokens)) current.shift();
    current.push(unit);
    length = joinedLength(current);
    if (length >= maximum) {
      groups.push(current);
      current = overlapUnits(current, overlap);
      length = joinedLength(current);
    }
  }
  if (current.length > 0 && (groups.length === 0 || !isContainedTail(groups.at(-1)!, current))) {
    groups.push(current);
  }

  allGroups.push(...groups);
  }

  return allGroups.map((group, ordinal) => {
    const text = group.map((unit) => unit.text).join("\n\n").trim();
    const lineStart = group[0]!.lineStart;
    const lineEnd = group.at(-1)!.lineEnd;
    const textFingerprint = sha256(text);
    const matchingLocations = source.locations
      .filter((entry) => entry.parsedTextLineEnd >= lineStart && entry.parsedTextLineStart <= lineEnd);
    const pageSpans = collectPageSpans(matchingLocations, lineStart, lineEnd);
    const pages = pageSpans.map((span) => span.pageNumber);
    const pageIdentity = pageSpans.length > 0 ? `\0${JSON.stringify(pageSpans)}` : "";
    return {
      id: sha256(`${embeddingChunkerVersion}\0${source.sourceRevision ? JSON.stringify(source.sourceRevision) : source.relativePath}\0${ordinal}\0${textFingerprint}${pageIdentity}`),
      sourcePath: source.relativePath,
      sourceFingerprint: source.sourceFingerprint,
      ordinal,
      text,
      textFingerprint,
      lineStart,
      lineEnd,
      sourceLocations: [...new Set(matchingLocations.map((entry) => entry.sourceLocation))],
      pageStart: pages[0],
      pageEnd: pages.at(-1),
      pages: pages.length > 0 ? pages : undefined,
      pageSpans: pageSpans.length > 0 ? pageSpans : undefined,
      inputTokens: countEmbeddingInputTokens([text]),
    };
  });
}

function collectPageSpans(
  locations: EmbeddableSource["locations"],
  chunkLineStart: number,
  chunkLineEnd: number,
): PageSpan[] {
  const byPage = new Map<number, PageSpan>();
  for (const location of locations) {
    if (!Number.isInteger(location.pageNumber) || location.pageNumber! < 1) continue;
    const lineStart = Math.max(chunkLineStart, location.parsedTextLineStart);
    const lineEnd = Math.min(chunkLineEnd, location.parsedTextLineEnd);
    if (lineStart > lineEnd) continue;
    const existing = byPage.get(location.pageNumber!);
    byPage.set(location.pageNumber!, existing
      ? { pageNumber: location.pageNumber!, lineStart: Math.min(existing.lineStart, lineStart), lineEnd: Math.max(existing.lineEnd, lineEnd) }
      : { pageNumber: location.pageNumber!, lineStart, lineEnd });
  }
  return [...byPage.values()].sort((left, right) => left.pageNumber - right.pageNumber);
}

function splitIntoUnits(text: string, maximum: number): TextUnit[] {
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = textLines(normalized);
  const units: TextUnit[] = [];
  let paragraph: string[] = [];
  let startLine = 1;
  const flush = (endLine: number) => {
    const value = paragraph.join("\n").trim();
    if (value) units.push(...splitLongUnit({ text: value, lineStart: startLine, lineEnd: endLine }, maximum));
    paragraph = [];
  };
  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    if (!line.trim()) {
      flush(lineNumber - 1);
      startLine = lineNumber + 1;
      return;
    }
    if (paragraph.length === 0) startLine = lineNumber;
    paragraph.push(line);
  });
  flush(lines.length);
  return units;
}

function splitLongUnit(unit: TextUnit, maximum: number): TextUnit[] {
  if (unit.text.length <= maximum && countEmbeddingInputTokens([unit.text]) <= maximumEmbeddingInputTokens) return [unit];
  const parts: TextUnit[] = [];
  for (let start = 0; start < unit.text.length;) {
    let end = Math.min(start + maximum, unit.text.length);
    while (true) {
      // Never split a surrogate pair into two invalid JSON text inputs.
      if (end < unit.text.length && /[\uD800-\uDBFF]/u.test(unit.text[end - 1]!)) end--;
      if (countEmbeddingInputTokens([unit.text.slice(start, end)]) <= maximumEmbeddingInputTokens) break;
      end = start + Math.max(2, Math.floor((end - start) / 2));
    }
    const raw = unit.text.slice(start, end);
    const text = raw.trim();
    if (text) {
      const contentStart = start + raw.length - raw.trimStart().length;
      const lineStart = unit.lineStart + (unit.text.slice(0, contentStart).match(/\n/g)?.length ?? 0);
      parts.push({ text, lineStart, lineEnd: lineStart + (text.match(/\n/g)?.length ?? 0) });
    }
    start = end;
  }
  return parts;
}

function overlapUnits(units: TextUnit[], maximumCharacters: number): TextUnit[] {
  if (maximumCharacters === 0) return [];
  const selected: TextUnit[] = [];
  let length = 0;
  for (let index = units.length - 1; index >= 0; index -= 1) {
    const unit = units[index]!;
    if (selected.length > 0 && length + 2 + unit.text.length > maximumCharacters) break;
    if (selected.length === 0 && unit.text.length > maximumCharacters) break;
    selected.unshift(unit);
    length = joinedLength(selected);
  }
  return selected;
}

function joinedLength(units: TextUnit[]): number {
  return units.reduce((total, unit) => total + unit.text.length, 0) + Math.max(0, units.length - 1) * 2;
}

function isContainedTail(previous: TextUnit[], current: TextUnit[]): boolean {
  return current.length <= previous.length
    && current.every((unit, index) => unit === previous[previous.length - current.length + index]);
}
