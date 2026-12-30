import { assertProjectMigrationReady, assertSourceMigrationReady } from "../project/projectMigrationGate.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { ProjectBoundary } from "../shared/projectBoundary.js";
import { getSourceFormat, isRegisterableSourcePath } from "../shared/sourceFormats.js";
import { canonicalEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { existingProjectPath } from "../shared/projectPaths.js";
import { fileSha256, readSourceRegistry, safeProjectFile, saveSourceRegistry, withRegistryLock, RegistryError, type RegistryRecord, type SourceRegistry } from "./sourceRegistry.js";
import { relocateRegisteredIndexSources } from "../embedding/indexIdentity.js";
import { SourceFileUnstableError } from "./sourceFileStability.js";
import { advanceSourceVersion, createSourceLifecycle, sourceRevision } from "../shared/sourceState.js";

/** Reconcile a complete, settled inventory of evidence paths, not watcher event
 * order. Call before registering new paths. Does not process source contents. */
export interface SourceAbsenceWindow { missingSince: Map<string, number>; now: number; graceMs: number }

async function sourceFileStillPresent(root: string, source: string): Promise<boolean> {
  try {
    const stat = await fs.stat(await existingProjectPath(root, source));
    if (stat.isDirectory()) return false;
    if (!stat.isFile()) throw new RegistryError("Unexpected entry at a registered source path.");
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

export async function reconcileSourceIdentities(root: string, observedPaths: readonly string[], absence?: SourceAbsenceWindow): Promise<void> {
  await assertProjectMigrationReady(root);
  const layout = await readProjectLayoutVersion(root);
  if (observedPaths.some(source => canonicalEvidenceSourcePath(source, layout) !== source.normalize("NFC"))) throw new Error("Identity reconciliation accepts evidence paths only.");
  await withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root);
    if (Object.keys(registry.sources).some(source => canonicalEvidenceSourcePath(source, layout) !== source)) {
      throw new Error("Noncanonical registered source path. Preserve the registry; automatic repair is unavailable.");
    }
    const observed = new Set(observedPaths.map(value => value.normalize("NFC")));
    if (absence) for (const source of absence.missingSince.keys()) if (observed.has(source) || !registry.sources[source]) absence.missingSince.delete(source);
    // Files deliberately omitted from discovery are neither missing evidence
    // nor candidates for inheriting the identity of a newly downloaded file.
    const boundary = new ProjectBoundary(root);
    const missing: Array<[string, (typeof registry.sources)[string]]> = [];
    for (const item of Object.entries(registry.sources)) {
      const source = item[0];
      if (observed.has(source)) continue;
      if (!isRegisterableSourcePath(source) || await boundary.excludes(source)) {
        absence?.missingSince.delete(source);
        continue;
      }
      missing.push(item);
    }
    const candidates = [
      ...Object.values(registry.deletedSources).filter(item => isRegisterableSourcePath(item.lastPath))
        .map(item => ({ source: item.lastPath, record: item.record })),
      ...missing.map(([source, record]) => ({ source, record })),
    ];
    const newcomers = [...observed].filter(source => !Object.hasOwn(registry.sources, source));
    const matches = new Map<string, typeof candidates>();
    const hashes = new Map<string, string>();
    if (candidates.length) for (const source of newcomers) {
      // A file of a different type cannot be a rename candidate. It may
      // still be locked by the program which is copying it into the project.
      if (!candidates.some(item => item.source === source || item.record.format === getSourceFormat(source))
        && !registry.unresolvedIdentities[source]) continue;
      const hash = await fileSha256(await safeProjectFile(root, source));
      hashes.set(source, hash);
      const exact = candidates.filter(item => item.record.sourceSha256 === hash && item.record.format === getSourceFormat(source));
      matches.set(source, exact.length ? exact : candidates.filter(item => item.source === source));
    }
    const counts = new Map<string, number>();
    for (const list of matches.values()) for (const candidate of list) counts.set(candidate.record.sourceId, (counts.get(candidate.record.sourceId) ?? 0) + 1);
    let changed = false;
    // All earlier candidates returned: a newcomer is now a copy, not an
    // unresolved restoration. Do not hash a new source repeatedly when there
    // is no identity candidate; normal registration will hash it once.
    if (!candidates.length) for (const source of newcomers) if (Object.hasOwn(registry.unresolvedIdentities, source)) {
      delete registry.unresolvedIdentities[source];
      changed = true;
    }
    for (const [source, record] of missing) {
      // Recheck absence under the commit lock; a returned path belongs to the
      // next snapshot and must not be tombstoned using an obsolete inventory.
      if (await sourceFileStillPresent(root, source)) throw new SourceFileUnstableError("Source inventory changed during identity reconciliation; retry the current inventory.");
      if (absence) {
        if (!absence.missingSince.has(source)) absence.missingSince.set(source, absence.now);
        if (absence.now - absence.missingSince.get(source)! < absence.graceMs) continue;
        absence.missingSince.delete(source);
      }
      registry.deletedSources[record.sourceId] = { record, lastPath: source, deletedAt: new Date().toISOString() };
      delete registry.sources[source];
      changed = true;
    }
    for (const [source, list] of matches) {
      const hash = hashes.get(source)!;
      if (await fileSha256(await safeProjectFile(root, source)) !== hash) throw new SourceFileUnstableError("Source changed during identity reconciliation; retry registration.");
      const exact = list.every(item => item.record.sourceSha256 === hash && item.record.format === getSourceFormat(source));
      if (exact && list.length === 1 && counts.get(list[0]!.record.sourceId) === 1) {
        const candidate = list[0]!;
        const record = structuredClone(candidate.record);
        await relocateSourceArtifacts(root, candidate.source, source, record);
        const stat = await fs.stat(await safeProjectFile(root, source));
        if (record.lastProcessed) {
          record.lastProcessed.sourceSizeBytes = stat.size;
          record.lastProcessed.sourceModifiedAtMs = stat.mtimeMs;
        }
        registry.sources[source] = record;
        if (candidate.source !== source && registry.sources[candidate.source]?.sourceId === record.sourceId) delete registry.sources[candidate.source];
        absence?.missingSince.delete(candidate.source);
        delete registry.deletedSources[record.sourceId];
        delete registry.unresolvedIdentities[source];
        changed = true;
      } else if (list.length) {
        const inquiry = { path: source, sourceSha256: hash, candidateSourceIds: list.map(item => item.record.sourceId).sort(), reason: exact ? "multiple_identity_matches" : "changed_content_after_deletion" };
        if (JSON.stringify(registry.unresolvedIdentities[source]) !== JSON.stringify(inquiry)) {
          registry.unresolvedIdentities[source] = inquiry;
          changed = true;
        }
      } else if (Object.hasOwn(registry.unresolvedIdentities, source)) {
        delete registry.unresolvedIdentities[source];
        changed = true;
      }
    }
    for (const source of Object.keys(registry.unresolvedIdentities)) if (!observed.has(source)) {
      delete registry.unresolvedIdentities[source];
      changed = true;
    }
    if (changed) {
      for (const [source, expected] of hashes) {
        if (await fileSha256(await safeProjectFile(root, source)) !== expected) throw new SourceFileUnstableError("Source changed before identity publication; retry registration.");
      }
      await saveSourceRegistry(root, registry);
    }
    await relocateRegisteredIndexSources(root, registry);
  });
}

