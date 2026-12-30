import { assertProjectMigrationReady, recordMigrationHold } from "../project/projectMigrationGate.js";
import { isSystemSource } from "../sources/regulationsDescription.js";
import { inspectCanonicalTextReadiness } from "../sources/canonicalTextReadiness.js";
import { fingerprintCanonicalLocations, sourceRevision, sourceStateSnapshot, type SourceLifecycle } from "../shared/sourceState.js";
import { readSourcePathCollisions, type PathCollisionStatus } from "../sources/sourceDiscovery.js";
import { existingProjectPath, withProjectPathCache } from "../shared/projectPaths.js";
import { readSourceRegistry, inspectSourceReadiness, currentSourceVersion, sameVersion, type RegistryRecord } from "../sources/sourceRegistry.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { canonicalEvidenceSourcePath, readProjectLayoutVersion, requireCanonicalEvidenceSourcePaths } from "../core/projectLayout.js";

import { ProjectBoundary } from "../shared/projectBoundary.js";
import { getSourceFormat, isDirectTextSourcePath, isRegisterableSourcePath } from "../shared/sourceFormats.js";
import { atomicWrite } from "../shared/atomicWrite.js";
import { normalizeRelativePath, sha256 } from "./fingerprints.js";

import type { AccountAllowanceSnapshot, EmbeddableSource } from "./models.js";



interface SourceRegistry {
  schemaVersion: number;
  sources: Record<string, SourceRecord>;
}

type SourceRecord = RegistryRecord;


export interface CorpusProcessingStatus {
  migrationHolds: Array<{ source: string; reason: string; nextAction: string }>;
  sourceStates: Array<{ source: string; state: ReturnType<typeof sourceStateSnapshot> }>;
  pathCollisions: PathCollisionStatus[];
  registeredSources: number;
  userSources: number;
  processedSources: number;
  corpusMappedSources: number;
  mappedSourcePaths: string[];
  sourceProcessingComplete: boolean;
  embeddableSources: number;
}

export async function readCorpusProcessingStatus(projectRoot: string): Promise<CorpusProcessingStatus> {
  return withProjectPathCache(async () => {
  const root = path.resolve(projectRoot);
  const layoutVersion = await readProjectLayoutVersion(root);
  await assertInitializedProject(root);
  const registry = await readSourceRegistry(root);
  const pathCollisions = await readSourcePathCollisions(root, layoutVersion);
  const registeredPaths = await validatedRegistryPaths(root, registry, layoutVersion);
  // Check installed-copy bytes even before conversion has produced canonical text.
  const inspections = await Promise.all(registeredPaths.map(source => inspectSourceReadiness(
    root, source, registry.sources[source]!, isSystemSource(source, registry.sources[source]!)
  )));
  const complete = inspections.map((item, i) => (isSystemSource(registeredPaths[i]!, item.record) || item.complete) && !recordMigrationHold(item.record));
  const completedPaths = registeredPaths.filter((_, i) => complete[i]);
  const reconciledRegistry = await readSourceRegistry(root);
  // Map presence is diagnostic only; completion never depends on generated Markdown.
  const corpusMap = await readCorpusMap(root);
  const mappedSourcePaths = registeredPaths.filter(source => corpusMap.includes(source));
  const ready = await Promise.all(registeredPaths.map(async source => {
    try { await loadEmbeddableSourceRecord(root, source, reconciledRegistry.sources[source]); return true; }
    catch { return false; }
  }));
  const readyCount = ready.filter(Boolean).length;
  return {
    migrationHolds: registeredPaths.flatMap(source => { const hold = recordMigrationHold(registry.sources[source]); return hold ? [{ source, reason: hold.reason, nextAction: hold.nextAction }] : []; }),
    sourceStates: registeredPaths.map((source, i) => ({ source, state: sourceStateSnapshot(inspections[i]!.record as RegistryRecord & SourceLifecycle) })),
    pathCollisions,
    registeredSources: registeredPaths.length,
    userSources: registeredPaths.filter((source, i) => !isSystemSource(source, inspections[i]!.record)).length,
    processedSources: completedPaths.length,
    corpusMappedSources: mappedSourcePaths.length,
    mappedSourcePaths,
    sourceProcessingComplete: pathCollisions.length === 0 && registeredPaths.length > 0 && completedPaths.length === registeredPaths.length,
    embeddableSources: readyCount,
  };
  });
}

