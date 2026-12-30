import { assertProjectMigrationReady, recordMigrationHold } from "../project/projectMigrationGate.js";
import { directTextCoverage } from "../shared/sourceCoverage.js";
import { createHash } from "node:crypto";
import { maximumSourceStabilityAttempts, observeStableSource, sameSourceFileStats, sourceFileStamp, sourceStabilitySampleMs, SourceFileUnstableError } from "./sourceFileStability.js";
import { existingProjectPath } from "../shared/projectPaths.js";
import { markdownImageDomains } from "../shared/markdownImages.js";
import { withRegistryLock, readSourceRegistry, saveSourceRegistry, fileSha256, type RegistryRecord, type SourceRegistry as RegistryContract } from "./sourceRegistry.js";
import { advanceSourceVersion, createSourceLifecycle, sourceRevision, publishDomainState } from "../shared/sourceState.js";
import { nestedProjectFolder, ProjectBoundary } from "../shared/projectBoundary.js";
import { reconcileSourceIdentities, type SourceAbsenceWindow } from "./sourceIdentity.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { Dirent, Stats } from "node:fs";
import { textLines } from "../shared/textLines.js";
import { readManagedSourceIdentities, type SourceRegistrationOptions } from "../capabilities/managedSourceIdentities.js";
import { applyManagedSourceDescription, type ManagedSourceIdentity } from "./regulationsDescription.js";
import { automaticCloudWork } from "../gateway/automaticCloudWork.js";
import { failedOcrJournalRename, failedOcrRoute } from "./sourceProcessingRequests.js";
import type { AutomaticWorkAdmission } from "../core/automaticWorkAdmission.js";

import { getSourceFormat, isDirectTextSourcePath, isRegisterableSourcePath, projectDataPath, unreadableOfficePackage, type SourceFormat } from "../shared/sourceFormats.js";
import { canonicalEvidenceSourcePath, isEvidenceSourcePath, readProjectLayoutVersion, type ProjectLayoutVersion } from "../core/projectLayout.js";

export type BasicProcessingOutcome = "processed" | "failed" | "not-applicable" | "identity-unresolved" | "deferred";

// A retry hint, not another work queue. The next funded scan reads the current
// filesystem and registry; no source bytes or stale watcher operations are kept.
const deferredRegistrations = new Map<string, symbol>();
export function sourceRegistrationNeedsRetry(projectRoot: string): boolean {
  return deferredRegistrations.has(path.resolve(projectRoot));
}
function deferRegistration(projectRoot: string, relativePath: string): BasicProcessingResult {
  const root = path.resolve(projectRoot);
  deferredRegistrations.set(root, Symbol());
  return { outcome: "deferred", relativePath };
}
async function admittedRegistration<T>(admission: AutomaticWorkAdmission,
  deferred: () => T, work: () => Promise<T>): Promise<T> {
  const release = admission.begin();
  if (!release) return deferred();
  try { return await work(); }
  finally { release(); }
}

export interface BasicProcessingResult {
  outcome: BasicProcessingOutcome;
  relativePath: string;
  refreshError?: string;
  temporaryAccessFailure?: true;
}

export interface BasicProcessingSummary {
  registered: number;
  failed: number;
  pendingRegistration: number;
}

interface SourceRegistry extends RegistryContract {
  sources: Record<string, SourceRecord>;
}

interface SourceRecord extends RegistryRecord {
  format: SourceFormat;
  lastProcessed?: {
    sourceSha256?: string;
    canonicalTextSha256?: string | null;
    sourceModifiedAtMs: number;
    sourceSizeBytes: number;
    processedAt: string;
    processorVersion: 1;
    kind: string;
    textOrigin?: string;
    characterCount?: number;
    lineCount?: number;
    estimatedTokenCount?: number;
    parsedTextPath?: string;
    locationMapPath?: string;
    coverage?: ReturnType<typeof directTextCoverage>;
    markdownImageInventory?: ReturnType<typeof markdownImageDomains> & { version: number; sourceSha256: string };
  };
  lastAttempt: {
    at: string;
    outcome: "processed" | "failed" | "review-required" | "review-ready";
    error?: string;
  };
}

export function isBasicTextSource(relativePath: string): boolean {
  return isDirectTextSourcePath(relativePath);
}

