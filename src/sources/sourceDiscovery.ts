import { isSupportedSourcePath, isTemporaryOfficeFile } from "../shared/sourceFormats.js";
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
}

const ignoredTopLevelFolders = new Set([
  "user Skills",
  ".editorlm", ".git", ".vscode", "base", "deliverables", "docs", "draft", "examples", "excluded", "knowledge", "planning", "skills", "templates", "tools", "work",
]);

const generatedKnowledgeExtensions = new Set([".md", ".markdown"]);
const reservedRootFiles = new Set(["AGENTS.md", "PROJECT_MAP.md"]);

export function collectSourceInventory(relativePaths: readonly string[], layoutVersion: ProjectLayoutVersion = currentProjectLayoutVersion): SourceInventory {
  const inventory: SourceInventory = {
    unprocessed: [],
    unsupported: [],
    needsPlacementReview: [],
    excludedCount: 0,
  };

  for (const inputPath of relativePaths) {
    const relativePath = normalizeRelativePath(inputPath);
    if (!relativePath) {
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
      if (isTemporaryOfficeFile(relativePath)) {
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
  return inputPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
}

function isGeneratedKnowledgeArtifact(relativePath: string): boolean {
  const extensionStart = relativePath.lastIndexOf(".");
  return extensionStart >= 0 && generatedKnowledgeExtensions.has(relativePath.slice(extensionStart).toLowerCase());
}

function isRootMarkdownArtifact(relativePath: string): boolean {
  return !relativePath.includes("/") && generatedKnowledgeExtensions.has(relativePath.slice(relativePath.lastIndexOf(".")).toLowerCase());
}
