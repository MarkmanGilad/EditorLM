import { isSystemSource } from "./regulationsDescription.js";
import { directTextCoverage, sourceCoverageComplete, validCoverage } from "../shared/sourceCoverage.js";
import { markdownImageDomains } from "../shared/markdownImages.js";
import { validatedAcquisition } from "./acquisition.js";
import { existingProjectPath } from "../shared/projectPaths.js";
import { validPageBounds } from "../shared/locationMap.js";
import { nativePdfScansWithoutText, validPdfPageInventory } from "../shared/pdfReview.js";
import { visualCoverageComplete } from "../shared/visualSourceContract.js";
import { validateRetainedVisualEvidence, validateLinkedImageEvidence } from "./retainedVisualEvidence.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { canonicalEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { isDirectTextSourcePath, isMediaSourcePath } from "../shared/sourceFormats.js";
import { textLines } from "../shared/textLines.js";
import { advanceSourceVersion, publishDomainState, sourceRevision, type SourceLifecycle, validSourceLifecycle, validSourceApproval, type SourceApproval } from "../shared/sourceState.js";
import { synchronizePublishedSourceState, hasRecordedSourceReview, pendingCompletionNote, scanDetectionNote } from "./sourceStatePublication.js";

export class RegistryError extends Error {
  readonly code = "source_registry_rejected";
  readonly publicMessage = true;
}

export interface SourceVersion { sourceSha256: string; canonicalTextSha256: string | null; sourceId?: string; versionId?: string; canonicalRevision?: number }
// Preserve processor-owned and future fields when changing navigation metadata.
export interface RegistryRecord {
  [key: string]: any;
  sourceSha256?: string;
  sourceFileStamp?: string;
  navigation?: {
    version: SourceVersion;
    description?: string;
    complete?: boolean;
    stale?: boolean;
  };
}
export interface SourceRegistry {
  schemaVersion: 2;
  updatedAt?: string;
  sources: Record<string, RegistryRecord>;
  deletedSources: Record<string, { record: RegistryRecord; lastPath: string; deletedAt: string }>;
  approvals: Record<string, SourceApproval>;
  unresolvedIdentities: Record<string, Record<string, unknown>>;
}
export const emptySourceRegistry = (): SourceRegistry => ({ schemaVersion: 2, sources: {}, deletedSources: {}, approvals: {}, unresolvedIdentities: {} });
export const registryRelative = ".editorlm/state/source-registry.json";
export const corpusRelative = ".editorlm/knowledge/corpus/CORPUS_MAP.md";

export async function fileSha256(file: string): Promise<string> {
  const digest = createHash("sha256");
  if (isMediaSourcePath(file)) {
    // A long recording still needs a fresh digest on every check. Reuse one bounded
    // buffer for the duration of this read instead of allocating one per chunk.
    const handle = await fs.open(file, "r");
    try {
      const buffer = Buffer.allocUnsafe(2 * 1024 * 1024);
      for (;;) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
        if (!bytesRead) break;
        digest.update(buffer.subarray(0, bytesRead));
      }
    } finally { await handle.close(); }
  } else {
    for await (const chunk of createReadStream(file)) digest.update(chunk);
  }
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

// Keep the same number of attempts. Allow brief Windows file locks
// to clear, including locks that last more than a second. Uncontended I/O never waits.
const registryReadWaitMs = [50, 50, 100, 200, 400, 600, 800] as const;

// Match project_layout.py. A concurrent atomic replace can briefly deny a
// Windows reader access. Never replay the operation or discard an existing file.
async function readRegistryText(target: string): Promise<string | undefined> {
  for (let attempt = 0; ; attempt++) {
    try { return await fs.readFile(target, "utf8"); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt === 0 && code === "ENOENT") return undefined;
      if (attempt >= registryReadWaitMs.length || !["EPERM", "EACCES", "EBUSY"].includes(code ?? "")) throw error;
      await pause(process.platform === "win32" ? registryReadWaitMs[attempt]! : 50);
    }
  }
}

export async function readSourceRegistry(root: string): Promise<SourceRegistry> {
  const text = await readRegistryText(path.join(root, registryRelative));
  return text === undefined ? emptySourceRegistry() : parseSourceRegistry(text);
}