/** Default scope includes all usable canonical sources, independently of completion. */
export async function selectEmbeddableSources(projectRoot: string, requestedPaths?: readonly string[]) {
  return withProjectPathCache(async () => {
    const root = path.resolve(projectRoot);
    await assertInitializedProject(root);
    const layout = await readProjectLayoutVersion(root);
    if (requestedPaths === undefined) {
      const registry = await readSourceRegistry(root);
      return loadSearchSources(root, await validatedRegistryPaths(root, registry, layout));
    }
    const selected = [...new Set(requestedPaths.map(value => validateSourcePath(value, layout)))].sort();
    if (!selected.length) throw new Error("No registered sources were selected.");
    const registry = await readSourceRegistry(root);
    const sources: EmbeddableSource[] = [];
    for (const source of selected) {
      if (registry.unresolvedIdentities[source]) throw new SourceReadinessError("Source identity needs resolution.");
      sources.push(await loadEmbeddableSourceRecord(root, source, registry.sources[source]));
    }
    return { sources, excluded: [] as SearchSourceExclusion[], requestedSourcePaths: selected };
  });
}

export async function loadEmbeddableSources(projectRoot: string, requestedPaths?: readonly string[]): Promise<EmbeddableSource[]> {
  return (await selectEmbeddableSources(projectRoot, requestedPaths)).sources;
}

class SourceReadinessError extends Error {}

async function loadEmbeddableSourceRecord(root: string, relativePath: string, record: SourceRecord | undefined): Promise<EmbeddableSource> {
  if (record && isSystemSource(relativePath, record)) throw new SourceReadinessError("Managed system sources do not require embedding.");
  if (recordMigrationHold(record)) throw new SourceReadinessError("Saved corrections need binding recovery.");
  let snapshot;
  try { snapshot = await inspectCanonicalTextReadiness(root, relativePath, record); }
  catch (error) {
    if ((error as { code?: string }).code === "source_text_rejected") throw new SourceReadinessError((error as Error).message);
    throw error;
  }
  if (!snapshot.usableText) throw new SourceReadinessError(`Source has no readable text to embed: ${relativePath}`);
  record = snapshot.record;
  const stats = await fs.stat(await existingProjectPath(root, relativePath));
  const text = snapshot.text.replace(/\r\n?/g, "\n");
  const canonicalRelative = snapshot.canonicalTextPath;
  const locations = snapshot.entries.map(entry => {
    const page = /^page\[(\d+)\]$/.exec(entry.sourceLocation);
    return { ...entry, sourcePath: entry.sourcePath ?? relativePath,
      pageNumber: entry.pageNumber ?? (page ? Number(page[1]) : undefined) };
  });
  const revision = sourceRevision(record as RegistryRecord & SourceLifecycle);
  return {
    sourceRevision: revision,
    relativePath,
    format: record.format ?? getSourceFormat(relativePath),
    canonicalTextPath: canonicalRelative,
    text,
    sourceFingerprint: sha256(JSON.stringify([sha256(text),
      snapshot.version.sourceSha256, fingerprintCanonicalLocations(locations), revision])),
    modifiedAtMs: stats.mtimeMs,
    sizeBytes: stats.size,
    locations,
    reviewState: snapshot.reviewState,
    ...(record.format === "pdf" ? { reviewSuggestions: record.lastProcessed.coverage?.domains
      ?.find((domain: any) => domain.id === "appearance")?.reviewSuggestions ?? [] } : {}),
  };
}

export interface SearchSourceExclusion {
  sourcePath: string;
  reason: "unregistered" | "missing_file" | "not_ready" | "not_indexed" | "source_migration_hold" | "system_source";
  detail?: string;
}

