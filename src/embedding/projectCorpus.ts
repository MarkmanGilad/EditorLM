import { validPageBounds } from "../shared/locationMap.js";
import { readSourcePathCollisions, type PathCollisionStatus } from "../sources/sourceDiscovery.js";
import { existingProjectPath, withProjectPathCache } from "../shared/projectPaths.js";
import { readSourceRegistry, refreshSourceReadiness, sourceComplete, registeredComplete, currentSourceVersion, sameVersion, type RegistryRecord } from "../sources/sourceRegistry.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { canonicalEvidenceSourcePath, readProjectLayoutVersion, requireCanonicalEvidenceSourcePaths } from "../core/projectLayout.js";

import { getSourceFormat, isDirectTextSourcePath } from "../shared/sourceFormats.js";
import { atomicWrite } from "../shared/atomicWrite.js";
import { fingerprintSource, normalizeRelativePath, sha256 } from "./fingerprints.js";

import type { AccountAllowanceSnapshot, EmbeddableSource, SourceLocation } from "./models.js";



interface SourceRegistry {
  schemaVersion: number;
  sources: Record<string, SourceRecord>;
}

type SourceRecord = RegistryRecord;

interface LocationMap {
  schemaVersion?: 1 | 2 | 3 | 4 | 5;
  sourcePath?: string;
  entries?: SourceLocation[];
}

export interface CorpusProcessingStatus {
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
  const complete = await Promise.all(registeredPaths.map(source => sourceComplete(root, source, registry.sources[source]!)));
  const completedPaths = registeredPaths.filter((_, i) => complete[i]);
  const reconciledRegistry = await readSourceRegistry(root);
  // Map presence is diagnostic only; completion never depends on generated Markdown.
  const corpusMap = await readCorpusMap(root);
  const mappedSourcePaths = registeredPaths.filter(source => corpusMap.includes(source));
  const ready = await Promise.all(completedPaths.map(async source => {
    try { await loadEmbeddableSourceRecord(root, source, reconciledRegistry.sources[source]); return true; }
    catch { return false; }
  }));
  const readyCount = ready.filter(Boolean).length;
  return {
    pathCollisions,
    registeredSources: registeredPaths.length,
    processedSources: readyCount,
    corpusMappedSources: mappedSourcePaths.length,
    mappedSourcePaths,
    sourceProcessingComplete: pathCollisions.length === 0 && registeredPaths.length > 0 && readyCount === registeredPaths.length,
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
  if (requestedPaths === undefined && (await Promise.all(available.map(source => sourceComplete(root, source, registry.sources[source]!)))).some(ready => !ready)) {
    throw new Error("Name an explicit processed-source scope while corpus Source Processing is incomplete.");
  }
  const selected = requestedPaths === undefined ? available
    : [...new Set(requestedPaths.map(value => validateSourcePath(value, layoutVersion)))].sort();
  if (!selected.length) throw new Error("No registered sources were selected.");
  const sources: EmbeddableSource[] = [];
  for (const relativePath of selected) {
    const record = registry.sources[relativePath];
    if (!record || !await sourceComplete(root, relativePath, record)) {
      throw new Error(`Source Processing is not complete or current for the selected source: ${relativePath}`);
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
  if (!record || !registeredComplete(record, relativePath) || !record.lastProcessed) {
    throw new SourceReadinessError(`Source is not registered and ready: ${relativePath}`);
  }
  const originalPath = await existingProjectPath(root, relativePath);
  const stats = await fs.stat(originalPath);
  if (!record.navigation || !sameVersion(record.navigation.version, await currentSourceVersion(root, relativePath, record))) {
    throw new SourceReadinessError(`Source changed after registration and must be reconciled: ${relativePath}`);
  }
  const canonicalRelative = record.lastProcessed.parsedTextPath ?? relativePath;
  if (!record.lastProcessed.parsedTextPath && !isDirectTextSourcePath(relativePath)) {
    throw new SourceReadinessError(`Source requires local conversion before embedding: ${relativePath}`);
  }
  const canonicalPath = await existingProjectPath(root, canonicalRelative);
  const text = (await fs.readFile(canonicalPath, "utf8")).replace(/\r\n?/g, "\n");
  if (!text.trim()) throw new SourceReadinessError(`Source has no readable text to embed: ${relativePath}`);
  const locations = record.lastProcessed.locationMapPath
    ? await readLocations(await existingProjectPath(root, record.lastProcessed.locationMapPath))
    : [];
  return {
    relativePath,
    format: record.format ?? getSourceFormat(relativePath),
    canonicalTextPath: canonicalRelative,
    text,
    sourceFingerprint: fingerprintSource(relativePath, text),
    modifiedAtMs: stats.mtimeMs,
    sizeBytes: stats.size,
    locations,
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
      if (record.lastProcessed?.locationMapPath) {
        await readLocations(await existingProjectPath(root, record.lastProcessed.locationMapPath));
      }
      for (const summary of new Set([
        record.navigation?.generalSummaryPath,
      ].filter((value): value is string => typeof value === "string"))) {
        await fs.readFile(await existingProjectPath(root, summary), "utf8");
      }
      const readiness = await refreshSourceReadiness(root, sourcePath, record, true, true);
      if (readiness.refreshError) throw new Error(readiness.refreshError);
      if (!readiness.complete) {
        excluded.push({ sourcePath, reason: "not_ready" }); continue;
      }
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

async function readLocations(target: string): Promise<SourceLocation[]> {
  const value = await readJson<LocationMap>(target);
  if (!validPageBounds(value) || !Array.isArray(value.entries)) throw new Error("Source location map is invalid.");
  return value.entries
    .filter((entry) => typeof entry.sourceLocation === "string"
      && Number.isInteger(entry.parsedTextLineStart) && Number.isInteger(entry.parsedTextLineEnd))
    .map((entry) => {
      const legacyPage = /^page\[(\d+)\]$/.exec(entry.sourceLocation);
      const pageNumber = entry.pageNumber ?? (legacyPage ? Number(legacyPage[1]) : undefined);
      return {
        ...entry,
        sourcePath: entry.sourcePath ?? value.sourcePath,
        pageNumber: Number.isInteger(pageNumber) && pageNumber! > 0 ? pageNumber : undefined,
      };
    });
}

async function readJson<T>(target: string): Promise<T> {
  return JSON.parse(await fs.readFile(target, "utf8")) as T;
}

async function exists(target: string): Promise<boolean> {
  return fs.access(target).then(() => true, () => false);
}