export function sourceIdentityInquiry(registry: SourceRegistry, source: string) {
  const inquiry = registry.unresolvedIdentities[source];
  if (!inquiry) return undefined;
  if (typeof inquiry.sourceSha256 !== "string" || !/^[a-f0-9]{64}$/.test(inquiry.sourceSha256) || !Array.isArray(inquiry.candidateSourceIds)
    || inquiry.candidateSourceIds.some(id => typeof id !== "string" || !id.trim())) throw new RegistryError("Invalid identity inquiry; preserve the registry and inspect its record.");
  const candidates = (inquiry.candidateSourceIds as string[]).map(id => {
    const candidate = registry.deletedSources[id] ?? temporaryAbsentCandidate(registry, id);
    return candidate ? { sourceId: id, lastPath: candidate.lastPath,
      version: sourceRevision(candidate.record as any), description: candidate.record.navigation?.description ?? "" }
      : { sourceId: id, unavailable: true };
  });
  const snapshot = { source, sourceSha256: inquiry.sourceSha256, reason: inquiry.reason, candidates };
  return { ...snapshot, revision: createHash("sha256").update(JSON.stringify(snapshot)).digest("hex") };
}

/** A recorded agent report of an explicit user decision, not independent proof
 * of consent. Resolve exactly the inquiry shown to the user under the lock. */
