import * as path from "node:path";

export interface PdfPageTarget {
  absolutePath: string;
  page: number;
  relativePath: string;
  projectRoot: string;
}

export function resolvePdfPageTarget(workspaceRoot: string, query: string): PdfPageTarget {
  const parameters = new URLSearchParams(query);
  const requestedPath = parameters.get("path")?.normalize("NFC");
  const pageText = parameters.get("page")?.trim();

  if (!requestedPath || !pageText) {
    throw new Error("The PDF path and page number are required.");
  }
  if (path.isAbsolute(requestedPath)) {
    throw new Error("The PDF path must be relative to the open project.");
  }

  const page = Number(pageText);
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new Error("The PDF page number must be a positive integer.");
  }

  const root = path.resolve(workspaceRoot);
  const absolutePath = path.resolve(root, requestedPath);
  const relativePath = path.relative(root, absolutePath);
  if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) {
    throw new Error("The PDF must be inside the open project.");
  }
  if (path.extname(absolutePath).toLowerCase() !== ".pdf") {
    throw new Error("The requested project file is not a PDF.");
  }

  return {
    absolutePath,
    projectRoot: root,
    page,
    relativePath: relativePath.split(path.sep).join("/"),
  };
}

export function buildPdfPageLink(relativePath: string, page: number): string {
  if (!relativePath || path.isAbsolute(relativePath)) {
    throw new Error("The PDF path must be relative to the open project.");
  }
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new Error("The PDF page number must be a positive integer.");
  }
  const parameters = new URLSearchParams({ path: relativePath.normalize("NFC"), page: String(page) });
  return `vscode://editorlm.editorlm/open-pdf?${parameters.toString()}`;
}
