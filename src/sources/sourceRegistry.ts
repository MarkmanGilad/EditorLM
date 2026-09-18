import { sourceCoverageComplete, validCoverage } from "../shared/sourceCoverage.js";
import { validatedAcquisition } from "./acquisition.js";
import { activeMarkdown, lineReferences } from "../shared/markdownReferences.js";
import { existingProjectPath } from "../shared/projectPaths.js";
import { validPageBounds } from "../shared/locationMap.js";
import { docxMappingEvidence, visualCoverageComplete } from "../shared/visualSourceContract.js";
import { createWriterEnvironmentValidator } from "../shared/writerEnvironment.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { canonicalEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { isDirectTextSourcePath } from "../shared/sourceFormats.js";
import { textLines } from "../shared/textLines.js";
import { currentSummaryRequirement, invalidateSummaryRequirement, retireSummaries, summaryWaived, validSummaryRequirement, type SummaryRequirement } from "./summaryPolicy.js";

export class RegistryError extends Error {
  readonly code = "source_registry_rejected";
  readonly publicMessage = true;
}

export interface SourceVersion { sourceSha256: string; canonicalTextSha256: string | null }
export interface ContextSummary {
  id: string;
  path: string;
  context: string;
  version: SourceVersion;
  complete: boolean;
  sha256: string;
  stale?: boolean;
}

export function sourceSummaryDirectory(source: string): string {
  source = source.normalize("NFC");
  const slug = path.posix.parse(source).name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "source";
  return `.editorlm/knowledge/documents/${slug}--${createHash("sha256").update(source).digest("hex").slice(0, 12)}`;
}
// Preserve processor-owned and future fields when changing navigation metadata.
export interface RegistryRecord {
  [key: string]: any;
  sourceSha256?: string;
  navigation?: {
    version: SourceVersion;
    summaryKind?: "combined";
    description?: string;
    generalSummaryPath?: string;
    contextSummaries?: Record<string, ContextSummary>;
    context?: string;
    complete?: boolean;
    stale?: boolean;
    summaryHashes?: Record<string, string>;
    summaryRequirement?: SummaryRequirement;
    retiredSummaries?: Array<{ version: SourceVersion; generalSummaryPath?: string; summaryHashes?: Record<string, string>; context?: string; contextSummaries?: Record<string, ContextSummary> }>;
  };
}
export interface SourceRegistry {
  schemaVersion: 1;
  updatedAt?: string;
  sources: Record<string, RegistryRecord>;
}
export const registryRelative = ".editorlm/state/source-registry.json";
export const corpusRelative = ".editorlm/knowledge/corpus/CORPUS_MAP.md";

export async function fileSha256(file: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}

export async function safeProjectFile(root: string, relative: string): Promise<string> {
  if (!relative || relative.includes("\\") || path.isAbsolute(relative)
    || relative.split("/").some(part => !part || part === "." || part === "..")) throw new RegistryError("Invalid project-relative path.");
  const resolvedRoot = await fs.realpath(root);
  const target = await existingProjectPath(root, relative);
  const rel = path.relative(resolvedRoot, target);
  if (rel.startsWith("..") || path.isAbsolute(rel) || !(await fs.stat(target)).isFile()) throw new RegistryError("Path must be a file inside the project.");
  return target;
}

export async function readSourceRegistry(root: string): Promise<SourceRegistry> {
  let text: string;
  try { text = await fs.readFile(path.join(root, registryRelative), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, sources: {} };
    throw error;
  }
  return parseSourceRegistry(text);
}

function parseSourceRegistry(text: string): SourceRegistry {
  const recovery = " Preserve .editorlm/state/source-registry.json. Check and restore .editorlm/state/source-registry.json.bak if valid; if no valid backup exists, request recovery assistance. Do not reset the registry automatically.";
  let value: SourceRegistry;
  try { value = JSON.parse(text); }
  catch { throw new RegistryError("Source registry JSON is damaged." + recovery); }
  if (!value || value.schemaVersion !== 1 || !value.sources || Array.isArray(value.sources) || typeof value.sources !== "object") throw new RegistryError("Invalid source registry schema." + recovery);
  return value;
}

async function publish(target: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, content, "utf8");
    // Windows readers (including sync clients) can briefly deny replacement.
    // Retry the same atomic rename; never remove the current registry first.
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(temporary, target); break; }
      catch (error) {
        if (attempt >= 19 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
  }
  finally { await fs.unlink(temporary).catch(() => {}); }
}

export class RegistryBusyError extends Error {
  readonly code = "registry_busy";
  readonly publicMessage = true;
  constructor() { super("The source registry is busy. Wait for the current operation, then retry; existing processing results are preserved."); }
}