export async function resolveSourceIdentity(root: string, source: string, input: unknown) {
  await assertSourceMigrationReady(root, source);
  const layout = await readProjectLayoutVersion(root);
  if (canonicalEvidenceSourcePath(source, layout) !== source) throw new RegistryError("Use an exact evidence source path.");
  const decision = input as { inquiryRevision: string; selectedSourceId: string | null; requestQuote: string };
  if (!decision || typeof decision !== "object" || Array.isArray(decision)
    || Object.keys(decision).some(key => !["inquiryRevision", "selectedSourceId", "requestQuote"].includes(key))
    || !/^[a-f0-9]{64}$/.test(decision.inquiryRevision)
    || decision.selectedSourceId !== null && (typeof decision.selectedSourceId !== "string" || !decision.selectedSourceId.trim())
    || typeof decision.requestQuote !== "string" || !decision.requestQuote.trim() || decision.requestQuote.length > 16000) {
    throw new RegistryError("Identity resolution requires the current inquiry revision, a selected candidate identity or null for a separate source, and the exact user request quote.");
  }
  return withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root);
    const hash = await fileSha256(await safeProjectFile(root, source));
    const existing = registry.sources[source];
    if (existing) {
      const receipt = existing.identityDecision;
      if (receipt?.inquiryRevision === decision.inquiryRevision && receipt.selectedSourceId === decision.selectedSourceId
        && receipt.requestQuote === decision.requestQuote && receipt.versionId === existing.currentVersion
        && receipt.sourceSha256 === hash && existing.sourceSha256 === hash) return { source, sourceId: existing.sourceId, alreadyRecorded: true };
      throw new RegistryError("Source identity was already resolved or changed; inspect its current record.");
    }
    const inquiry = sourceIdentityInquiry(registry, source);
    if (!inquiry || inquiry.revision !== decision.inquiryRevision || inquiry.sourceSha256 !== hash) throw new RegistryError("Source identity inquiry changed; reload it before reporting the user's decision.");
    let record: RegistryRecord;
    if (decision.selectedSourceId === null) {
      record = { ...createSourceLifecycle(hash), sourceSha256: hash, format: getSourceFormat(source), lastAttempt: { at: new Date().toISOString(), outcome: "processed" } };
    } else {
      const selected = registry.deletedSources[decision.selectedSourceId] ?? temporaryAbsentCandidate(registry, decision.selectedSourceId);
      if (!selected || !inquiry.candidates.some(candidate => candidate.sourceId === decision.selectedSourceId)) throw new RegistryError("The selected identity is not an available candidate in this inquiry.");
      // A temporarily absent candidate is still active until the watcher grace
      // expires. Never move its identity if the original path has returned.
      if (registry.sources[selected.lastPath]?.sourceId === decision.selectedSourceId && await sourceFileStillPresent(root, selected.lastPath))
        throw new RegistryError("Candidate source returned; reconcile current source identities before deciding.");
      record = structuredClone(selected.record);
      if (record.sourceSha256 === hash && record.format === getSourceFormat(source)) {
        await relocateSourceArtifacts(root, selected.lastPath, source, record);
      } else {
        record.sourceSha256 = hash;
        record.format = getSourceFormat(source);
        advanceSourceVersion(record as any, hash);
      }
      delete registry.deletedSources[decision.selectedSourceId];
      if (registry.sources[selected.lastPath]?.sourceId === decision.selectedSourceId) delete registry.sources[selected.lastPath];
    }
    record.identityDecision = { ...decision, sourceSha256: hash, versionId: record.currentVersion, decidedAt: new Date().toISOString() };
    registry.sources[source] = record;
    delete registry.unresolvedIdentities[source];
    if (await fileSha256(await safeProjectFile(root, source)) !== hash) throw new RegistryError("Source changed before the identity decision could be published.");
    const refreshError = await saveSourceRegistry(root, registry);
    await relocateRegisteredIndexSources(root, registry);
    return { source, sourceId: record.sourceId, alreadyRecorded: false, ...(refreshError ? { refreshError } : {}) };
  });
}

function temporaryAbsentCandidate(registry: SourceRegistry, sourceId: string) {
  const candidate = Object.entries(registry.sources).find(([, record]) => record.sourceId === sourceId);
  return candidate ? { lastPath: candidate[0], record: candidate[1] } : undefined;
}

/** Publish new metadata snapshots; never overwrite old maps, OCR decisions,
 * source files, canonical text or retained visual evidence during a rename. */
