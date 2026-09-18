import { validPageBounds } from "../shared/locationMap.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { isDirectTextSourcePath } from "../shared/sourceFormats.js";
import { textLines } from "../shared/textLines.js";
import { currentSourceVersion, readSourceRegistry, reconcileSourceVersion, safeProjectFile, sameVersion, saveSourceRegistry, sourceVersionMismatch, withRegistryLock, type SourceVersion } from "./sourceRegistry.js";

export interface SourceTextRequest {
  line_start?: number; line_end?: number; location?: string; location_end?: string;
  query?: string; context_lines?: number; max_chars?: number; max_lines?: number;
  numbered?: boolean; version?: SourceVersion; start_column?: number; cursor_line?: number;
}
const hash = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
class SourceTextError extends Error {
  readonly code = "source_text_rejected";
  readonly publicMessage = true;
}
function integer(value: number | undefined, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > max) throw new SourceTextError("Invalid source text range or limit.");
  return result;
}

// Read bytes once: the returned text and map must describe precisely this snapshot.
async function snapshot(root: string, source: string, reconcile = true) {
  source = source.normalize("NFC");
  const record = (await readSourceRegistry(root)).sources[source];
  if (!record) throw new SourceTextError("Source is not registered.");
  const processed = record.lastProcessed;
  const canonical = processed?.parsedTextPath ?? (isDirectTextSourcePath(source) ? source : undefined);
  if (!canonical) throw new SourceTextError("Canonical text is unavailable; process the approved source first.");
  const bytes = await fs.readFile(await safeProjectFile(root, canonical));
  const version = await currentSourceVersion(root, source, record);
  if (hash(bytes) !== version.canonicalTextSha256 || sourceVersionMismatch(record, version)) {
    if (reconcile) await reconcileSourceVersion(root, source, record, version);
    throw new SourceTextError("Source text version changed. Call editorlm_get_source_processing_status with source. If the original changed, wait for EditorLM automatic registration; reopen the project folder if registration remains pending. For converted sources, process the changed approved source with editorlm_extract_source or editorlm_start_source_ocr. Never edit canonical files manually.");
  }
  const lines = textLines(bytes.toString("utf8"));
  let entries: Array<{sourceLocation: string; parsedTextLineStart: number; parsedTextLineEnd: number; [key: string]: any}> = [];
  if (processed?.locationMapPath) {
    const mapBytes = await fs.readFile(await safeProjectFile(root, processed.locationMapPath));
    const map = JSON.parse(mapBytes.toString("utf8"));
    if (hash(mapBytes) !== processed.locationMapSha256 || map.sourcePath !== source
      || map.canonicalTextSha256 !== version.canonicalTextSha256 || map.sourceSha256 !== version.sourceSha256
      || !validPageBounds(map)) throw new SourceTextError("Location map does not match canonical text version.");
    entries = map.entries;
    if (entries.some(e => typeof e.sourceLocation !== "string" || !Number.isInteger(e.parsedTextLineStart)
      || !Number.isInteger(e.parsedTextLineEnd) || e.parsedTextLineStart < 1 || e.parsedTextLineEnd < e.parsedTextLineStart
      || e.parsedTextLineEnd > lines.length)) throw new SourceTextError("Invalid location map boundaries.");
  }
  return { record, version, lines, entries };
}