function parseSourceRegistry(text: string): SourceRegistry {
  const recovery = " Preserve .editorlm/state/source-registry.json. Check and restore .editorlm/state/source-registry.json.bak if valid; if no valid backup exists, request recovery assistance. Do not reset the registry automatically.";
  let value: SourceRegistry;
  try { value = JSON.parse(text); }
  catch { throw new RegistryError("Source registry JSON is damaged." + recovery); }
  if (value && Number(value.schemaVersion) === 1) throw new RegistryError("Unsupported source registry schema. Use a new test project; existing project data is unchanged. No migration is available.");
  const dictionary = (item: unknown): item is Record<string, any> => !!item && typeof item === "object" && !Array.isArray(item);
  if (!value || value.schemaVersion !== 2 || ![value.sources, value.deletedSources, value.approvals, value.unresolvedIdentities].every(dictionary)) throw new RegistryError("Invalid source registry schema." + recovery);
  const identities = new Set<string>();
  for (const record of [...Object.values(value.sources), ...Object.values(value.deletedSources).map(item => item?.record)]) {
    if (!validSourceLifecycle(record) || (record as RegistryRecord).sourceSha256 !== record.versions[record.currentVersion]!.sourceSha256
      || identities.has(record.sourceId)) throw new RegistryError("Invalid source identity or version history." + recovery);
    identities.add(record.sourceId);
  }
  if (Object.entries(value.deletedSources).some(([id, item]) => id !== item.record.sourceId || typeof item.lastPath !== "string"
    || typeof item.deletedAt !== "string" || !Number.isFinite(Date.parse(item.deletedAt)))
    || Object.values(value.approvals).some(approval => !validSourceApproval(approval))
    || Object.values(value.unresolvedIdentities).some(item => !dictionary(item))) throw new RegistryError("Invalid source registry metadata." + recovery);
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
        // Match atomic_text in registry_state.py.
        await pause(process.platform === "win32" ? 50 * (1 + Math.floor(attempt / 5)) : 50);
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
  if (record.relocationRecovery) return false;
  const nav = record.navigation;
  return Boolean(nav && nav.complete && !nav.stale && nav.description?.trim()
    && nav.version.sourceSha256 === record.sourceSha256
    && nav.version.canonicalTextSha256 === (record.lastProcessed?.canonicalTextSha256 ?? null)
    && record.lastAttempt?.outcome === "processed" && !record.lastProcessed?.ocrUnresolvedCount
    && (!record.lastProcessed?.ocrReviewStatus || record.lastProcessed.ocrReviewStatus === "complete")
    && visualCoverageComplete(record, source) && sourceCoverageComplete(record, source));
}

