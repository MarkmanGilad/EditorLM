"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectSourceInventory = collectSourceInventory;
exports.isSupportedSourcePath = isSupportedSourcePath;
const supportedExtensions = new Set([
    ".md", ".markdown", ".txt", ".pdf", ".docx", ".pptx",
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff",
]);
const ignoredTopLevelFolders = new Set([
    "excluded", "knowledge", "planning", "draft", "skills", ".editorlm", ".git", ".vscode",
]);
function collectSourceInventory(relativePaths) {
    const inventory = {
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
            }
            else {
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
function isSupportedSourcePath(relativePath) {
    const extensionStart = relativePath.lastIndexOf(".");
    if (extensionStart < 0) {
        return false;
    }
    return supportedExtensions.has(relativePath.slice(extensionStart).toLowerCase());
}
function normalizeRelativePath(inputPath) {
    return inputPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
}
