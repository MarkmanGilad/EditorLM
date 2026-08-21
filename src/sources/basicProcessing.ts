import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { Dirent } from "node:fs";

import { isSupportedSourcePath } from "./sourceDiscovery.js";

export type BasicProcessingOutcome = "processed" | "failed" | "not-applicable";

export interface BasicProcessingResult {
  outcome: BasicProcessingOutcome;
  relativePath: string;
}

export interface BasicProcessingSummary {
  registered: number;
  failed: number;
  pendingRegistration: number;
}

interface SourceRegistry {
  schemaVersion: 1;
  updatedAt: string;
  sources: Record<string, SourceRecord>;
}

interface SourceRecord {
  format: SourceFormat;
  lastProcessed?: {
    sourceModifiedAtMs: number;
    sourceSizeBytes: number;
    processedAt: string;
    processorVersion: 1;
    kind: string;
    characterCount?: number;
    lineCount?: number;
    estimatedTokenCount?: number;
    parsedTextPath?: string;
    locationMapPath?: string;
  };
  lastAttempt: {
    at: string;
    outcome: "processed" | "failed";
    error?: string;
  };
}

type SourceFormat =
  | "markdown"
  | "text"
  | "html"
  | "rtf"
  | "csv"
  | "excel"
  | "pdf"
  | "docx"
  | "pptx"
  | "image";

export function isBasicTextSource(relativePath: string): boolean {
  const extension = path.extname(relativePath).toLowerCase();
  return extension === ".md" || extension === ".markdown" || extension === ".txt";
}

export async function processBasicTextSource(
  projectRoot: string,
  relativePath: string,
): Promise<BasicProcessingResult> {
  if (!isSupportedSourcePath(relativePath)) {
    return { outcome: "not-applicable", relativePath };
  }

  const stateDirectory = path.join(projectRoot, ".editorlm", "state");
  const registryPath = path.join(stateDirectory, "source-registry.json");
  const logPath = path.join(stateDirectory, "processing-log.jsonl");
  const now = new Date().toISOString();
  const registry = await readRegistry(registryPath);

  try {
    const sourcePath = path.join(projectRoot, ...relativePath.split("/"));
    const sourceStats = await fs.stat(sourcePath);
    const format = getSourceFormat(relativePath);
    const existing = registry.sources[relativePath];
    const existingProcessed = existing?.lastProcessed;

    // A corpus reconciliation scans every supported source. Leave an unchanged,
    // successfully registered record intact so extracted-text links survive and
    // repeated watcher events do not append duplicate processing history.
    if (existing?.lastAttempt.outcome === "processed" && existingProcessed
      && existingProcessed.sourceSizeBytes === sourceStats.size
      && Math.abs(existingProcessed.sourceModifiedAtMs - sourceStats.mtimeMs) < 1) {
      return { outcome: "processed", relativePath };
    }
    const lastProcessed: SourceRecord["lastProcessed"] = {
      sourceModifiedAtMs: sourceStats.mtimeMs,
      sourceSizeBytes: sourceStats.size,
      processedAt: now,
      processorVersion: 1,
      kind: "metadata-recorded",
    };

    if (isBasicTextSource(relativePath)) {
      const source = await fs.readFile(sourcePath, "utf8");
      if (source.includes("\u0000")) {
        throw new Error("Text source contains null bytes.");
      }
      lastProcessed.kind = "text-validated";
      lastProcessed.characterCount = source.length;
      lastProcessed.lineCount = source.length === 0 ? 0 : source.split(/\r?\n/).length;
      lastProcessed.estimatedTokenCount = source.length === 0 ? 0 : Math.ceil(source.length / 4);
    }

    registry.sources[relativePath] = {
      format,
      lastProcessed,
      lastAttempt: { at: now, outcome: "processed" },
    };
    await writeProcessingState(registryPath, logPath, registry, {
      at: now,
      relativePath,
      outcome: "processed",
      sourceModifiedAtMs: sourceStats.mtimeMs,
      sourceSizeBytes: sourceStats.size,
    });
    return { outcome: "processed", relativePath };
  } catch (error) {
    const existing = registry.sources[relativePath];
    registry.sources[relativePath] = {
      format: existing?.format ?? getSourceFormat(relativePath),
      lastProcessed: existing?.lastProcessed,
      lastAttempt: {
        at: now,
        outcome: "failed",
        error: error instanceof Error ? error.message : String(error),
      },
    };
    await writeProcessingState(registryPath, logPath, registry, {
      at: now,
      relativePath,
      outcome: "failed",
      error: registry.sources[relativePath].lastAttempt.error,
    });
    return { outcome: "failed", relativePath };
  }
}

