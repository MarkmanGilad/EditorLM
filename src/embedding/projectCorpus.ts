import { inspectCanonicalTextReadiness } from "../sources/canonicalTextReadiness.js";
import { fingerprintCanonicalLocations, sourceRevision, sourceStateSnapshot, type SourceLifecycle } from "../shared/sourceState.js";
import { readSourcePathCollisions, type PathCollisionStatus } from "../sources/sourceDiscovery.js";
import { existingProjectPath, withProjectPathCache } from "../shared/projectPaths.js";
import { readSourceRegistry, inspectSourceReadiness, currentSourceVersion, sameVersion, type RegistryRecord } from "../sources/sourceRegistry.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { canonicalEvidenceSourcePath, readProjectLayoutVersion, requireCanonicalEvidenceSourcePaths } from "../core/projectLayout.js";

import { getSourceFormat, isDirectTextSourcePath } from "../shared/sourceFormats.js";
import { atomicWrite } from "../shared/atomicWrite.js";
import { normalizeRelativePath, sha256 } from "./fingerprints.js";

import type { AccountAllowanceSnapshot, EmbeddableSource } from "./models.js";



interface SourceRegistry {
  schemaVersion: number;
  sources: Record<string, SourceRecord>;
}

type SourceRecord = RegistryRecord;


export interface CorpusProcessingStatus {
  sourceStates: Array<{ source: string; state: ReturnType<typeof sourceStateSnapshot> }>;
  pathCollisions: PathCollisionStatus[];
  registeredSources: number;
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
  const registeredPaths = validatedRegistryPaths(registry, layoutVersion);
  const inspections = await Promise.all(registeredPaths.map(source => inspectSourceReadiness(root, source, registry.sources[source]!)));
  const complete = inspections.map(item => item.complete);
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
    sourceStates: registeredPaths.map((source, i) => ({ source, state: sourceStateSnapshot(inspections[i]!.record as RegistryRecord & SourceLifecycle) })),
    pathCollisions,
    registeredSources: registeredPaths.length,
    processedSources: completedPaths.length,
    corpusMappedSources: mappedSourcePaths.length,
    mappedSourcePaths,
    sourceProcessingComplete: pathCollisions.length === 0 && registeredPaths.length > 0 && completedPaths.length === registeredPaths.length,
    embeddableSources: readyCount,
  };
  });
}

export async function loadEmbeddableSources(projectRoot: string, requestedPaths?: readonly string[]): Promise<EmbeddableSource[]> {
  return withProjectPathCache(async () => {
  const root = path.resolve(projectRoot);
  const layoutVersion = await readProjectLayoutVersion(root);
  await assertInitializedProject(root);
  const registry = await readSourceRegistry(root);
  const available = validatedRegistryPaths(registry, layoutVersion);
  if (requestedPaths === undefined && (await Promise.all(available.map(async source => (await inspectSourceReadiness(root, source, registry.sources[source]!)).complete))).some(ready => !ready)) {
    throw new Error("Name an explicit processed-source scope while corpus Source Processing is incomplete.");
  }
  const selected = requestedPaths === undefined ? available
    : [...new Set(requestedPaths.map(value => validateSourcePath(value, layoutVersion)))].sort();
  if (!selected.length) throw new Error("No registered sources were selected.");
  const sources: EmbeddableSource[] = [];
  for (const relativePath of selected) {
    const record = registry.sources[relativePath];
    if (!record) {
      throw new Error(`Source is not registered: ${relativePath}`);
    }
  }
  // One post-reconciliation snapshot for the selected scope, not one registry read per source.
  const reconciledRegistry = await readSourceRegistry(root);
  for (const relativePath of selected) sources.push(await loadEmbeddableSourceRecord(root, relativePath, reconciledRegistry.sources[relativePath]));
  return sources;
  });
}

class SourceReadinessError extends Error {}

async function loadEmbeddableSourceRecord(root: string, relativePath: string, record: SourceRecord | undefined): Promise<EmbeddableSource> {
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
  reason: "unregistered" | "missing_file" | "not_ready" | "changed_during_search" | "stale_index" | "not_indexed";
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
    if (!record) { excluded.push({ sourcePath, reason: "unregistered" }); continue; }
    try {
      // Do not let readiness's conservative boolean guards disguise an I/O or
      // malformed-map error as an ordinary incomplete source.
      const before = await currentSourceVersion(root, sourcePath, record);
      const currentRecord = (await readSourceRegistry(root)).sources[sourcePath];
      if (!currentRecord || !sameVersion(before, await currentSourceVersion(root, sourcePath, currentRecord))) {
        excluded.push({ sourcePath, reason: "changed_during_search" }); continue;
      }
      const source = await loadEmbeddableSourceRecord(root, sourcePath, currentRecord);
      const after = await currentSourceVersion(root, sourcePath, currentRecord);
      if (!sameVersion(before, after)) {
        excluded.push({ sourcePath, reason: "changed_during_search" }); continue;
      }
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

function validatedRegistryPaths(registry: SourceRegistry, layoutVersion: 1 | 2): string[] {
  return requireCanonicalEvidenceSourcePaths(Object.keys(registry.sources), layoutVersion);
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