function registrationMatchesFile(record: RegistryRecord, stats: Stats): boolean {
  const baseline = record.lastProcessed;
  if (!stats.isFile() || !record.sourceSha256 || record.lastAttempt?.outcome === "failed"
    || baseline?.sourceSha256 !== record.sourceSha256 || baseline.sourceSizeBytes !== stats.size
    || !(Math.abs(baseline.sourceModifiedAtMs - stats.mtimeMs) < 1)) return false;
  if (record.sourceFileStamp !== undefined) return record.sourceFileStamp === sourceFileStamp(stats);
  // Without a stamp, a more recent change time still requires checking bytes.
  return stats.ctimeMs < Date.parse(baseline.processedAt) + 1;
}

class RegistrationPublicationError extends Error {
  constructor(readonly original: unknown, readonly retryable: boolean) {
    super(`Could not save source registration: ${original instanceof Error ? original.message : String(original)}`);
  }
}

async function persistRegistration<T>(write: () => Promise<T>, retryable = true): Promise<T> {
  try { return await write(); }
  catch (error) { throw new RegistrationPublicationError(error, retryable); }
}

export async function processBasicTextSource(
  projectRoot: string,
  relativePath: string,
  options?: SourceRegistrationOptions,
  admission: AutomaticWorkAdmission = automaticCloudWork,
): Promise<BasicProcessingResult> {
  return admittedRegistration(admission, () => deferRegistration(projectRoot, relativePath), async () => {
    await assertProjectMigrationReady(projectRoot);
    await reconcileCurrentSourceIdentities(projectRoot);
    if (!admission.canStart()) return deferRegistration(projectRoot, relativePath);
    return processBasicTextSourceWithIdentities(projectRoot, relativePath, await readManagedSourceIdentities(projectRoot, options));
  });
}

async function processBasicTextSourceWithIdentities(
  projectRoot: string,
  relativePath: string,
  identities: readonly ManagedSourceIdentity[],
  verifyContent = false,
): Promise<BasicProcessingResult> {
  for (let attempt = 1; ; attempt++) {
    try { return await processBasicTextSourceAttempt(projectRoot, relativePath, identities, attempt, verifyContent); }
    catch (error) {
      const temporaryPublicationFailure = error instanceof RegistrationPublicationError && error.retryable
        && ["EPERM", "EACCES", "EBUSY"].includes((error.original as NodeJS.ErrnoException)?.code ?? "");
      if ((!(error instanceof SourceFileUnstableError) && !temporaryPublicationFailure) || attempt >= maximumSourceStabilityAttempts) throw error;
      // Release the lock before retrying source stability or registry publication.
      await new Promise(resolve => setTimeout(resolve, sourceStabilitySampleMs * attempt));
    }
  }
}