export async function processExistingBasicTextSources(projectRoot: string): Promise<BasicProcessingResult[]> {
  const sourcesDirectory = path.join(projectRoot, "sources");
  const relativePaths = await collectSupportedSourcePaths(sourcesDirectory, "sources");
  await removeMissingSourceRecords(projectRoot, new Set(relativePaths));
  return processBasicSourcePaths(projectRoot, relativePaths);
}

export async function processBasicSourcePath(
  projectRoot: string,
  relativePath: string,
): Promise<BasicProcessingResult[]> {
  const normalizedPath = normalizeSourcePath(relativePath);
  if (!(normalizedPath === "sources" || normalizedPath.startsWith("sources/"))) {
    return [];
  }

  const absolutePath = path.join(projectRoot, ...normalizedPath.split("/"));
  let sourceStats;
  try {
    sourceStats = await fs.stat(absolutePath);
  } catch (error) {
    if (isNotFound(error)) {
      return [];
    }
    throw error;
  }

  if (sourceStats.isFile()) {
    return isSupportedSourcePath(normalizedPath)
      ? [await processBasicTextSource(projectRoot, normalizedPath)]
      : [];
  }
  if (!sourceStats.isDirectory()) {
    return [];
  }

  const relativePaths = await collectSupportedSourcePaths(absolutePath, normalizedPath);
  return processBasicSourcePaths(projectRoot, relativePaths);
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
): Promise<BasicProcessingResult[]> {
  const results: BasicProcessingResult[] = [];
  for (const relativePath of relativePaths) {
    results.push(await processBasicTextSource(projectRoot, relativePath));
  }
  return results;
}

async function removeMissingSourceRecords(
  projectRoot: string,
  currentSourcePaths: ReadonlySet<string>,
): Promise<void> {
  const registryPath = path.join(projectRoot, ".editorlm", "state", "source-registry.json");
  const registry = await readRegistry(registryPath);
  const removedPaths = Object.keys(registry.sources)
    .filter((relativePath) => relativePath.startsWith("sources/") && !currentSourcePaths.has(relativePath))
    .sort((left, right) => left.localeCompare(right));
  await removeRegistryPaths(projectRoot, registry, removedPaths);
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
  registry.updatedAt = now;
  await fs.mkdir(path.dirname(registryPath), { recursive: true });
  await fs.writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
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
  return relativePath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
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

async function collectSupportedSourcePaths(directory: string, relativeDirectory: string): Promise<string[]> {
  let entries: Dirent<string>[];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) {
      return [];
    }
    throw error;
  }

  const paths: string[] = [];
  for (const entry of entries) {
    const relativePath = `${relativeDirectory}/${entry.name}`;
    if (entry.isDirectory()) {
      paths.push(...await collectSupportedSourcePaths(path.join(directory, entry.name), relativePath));
    } else if (entry.isFile() && isSupportedSourcePath(relativePath)) {
      paths.push(relativePath);
    }
  }
  return paths.sort((left, right) => left.localeCompare(right));
}

function getSourceFormat(relativePath: string): SourceFormat {
  switch (path.extname(relativePath).toLowerCase()) {
    case ".md":
    case ".markdown":
      return "markdown";
    case ".txt":
      return "text";
    case ".html":
    case ".htm":
      return "html";
    case ".rtf":
      return "rtf";
    case ".csv":
      return "csv";
    case ".xls":
    case ".xlsx":
      return "excel";
    case ".pdf":
      return "pdf";
    case ".docx":
      return "docx";
    case ".pptx":
      return "pptx";
    default:
      return "image";
  }
}

async function readRegistry(registryPath: string): Promise<SourceRegistry> {
  try {
    const parsed = JSON.parse(await fs.readFile(registryPath, "utf8")) as SourceRegistry;
    if (parsed.schemaVersion === 1 && parsed.sources) {
      return parsed;
    }
  } catch {
    // An absent or invalid local state file starts again; the source remains authoritative.
  }
  return { schemaVersion: 1, updatedAt: new Date(0).toISOString(), sources: {} };
}

function isNotFound(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function writeProcessingState(
  registryPath: string,
  logPath: string,
  registry: SourceRegistry,
  logEntry: Record<string, unknown>,
): Promise<void> {
  registry.updatedAt = new Date().toISOString();
  await fs.mkdir(path.dirname(registryPath), { recursive: true });
  await fs.writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
  await fs.appendFile(logPath, `${JSON.stringify(logEntry)}\n`, "utf8");
}
