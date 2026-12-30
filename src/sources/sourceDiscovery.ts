import * as fs from "node:fs/promises";
import * as path from "node:path";
import { nestedProjectFolder, nestedRootFromMarker, inNestedRoot } from "../shared/projectBoundary.js";
import { projectDataPath, isRegisterableSourcePath, isSupportedSourcePath } from "../shared/sourceFormats.js";
import { currentProjectLayoutVersion, isReservedSourceMaterialPath, type ProjectLayoutVersion } from "../core/projectLayout.js";

export { isSupportedSourcePath, isTemporaryOfficeFile } from "../shared/sourceFormats.js";

export interface DiscoveredSource {
  path: string;
}

export interface SourceInventory {
  unprocessed: DiscoveredSource[];
  unsupported: DiscoveredSource[];
  needsPlacementReview: DiscoveredSource[];
  excludedCount: number;
  pathCollisions: Array<{ path: string; physicalPaths: string[] }>;
}

const ignoredTopLevelFolders = new Set([
  "user Skills",
  ".agents", ".claude",
  ".editorlm", ".git", ".vscode", "base", "deliverables", "docs", "draft", "examples", "excluded", "knowledge", "planning", "skills", "templates", "tools", "work",
]);

const generatedKnowledgeExtensions = new Set([".md", ".markdown"]);
const reservedRootFiles = new Set(["AGENTS.md", "PROJECT_MAP.md", ".mcp.json"]);

export function collectSourceInventory(relativePaths: readonly string[], layoutVersion: ProjectLayoutVersion = currentProjectLayoutVersion): SourceInventory {
  const inventory: SourceInventory = {
    unprocessed: [],
    unsupported: [],
    needsPlacementReview: [],
    excludedCount: 0,
    pathCollisions: [],
  };

  const nested = new Set<string>();
  const identities = new Map<string, Set<string>>();
  for (const inputPath of relativePaths) {
    const logical = normalizeRelativePath(inputPath);
    const foreign = nestedRootFromMarker(logical);
    if (foreign) nested.add(foreign);
    const physical = inputPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
    const spellings = identities.get(logical) ?? new Set<string>();
    spellings.add(physical); identities.set(logical, spellings);
  }
  const seen = new Set<string>();
  for (const inputPath of relativePaths) {
    const relativePath = normalizeRelativePath(inputPath);
    if (!relativePath || projectDataPath(relativePath) || inNestedRoot(relativePath, nested)) {
      continue;
    }
    if (reservedRootFiles.has(relativePath)) {
      continue;
    }

    if (isRootMarkdownArtifact(relativePath)) {
      continue;
    }

    const [topLevel] = relativePath.split("/");
    if (relativePath.toLowerCase().startsWith("sources/excluded/")) {
      inventory.excludedCount += 1;
      continue;
    }

    if (relativePath.startsWith(".editorlm/knowledge/") && isGeneratedKnowledgeArtifact(relativePath)) {
      continue;
    }

    if (topLevel === "sources") {
      if (isReservedSourceMaterialPath(relativePath, layoutVersion)) {
        continue;
      }
      if (!isRegisterableSourcePath(relativePath)) {
        continue;
      }
      if (seen.has(relativePath)) continue;
      seen.add(relativePath);
      const physicalPaths = [...identities.get(relativePath)!].sort();
      if (physicalPaths.length > 1) {
        inventory.pathCollisions.push({ path: relativePath, physicalPaths });
        continue;
      }
      const source = { path: relativePath };
      if (isSupportedSourcePath(relativePath)) {
        inventory.unprocessed.push(source);
      } else {
        inventory.unsupported.push(source);
      }
      continue;
    }

    if (!ignoredTopLevelFolders.has(topLevel) && isSupportedSourcePath(relativePath)) {
      inventory.needsPlacementReview.push({ path: relativePath });
    }
  }

  for (const group of [inventory.unprocessed, inventory.unsupported, inventory.needsPlacementReview]) {
    group.sort((left, right) => left.path.localeCompare(right.path));
  }

  return inventory;
}

function normalizeRelativePath(inputPath: string): string {
  return inputPath.normalize("NFC").replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
}

function isGeneratedKnowledgeArtifact(relativePath: string): boolean {
  const extensionStart = relativePath.lastIndexOf(".");
  return extensionStart >= 0 && generatedKnowledgeExtensions.has(relativePath.slice(extensionStart).toLowerCase());
}

function isRootMarkdownArtifact(relativePath: string): boolean {
  return !relativePath.includes("/") && generatedKnowledgeExtensions.has(relativePath.slice(relativePath.lastIndexOf(".")).toLowerCase());
}

export interface PathCollisionStatus {
  path: string;
  physicalPaths: string[];
  state: "path_collision";
  nextAction: string;
}

export function pathCollisionStatus(collision: {path: string; physicalPaths: string[]}): PathCollisionStatus {
  return {...collision, state: "path_collision", nextAction: "Ask the user to rename one of the conflicting files, then refresh source registration and check status again."};
}

/** Inspect source names only; never follow symlinks or read source content. */
export async function readSourcePathCollisions(root: string, layoutVersion: ProjectLayoutVersion): Promise<PathCollisionStatus[]> {
  const files: string[] = [];
  async function visit(relative: string): Promise<void> {
    let entries;
    try { entries = await fs.readdir(path.join(root, relative), {withFileTypes: true}); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (await nestedProjectFolder(path.join(root,relative), entries)) return;
    for (const entry of entries) {
      if (projectDataPath(entry.name)) continue;
      const child = `${relative}/${entry.name}`;
      if (isReservedSourceMaterialPath(child, layoutVersion) || child.toLowerCase().startsWith("sources/excluded/")) continue;
      if (entry.isDirectory()) await visit(child);
      else if (entry.isFile()) files.push(child);
    }
  }
  await visit("sources");
  return collectSourceInventory(files, layoutVersion).pathCollisions.map(pathCollisionStatus);
}