async function processBasicTextSourceAttempt(
  projectRoot: string,
  relativePath: string,
  identities: readonly ManagedSourceIdentity[],
  stabilityAttempt: number,
  verifyContent: boolean,
): Promise<BasicProcessingResult> {
  await assertProjectMigrationReady(projectRoot);
  const snapshot = await readSourceRegistry(projectRoot);
  if (recordMigrationHold(snapshot.sources[relativePath])) return { outcome: "not-applicable", relativePath };
  const layoutVersion = await readProjectLayoutVersion(projectRoot);
  const canonicalPath = canonicalEvidenceSourcePath(relativePath, layoutVersion);
  if (!canonicalPath || !isRegisterableSourcePath(canonicalPath) || await new ProjectBoundary(projectRoot).excludes(canonicalPath)) {
    return { outcome: "not-applicable", relativePath };
  }
  relativePath = canonicalPath;

  // Sampling waits outside the lock. Unchanged registrations retain their
  // metadata-only fast path; a change after that check requires another sample.
  let stableSourceSha256: string | undefined;
  let unchangedSample: { hash: string; stats: Awaited<ReturnType<typeof fs.stat>> } | undefined;
  let stabilityError: unknown;
  if (isBasicTextSource(relativePath)) {
    try {
      const target = await existingProjectPath(projectRoot, relativePath);
      const stats = await fs.stat(target);
      const record = snapshot.sources[relativePath];
      const baseline = record?.lastProcessed;
      if (verifyContent || !record || !registrationMatchesFile(record, stats)) {
        stableSourceSha256 = await fileSha256(target);
        const afterHash = await fs.stat(target);
        if (baseline?.sourceSha256 === stableSourceSha256 && record?.sourceSha256 === stableSourceSha256
          && sameSourceFileStats(stats, afterHash)) {
          // A timestamp-only change needs no new canonical publication.
          unchangedSample = { hash: stableSourceSha256, stats: afterHash };
        } else {
          await observeStableSource(projectRoot, relativePath, stableSourceSha256);
        }
      }
    } catch (error) { stabilityError = error; }
  }

  return withRegistryLock(projectRoot, async () => {
  const stateDirectory = path.join(projectRoot, ".editorlm", "state");
  const registryPath = path.join(stateDirectory, "source-registry.json");
  const logPath = path.join(stateDirectory, "processing-log.jsonl");
  const now = new Date().toISOString();
  const registry = await readRegistry(registryPath);
  if (Object.hasOwn(registry.unresolvedIdentities, relativePath)) return { outcome: "identity-unresolved", relativePath };
  let observedSourceSha256: string | undefined;

  try {
    const sourcePath = await existingProjectPath(projectRoot, relativePath);
    const sourceStats = await fs.stat(sourcePath);
    const format = getSourceFormat(relativePath);
    const existing = registry.sources[relativePath];
    const existingProcessed = existing?.lastProcessed;

    // Routine registration is metadata-only once a matching baseline exists.
    // Full checks at use/update boundaries can invalidate that baseline even
    // when a source was changed without changing its size or modification time.
    if (!verifyContent && existing && registrationMatchesFile(existing, sourceStats)) {
      if (identities.some(identity => applyManagedSourceDescription(existing, identity))) await persistRegistration(() => saveSourceRegistry(projectRoot, registry, {changedSource:relativePath}));
      return { outcome: "processed", relativePath };
    }
    if (stabilityError) throw stabilityError;
    const sourceSha256 = unchangedSample && sameSourceFileStats(unchangedSample.stats, sourceStats)
      ? unchangedSample.hash : await fileSha256(sourcePath);
    observedSourceSha256 = sourceSha256;
    if (!sameSourceFileStats(sourceStats, await fs.stat(sourcePath))) {
      throw new SourceFileUnstableError("The source changed while registering its contents.");
    }

    // A corpus reconciliation scans every supported source. Leave an unchanged,
    // successfully registered record intact so extracted-text links survive and
    // repeated watcher events do not append duplicate processing history.
    if (existing && existingProcessed
      && existing.sourceSha256 === sourceSha256
      && existingProcessed.sourceSha256 === sourceSha256) {
      const policyChanged = identities.some(identity => applyManagedSourceDescription(existing, identity));
      // Only reached after hashing the current bytes and comparing both
      // registrations. Keep a known unreadable package available for manual
      // retry. A replacement, even with an identical timestamp, falls through.
      const recovering = existing.lastAttempt.outcome === "failed" &&
        !unreadableOfficePackage(relativePath, existing.lastAttempt.error) &&
        !failedOcrRoute(existing) && !failedOcrJournalRename(existing);
      if (policyChanged || recovering || existing.sourceFileStamp !== sourceFileStamp(sourceStats)
        || existingProcessed.sourceModifiedAtMs !== sourceStats.mtimeMs || existingProcessed.sourceSizeBytes !== sourceStats.size) {
        existing.sourceFileStamp = sourceFileStamp(sourceStats);
        existingProcessed.sourceModifiedAtMs = sourceStats.mtimeMs;
        existingProcessed.sourceSizeBytes = sourceStats.size;
        if (recovering) {
          existing.lastAttempt = { at: now, outcome: "processed" };
          if (!existing.activeOperations?.extraction && !existing.extractionRequest) {
            publishDomainState(existing as any, sourceRevision(existing as any), "extraction", { status: "pending", note: "Source access recovered; reconcile the existing canonical publication." });
          }
        }
        const refreshError = await persistRegistration(() => saveSourceRegistry(projectRoot, registry, {changedSource:relativePath}));
        return { outcome: "processed", relativePath, ...(refreshError ? { refreshError } : {}) };
      }
      return { outcome: "processed", relativePath };
    }
    const lastProcessed: SourceRecord["lastProcessed"] = {
      sourceSha256,
      canonicalTextSha256: isBasicTextSource(relativePath) ? sourceSha256 : null,
      sourceModifiedAtMs: sourceStats.mtimeMs,
      sourceSizeBytes: sourceStats.size,
      processedAt: now,
      processorVersion: 1,
      kind: "metadata-recorded",
    };

    if (isBasicTextSource(relativePath)) {
      if (stableSourceSha256 !== sourceSha256) {
        throw new SourceFileUnstableError("The source changed after stability sampling; waiting for a stable file.");
      }
      const bytes = await fs.readFile(sourcePath);
      if (createHash("sha256").update(bytes).digest("hex") !== sourceSha256) {
        throw new SourceFileUnstableError("The source changed while reading its canonical text; waiting for a stable file.");
      }
      const source = bytes.toString("utf8");
      if (source.includes("\u0000")) {
        throw new Error("Text source contains null bytes.");
      }
      lastProcessed.kind = "text-validated";
      lastProcessed.characterCount = source.length;
      lastProcessed.lineCount = textLines(source).length;
      lastProcessed.estimatedTokenCount = source.length === 0 ? 0 : Math.ceil(source.length / 4);
      if (format === "markdown") lastProcessed.markdownImageInventory = { version: 1, sourceSha256, ...markdownImageDomains(source, sourceSha256) };
      lastProcessed.coverage = directTextCoverage(format, sourceSha256, sourceSha256, null, lastProcessed.markdownImageInventory);
      if (await fileSha256(sourcePath) !== sourceSha256) {
        throw new SourceFileUnstableError("The source changed before canonical publication; waiting for a stable file.");
      }
    }

    const supersededCorrection = existingProcessed?.kind === "direct-text-corrected" && existingProcessed.sourceSha256 !== sourceSha256
      ? { supersededAt: now, reason: "original_source_changed", sourceSha256: existingProcessed.sourceSha256,
        canonicalTextSha256: existingProcessed.canonicalTextSha256, parsedTextPath: existingProcessed.parsedTextPath,
        textOrigin: existingProcessed.textOrigin }
      : undefined;
    registry.sources[relativePath] = {
      ...existing,
      ...(!existing ? createSourceLifecycle(sourceSha256) : {}),
      sourceSha256,
      sourceFileStamp: sourceFileStamp(sourceStats),
      format,
      ...(format === "opaque" ? { extension: path.extname(relativePath).toLowerCase(), mimeType: "application/octet-stream" } : {}),
      lastProcessed,
      lastAttempt: { at: now, outcome: "processed" },
      ...(supersededCorrection ? { supersededCorrection } : {}),
    };
    advanceSourceVersion(registry.sources[relativePath] as any, sourceSha256);
    const navigation = registry.sources[relativePath].navigation;
    if (supersededCorrection && navigation) {
      navigation.complete = false;
      navigation.stale = true;
    }
    for (const identity of identities) applyManagedSourceDescription(registry.sources[relativePath]!, identity);
    const refreshError = await writeProcessingState(registryPath, logPath, registry, {
      at: now,
      relativePath,
      outcome: "processed",
      sourceModifiedAtMs: sourceStats.mtimeMs,
      sourceSizeBytes: sourceStats.size,
      ...(supersededCorrection ? { supersededCorrection } : {}),
    });
    return { outcome: "processed", relativePath, ...(refreshError ? { refreshError } : {}) };
  } catch (error) {
    if (error instanceof RegistrationPublicationError) throw error;
    const temporary = error instanceof SourceFileUnstableError
      || ["EBUSY","EACCES","EPERM","EAGAIN","ENOENT"].includes((error as NodeJS.ErrnoException)?.code ?? "");
    if (temporary && stabilityAttempt < maximumSourceStabilityAttempts)
      throw new SourceFileUnstableError("Waiting for the document to finish saving or become readable.");
    const existing = registry.sources[relativePath];
    const failedHash = observedSourceSha256 ?? existing?.sourceSha256;
    if (!failedHash) {
      // No observed bytes means no content version can truthfully be allocated.
      // Preserve a registration error in the journal, not a fabricated source.
      await fs.mkdir(stateDirectory, { recursive: true });
      await fs.appendFile(logPath, `${JSON.stringify({ at: now, relativePath, outcome: "failed", error: String(error) })}\n`, "utf8");
      return { outcome: "failed", relativePath, ...(temporary && {temporaryAccessFailure:true}) };
    }
    registry.sources[relativePath] = {
      ...existing,
      ...(!existing ? createSourceLifecycle(failedHash) : {}),
      // Retain this attempt's observed bytes even if later validation failed.
      // A transient read/hash failure is not evidence that those bytes changed.
      sourceSha256: failedHash,
      format: existing?.format ?? getSourceFormat(relativePath),
      lastProcessed: existing?.lastProcessed,
      lastAttempt: {
        at: now,
        outcome: "failed",
        ...(temporary && {errorCode:"source_file_unstable"}),
        error: error instanceof Error ? error.message : String(error),
      },
    };
    const failed = registry.sources[relativePath]!;
    advanceSourceVersion(failed as any, failedHash);
    publishDomainState(failed as any, sourceRevision(failed as any), "extraction", { status: "failed", note: String(failed.lastAttempt.error).slice(0, 4000) });
    const refreshError = await writeProcessingState(registryPath, logPath, registry, {
      at: now,
      relativePath,
      outcome: "failed",
      error: registry.sources[relativePath].lastAttempt.error,
    });
    return { outcome: "failed", relativePath, ...(temporary && {temporaryAccessFailure:true}), ...(refreshError ? { refreshError } : {}) };
  }
  });
}

