import * as path from "node:path";

export function pdfFragmentPage(fragment: string): number | undefined {
  const digits = /^page=([0-9]+)$/i.exec(fragment)?.[1];
  const page = Number(digits);
  return Number.isSafeInteger(page) && page > 0 ? page : undefined;
}

export interface PdfPageTarget {
  absolutePath: string;
  page: number;
  relativePath: string;
  projectRoot: string;
}

export interface PdfEvidenceIdentity {
  sourceId: string;
  versionId: string;
  canonicalRevision?: number;
  renderId?: string;
}

/** A native link identifies a project without disclosing its directory. */
export function splitDesktopEvidenceQuery(query: string, validate: (query: string) => unknown = value => parsePdfEvidenceQuery(path.resolve("."), value)) {
  if (query.length > 4096 || /%(?![0-9a-fA-F]{2})/.test(query)) throw new Error("Invalid desktop evidence link.");
  const params = new URLSearchParams(query);
  const projectId = params.get("projectId");
  if (params.getAll("projectId").length !== 1 || !projectId ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(projectId) ||
      params.has("path") || !params.get("sourceId")) throw new Error("Invalid desktop evidence link.");
  params.delete("projectId");
  const evidence = params.toString();
  validate(evidence);
  return { projectId, evidence };
}

/** Decode once, reject ambiguous parameters, and keep path hints separate from identity. */
export function parsePdfEvidenceQuery(workspaceRoot: string, query: string) {
  for (const pair of query.replace(/^\?/, "").split("&")) decodeURIComponent(pair.replace(/\+/g, " "));
  const parameters = new URLSearchParams(query);
  const allowed = ["path", "page", "sourceId", "versionId", "canonicalRevision", "renderId"];
  if ([...parameters.keys()].some(key => !allowed.includes(key) || parameters.getAll(key).length !== 1)) {
    throw new Error("Invalid or duplicate PDF parameters.");
  }
  const pageText = parameters.get("page") ?? "";
  const page = Number(pageText);
  if (!/^[1-9]\d*$/.test(pageText) || !Number.isSafeInteger(page)) throw new Error("The PDF page number must be a positive integer.");
  if (parameters.get("path")?.includes("\\")) throw new Error("Use a project-relative PDF path with forward slashes.");
  const hint = parameters.has("path") ? resolvePdfPageTarget(workspaceRoot, new URLSearchParams({ path: parameters.get("path")!, page: pageText }).toString()) : undefined;
  if (!parameters.has("sourceId") && !parameters.has("versionId") && !parameters.has("canonicalRevision") && !parameters.has("renderId")) {
    if (!hint) throw new Error("The PDF path or source identity is required.");
    return { page, hint, identity: undefined };
  }
  const sourceId = parameters.get("sourceId") ?? "", versionId = parameters.get("versionId") ?? "";
  if (!sourceId.trim() || sourceId !== sourceId.trim() || sourceId.length > 128 || /[\x00-\x1f\x7f]/.test(sourceId)
    || !/^v[1-9]\d*$/.test(versionId) || !Number.isSafeInteger(Number(versionId.slice(1)))) throw new Error("Invalid PDF source identity or version.");
  const revisionText = parameters.get("canonicalRevision");
  const canonicalRevision = revisionText === null ? undefined : Number(revisionText);
  if (revisionText !== null && (!/^(0|[1-9]\d*)$/.test(revisionText) || !Number.isSafeInteger(canonicalRevision))) throw new Error("Invalid canonical revision.");
  const renderId = parameters.get("renderId");
  if (renderId !== null && !/^[a-f0-9]{64}$/.test(renderId)) throw new Error("Invalid retained page view identity.");
  return { page, hint, identity: { sourceId, versionId, ...(renderId ? { renderId } : {}), ...(canonicalRevision !== undefined ? { canonicalRevision } : {}) } as PdfEvidenceIdentity };
}

export function resolvePdfPageTarget(workspaceRoot: string, query: string): PdfPageTarget {
  const parameters = new URLSearchParams(query);
  const requestedPath = parameters.get("path")?.normalize("NFC");
  const pageText = parameters.get("page")?.trim();

  if (!requestedPath || !pageText) {
    throw new Error("The PDF path and page number are required.");
  }
  if (path.isAbsolute(requestedPath) || path.win32.isAbsolute(requestedPath) || /[\x00-\x1f:]/.test(requestedPath)) {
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

export function buildPdfPageLink(relativePath: string, page: number, identity?: PdfEvidenceIdentity, projectId?: string): string {
  if (!relativePath || path.isAbsolute(relativePath)) {
    throw new Error("The PDF path must be relative to the open project.");
  }
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new Error("The PDF page number must be a positive integer.");
  }
  const parameters = new URLSearchParams({ path: relativePath.normalize("NFC"), page: String(page) });
  if (identity) {
    parameters.set("sourceId", identity.sourceId);
    parameters.set("versionId", identity.versionId);
    if (identity.renderId) parameters.set("renderId", identity.renderId);
    if (identity.canonicalRevision !== undefined) parameters.set("canonicalRevision", String(identity.canonicalRevision));
  }
  parsePdfEvidenceQuery(path.resolve("."), parameters.toString());
  if (projectId && identity) {
    parameters.delete("path");
    parameters.set("projectId", projectId);
    return `editorlm://editorlm.editorlm/open-pdf?${parameters}`;
  }
  return `vscode://editorlm.editorlm/open-pdf?${parameters.toString()}`;
}
