import * as fs from "node:fs/promises";
import * as path from "node:path";
import { canonicalEvidenceSourcePath, readProjectLayoutVersion, requireCanonicalEvidenceSourcePaths } from "../core/projectLayout.js";

import { getSourceFormat, isDirectTextSourcePath } from "../shared/sourceFormats.js";
import { fingerprintSource, normalizeRelativePath, sha256 } from "./fingerprints.js";
import { EmbeddingIndexStore } from "./indexStore.js";
import type { AccountAllowanceSnapshot, EmbeddableSource, SourceLocation } from "./models.js";

const readinessValidatorVersion = 1;

interface SourceRegistry {
  schemaVersion: number;
  sources: Record<string, SourceRecord>;
}

interface SourceRecord {
  format?: string;
  lastProcessed?: {
    sourceModifiedAtMs?: number;
    sourceSizeBytes?: number;
    parsedTextPath?: string;
    locationMapPath?: string;
  };
  lastAttempt?: { outcome?: string };
}

interface LocationMap {
  schemaVersion?: number;
  sourcePath?: string;
  entries?: SourceLocation[];
}

interface CorpusMapState {
  mappedSourcePaths: string[];
  individuallyProcessedSourcePaths: string[];
  sourceProcessingComplete: boolean;
}

export interface CorpusProcessingStatus {
  registeredSources: number;
  corpusMappedSources: number;
  mappedSourcePaths: string[];
  sourceProcessingComplete: boolean;
  embeddableSources: number;
}

export async function readCorpusProcessingStatus(projectRoot: string): Promise<CorpusProcessingStatus> {
  const root = path.resolve(projectRoot);
  const layoutVersion = await readProjectLayoutVersion(root);
  await assertInitializedProject(root);
  const corpusMap = await readCorpusMap(root);
  let registry: SourceRegistry;
  try {
    registry = await readJson<SourceRegistry>(path.join(root, ".editorlm", "state", "source-registry.json"));
  } catch {
    return { registeredSources: 0, corpusMappedSources: 0, mappedSourcePaths: [], sourceProcessingComplete: false, embeddableSources: 0 };
  }
  if (registry.schemaVersion !== 1 || !registry.sources) throw new Error("The EditorLM source registry is invalid.");
  const registeredPaths = validatedRegistryPaths(registry, layoutVersion);
  const mapState = inspectCorpusMap(corpusMap, registeredPaths);
  const readinessScope = mapState.sourceProcessingComplete
    ? mapState.mappedSourcePaths
    : mapState.individuallyProcessedSourcePaths;
  const store = new EmbeddingIndexStore(root);
  let readiness: boolean[];
  try {
    readiness = await Promise.all(readinessScope.map((relativePath) =>
      isEmbeddableRecordReadyForStatus(root, relativePath, registry.sources[relativePath]!, store)));
  } finally {
    store.close();
  }
  return {
    registeredSources: registeredPaths.length,
    corpusMappedSources: mapState.mappedSourcePaths.length,
    mappedSourcePaths: mapState.mappedSourcePaths,
    sourceProcessingComplete: mapState.sourceProcessingComplete,
    embeddableSources: readiness.filter(Boolean).length,
  };
}

export async function loadEmbeddableSources(projectRoot: string, requestedPaths?: readonly string[]): Promise<EmbeddableSource[]> {
  const root = path.resolve(projectRoot);
  const layoutVersion = await readProjectLayoutVersion(root);
  await assertInitializedProject(root);
  const corpusMap = await readCorpusMap(root);
  const registry = await readJson<SourceRegistry>(path.join(root, ".editorlm", "state", "source-registry.json"));
  if (registry.schemaVersion !== 1 || !registry.sources) throw new Error("The EditorLM source registry is invalid.");

  const available = validatedRegistryPaths(registry, layoutVersion);
  const mapState = inspectCorpusMap(corpusMap, available);
  if (!mapState.sourceProcessingComplete && requestedPaths === undefined) {
    throw new Error("Name an explicit processed-source scope while corpus Source Processing is incomplete.");
  }
  const selected = requestedPaths === undefined
    ? mapState.mappedSourcePaths
    : [...new Set(requestedPaths.map((value) => validateSourcePath(value, layoutVersion)))].sort();
  if (selected.length === 0) throw new Error("No registered sources were selected.");

  const sources: EmbeddableSource[] = [];
  for (const relativePath of selected) {
    const record = registry.sources[relativePath];
    if (!mapState.mappedSourcePaths.includes(relativePath)) {
      throw new Error(`Source has no completed corpus-map entry: ${relativePath}`);
    }
    if (!mapState.sourceProcessingComplete && !mapState.individuallyProcessedSourcePaths.includes(relativePath)) {
      throw new Error(`Source Processing is not complete for the selected source: ${relativePath}`);
    }
    sources.push(await loadEmbeddableSourceRecord(root, relativePath, record));
  }
  return sources;
}

async function isEmbeddableRecordReadyForStatus(
  root: string,
  relativePath: string,
  record: SourceRecord,
  store: EmbeddingIndexStore,
): Promise<boolean> {
  const inputSignature = await createReadinessInputSignature(root, relativePath, record);
  const cached = store.cachedReadiness(relativePath, inputSignature);
  if (cached !== undefined) return cached;

  let ready = false;
  try {
    await loadEmbeddableSourceRecord(root, relativePath, record);
    ready = true;
  } catch {
    ready = false;
  }
  store.cacheReadiness({ sourcePath: relativePath, inputSignature, ready });
  return ready;
}