export async function processExistingBasicTextSources(projectRoot: string, options?: SourceRegistrationOptions,
  admission: AutomaticWorkAdmission = automaticCloudWork): Promise<BasicProcessingResult[]> {
  return admittedRegistration(admission, () => [deferRegistration(projectRoot, "sources")], async () => {
    const root = path.resolve(projectRoot), retryVersion = deferredRegistrations.get(root);
    const layoutVersion = await readProjectLayoutVersion(projectRoot);
    const sourcesDirectory = path.join(projectRoot, "sources");
    const relativePaths = await collectSupportedSourcePaths(sourcesDirectory, "sources", layoutVersion);
    await reconcileSourceIdentities(projectRoot, relativePaths);
    const results = await processBasicSourcePaths(projectRoot, relativePaths, options, admission);
    // A concurrent denied registration must survive even a successful full scan.
    if (!results.some(result => result.outcome === "deferred") && deferredRegistrations.get(root) === retryVersion)
      deferredRegistrations.delete(root);
    return results;
  });
}

/** Fast metadata registration for a watcher batch. Structural changes use one
 * settled inventory; ordinary saves inspect only the named registered files. */
export async function processWatchedSourceChanges(
  projectRoot: string,
  changes: ReadonlyMap<string, "upsert" | "remove">,
  absence: SourceAbsenceWindow,
  options?: SourceRegistrationOptions,
  admission: AutomaticWorkAdmission = automaticCloudWork,
): Promise<BasicProcessingResult[]> {
  return admittedRegistration(admission, () => [deferRegistration(projectRoot, "sources")], async () => {
  const registry = await readSourceRegistry(projectRoot);
  const paths = [...new Set([...changes.keys()].map(source => source.normalize("NFC")))];
  let structural = paths.length === 0 && absence.missingSince.size > 0
    || [...changes.values()].includes("remove") || paths.some(source => !registry.sources[source]);
  if (!structural) for (const source of paths) {
    try { if (!(await fs.stat(await existingProjectPath(projectRoot, source))).isFile()) structural = true; }
    catch (error) { if (isNotFound(error)) structural = true; else throw error; }
  }
  if (!structural) {
    for (const source of paths) absence.missingSince.delete(source);
    return processBasicSourcePaths(projectRoot, paths, options, admission, true);
  }
  const layout = await readProjectLayoutVersion(projectRoot);
  const observed = await collectSupportedSourcePaths(path.join(projectRoot, "sources"), "sources", layout);
  await reconcileSourceIdentities(projectRoot, observed, absence);
  const targets = observed.filter(source => {
    const name = source.normalize("NFC");
    return !registry.sources[name] || paths.some(hint => name === hint || name.startsWith(hint + "/"));
  });
  return processBasicSourcePaths(projectRoot, targets, options, admission, true);
  });
}

