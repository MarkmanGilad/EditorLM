import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { Dirent } from "node:fs";

export type BasicProcessingOutcome = "processed" | "failed" | "not-applicable";

export interface BasicProcessingResult {
  outcome: BasicProcessingOutcome;
  relativePath: string;
}

export interface BasicProcessingSummary {
  locallyPrepared: number;
  failed: number;
  awaitingAi: number;
}

interface SourceRegistry {
  schemaVersion: 1;
  updatedAt: string;
  sources: Record<string, SourceRecord>;
}

interface SourceRecord {
  format: "markdown" | "text";
  lastProcessed?: {
    sourceModifiedAtMs: number;
    sourceSizeBytes: number;
    processedAt: string;
    processorVersion: 1;
    characterCount: number;
    lineCount: number;
  };
  lastAttempt: {
    at: string;
    outcome: "processed" | "failed";
    error?: string;
  };
}

export function isBasicTextSource(relativePath: string): boolean {
  const extension = path.extname(relativePath).toLowerCase();
  return extension === ".md" || extension === ".markdown" || extension === ".txt";
}

export async function processBasicTextSource(
  projectRoot: string,
  relativePath: string,
): Promise<BasicProcessingResult> {
  if (!isBasicTextSource(relativePath)) {
    return { outcome: "not-applicable", relativePath };
  }

  const stateDirectory = path.join(projectRoot, ".editorlm");
  const registryPath = path.join(stateDirectory, "source-registry.json");
  const logPath = path.join(stateDirectory, "processing-log.jsonl");
  const now = new Date().toISOString();
  const registry = await readRegistry(registryPath);

  try {
    const sourcePath = path.join(projectRoot, ...relativePath.split("/"));
    const [source, sourceStats] = await Promise.all([
      fs.readFile(sourcePath, "utf8"),
      fs.stat(sourcePath),
    ]);
    if (source.includes("\u0000")) {
      throw new Error("Text source contains null bytes.");
    }

    registry.sources[relativePath] = {
      format: path.extname(relativePath).toLowerCase() === ".txt" ? "text" : "markdown",
      lastProcessed: {
        sourceModifiedAtMs: sourceStats.mtimeMs,
        sourceSizeBytes: sourceStats.size,
        processedAt: now,
        processorVersion: 1,
        characterCount: source.length,
        lineCount: source.length === 0 ? 0 : source.split(/\r?\n/).length,
      },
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
      format: existing?.format ?? (path.extname(relativePath).toLowerCase() === ".txt" ? "text" : "markdown"),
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
  const relativePaths = await collectBasicTextPaths(sourcesDirectory, "sources");
  const results: BasicProcessingResult[] = [];
  for (const relativePath of relativePaths) {
    results.push(await processBasicTextSource(projectRoot, relativePath));
  }
  return results;
}

export async function getBasicProcessingSummary(
  projectRoot: string,
  sourcePaths: readonly string[],
): Promise<BasicProcessingSummary> {
  const registry = await readRegistry(path.join(projectRoot, ".editorlm", "source-registry.json"));
  let locallyPrepared = 0;
  let failed = 0;

  for (const sourcePath of sourcePaths) {
    const record = registry.sources[sourcePath];
    if (record?.lastAttempt.outcome === "failed") {
      failed += 1;
    } else if (record?.lastProcessed) {
      locallyPrepared += 1;
    }
  }

  return {
    locallyPrepared,
    failed,
    awaitingAi: Math.max(0, sourcePaths.length - locallyPrepared - failed),
  };
}

async function collectBasicTextPaths(directory: string, relativeDirectory: string): Promise<string[]> {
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
      paths.push(...await collectBasicTextPaths(path.join(directory, entry.name), relativePath));
    } else if (entry.isFile() && isBasicTextSource(relativePath)) {
      paths.push(relativePath);
    }
  }
  return paths.sort((left, right) => left.localeCompare(right));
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
