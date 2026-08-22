import * as fs from "node:fs/promises";
import * as path from "node:path";

import { fingerprintSource, normalizeRelativePath } from "./fingerprints.js";
import type { AccountAllowanceSnapshot, EmbeddableSource, SourceLocation } from "./models.js";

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
  entries?: SourceLocation[];
}

export async function loadEmbeddableSources(projectRoot: string, requestedPaths?: readonly string[]): Promise<EmbeddableSource[]> {
  const root = path.resolve(projectRoot);
  await assertInitializedProject(root);
  const corpusMap = await fs.readFile(path.join(root, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md"), "utf8")
    .catch(() => "");
  if (!/^editorlm_source_processing:\s*complete\s*$/m.test(corpusMap)) {
    throw new Error("Source Processing must be complete before embedding.");
  }
  const registry = await readJson<SourceRegistry>(path.join(root, ".editorlm", "state", "source-registry.json"));
  if (registry.schemaVersion !== 1 || !registry.sources) throw new Error("The EditorLM source registry is invalid.");

  const available = Object.keys(registry.sources).sort();
  const selected = requestedPaths?.length
    ? [...new Set(requestedPaths.map(validateSourcePath))].sort()
    : available.filter((relativePath) => corpusMap.includes(relativePath));
  if (selected.length === 0) throw new Error("No registered sources were selected.");

  const sources: EmbeddableSource[] = [];
  for (const relativePath of selected) {
    const record = registry.sources[relativePath];
    if (!record || record.lastAttempt?.outcome !== "processed" || !record.lastProcessed) {
      throw new Error(`Source is not registered and ready: ${relativePath}`);
    }
    if (!corpusMap.includes(relativePath)) {
      throw new Error(`Source has no completed corpus-map entry: ${relativePath}`);
    }
    const originalPath = resolveInside(root, relativePath);
    const stats = await fs.stat(originalPath);
    if (record.lastProcessed.sourceSizeBytes !== stats.size
      || Math.abs((record.lastProcessed.sourceModifiedAtMs ?? -1) - stats.mtimeMs) >= 1) {
      throw new Error(`Source changed after registration and must be reconciled: ${relativePath}`);
    }
    const canonicalRelative = record.lastProcessed.parsedTextPath ?? relativePath;
    if (!record.lastProcessed.parsedTextPath && !isDirectText(relativePath)) {
      throw new Error(`Source requires local conversion before embedding: ${relativePath}`);
    }
    const canonicalPath = resolveInside(root, canonicalRelative);
    const text = (await fs.readFile(canonicalPath, "utf8")).replace(/\r\n?/g, "\n").trim();
    if (!text) throw new Error(`Source has no readable text to embed: ${relativePath}`);
    const locations = record.lastProcessed.locationMapPath
      ? await readLocations(resolveInside(root, record.lastProcessed.locationMapPath))
      : [];
    sources.push({
      relativePath,
      format: record.format ?? path.extname(relativePath).slice(1),
      canonicalTextPath: canonicalRelative,
      text,
      sourceFingerprint: fingerprintSource(relativePath, text),
      modifiedAtMs: stats.mtimeMs,
      sizeBytes: stats.size,
      locations,
    });
  }
  return sources;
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

function validateSourcePath(value: string): string {
  const normalized = normalizeRelativePath(value);
  if (!normalized.startsWith("sources/") || normalized.includes("../") || path.isAbsolute(value)) {
    throw new Error(`Embedding scope must contain only relative paths beneath sources/: ${value}`);
  }
  return normalized;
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
  if (value.schemaVersion !== 1 || !Array.isArray(value.entries)) throw new Error("Source location map is invalid.");
  return value.entries.filter((entry) => typeof entry.sourceLocation === "string"
    && Number.isInteger(entry.parsedTextLineStart) && Number.isInteger(entry.parsedTextLineEnd));
}

async function readJson<T>(target: string): Promise<T> {
  return JSON.parse(await fs.readFile(target, "utf8")) as T;
}

async function exists(target: string): Promise<boolean> {
  return fs.access(target).then(() => true, () => false);
}

function isDirectText(relativePath: string): boolean {
  return [".md", ".markdown", ".txt"].includes(path.extname(relativePath).toLowerCase());
}

async function atomicWrite(target: string, content: string): Promise<void> {
  const temporary = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  await fs.rename(temporary, target).catch(async () => {
    await fs.copyFile(temporary, target);
    await fs.unlink(temporary).catch(() => {});
  });
}