async function relocateSourceArtifacts(root: string, previous: string, source: string, record: RegistryRecord) {
  const renamed = previous !== source;
  const processed = record.lastProcessed ?? {};
  const directory = `.editorlm/processed/identity-${randomUUID()}`;
  const paths = new Map<string, string>();
  const documents = new Map<string, unknown>();
  const issues: Array<{ artifact: string; reason: string }> = [];
  const inspect = async <T>(artifact: string, read: () => Promise<T>): Promise<T | undefined> => {
    try { return await read(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError) && !(error instanceof ArtifactBindingError)) throw error;
      issues.push({ artifact, reason: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "invalid" });
      return undefined;
    }
  };
  if (processed.canonicalTextSha256) await inspect("canonical_text", async () => {
    if (await fileSha256(await safeProjectFile(root, processed.parsedTextPath ?? source)) !== processed.canonicalTextSha256) throw new ArtifactBindingError();
  });
  let map: any;
  if (processed.locationMapPath) {
    map = await inspect("location_map", async () => {
      const file = await safeProjectFile(root, processed.locationMapPath);
      if (await fileSha256(file) !== processed.locationMapSha256) throw new ArtifactBindingError();
      const value = JSON.parse(await fs.readFile(file, "utf8"));
      if (value.sourcePath !== previous || value.sourceSha256 !== record.sourceSha256 || value.canonicalTextSha256 !== processed.canonicalTextSha256) throw new ArtifactBindingError();
      return value;
    });
    if (map && renamed) {
      paths.set(processed.locationMapPath, `${directory}/location-map.json`);
      documents.set(processed.locationMapPath, map);
    }
  }
  const pointer = record.ocrPending?.reviewQueuePath ?? processed.ocrManifestPath ?? map?.ocrManifestPath;
  if (pointer) {
    const oldRoot = path.posix.dirname(pointer);
    const correctionBytes = new Map<string, string>();
    const ocr = await inspect("ocr_review", async () => {
      const output = new Map<string, any>();
      for (const name of ["manifest.json", "review-queue.json", "corrections.jsonl"]) {
        const oldPath = `${oldRoot}/${name}`;
        let text: string;
        try { text = await fs.readFile(await safeProjectFile(root, oldPath), "utf8"); }
        catch (error) { if (name !== "corrections.jsonl" || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error; text = ""; }
        const document = name.endsWith(".jsonl") ? text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : JSON.parse(text);
        if (name === "corrections.jsonl") correctionBytes.set(oldPath, text);
        const binding = { sourceId: record.sourceId, versionId: record.currentVersion, sourceSha256: record.sourceSha256 };
        const rows = Array.isArray(document) ? document : [document];
        for (const row of rows) if (!row.sourceBinding || Object.keys(row.sourceBinding).length !== 3 || Object.keys(binding).some(key => row.sourceBinding[key] !== (binding as any)[key])) throw new ArtifactBindingError();
        if (!Array.isArray(document) && document.sourcePath !== previous) throw new ArtifactBindingError();
        if (name === "manifest.json" && !Array.isArray(document.pages) || name === "review-queue.json" && !Array.isArray(document.items)) throw new ArtifactBindingError();
        output.set(oldPath, document);
      }
      return output;
    });
    if (ocr && renamed) for (const [oldPath, document] of ocr) {
      documents.set(oldPath, correctionBytes.has(oldPath) ? correctionBytes.get(oldPath) : document);
      paths.set(oldPath, `${directory}/ocr/${path.posix.basename(oldPath)}`);
    }
  }
  if (issues.length) record.relocationRecovery = { previousPath: previous, versionId: record.currentVersion, sourceSha256: record.sourceSha256, at: new Date().toISOString(), canonical: issues.some(item => item.artifact !== "ocr_review"), ocr: issues.some(item => item.artifact === "ocr_review"), issues };
  else delete record.relocationRecovery;
  const rewrite = (value: any): any => {
    if (Array.isArray(value)) return value.map(rewrite);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key,
      key === "sourcePath" && child === previous ? source
        : key.endsWith("Path") && typeof child === "string" && paths.has(child) ? paths.get(child)
          : rewrite(child)]));
  };
  const physicalDirectory = documents.size ? path.join(await existingProjectPath(root, ".editorlm/processed"), path.posix.basename(directory)) : undefined;
  if (physicalDirectory) await fs.mkdir(physicalDirectory);
  for (const [oldPath, document] of documents) {
    const updated = rewrite(document);
    const content = oldPath.endsWith("/corrections.jsonl") && typeof document === "string" ? document : oldPath.endsWith(".jsonl") ? updated.map((row: any) => JSON.stringify(row)).join("\n") + (updated.length ? "\n" : "") : JSON.stringify(updated, null, 2) + "\n";
    const target = path.join(physicalDirectory!, path.posix.relative(directory, paths.get(oldPath)!));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, { flag: "wx" });
    if (oldPath === processed.locationMapPath) {
      processed.locationMapSha256 = createHash("sha256").update(content).digest("hex");
      if (processed.coverage) processed.coverage.locationMapSha256 = processed.locationMapSha256;
    }
  }
  if (record.lastProcessed) record.lastProcessed = rewrite(processed);
  if (record.ocrPending) record.ocrPending = rewrite(record.ocrPending);
  const current = record.versions[record.currentVersion];
  if (current.parsedTextPath === previous && !processed.parsedTextPath) current.parsedTextPath = source;
}

class ArtifactBindingError extends Error {}