// Keep these timings and the ownerless recovery protocol identical in registry_state.py.
const ownerlessGraceMs = 10_000;
const cleanupAttempts = 20;
const cleanupDelayMs = 50;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function removeLockOwner(lock: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { await fs.unlink(path.join(lock, "owner")); return; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return;
      if (attempt + 1 >= cleanupAttempts || !["EBUSY", "EPERM", "EACCES"].includes(code ?? "")) throw error;
      await pause(cleanupDelayMs);
    }
  }
}
async function removeLockDirectory(lock: string): Promise<void> {
  for (let attempt = 0; attempt < cleanupAttempts; attempt++) {
    try { await fs.rmdir(lock); return; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return;
      if (!["EBUSY", "ENOTEMPTY", "EPERM", "EACCES"].includes(code ?? "")) break;
      if (attempt + 1 < cleanupAttempts) await pause(cleanupDelayMs);
    }
  }
  // Owner was removed first; an old empty directory can be recovered later.
  console.warn("Source registry lock cleanup deferred; automatic recovery will retry.");
}

// Also used by registry_state.py: short, cross-process critical sections only.
export async function withRegistryLock<T>(root: string, action: () => Promise<T>): Promise<T> {
  const lock = path.join(root, ".editorlm/state/source-registry.lock");
  await fs.mkdir(path.dirname(lock), { recursive: true });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try { await fs.mkdir(lock); await fs.writeFile(path.join(lock, "owner"), String(process.pid), { flag: "wx" }); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const owner = Number(await fs.readFile(path.join(lock, "owner"), "utf8").catch(() => ""));
      if (owner > 0) {
        try { process.kill(owner, 0); }
        catch (failure) {
          if ((failure as NodeJS.ErrnoException).code === "ESRCH") {
            const abandoned = `${lock}.abandoned-${randomUUID()}`;
            try { await fs.rename(lock, abandoned); await removeLockOwner(abandoned); await removeLockDirectory(abandoned); }
            catch { /* Another process may have recovered the same abandoned lock. */ }
          }
        }
      }
      // Never rename an ownerless directory: rmdir atomically refuses a newly
      // written owner. The grace period protects mkdir -> owner publication.
      try {
        if (Date.now() - (await fs.stat(lock)).mtimeMs >= ownerlessGraceMs && (await fs.readdir(lock)).length === 0) {
          await fs.rmdir(lock);
        }
      } catch { /* Busy, no longer empty, or recovered by another contender. */ }
      if (Date.now() >= deadline) throw new RegistryBusyError();
      await pause(25);
    }
  }
  try { return await action(); } finally {
    // Cleanup must never replace a successful commit or the action's own error.
    try { await removeLockOwner(lock); await removeLockDirectory(lock); }
    catch { console.warn("Source registry owner cleanup failed; preserve the registry and retry later."); }
  }
}

const clean = (value: string) => value.replace(/[\r\n]+/g, " ").replace(/[<>]/g, "").trim();
const link = (value: string) => `[${clean(value).replace(/[\[\]]/g, "")}](../../../${value.split("/").map(encodeURIComponent).join("/")})`;
// Match Python's Unicode code-point ordering, including supplementary characters.
function compareSourcePaths(a: string, b: string): number {
  const left = Array.from(a.normalize("NFC"), c => c.codePointAt(0)!);
  const right = Array.from(b.normalize("NFC"), c => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return left[i]! - right[i]!;
  }
  return left.length - right.length;
}