export async function readSourceText(root: string, source: string, request: SourceTextRequest = {}) {
  source = source.normalize("NFC");
  const { record, version, lines, entries } = await snapshot(root, source);
  if (request.version && !sameVersion(request.version, version)) throw new SourceTextError("Source text version changed; restart the reading against the current version.");
  let start = integer(request.line_start, 1);
  const requestedEnd = integer(request.line_end, Math.max(1, lines.length));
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
  const maxChars = integer(request.max_chars, 12000, 40000), maxLines = integer(request.max_lines, 100, 300);
  const column = integer(request.start_column, 1);
  const cursor = integer(request.cursor_line, start);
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
  const output: Array<{ line: number; column: number; text: string; match: boolean; locations: unknown[] }> = [];
  let used = 0;
  let next: { line_start: number; start_column: number } | null = null;
  for (const n of [...selected].sort((a, b) => a - b)) {
    if (n < cursor) continue;
    const offset = n === cursor ? column - 1 : 0;
    if (offset > lines[n - 1]!.length) throw new SourceTextError("start_column exceeds the line length.");
    const locations = entries.filter(e => e.parsedTextLineStart <= n && e.parsedTextLineEnd >= n).map(e => ({
      sourceLocation: e.sourceLocation, parsedTextLineStart: e.parsedTextLineStart, parsedTextLineEnd: e.parsedTextLineEnd,
      link: source.toLowerCase().endsWith(".pdf") && /^page\[\d+\]$/.test(e.sourceLocation)
        ? `vscode://editorlm.editorlm/open-pdf?path=${encodeURIComponent(source)}&page=${e.sourceLocation.slice(5, -1)}` : source,
      ...(e.textOrigin ? { textOrigin: e.textOrigin } : {}),
      ...(e.unitKind ? { unitKind: e.unitKind, unitIndex: e.unitIndex, elementId: e.elementId,
        ...(e.outputIndex ? { outputIndex: e.outputIndex } : {}), ...(e.cellId ? { cellId: e.cellId } : {}) } : {}),
    }));
    const prefix = request.numbered === false ? "" : `${n}: `;
    const overhead = JSON.stringify(locations).length + 100 + prefix.length;
    const remaining = maxChars - used - overhead;
    if (output.length >= maxLines || remaining < 1) { next = { line_start: n, start_column: offset + 1 }; break; }
    const raw = lines[n - 1]!.slice(offset);
    let length = Math.min(raw.length, remaining);
    const row = (size: number) => ({ line: n, column: offset + 1, text: prefix + raw.slice(0, size), match: matches.includes(n), locations });
    while (length > 0 && JSON.stringify(row(length)).length + used + 1 > maxChars) length = Math.floor(length / 2);
    if (raw.length && !length) { next = { line_start: n, start_column: offset + 1 }; break; }
    const text = raw.slice(0, length);
    const item = row(length);
    output.push(item);
    used += JSON.stringify(item).length + 1;
    if (text.length < raw.length) { next = { line_start: n, start_column: offset + text.length + 1 }; break; }
  }
  if (next && !output.length) throw new SourceTextError("Output budget cannot hold one mapped line; increase max_chars.");
  return { source, version, totalLines: lines.length, range: { start, end }, rangeClipped: request.line_end !== undefined && requestedEnd > end, lines: output,
    textOrigin: record.lastProcessed?.textOrigin ?? (entries.length ? "mapped_per_location" : "original"),
    ...(record.supersededCorrection ? { supersededCorrection: record.supersededCorrection } : {}),
    limitation: entries.length ? "Unmapped separator lines have no original location; non-PDF links open the original file without a location jump." : "No conversion map; line numbers refer only to canonical text.",
    truncated: next !== null, continuation: next ? { ...request, cursor_line: next.line_start, start_column: next.start_column, version } : null };
}

export async function correctDirectSourceText(root: string, source: string, version: SourceVersion, text: string, origin: string) {
  source = source.normalize("NFC");
  if (!isDirectTextSourcePath(source)) throw new SourceTextError("This correction tool accepts direct text sources only; use page review for OCR.");
  if (typeof text !== "string" || !text.trim() || text.includes("\0") || text.length > 2_000_000) throw new SourceTextError("Supply complete corrected source text.");
  if (!["original_verified", "user_supplied_unverified"].includes(origin)) throw new SourceTextError("Invalid text origin.");
  return withRegistryLock(root, async () => {
    const current = await snapshot(root, source, false);
    if (!version || !sameVersion(version, current.version)) throw new SourceTextError("Source text version changed; correction rejected.");
    const registry = await readSourceRegistry(root);
    const record = registry.sources[source]!;
    // Immutable artifacts + one registry pointer commit: readers never pair generations.
    const stem = path.posix.parse(source).name;
    const slug = stem.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "source";
    const relative = `.editorlm/processed/${slug}--${hash(source).slice(0, 12)}/corrections/${randomUUID()}`;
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
    return { source, version: updatedVersion, textOrigin: origin, limitation: "Corrected direct text has no exact original line mapping.", ...(refreshError ? { refreshError } : {}) };
  });
}