export function renderCorpus(registry: Pick<SourceRegistry, "sources"> & Partial<Pick<SourceRegistry, "approvals">>): string {
  const lines = ["# Corpus Map", "", "Generated from source-registry.json. Do not edit.", ""];
  lines.push("## Legend", "",
    "- **Status:** `complete` was checked at the last registry save; `stale` means source or canonical text changed and must be read again; `failed` means follow the recovery action returned by source status; `incomplete` covers every other registered state.",
    "- **System source:** `yes` marks matching managed content at an installation path; it does not imply processing or review completion.",
    "- **Description `(stale)`:** the recorded description no longer matches current source or canonical text.",
    "- **Duplicate of:** identical original bytes; it does not merge source identity, evidence, approvals, or embedding scope.",
    "- **Page-scan detection limit:** a recorded coverage limitation to report, not pending agent work.",
    "- This map reflects the last saved registry state. Use current source status for live readiness or the next action.", "");
  const representatives = new Map<string, string>();
  for (const [rawSource, record] of Object.entries(registry.sources).sort(([a], [b]) => compareSourcePaths(a, b))) {
    const source = rawSource.normalize("NFC");
    const nav = record.navigation;
    if (record.migrationHold) lines.push(`<!-- Source correction binding requires recovery. -->`);
    const current = nav?.version.sourceSha256 === record.sourceSha256
      && nav?.version.canonicalTextSha256 === (record.lastProcessed?.canonicalTextSha256 ?? null);
    const status = record.migrationHold ? "migration_hold" : registeredComplete(record, source) ? "complete" : nav && (!current || nav.stale) ? "stale" : record.lastAttempt?.outcome === "failed" ? "failed" : "incomplete";
    lines.push(`## ${clean(source)}`, `- Source: ${link(source)}`, `- Status: ${status}`, `- System source: ${isSystemSource(source, record) ? "yes" : "no"}`,
      `- Description: ${nav?.description ? clean(nav.description) + (current ? "" : " (stale)") : "Not yet described"}`);
    if (record.migrationHold) lines.push(`- Migration hold: ${clean(record.migrationHold.reason)}; ${clean(record.migrationHold.nextAction)}`);
    const fingerprint = duplicateFingerprint(record);
    if (fingerprint) {
      const representative = representatives.get(fingerprint);
      if (representative !== undefined) lines.push(`- Duplicate of: ${sourceCodeSpan(representative)}`);
      else representatives.set(fingerprint, source);
    }
    const canonical = record.lastProcessed?.parsedTextPath;
    if (canonical) lines.push(`- Canonical text: ${link(canonical)}`);
    if (record.lastProcessed?.locationMapPath) lines.push(`- Location map: ${link(record.lastProcessed.locationMapPath)}`);
    if (record.lastProcessed?.ocrUnresolvedCount) lines.push(`- Unresolved pages: ${record.lastProcessed.ocrUnresolvedCount}`);
    const coverage = record.lastProcessed?.coverage;
    if (record.format === "pdf" && validCoverage(coverage, "pdf") && coverage.sourceSha256 === record.sourceSha256
      && coverage.canonicalTextSha256 === record.lastProcessed?.canonicalTextSha256) {
      const scanLimit = scanDetectionNote(record);
      if (scanLimit) lines.push(`- ${scanLimit}`);
      const proposals = coverage.domains.find((domain: any) => domain.id === "appearance")?.reviewSuggestions;
      if (Array.isArray(proposals) && proposals.length) {
        const visible = proposals.slice(0, 20).map((item: any) => `${clean(item.sourceLocation)}: vector drawing, not reviewed${item.deferred ? " (deferred by user)" : ""}`);
        lines.push(`- Optional visual review: ${visible.join("; ")}${proposals.length > 20 ? `; ${proposals.length - 20} more in the review queue` : ""}. Does not block completion.`);
      }
    }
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

export async function saveSourceRegistry(root: string, registry: SourceRegistry, options: { reconcileProcessing?: boolean; changedSource?: string } = {}): Promise<string | undefined> {
  parseSourceRegistry(JSON.stringify(registry));
  for (const [source, record] of options.reconcileProcessing === false ? [] : Object.entries(registry.sources)) {
    // Single-file registration has not changed any other publication. Avoid
    // re-reading every PDF's text, locations and reviews for each file added.
    if (options.changedSource !== undefined && source !== options.changedSource) continue;
    if (record.observedSourceSha256 && record.observedSourceSha256 !== record.sourceSha256) {
      if (await fileSha256(await safeProjectFile(root, source)) !== record.observedSourceSha256) throw new RegistryError("Source changed during readiness refresh.");
      record.sourceSha256 = record.observedSourceSha256;
      advanceSourceVersion(record as any, record.sourceSha256!);
    }
    delete record.observedSourceSha256;
    if (record.relocationRecovery && record.relocationRecovery.versionId !== record.currentVersion) delete record.relocationRecovery;
    const version = { ...sourceRevision(record as RegistryRecord & SourceLifecycle), sourceSha256: record.sourceSha256 ?? "", canonicalTextSha256: record.lastProcessed?.canonicalTextSha256 ?? null };
    if (record.navigation && !sameVersion(record.navigation.version, version)) { record.navigation.complete = false; record.navigation.stale = true; }
    await synchronizePublishedSourceState(root, source, record);
  }
  const target = path.join(root, registryRelative);
  const previous = await readRegistryText(target);
  if (previous !== undefined) {
    parseSourceRegistry(previous); // A damaged file must never replace the valid backup.
    await publish(`${target}.bak`, previous);
  }
  registry.updatedAt = new Date().toISOString();
  parseSourceRegistry(JSON.stringify(registry));
  await publish(path.join(root, registryRelative), `${JSON.stringify(registry, null, 2)}\n`);
  return (await refreshCorpus(root, registry)).refreshError;
}

export async function currentSourceVersion(root: string, source: string, record: RegistryRecord): Promise<SourceVersion> {
  const sourceSha256 = await fileSha256(await safeProjectFile(root, source));
  const canonical = record.lastProcessed?.parsedTextPath ?? (isDirectTextSourcePath(source) ? source : undefined);
  return { ...sourceRevision(record as RegistryRecord & SourceLifecycle), sourceSha256, canonicalTextSha256: canonical ? await fileSha256(await safeProjectFile(root, canonical)) : null };
}

function readinessFailure(error: unknown, strictIo: boolean): void {
  if (strictIo && !(error instanceof RegistryError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

export async function canonicalValid(root: string, source: string, record: RegistryRecord, strictIo = false): Promise<boolean> {
  if (record.relocationRecovery) return false;
  try {
    const processed = record.lastProcessed;
    if (!processed || record.lastAttempt?.outcome !== "processed" || processed.ocrUnresolvedCount
      || (processed.ocrReviewStatus && processed.ocrReviewStatus !== "complete") || !visualCoverageComplete(record, source) || !sourceCoverageComplete(record, source)) return false;
    const canonical = processed.parsedTextPath ?? (isDirectTextSourcePath(source) ? source : undefined);
    if (!canonical || (!isDirectTextSourcePath(source) && !processed.locationMapPath)) return false;
    const text = await fs.readFile(await safeProjectFile(root, canonical), "utf8");
    if (!text.trim()) return false;
    if (["markdown", "html", "rtf", "email"].includes(record.format)) for (const item of processed.coverage.domains) {
      if (item.visualKind === "linked-image" || ["img", "image", "input"].includes(item.objectType)) await validateLinkedImageEvidence(root, record, item.id);
    }
    if (processed.locationMapPath) {
      const map = JSON.parse(await fs.readFile(await safeProjectFile(root, processed.locationMapPath), "utf8"));
      if (!validPageBounds(map) || (map.sourcePath && map.sourcePath !== source)) return false;
      const count = textLines(text).length;
      if (map.entries.some((e: any) => typeof e.sourceLocation !== "string" || !Number.isInteger(e.parsedTextLineStart)
        || !Number.isInteger(e.parsedTextLineEnd) || e.parsedTextLineStart < 1 || e.parsedTextLineEnd < e.parsedTextLineStart || e.parsedTextLineEnd > count)) return false;
      if (processed.locationMapSha256 && await fileSha256(await safeProjectFile(root, processed.locationMapPath)) !== processed.locationMapSha256) return false;
      if (processed.kind === "pdf-extracted" && !record.ocrPending && validPdfPageInventory(map.pdfInventory, record.sourceSha256!)
        && nativePdfScansWithoutText(map, processed)) return false;
      if (record.format === "docx" || processed.sourceContainer === "xlsx") for (const asset of map.visualAssets) for (const item of asset.occurrences) {
        const m = item.review?.mapping;
        await validateRetainedVisualEvidence(root, m, item, record.sourceSha256!);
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
    || (p?.parsedTextPath && record.managedSourceIdentity?.sha256 === record.sourceSha256)) {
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
  if (p?.canonicalTextSha256 && p.sourceSha256 === record.sourceSha256 && !record.observedSourceSha256) publishDomainState(record as RegistryRecord & SourceLifecycle, sourceRevision(record as RegistryRecord & SourceLifecycle), "completion",
    canonicalCurrent ? { status: hasRecordedSourceReview(p) ? "finished" : "not_required", note: "Current coverage has no remaining mandatory obligations." + (scanDetectionNote(record) ? " " + scanDetectionNote(record) : "") }
      : { status: "pending", note: await pendingCompletionNote(root, source, record) });
  if (p?.parsedTextPath && record.managedSourceIdentity?.sha256 === record.sourceSha256 && !registeredComplete(record, source)
    && version && !sourceVersionMismatch(record, version) && canonicalCurrent
    && record.navigation?.description?.trim()) {
    record.navigation.version = version;
    record.navigation.complete = true;
    record.navigation.stale = false;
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
    return true;
  } catch (error) { readinessFailure(error, strictIo); return false; }
}
export const sameVersion = (a: SourceVersion, b: SourceVersion) => a.sourceSha256 === b.sourceSha256 && a.canonicalTextSha256 === b.canonicalTextSha256;
/** Mutation guard: equal bytes are insufficient after replacement or a later canonical revision. */
export const samePublicationVersion = (a: SourceVersion | undefined, b: SourceVersion) => Boolean(a
  && typeof a.sourceId === "string" && a.sourceId === b.sourceId && a.versionId === b.versionId
  && Number.isSafeInteger(a.canonicalRevision) && a.canonicalRevision === b.canonicalRevision && sameVersion(a, b));


export function sourceVersionMismatch(record: RegistryRecord, version: SourceVersion): boolean {
  return record.sourceSha256 !== version.sourceSha256
    || (record.lastProcessed?.sourceSha256 !== undefined && record.lastProcessed.sourceSha256 !== version.sourceSha256)
    || (record.lastProcessed?.canonicalTextSha256 ?? null) !== version.canonicalTextSha256;
}

function markSourceVersionStale(record: RegistryRecord, version: SourceVersion): void {
  // The original's observed hash changes; historical product hashes do not.
  if (record.sourceSha256 !== version.sourceSha256) record.observedSourceSha256 = version.sourceSha256;
  if (record.lastProcessed?.coverage) record.lastProcessed.coverage.invalidated = true;
  if (record.navigation) { record.navigation.complete = false; record.navigation.stale = true; }
}

export async function updateSourceNavigation(root: string, source: string, version: SourceVersion, fields: Record<string, unknown>): Promise<unknown> {
  source = source.normalize("NFC");
  const layout = await readProjectLayoutVersion(root);
  if (canonicalEvidenceSourcePath(source, layout) !== source) throw new RegistryError("Use an exact registered evidence source path.");
  const allowed = new Set(["description", "complete", "acquisition", "approval"]);
  if (!fields || typeof fields !== "object" || Array.isArray(fields) || !Object.keys(fields).length || Object.keys(fields).some(key => !allowed.has(key))) throw new RegistryError("Unsupported navigation fields.");
  for (const [key, value] of Object.entries(fields)) {
    if (["acquisition", "approval"].includes(key)) continue;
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
    if (!samePublicationVersion(version, actual)) {
      if (Object.keys(fields).length === 1 && fields.approval !== undefined && version.sourceId === actual.sourceId && version.versionId === actual.versionId && version.sourceSha256 === actual.sourceSha256) {
        throw new RegistryError("Canonical text was republished after this version was read. An approval report does not depend on text content: copy the current version from editorlm_get_source_processing_status and resend.");
      }
      throw new RegistryError("Source version changed; recheck the relevant source before updating.");
    }
    if (fields.approval !== undefined) {
      if (Object.keys(fields).length !== 1) throw new RegistryError("Report an explicit scope approval separately from processing results.");
      const input = fields.approval as Record<string, unknown>;
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new RegistryError("approval must be an object.");
      if (Object.keys(input).some(key => !["id", "domains", "scope", "maintainOnUpdate", "requestQuote", "replacesApprovalIds"].includes(key))) throw new RegistryError("approval contains an unsupported key.");
      if (typeof input.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(input.id)) throw new RegistryError("approval.id must contain 1-128 letters, digits, _ or -, starting with a letter or digit; dots are not allowed.");
      const { id, ...body } = input;
      const existing = registry.approvals[id];
      const approval = { ...body, sourceId: record.sourceId, approvedVersionId: existing?.approvedVersionId ?? record.currentVersion, approvedAt: existing?.approvedAt ?? new Date().toISOString() };
      if (!validSourceApproval(approval)) {
        const baseline = { sourceId: record.sourceId, approvedAt: new Date().toISOString(), domains: ["extraction"], scope: { kind: "whole_source" }, maintainOnUpdate: false, requestQuote: "approved" };
        for (const field of ["domains", "scope", "maintainOnUpdate", "requestQuote", "replacesApprovalIds"]) {
          if (!validSourceApproval({ ...baseline, [field]: input[field] })) throw new RegistryError(`approval.${field} is invalid; use the published approval schema.`);
        }
        throw new RegistryError("approval source identity or approval timestamp is invalid.");
      }
      if (approval.scope.kind === "source_locations" && approval.scope.versionId !== record.currentVersion) {
        throw new RegistryError("A bounded approval must name the current content version; do not reuse old locations without explicit scope mapping approval.");
      }
      if (existing) {
        const equal = JSON.stringify(existing.replacesApprovalIds ?? []) === JSON.stringify(approval.replacesApprovalIds ?? [])
          && existing.sourceId === approval.sourceId && existing.requestQuote === approval.requestQuote
          && existing.maintainOnUpdate === approval.maintainOnUpdate
          && JSON.stringify(existing.domains) === JSON.stringify(approval.domains)
          && existing.scope.kind === approval.scope.kind
          && (existing.scope.kind === "whole_source" || approval.scope.kind === "source_locations"
            && existing.scope.versionId === approval.scope.versionId && JSON.stringify(existing.scope.locations) === JSON.stringify(approval.scope.locations));
        if (!equal) {
          const stem = path.posix.parse(source).name.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 40) || "source";
          throw new RegistryError(`Approval ID "${id}" is already recorded for another source or with different content. Approval IDs are unique per project: report this source with its own ID (for example "${id.slice(0, 86)}-${stem}"), letters, digits, "_" and "-" only. This does not create or widen user approval.`);
        }
        return { source, version, approvalId: id, approval: existing, alreadyRecorded: true };
      }
      for (const replacedId of approval.replacesApprovalIds ?? []) {
        const previous = registry.approvals[replacedId];
        if (!previous || previous.sourceId !== record.sourceId || !previous.maintainOnUpdate || !approval.maintainOnUpdate
          || previous.scope.kind !== "source_locations" || previous.scope.versionId === record.currentVersion
          || !previous.domains.every(domain => approval.domains.includes(domain)
            && record.maintenance.approvalRefs[domain]?.includes(replacedId))) {
          throw new RegistryError("A mapped approval may replace only active earlier-version bounded approvals of this source, retaining their domains.");
        }
      }
      registry.approvals[id] = approval;
      for (const replacedId of approval.replacesApprovalIds ?? []) {
        for (const domain of registry.approvals[replacedId]!.domains) {
          record.maintenance.approvalRefs[domain] = record.maintenance.approvalRefs[domain]!.filter((ref: string) => ref !== replacedId);
        }
      }
      for (const domain of approval.domains) {
        record.maintenance.approvalRefs[domain] = [...(record.maintenance.approvalRefs[domain] ?? []), id];
      }
      const refreshError = await saveSourceRegistry(root, registry);
      return { source, version, approvalId: id, approval, ...(refreshError ? { refreshError } : {}) };
    }
    // A deliberate report may attest a fully read direct-text representation.
    // Registration and readiness reads never enter this publication path.
    if (isDirectTextSourcePath(source) && record.lastProcessed && !record.lastProcessed.coverage) {
      const imageInventory = record.format === "markdown" ? markdownImageDomains(await fs.readFile(await safeProjectFile(root, source), "utf8"), actual.sourceSha256) : undefined;
      if (imageInventory) record.lastProcessed.markdownImageInventory = { version: 1, sourceSha256: actual.sourceSha256, ...imageInventory };
      record.lastProcessed.coverage = directTextCoverage(record.format, actual.sourceSha256, actual.canonicalTextSha256,
        record.lastProcessed.locationMapSha256 ?? null, imageInventory);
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
    const nav = { ...previous, version, ...fields } as NonNullable<RegistryRecord["navigation"]>;
    // A content edit invalidates a previous completion report unless explicitly re-reported.
    if (fields.complete === undefined && ((previous && !sameVersion(previous.version, version)) || Object.keys(fields).some(key => key !== "description"))) nav.complete = false;
    if (fields.complete === true) {
      if (!nav.description?.trim() || !await canonicalValid(root, source, record)) throw new RegistryError("Completion requires valid canonical text, locations where applicable, and a description.");
      nav.stale = false;
    }
    record.navigation = nav;
    const refreshError = await saveSourceRegistry(root, registry);
    return { source, version, complete: registeredComplete(record, source), ...(refreshError ? { refreshError } : {}) };
  });
}


/** Use inside the registry transaction, before writing any canonical artifacts. */
export function assertCanonicalWriterAvailable(record: RegistryRecord): void {
  if (record.activeOperations?.extraction || record.activeOperations?.completion) {
    throw new RegistryError("A canonical writer is active for this source; wait for processing to finish before publishing a correction or review.");
  }
}