function sourceCodeSpan(value: string): string {
  const fence = "`".repeat(1 + Math.max(0, ...(value.match(/`+/g) ?? []).map(run => run.length)));
  const pad = value.startsWith("`") || value.endsWith("`") || (value.startsWith(" ") && value.endsWith(" ")) ? " " : "";
  return fence + pad + value + pad + fence;
}

function duplicateFingerprint(record: RegistryRecord): string | undefined {
  const hash = record.sourceSha256;
  // Conversion failure does not invalidate an observed source hash. A conflicting
  // historical source version remains excluded until registration reconciles it.
  return typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash)
    && (record.lastProcessed?.sourceSha256 === undefined || record.lastProcessed.sourceSha256 === hash) ? hash : undefined;
}
export function registeredComplete(record: RegistryRecord, source = ""): boolean {
  const nav = record.navigation;
  return Boolean(nav && nav.complete && !nav.stale && nav.description?.trim()
    && (summaryWaived(record) ? !nav.generalSummaryPath && !Object.keys(nav.contextSummaries ?? {}).length
      : nav.summaryKind === "combined" && nav.generalSummaryPath && nav.context?.trim() && nav.summaryHashes?.[nav.generalSummaryPath])
    && nav.version.sourceSha256 === record.sourceSha256
    && nav.version.canonicalTextSha256 === (record.lastProcessed?.canonicalTextSha256 ?? null)
    && record.lastAttempt?.outcome === "processed" && !record.lastProcessed?.ocrUnresolvedCount
    && record.lastProcessed?.ocrReviewStatus !== "complete-with-limitations" && visualCoverageComplete(record, source) && sourceCoverageComplete(record, source));
}

export function renderCorpus(registry: SourceRegistry): string {
  const lines = ["# Corpus Map", "", "Generated from source-registry.json. Do not edit.", ""];
  const representatives = new Map<string, string>();
  for (const [rawSource, record] of Object.entries(registry.sources).sort(([a], [b]) => compareSourcePaths(a, b))) {
    const source = rawSource.normalize("NFC");
    const nav = record.navigation;
    const current = nav?.version.sourceSha256 === record.sourceSha256
      && nav?.version.canonicalTextSha256 === (record.lastProcessed?.canonicalTextSha256 ?? null);
    const status = registeredComplete(record, source) ? "complete" : nav && (!current || nav.stale) ? "stale" : record.lastAttempt?.outcome === "failed" ? "failed" : "incomplete";
    lines.push(`## ${clean(source)}`, `- Source: ${link(source)}`, `- Status: ${status}`,
      `- Description: ${nav?.description ? clean(nav.description) + (current ? "" : " (stale)") : "Not yet described"}`);
    const policy = currentSummaryRequirement(record);
    lines.push(`- Summary requirement: ${policy?.status ?? "required"}${policy ? ` (${policy.reason})` : ""}`);
    const fingerprint = duplicateFingerprint(record);
    if (fingerprint) {
      const representative = representatives.get(fingerprint);
      if (representative !== undefined) lines.push(`- Duplicate of: ${sourceCodeSpan(representative)}`);
      else representatives.set(fingerprint, source);
    }
    const canonical = record.lastProcessed?.parsedTextPath;
    if (canonical) lines.push(`- Canonical text: ${link(canonical)}`);
    if (record.lastProcessed?.locationMapPath) lines.push(`- Location map: ${link(record.lastProcessed.locationMapPath)}`);
    if (nav?.generalSummaryPath) lines.push(`- Combined summary: ${link(nav.generalSummaryPath)}`);
    for (const [id, summary] of Object.entries(nav?.contextSummaries ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      const currentSummary = summary.version.sourceSha256 === record.sourceSha256 && summary.version.canonicalTextSha256 === record.lastProcessed?.canonicalTextSha256;
      const state = !currentSummary || summary.stale ? "stale" : summary.complete ? "complete" : "incomplete";
      lines.push(`- Additional context ${id} (${state}): ${link(summary.path)} — ${clean(summary.context)}`);
    }
    if (nav?.context) lines.push(`- Context: ${clean(nav.context)}`);
    if (record.lastProcessed?.ocrUnresolvedCount) lines.push(`- Unresolved pages: ${record.lastProcessed.ocrUnresolvedCount}`);
    lines.push("");
  }
  return lines.join("\n");
}

export async function refreshCorpus(root: string, registry?: SourceRegistry): Promise<{ path: string; mappedSources: string[]; complete: boolean; refreshError?: string }> {
  const data = registry ?? await readSourceRegistry(root);
  const mappedSources = Object.keys(data.sources).sort(compareSourcePaths);
  const result = { path: corpusRelative, mappedSources, complete: mappedSources.length > 0 && mappedSources.every(source => registeredComplete(data.sources[source]!, source)) };
  try { await publish(path.join(root, corpusRelative), renderCorpus(data)); return result; }
  catch (error) { return { ...result, refreshError: `Corpus refresh failed; last valid map retained: ${String(error)}` }; }
}

export async function saveSourceRegistry(root: string, registry: SourceRegistry): Promise<string | undefined> {
  for (const record of Object.values(registry.sources)) {
    invalidateSummaryRequirement(record);
    const version = { sourceSha256: record.sourceSha256 ?? "", canonicalTextSha256: record.lastProcessed?.canonicalTextSha256 ?? null };
    if (record.navigation && !sameVersion(record.navigation.version, version)) { record.navigation.complete = false; record.navigation.stale = true; }
    for (const summary of Object.values(record.navigation?.contextSummaries ?? {})) {
      if (!sameVersion(summary.version, version)) { summary.complete = false; summary.stale = true; }
    }
  }
  const target = path.join(root, registryRelative);
  let previous: string | undefined;
  try { previous = await fs.readFile(target, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (previous !== undefined) {
    parseSourceRegistry(previous); // A damaged file must never replace the valid backup.
    await publish(`${target}.bak`, previous);
  }
  registry.updatedAt = new Date().toISOString();
  await publish(path.join(root, registryRelative), `${JSON.stringify(registry, null, 2)}\n`);
  return (await refreshCorpus(root, registry)).refreshError;
}

export async function currentSourceVersion(root: string, source: string, record: RegistryRecord): Promise<SourceVersion> {
  const sourceSha256 = await fileSha256(await safeProjectFile(root, source));
  const canonical = record.lastProcessed?.parsedTextPath ?? (isDirectTextSourcePath(source) ? source : undefined);
  return { sourceSha256, canonicalTextSha256: canonical ? await fileSha256(await safeProjectFile(root, canonical)) : null };
}

function readinessFailure(error: unknown, strictIo: boolean): void {
  if (strictIo && !(error instanceof RegistryError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

export async function canonicalValid(root: string, source: string, record: RegistryRecord, strictIo = false): Promise<boolean> {
  try {
    const processed = record.lastProcessed;
    if (!processed || record.lastAttempt?.outcome !== "processed" || processed.ocrUnresolvedCount
      || processed.ocrReviewStatus === "complete-with-limitations" || !visualCoverageComplete(record, source) || !sourceCoverageComplete(record, source)) return false;
    const canonical = processed.parsedTextPath ?? (isDirectTextSourcePath(source) ? source : undefined);
    if (!canonical || (!isDirectTextSourcePath(source) && !processed.locationMapPath)) return false;
    const text = await fs.readFile(await safeProjectFile(root, canonical), "utf8");
    if (!text.trim()) return false;
    if (processed.locationMapPath) {
      const map = JSON.parse(await fs.readFile(await safeProjectFile(root, processed.locationMapPath), "utf8"));
      if (!validPageBounds(map) || (map.sourcePath && map.sourcePath !== source)) return false;
      const count = textLines(text).length;
      if (map.entries.some((e: any) => typeof e.sourceLocation !== "string" || !Number.isInteger(e.parsedTextLineStart)
        || !Number.isInteger(e.parsedTextLineEnd) || e.parsedTextLineStart < 1 || e.parsedTextLineEnd < e.parsedTextLineStart || e.parsedTextLineEnd > count)) return false;
      if (processed.locationMapSha256 && await fileSha256(await safeProjectFile(root, processed.locationMapPath)) !== processed.locationMapSha256) return false;
      const environmentCurrent = createWriterEnvironmentValidator();
      if (record.format === "docx" || processed.sourceContainer === "xlsx") for (const asset of map.visualAssets) for (const item of asset.occurrences) {
        const m = item.review?.mapping;
        if (!m || m.sourceSha256 !== record.sourceSha256 || m.elementId !== item.elementId || m.contextSha256 !== item.contextSha256
          || (await Promise.all(docxMappingEvidence(m).map(async ([file, sha]) => await fileSha256(await safeProjectFile(root, file)) === sha))).some(ok => !ok)) return false;
        if (m.method === "agent_visual" && !await environmentCurrent(JSON.parse(await fs.readFile(await safeProjectFile(root, m.manifestPath), "utf8")))) return false;
      }
    }
    return true;
  } catch (error) { readinessFailure(error, strictIo); return false; }
}

/** Evaluate current readiness on a private copy. Never writes or acquires a registry lock. */
export async function inspectSourceReadiness(root: string, source: string, original: RegistryRecord, verifyVersion = false, strictIo = false) {
  const record: RegistryRecord = structuredClone(original);
  const p = record.lastProcessed;
  let version: SourceVersion | undefined;
  if (verifyVersion || p?.coverage || record.navigation?.complete
    || (p?.parsedTextPath && currentSummaryRequirement(record)?.reason === "managed_source")) {
    version = await currentSourceVersion(root, source, record).catch(error => { readinessFailure(error, strictIo); return undefined; });
  }
  if (p?.coverage && !p.coverage.invalidated) {
    const mapHash = p.locationMapPath ? await safeProjectFile(root, p.locationMapPath).then(fileSha256).catch(error => { readinessFailure(error, strictIo); return undefined; }) : null;
    if (!validCoverage(p.coverage, record.format) || !version || version.sourceSha256 !== p.coverage.sourceSha256
      || version.canonicalTextSha256 !== p.coverage.canonicalTextSha256 || mapHash !== p.coverage.locationMapSha256) {
      p.coverage.invalidated = true;
      if (record.navigation) { record.navigation.complete = false; record.navigation.stale = true; }
    }
  }
  if (version && sourceVersionMismatch(record, version)) markSourceVersionStale(record, version);
  // Evaluate canonical artifacts even when navigation is not yet complete.
  // Stored coverage counts alone cannot prove retained visual evidence current.
  const canonicalCurrent = await canonicalValid(root, source, record, strictIo);
  if (p?.parsedTextPath && currentSummaryRequirement(record)?.reason === "managed_source" && !registeredComplete(record, source)
    && version && !sourceVersionMismatch(record, version) && canonicalCurrent
    && record.navigation?.description?.trim()) {
    record.navigation.version = version;
    record.navigation.complete = true;
    record.navigation.stale = false;
  }
  if (!summaryWaived(record)) {
    for (const [id, summary] of Object.entries(record.navigation?.contextSummaries ?? {})) {
      if (summary.complete && !await contextSummaryValid(root, source, record, id, summary, strictIo)) {
        summary.complete = false;
        summary.stale = true;
      }
    }
  }
  const complete = await checkSourceComplete(root, source, record, strictIo, canonicalCurrent);
  if (!complete && record.navigation?.complete) {
    record.navigation.complete = false;
    record.navigation.stale = true;
  }
  return { record, version, complete, canonicalCurrent, changed: JSON.stringify(record) !== JSON.stringify(original) };
}

/** Explicitly publish computed readiness, rechecking the latest record under its lock. */
export async function refreshSourceReadiness(root: string, source: string, record: RegistryRecord, verifyVersion = false, strictIo = false) {
  const latest = (await readSourceRegistry(root)).sources[source] ?? record;
  const inspected = await inspectSourceReadiness(root, source, latest, verifyVersion, strictIo);
  if (!inspected.changed) return { ...inspected, refreshError: undefined as string | undefined };
  return withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root);
    const current = registry.sources[source];
    if (!current) throw new RegistryError("Source is no longer registered.");
    const evaluated = await inspectSourceReadiness(root, source, current, verifyVersion, strictIo);
    if (!evaluated.changed) return { ...evaluated, refreshError: undefined as string | undefined };
    registry.sources[source] = evaluated.record;
    const refreshError = await saveSourceRegistry(root, registry);
    return { ...evaluated, refreshError };
  });
}

export async function sourceComplete(root: string, source: string, record: RegistryRecord): Promise<boolean> {
  const result = await refreshSourceReadiness(root, source, record);
  if (result.refreshError) console.warn(result.refreshError);
  return result.complete;
}

async function checkSourceComplete(root: string, source: string, record: RegistryRecord, strictIo = false, canonicalCurrent?: boolean): Promise<boolean> {
  if (!registeredComplete(record, source) || !(canonicalCurrent ?? await canonicalValid(root, source, record, strictIo))) return false;
  try {
    const version = await currentSourceVersion(root, source, record);
    if (!sameVersion(version, record.navigation!.version)) return false;
    if (summaryWaived(record)) return true;
    const summary = record.navigation!.generalSummaryPath!;
    const artifact = await summaryArtifact(root, source, summary);
    if (artifact.sha256 !== record.navigation!.summaryHashes?.[summary]) return false;
    validateSummaryCompletion(artifact.text, await canonicalLineCount(root, source, record));
    return true;
  } catch (error) { readinessFailure(error, strictIo); return false; }
}
export const sameVersion = (a: SourceVersion, b: SourceVersion) => a.sourceSha256 === b.sourceSha256 && a.canonicalTextSha256 === b.canonicalTextSha256;

async function contextSummaryValid(root: string, source: string, record: RegistryRecord, id: string, summary: ContextSummary, strictIo = false): Promise<boolean> {
  try {
    const artifact = await summaryArtifact(root, source, summary.path, id);
    if (summary.stale || !sameVersion(summary.version, await currentSourceVersion(root, source, record)) || artifact.sha256 !== summary.sha256) return false;
    validateSummaryCompletion(artifact.text, await canonicalLineCount(root, source, record));
    return true;
  } catch (error) { readinessFailure(error, strictIo); return false; }
}

// Optional context work never controls primary source/embedding readiness.
export async function validateContextSummaries(root: string, source: string, record: RegistryRecord): Promise<boolean> {
  if (summaryWaived(record)) return false;
  let changed = false;
  for (const [id, summary] of Object.entries(record.navigation?.contextSummaries ?? {})) {
    if (!summary.complete) continue;
    if (await contextSummaryValid(root, source, record, id, summary)) continue;
    await withRegistryLock(root, async () => {
      const registry = await readSourceRegistry(root);
      const current = registry.sources[source]?.navigation?.contextSummaries?.[id];
      if (!current || JSON.stringify(current) !== JSON.stringify(summary)) return;
      current.complete = false;
      current.stale = true;
      changed = true;
      const error = await saveSourceRegistry(root, registry);
      if (error) console.warn(error);
    });
  }
  return changed;
}

export function sourceVersionMismatch(record: RegistryRecord, version: SourceVersion): boolean {
  return record.sourceSha256 !== version.sourceSha256
    || (record.lastProcessed?.sourceSha256 !== undefined && record.lastProcessed.sourceSha256 !== version.sourceSha256)
    || (record.lastProcessed?.canonicalTextSha256 ?? null) !== version.canonicalTextSha256;
}

function markSourceVersionStale(record: RegistryRecord, version: SourceVersion): void {
  // The original's observed hash changes; historical product hashes do not.
  record.sourceSha256 = version.sourceSha256;
  if (record.lastProcessed?.coverage) record.lastProcessed.coverage.invalidated = true;
  invalidateSummaryRequirement(record);
  if (record.navigation) { record.navigation.complete = false; record.navigation.stale = true; }
  for (const summary of Object.values(record.navigation?.contextSummaries ?? {})) { summary.complete = false; summary.stale = true; }
}

async function canonicalLineCount(root: string, source: string, record: RegistryRecord): Promise<number> {
  const canonical = record.lastProcessed?.parsedTextPath ?? source;
  return textLines(await fs.readFile(await safeProjectFile(root, canonical), "utf8")).length;
}

function validateSummaryCompletion(text: string, totalLines: number): void {
  const reject = (offset: number, reason: string): never => {
    const prefix = text.slice(0, offset);
    const line = prefix.split("\n").length;
    const column = offset - prefix.lastIndexOf("\n");
    throw new RegistryError(`Summary line ${line}, column ${column}: ${reason}`);
  };
  const progress = activeMarkdown(text).indexOf("<!-- editorlm-summary-progress:");
  if (progress >= 0) reject(progress, "Remove the progress marker after checking coverage before reporting completion.");
  let count = 0;
  for (const ref of lineReferences(text)) {
    if (ref.error) reject(ref.offset, ref.error);
    if (ref.source) reject(ref.offset, "Use this source summary's implicit [L1] or [L1-L2] references.");
    if (ref.end! > totalLines) reject(ref.offset, `Line reference is outside canonical bounds 1-${totalLines}.`);
    count++;
  }
  if (!count) reject(0, "At least one canonical line reference is required.");
}

async function summaryArtifact(root: string, source: string, relative: string, id?: string, registry?: SourceRegistry): Promise<{ text: string; sha256: string }> {
  const expected = `${sourceSummaryDirectory(source)}/${id === undefined ? "GENERAL_SUMMARY.md" : `contexts/${id}.md`}`;
  if (relative !== expected) throw new RegistryError(`Summary must use its source-specific path: ${expected}`);
  const target = await safeProjectFile(root, relative);
  if (path.relative(path.join(await fs.realpath(root), expected), target).normalize("NFC") !== "") throw new RegistryError("Summary cannot alias another path.");
  // Cross-source identity checks run only when reporting; readiness stays linear in the selected artifacts.
  if (registry) {
    const info = await fs.stat(target, { bigint: true });
    for (const [otherSource, record] of Object.entries(registry.sources)) {
      const summaries = [record.navigation?.generalSummaryPath, ...Object.values(record.navigation?.contextSummaries ?? {}).map(item => item.path)];
      for (const other of summaries) {
        if (!other || (otherSource === source && other === relative)) continue;
        const otherInfo = await safeProjectFile(root, other).then(file => fs.stat(file, { bigint: true })).catch(() => undefined);
        if (otherInfo && info.dev === otherInfo.dev && info.ino === otherInfo.ino) throw new RegistryError("A summary file cannot be shared across sources or summaries.");
      }
    }
  }
  const bytes = await fs.readFile(target);
  const text = bytes.toString("utf8");
  if (!text.trim()) throw new RegistryError("Summary is empty.");
  return { text, sha256: createHash("sha256").update(bytes).digest("hex") };
}

export async function reconcileSourceVersion(root: string, source: string, record: RegistryRecord, version: SourceVersion): Promise<string | undefined> {
  if (!sourceVersionMismatch(record, version)) return;
  return withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root);
    if (JSON.stringify(registry.sources[source]) !== JSON.stringify(record)) return;
    const current = registry.sources[source]!;
    markSourceVersionStale(current, version);
    if (JSON.stringify(current) === JSON.stringify(record)) return;
    return saveSourceRegistry(root, registry);
  });
}

export async function updateSourceNavigation(root: string, source: string, version: SourceVersion, fields: Record<string, unknown>): Promise<unknown> {
  source = source.normalize("NFC");
  const layout = await readProjectLayoutVersion(root);
  if (canonicalEvidenceSourcePath(source, layout) !== source) throw new RegistryError("Use an exact registered evidence source path.");
  const allowed = new Set(["description", "generalSummaryPath", "context", "complete", "contextSummary", "summaryRequirement", "acquisition"]);
  if (!fields || typeof fields !== "object" || Array.isArray(fields) || !Object.keys(fields).length || Object.keys(fields).some(key => !allowed.has(key))) throw new RegistryError("Unsupported navigation fields.");
  for (const [key, value] of Object.entries(fields)) {
    if (key === "contextSummary" || key === "summaryRequirement" || key === "acquisition") continue;
    if (key === "complete" ? typeof value !== "boolean" : typeof value !== "string" || value.length > (key === "description" ? 2000 : 4000) || !value.trim()) throw new RegistryError(`Invalid ${key}.`);
  }
  if (!version || !/^[a-f0-9]{64}$/.test(version.sourceSha256) || (version.canonicalTextSha256 !== null && !/^[a-f0-9]{64}$/.test(version.canonicalTextSha256))) throw new RegistryError("Invalid source version.");
  return withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root);
    const record = registry.sources[source];
    if (!record) throw new RegistryError("Source is not registered.");
    const actual = await currentSourceVersion(root, source, record);
    if (sourceVersionMismatch(record, actual)) {
      markSourceVersionStale(record, actual);
      const refreshError = await saveSourceRegistry(root, registry);
      throw new RegistryError("Source version changed; recheck the relevant source before updating." + (refreshError ? ` ${refreshError}` : ""));
    }
    if (!sameVersion(version, actual)) throw new RegistryError("Source version changed; recheck the relevant source before updating.");
    // A deliberate report may attest a fully read direct-text representation.
    // Registration and readiness reads never enter this publication path.
    if (isDirectTextSourcePath(source) && record.lastProcessed && !record.lastProcessed.coverage) {
      const text = await fs.readFile(await safeProjectFile(root, record.lastProcessed.parsedTextPath ?? source), "utf8");
      const linked = record.format === "markdown" && /!\[[^\]]*\]|<(?:img|object|iframe|svg|video|audio|canvas|embed|picture)\b/i.test(text);
      record.lastProcessed.coverage = {
        schemaVersion: 1, adapter: `${record.format}:1`, sourceSha256: actual.sourceSha256,
        canonicalTextSha256: actual.canonicalTextSha256, locationMapSha256: record.lastProcessed.locationMapSha256 ?? null,
        scope: { kind: "whole", context: typeof fields.context === "string" ? fields.context : "Direct source report", description: "Complete literal text; code is not executed and external content is not fetched." },
        tool: { name: "EditorLM direct text report", version: "1" },
        domains: [{ id: "text", domain: "text", status: "reviewed", scanned: true, presence: "present", capabilities: ["detect", "extract"], basis: "Complete registered text read at the checked version.", note: "Literal text only; no code execution." },
          ...(record.format === "markdown" ? [{ id: "linked-content", domain: "linked-content", status: linked ? "pending" : "reviewed", scanned: true, presence: linked ? "present" : "absent", capabilities: ["detect"], basis: "Markdown image and embedded HTML scan.", note: linked ? "Inspect embedded content with an available tool." : "No embedded image/object syntax found." }] : [])],
      };
    }
    if (fields.acquisition !== undefined) {
      let acquisition;
      try { acquisition = validatedAcquisition(fields.acquisition, actual.sourceSha256); }
      catch (error) { throw new RegistryError((error as Error).message); }
      if (record.acquisition && JSON.stringify(record.acquisition) !== JSON.stringify(acquisition)) {
        throw new RegistryError("Acquisition provenance is immutable; preserve the previous source and register a separate acquired file.");
      }
      record.acquisition = acquisition;
      const { acquisition: ignored, ...remaining } = fields;
      fields = remaining;
      if (!Object.keys(fields).length) {
        const refreshError = await saveSourceRegistry(root, registry);
        return { source, version, acquisition, complete: registeredComplete(record, source), ...(refreshError ? { refreshError } : {}) };
      }
    }
    const previous = record.navigation;
    invalidateSummaryRequirement(record);
    if (fields.summaryRequirement !== undefined) {
      const input = fields.summaryRequirement;
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new RegistryError("Invalid summary policy object.");
      if (Object.hasOwn(input, "sourceSha256") || Object.hasOwn(input, "decidedAt")) {
        throw new RegistryError("Omit summaryRequirement.sourceSha256 and decidedAt; the update tool stamps them from the verified version and current time.");
      }
      const policy = { ...input, sourceSha256: version.sourceSha256, decidedAt: new Date().toISOString() };
      if (!validSummaryRequirement(policy) || policy.decidedBy === "editorlm" || policy.sourceSha256 !== version.sourceSha256) {
        throw new RegistryError("Invalid summary policy. Report a law_default classification or an explicit user_decision with the user's request quote; managed identity is internal only.");
      }
      const prior = currentSummaryRequirement(record);
      if (policy.decidedBy === "agent" && (prior?.decidedBy === "user" || prior?.decidedBy === "editorlm")) {
        throw new RegistryError("The existing user or managed summary decision takes precedence.");
      }
      if (policy.classification) {
        if (!sameVersion(policy.classification.version, version) || !await canonicalValid(root, source, record)) throw new RegistryError("Classification requires current converted canonical text.");
        const count = await canonicalLineCount(root, source, record);
        for (const range of policy.classification.lineRanges) {
          const [start, end = start] = range.match(/\d+/g)!.map(Number);
          if (start! > end! || end! > count) throw new RegistryError("Classification line range is outside canonical bounds.");
        }
      }
      fields = { ...fields, summaryRequirement: policy };
    }
    const effective = { ...record, navigation: { ...previous, version, ...(fields.summaryRequirement !== undefined ? { summaryRequirement: fields.summaryRequirement as SummaryRequirement } : {}) } };
    if (summaryWaived(effective) && (fields.generalSummaryPath !== undefined || fields.contextSummary !== undefined || fields.context !== undefined)) {
      throw new RegistryError("A waived source has no active summaries or context. Revoke the waiver before reporting a combined or context summary.");
    }
    if (fields.contextSummary !== undefined) {
      if (Object.keys(fields).length !== 1 || !previous?.generalSummaryPath || !await checkSourceComplete(root, source, record)) {
        throw new RegistryError("Finish initial processing and the combined summary before reporting a later context. Include all initially known contexts together in that summary.");
      }
      const summary = fields.contextSummary as Record<string, unknown>;
      if (!summary || typeof summary !== "object" || Array.isArray(summary)
        || Object.keys(summary).some(key => !["id", "path", "context", "complete"].includes(key))
        || typeof summary.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(summary.id)
        || typeof summary.context !== "string" || !summary.context.trim() || summary.context.length > 4000
        || typeof summary.complete !== "boolean") throw new RegistryError("Invalid additional context summary.");
      const expected = `${sourceSummaryDirectory(source)}/contexts/${summary.id}.md`;
      if (summary.path !== expected || summary.path === previous.generalSummaryPath) throw new RegistryError("Use the source's separate contexts/<id>.md path.");
      const prior = previous.contextSummaries && Object.hasOwn(previous.contextSummaries, summary.id) ? previous.contextSummaries[summary.id] : undefined;
      if (prior && (prior.context !== summary.context || prior.path !== summary.path)) throw new RegistryError("Context IDs retain their original topic and path; use a new ID for another context.");
      const artifact = await summaryArtifact(root, source, expected, summary.id, registry);
      if (summary.complete) validateSummaryCompletion(artifact.text, await canonicalLineCount(root, source, record));
      const entry: ContextSummary = { id: summary.id, path: expected, context: summary.context, complete: summary.complete,
        version, sha256: artifact.sha256, stale: false };
      previous.contextSummaries = { ...previous.contextSummaries, [summary.id]: entry };
      const refreshError = await saveSourceRegistry(root, registry);
      return { source, version, contextSummary: entry, complete: registeredComplete(record, source), ...(refreshError ? { refreshError } : {}) };
    }
    const nav = { ...previous, version, ...fields,
      ...(fields.generalSummaryPath !== undefined ? { summaryKind: "combined" } : {}) } as NonNullable<RegistryRecord["navigation"]>;
    // A content edit invalidates a previous completion report unless explicitly re-reported.
    if (fields.complete === undefined && ((previous && !sameVersion(previous.version, version)) || Object.keys(fields).some(key => key !== "description"))) nav.complete = false;
    if (summaryWaived(effective)) {
      // Retire with the original summary version, before replacing navigation's version.
      const retired = { ...previous, version: previous?.version ?? version };
      retireSummaries(retired);
      nav.retiredSummaries = retired.retiredSummaries;
      delete nav.generalSummaryPath; delete nav.contextSummaries; delete nav.context;
      delete nav.summaryKind; delete nav.summaryHashes;
      if (fields.complete === true) {
        if (!nav.description?.trim() || !await canonicalValid(root, source, record)) throw new RegistryError("Completion requires valid canonical text, locations where applicable, and a description.");
        nav.stale = false;
      }
      record.navigation = nav;
      const refreshError = await saveSourceRegistry(root, registry);
      return { source, version, complete: registeredComplete(record, source), ...(refreshError ? { refreshError } : {}) };
    }
    const hashes: Record<string, string> = {};
    for (const summary of [nav.generalSummaryPath]) {
      if (!summary) continue;
      if (Object.values(nav.contextSummaries ?? {}).some(item => item.path === summary)) throw new RegistryError("The combined summary must remain separate from additional contexts.");
      const artifact = await summaryArtifact(root, source, summary, undefined, registry);
      if (fields.complete === true) validateSummaryCompletion(artifact.text, await canonicalLineCount(root, source, record));
      if (fields.complete !== true && previous?.complete && artifact.sha256 !== previous.summaryHashes?.[summary]) { nav.complete = false; nav.stale = true; }
      hashes[summary] = artifact.sha256;
    }
    if (fields.complete === true) {
      if (nav.summaryKind !== "combined" || !nav.generalSummaryPath || !nav.context?.trim() || !nav.description?.trim()
        || !await canonicalValid(root, source, record)) throw new RegistryError("Completion requires valid canonical text, locations where applicable, a description, and a current combined summary with context (general when no Project Subject exists).");
      nav.summaryHashes = hashes;
      nav.stale = false;
    }
    record.navigation = nav;
    const refreshError = await saveSourceRegistry(root, registry);
    return { source, version, complete: registeredComplete(record, source), ...(refreshError ? { refreshError } : {}) };
  });
}