async function createReadinessInputSignature(root: string, relativePath: string, record: SourceRecord): Promise<string> {
  const canonicalRelative = record.lastProcessed?.parsedTextPath ?? relativePath;
  const locationMapRelative = record.lastProcessed?.locationMapPath;
  const [originalStat, canonicalStat, locationMapStat] = await Promise.all([
    statSignature(root, relativePath),
    canonicalRelative === relativePath ? statSignature(root, relativePath) : statSignature(root, canonicalRelative),
    locationMapRelative ? statSignature(root, locationMapRelative) : Promise.resolve(null),
  ]);
  return sha256(JSON.stringify({
    readinessValidatorVersion,
    relativePath,
    registry: {
      format: record.format ?? null,
      lastAttemptOutcome: record.lastAttempt?.outcome ?? null,
      sourceModifiedAtMs: record.lastProcessed?.sourceModifiedAtMs ?? null,
      sourceSizeBytes: record.lastProcessed?.sourceSizeBytes ?? null,
      parsedTextPath: record.lastProcessed?.parsedTextPath ?? null,
      locationMapPath: locationMapRelative ?? null,
    },
    originalStat,
    canonicalStat,
    locationMapStat,
  }));
}

async function statSignature(root: string, relativePath: string): Promise<Record<string, unknown>> {
  try {
    const stats = await fs.stat(resolveInside(root, relativePath));
    return {
      exists: true,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      ctimeMs: stats.ctimeMs,
      isFile: stats.isFile(),
    };
  } catch (error) {
    return {
      exists: false,
      errorCode: typeof error === "object" && error && "code" in error ? String(error.code) : "unknown",
    };
  }
}

async function loadEmbeddableSourceRecord(root: string, relativePath: string, record: SourceRecord | undefined): Promise<EmbeddableSource> {
  if (!record || record.lastAttempt?.outcome !== "processed" || !record.lastProcessed) {
    throw new Error(`Source is not registered and ready: ${relativePath}`);
  }
  const originalPath = resolveInside(root, relativePath);
  const stats = await fs.stat(originalPath);
  if (record.lastProcessed.sourceSizeBytes !== stats.size
    || Math.abs((record.lastProcessed.sourceModifiedAtMs ?? -1) - stats.mtimeMs) >= 1) {
    throw new Error(`Source changed after registration and must be reconciled: ${relativePath}`);
  }
  const canonicalRelative = record.lastProcessed.parsedTextPath ?? relativePath;
  if (!record.lastProcessed.parsedTextPath && !isDirectTextSourcePath(relativePath)) {
    throw new Error(`Source requires local conversion before embedding: ${relativePath}`);
  }
  const canonicalPath = resolveInside(root, canonicalRelative);
  const text = (await fs.readFile(canonicalPath, "utf8")).replace(/\r\n?/g, "\n").trim();
  if (!text) throw new Error(`Source has no readable text to embed: ${relativePath}`);
  const locations = record.lastProcessed.locationMapPath
    ? await readLocations(resolveInside(root, record.lastProcessed.locationMapPath))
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

async function readCorpusMap(root: string): Promise<string> {
  return fs.readFile(path.join(root, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md"), "utf8").catch(() => "");
}

function inspectCorpusMap(corpusMap: string, registeredPaths: readonly string[]): CorpusMapState {
  const mappedSourcePaths = registeredPaths.filter((relativePath) => corpusMap.includes(relativePath));
  const sourceProcessingComplete = /^editorlm_source_processing:\s*complete\s*$/m.test(corpusMap);
  const explicitProcessedPaths = new Set(
    [...corpusMap.matchAll(/^editorlm_source_processed:\s*(.+?)\s*$/gm)]
      .map((match) => normalizeRelativePath(match[1] ?? "")),
  );
  const legacyProcessedSection = extractMarkdownSection(corpusMap, "Processed Sources");
  const individuallyProcessedSourcePaths = mappedSourcePaths.filter((relativePath) =>
    explicitProcessedPaths.has(relativePath) || legacyProcessedSection.includes(relativePath));
  return { mappedSourcePaths, individuallyProcessedSourcePaths, sourceProcessingComplete };
}

function extractMarkdownSection(markdown: string, heading: string): string {
  const escapedHeading = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^##\\s+${escapedHeading}\\s*$`, "im").exec(markdown);
  if (!match || match.index === undefined) return "";
  const sectionStart = match.index + match[0].length;
  const remainder = markdown.slice(sectionStart);
  const nextHeading = /^##\s+/m.exec(remainder);
  return nextHeading?.index === undefined ? remainder : remainder.slice(0, nextHeading.index);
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
  if (![1, 2].includes(value.schemaVersion ?? -1) || !Array.isArray(value.entries)) throw new Error("Source location map is invalid.");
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

async function atomicWrite(target: string, content: string): Promise<void> {
  const temporary = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  await fs.rename(temporary, target).catch(async () => {
    await fs.copyFile(temporary, target);
    await fs.unlink(temporary).catch(() => {});
  });
}