export async function processBasicSourcePath(
  projectRoot: string,
  relativePath: string,
  options?: SourceRegistrationOptions,
  admission: AutomaticWorkAdmission = automaticCloudWork,
): Promise<BasicProcessingResult[]> {
  return admittedRegistration(admission, () => [deferRegistration(projectRoot, relativePath)], async () => {
  const layoutVersion = await readProjectLayoutVersion(projectRoot);
  const normalizedPath = relativePath === "sources"
    ? relativePath
    : canonicalEvidenceSourcePath(relativePath, layoutVersion);
  if (!normalizedPath || await new ProjectBoundary(projectRoot).excludes(normalizedPath)) {
    return [];
  }

  let absolutePath: string;
  let sourceStats;
  try {
    absolutePath = await existingProjectPath(projectRoot, normalizedPath);
    sourceStats = await fs.stat(absolutePath);
  } catch (error) {
    if (isNotFound(error)) {
      return [];
    }
    throw error;
  }

  if (sourceStats.isFile()) {
    return isRegisterableSourcePath(normalizedPath)
      ? await processBasicSourcePathsAfterReconciliation(projectRoot, [normalizedPath], options, admission)
      : [];
  }
  if (!sourceStats.isDirectory()) {
    return [];
  }

  const relativePaths = await collectSupportedSourcePaths(absolutePath, normalizedPath, layoutVersion);
  return processBasicSourcePathsAfterReconciliation(projectRoot, relativePaths, options, admission);
  });
}