/** Search isolates ordinary readiness gaps; storage and decoding failures still throw. */
export async function loadSearchSources(projectRoot: string, requestedPaths: readonly string[]) {
  const root = path.resolve(projectRoot);
  await assertInitializedProject(root);
  const layout = await readProjectLayoutVersion(root);
  const selected = [...new Set(requestedPaths.map(value => validateSourcePath(value, layout)))].sort();
  const registry = await readSourceRegistry(root);
  const sources: EmbeddableSource[] = [];
  const excluded: SearchSourceExclusion[] = [];
  for (const sourcePath of selected) {
    const record = registry.sources[sourcePath];
    if (record && isSystemSource(sourcePath, record)) { excluded.push({ sourcePath, reason: "system_source" }); continue; }
    const hold = recordMigrationHold(record);
    if (hold) { excluded.push({ sourcePath, reason: "source_migration_hold", detail: hold.reason }); continue; }
    if (!record) { excluded.push({ sourcePath, reason: "unregistered" }); continue; }
    if (registry.unresolvedIdentities[sourcePath]) { excluded.push({ sourcePath, reason: "not_ready" }); continue; }
    try {
      const source = await loadEmbeddableSourceRecord(root, sourcePath, record);
      sources.push(source);
    } catch (error) {
      if (error instanceof SourceReadinessError) { excluded.push({ sourcePath, reason: "not_ready" }); continue; }
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      excluded.push({ sourcePath, reason: "missing_file" });
    }
  }
  return { sources, excluded, requestedSourcePaths: selected };
}

async function readCorpusMap(root: string): Promise<string> {
  return fs.readFile(path.join(root, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md"), "utf8").catch(() => "");
}

export async function readAccountSnapshot(projectRoot: string): Promise<AccountAllowanceSnapshot | undefined> {
  try {
    const snapshot = await readJson<AccountAllowanceSnapshot>(path.join(projectRoot, ".editorlm", "state", "account-snapshot.json"));
    return snapshot.schemaVersion === 1 ? snapshot : undefined;
  } catch {
    return undefined;
  }
}

export async function writeAccountSnapshot(projectRoot: string, snapshot: AccountAllowanceSnapshot): Promise<void> {
  const target = path.join(projectRoot, ".editorlm", "state", "account-snapshot.json");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await atomicWrite(target, `${JSON.stringify(snapshot, null, 2)}\n`);
}

export async function assertInitializedProject(projectRoot: string): Promise<void> {
  await assertProjectMigrationReady(projectRoot);
  const root = path.resolve(projectRoot);
  const [agents, projectMap] = await Promise.all([
    exists(path.join(root, "AGENTS.md")),
    exists(path.join(root, ".editorlm", "PROJECT_MAP.md")),
  ]);
  if (!agents || !projectMap) throw new Error("The active folder is not an initialized EditorLM project.");
}

function validateSourcePath(value: string, layoutVersion: 1 | 2): string {
  const normalized = canonicalEvidenceSourcePath(value, layoutVersion);
  if (!normalized) {
    throw new Error(`Embedding scope must contain only relative paths beneath sources/: ${value}`);
  }
  return normalized;
}

async function validatedRegistryPaths(root: string, registry: SourceRegistry, layoutVersion: 1 | 2): Promise<string[]> {
  const paths = requireCanonicalEvidenceSourcePaths(Object.keys(registry.sources), layoutVersion).filter(isRegisterableSourcePath);
  const boundary = new ProjectBoundary(root);
  const selected: string[] = [];
  for (const source of paths) if (!await boundary.excludes(source)) selected.push(source);
  return selected;
}

function resolveInside(root: string, relativePath: string): string {
  const target = path.resolve(root, ...normalizeRelativePath(relativePath).split("/"));
  const prefix = `${root}${path.sep}`.toLowerCase();
  if (target.toLowerCase() !== root.toLowerCase() && !target.toLowerCase().startsWith(prefix)) {
    throw new Error("EditorLM path escaped the active project.");
  }
  return target;
}


async function readJson<T>(target: string): Promise<T> {
  return JSON.parse(await fs.readFile(target, "utf8")) as T;
}

async function exists(target: string): Promise<boolean> {
  return fs.access(target).then(() => true, () => false);
}
