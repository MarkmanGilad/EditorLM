export interface DiscoveredSource {
  path: string;
}

export interface SourceInventory {
  unprocessed: DiscoveredSource[];
  unsupported: DiscoveredSource[];
  needsPlacementReview: DiscoveredSource[];
  excludedCount: number;
}

const supportedExtensions = new Set([
  ".md", ".markdown", ".txt", ".html", ".htm", ".rtf", ".csv", ".xls", ".xlsx", ".pdf", ".docx", ".pptx",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff",
]);

const ignoredTopLevelFolders = new Set([
  ".editorlm", ".git", ".vscode", "docs", "draft", "excluded", "knowledge", "planning", "skills", "tools",
]);

const generatedKnowledgeExtensions = new Set([".md", ".markdown"]);
const reservedRootFiles = new Set(["AGENTS.md", "PROJECT_MAP.md"]);

export function collectSourceInventory(relativePaths: readonly string[]): SourceInventory {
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
    if (relativePath.startsWith(".editorlm/excluded/")) {
      inventory.excludedCount += 1;
      continue;
    }

    if (relativePath.startsWith(".editorlm/knowledge/") && isGeneratedKnowledgeArtifact(relativePath)) {
      continue;
    }

    if (topLevel === "sources") {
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

export function isSupportedSourcePath(relativePath: string): boolean {
  if (isTemporaryOfficeFile(relativePath)) {
    return false;
  }
  const extensionStart = relativePath.lastIndexOf(".");
  if (extensionStart < 0) {
    return false;
  }
  return supportedExtensions.has(relativePath.slice(extensionStart).toLowerCase());
}

export function isTemporaryOfficeFile(relativePath: string): boolean {
  const fileName = normalizeRelativePath(relativePath).split("/").at(-1) ?? "";
  return fileName.startsWith("~$");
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