async function processBasicSourcePathsAfterReconciliation(projectRoot: string, paths: readonly string[],
  options: SourceRegistrationOptions | undefined, admission: AutomaticWorkAdmission): Promise<BasicProcessingResult[]> {
  await assertProjectMigrationReady(projectRoot);
  await reconcileCurrentSourceIdentities(projectRoot);
  return processBasicSourcePaths(projectRoot, paths, options, admission);
}

async function reconcileCurrentSourceIdentities(projectRoot: string): Promise<void> {
  const layoutVersion = await readProjectLayoutVersion(projectRoot);
  await reconcileSourceIdentities(projectRoot, await collectSupportedSourcePaths(path.join(projectRoot, "sources"), "sources", layoutVersion));
}

export async function removeBasicSourcePath(
  projectRoot: string,
  relativePath: string,
): Promise<string[]> {
  const normalizedPath = normalizeSourcePath(relativePath);
  if (!(normalizedPath === "sources" || normalizedPath.startsWith("sources/"))) {
    return [];
  }
  const registryPath = path.join(projectRoot, ".editorlm", "state", "source-registry.json");
  const registry = await readRegistry(registryPath);
  const pathPrefix = `${normalizedPath}/`;
  const removedPaths = Object.keys(registry.sources)
    .filter((sourcePath) => sourcePath === normalizedPath || sourcePath.startsWith(pathPrefix))
    .sort((left, right) => left.localeCompare(right));
  await removeRegistryPaths(projectRoot, registry, removedPaths);
  return removedPaths;
}

async function processBasicSourcePaths(
  projectRoot: string,
  relativePaths: readonly string[],
  options?: SourceRegistrationOptions,
  admission: AutomaticWorkAdmission = automaticCloudWork,
  // A watcher notification can mean an atomic replacement with preserved
  // size and mtime. Only an unannounced startup scan may trust metadata.
  verifyContent = false,
): Promise<BasicProcessingResult[]> {
  const results: BasicProcessingResult[] = [];
  const identities = relativePaths.length ? await readManagedSourceIdentities(projectRoot, options) : [];
  // An untouched reopening needs one registry snapshot and file metadata.
  // Only mutations re-enter the writer lock and reread the authoritative row.
  const snapshot = !verifyContent && relativePaths.length > 1 ? await readSourceRegistry(projectRoot) : undefined;
  if (snapshot) await assertProjectMigrationReady(projectRoot);
  for (const relativePath of relativePaths) {
    if (!admission.canStart()) {
      results.push(deferRegistration(projectRoot, relativePath));
      continue;
    }
    const record = snapshot?.sources[relativePath];
    if (record && !snapshot?.unresolvedIdentities[relativePath]
      && !recordMigrationHold(record) && !identities.some(identity => identity.sha256 === record.sourceSha256)) {
      const stats = await existingProjectPath(projectRoot, relativePath).then(file => fs.stat(file)).catch(() => undefined);
      if (stats && registrationMatchesFile(record, stats)) {
        results.push({outcome:"processed", relativePath});
        continue;
      }
    }
    results.push(await processBasicTextSourceWithIdentities(projectRoot, relativePath, identities, verifyContent));
  }
  return results;
}

