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
  ".md", ".markdown", ".txt", ".pdf", ".docx", ".pptx",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff",
]);

const ignoredTopLevelFolders = new Set([
  "excluded", "knowledge", "planning", "draft", "skills", ".editorlm", ".git", ".vscode",
]);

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

    const [topLevel] = relativePath.split("/");
    if (topLevel === "excluded") {
      inventory.excludedCount += 1;
      continue;
    }

    if (topLevel === "sources") {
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
  const extensionStart = relativePath.lastIndexOf(".");
  if (extensionStart < 0) {
    return false;
  }
  return supportedExtensions.has(relativePath.slice(extensionStart).toLowerCase());
}

function normalizeRelativePath(inputPath: string): string {
  return inputPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
}