async function removeRegistryPaths(
  projectRoot: string,
  registry: SourceRegistry,
  removedPaths: readonly string[],
): Promise<void> {
  if (removedPaths.length === 0) {
    return;
  }
  const registryPath = path.join(projectRoot, ".editorlm", "state", "source-registry.json");
  const logPath = path.join(projectRoot, ".editorlm", "state", "processing-log.jsonl");
  const now = new Date().toISOString();
  for (const removedPath of removedPaths) {
    delete registry.sources[removedPath];
  }
  await withRegistryLock(projectRoot, async () => {
    const current = await readSourceRegistry(projectRoot);
    for (const removed of removedPaths) {
      const record = current.sources[removed];
      if (!record) continue;
      current.deletedSources[record.sourceId] = { record, lastPath: removed, deletedAt: now };
      delete current.sources[removed];
    }
    const refreshError = await saveSourceRegistry(projectRoot, current);
    if (refreshError) throw new Error(refreshError);
  });
  await fs.appendFile(
    logPath,
    `${removedPaths.map((relativePath) => JSON.stringify({
      at: now,
      relativePath,
      outcome: "removed",
    })).join("\n")}\n`,
    "utf8",
  );
}

function normalizeSourcePath(relativePath: string): string {
  return relativePath.normalize("NFC").replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
}

export async function getBasicProcessingSummary(
  projectRoot: string,
  sourcePaths: readonly string[],
): Promise<BasicProcessingSummary> {
  const registry = await readRegistry(path.join(projectRoot, ".editorlm", "state", "source-registry.json"));
  let registered = 0;
  let failed = 0;

  for (const sourcePath of sourcePaths) {
    const record = registry.sources[sourcePath];
    if (record?.lastAttempt.outcome === "failed") {
      failed += 1;
    } else if (record?.lastProcessed) {
      registered += 1;
    }
  }

  return {
    registered,
    failed,
    pendingRegistration: Math.max(0, sourcePaths.length - registered - failed),
  };
}

async function collectSupportedSourcePaths(directory: string, relativeDirectory: string, layoutVersion: ProjectLayoutVersion): Promise<string[]> {
  let entries: Dirent<string>[];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) {
      return [];
    }
    throw error;
  }

  if (await nestedProjectFolder(directory, entries)) return [];
  const paths: string[] = [];
  for (const entry of entries) {
    if (projectDataPath(entry.name)) continue;
    const relativePath = `${relativeDirectory}/${entry.name}`;
    if (!isEvidenceSourcePath(relativePath, layoutVersion)) continue;
    if (entry.isDirectory()) {
      paths.push(...await collectSupportedSourcePaths(path.join(directory, entry.name), relativePath, layoutVersion));
    } else if (entry.isFile() && isRegisterableSourcePath(relativePath)) {
      paths.push(relativePath);
    }
  }
  return paths.sort((left, right) => left.localeCompare(right));
}

async function readRegistry(registryPath: string): Promise<SourceRegistry> {
  return await readSourceRegistry(path.resolve(path.dirname(registryPath), "../..")) as SourceRegistry;
}

function isNotFound(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function writeProcessingState(
  registryPath: string,
  logPath: string,
  registry: SourceRegistry,
  logEntry: Record<string, unknown>,
): Promise<string | undefined> {
  registry.updatedAt = new Date().toISOString();
  await fs.mkdir(path.dirname(registryPath), { recursive: true });
  const refreshError = await persistRegistration(() => saveSourceRegistry(path.resolve(path.dirname(registryPath), "../.."), registry,
    { changedSource: String(logEntry.relativePath) }));
  // Journal failure after commit is an I/O failure, never a source failure.
  await persistRegistration(() => fs.appendFile(logPath, `${JSON.stringify(logEntry)}\n`, "utf8"), false);
  return refreshError;
}
