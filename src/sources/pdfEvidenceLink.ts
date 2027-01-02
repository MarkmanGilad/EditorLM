import { loadDocxPageView } from "./docxPageView.js";
import { inspectCanonicalTextReadiness } from "./canonicalTextReadiness.js";
import { parsePdfEvidenceQuery, resolvePdfPageTarget, type PdfPageTarget } from "../integrations/pdfPageNavigation.js";
import { canonicalEvidenceSourcePath } from "../core/projectLayout.js";
import { fileSha256, readSourceRegistry, safeProjectFile, type SourceRegistry } from "./sourceRegistry.js";

export type PdfEvidenceResolution =
  | { status: "current"; target: PdfPageTarget; pageBasis?: "retained_writer_render" }
  | { status: "path_only"; target: PdfPageTarget }
  | { status: "version_changed"; currentTarget: PdfPageTarget; reason: string };

/** Keep the diagnostic text available to existing callers, and let the UI
 * select a localised message without inspecting file names or error strings. */
export class PdfEvidenceError extends Error {
  constructor(readonly issue: "unresolved" | "deleted" | "unregistered" | "word" | "changed" | "failed", detail: string) {
    super(detail);
  }
}

/** Read only. Never recover a missing identity from a filename or rewrite old links. */
export async function resolvePdfEvidenceLink(root: string, query: string, snapshot?: SourceRegistry): Promise<PdfEvidenceResolution> {
  const request = parsePdfEvidenceQuery(root, query);
  const registry = snapshot ?? await readSourceRegistry(root);
  if (!request.identity) {
    const target = request.hint!;
    if (Object.hasOwn(registry.unresolvedIdentities, target.relativePath)) throw new PdfEvidenceError("unresolved", "Resolve the source identity before opening it as evidence.");
    await safeProjectFile(root, target.relativePath);
    return { status: "path_only", target };
  }
  const identity = request.identity;
  if (Object.values(registry.unresolvedIdentities).some(inquiry => Array.isArray(inquiry.candidateSourceIds) && inquiry.candidateSourceIds.includes(identity.sourceId))) {
    throw new PdfEvidenceError("unresolved", "The evidence target has an unresolved identity; resolve it before opening this link.");
  }
  const entry = Object.entries(registry.sources).find(([, record]) => record.sourceId === identity.sourceId);
  if (!entry) {
    if (Object.hasOwn(registry.deletedSources, identity.sourceId)) throw new PdfEvidenceError("deleted", "The document referenced by this link was deleted.");
    throw new PdfEvidenceError("unregistered", "The source identity in this evidence link is not registered.");
  }
  const [source, record] = entry;
  if (Object.hasOwn(registry.unresolvedIdentities, source)) throw new PdfEvidenceError("unresolved", "Resolve the source identity before opening it as evidence.");
  if (canonicalEvidenceSourcePath(source) !== source) throw new PdfEvidenceError("failed", "The registered target is not an evidence source.");
  if (identity.renderId) {
    if (!source.toLowerCase().endsWith(".docx")) throw new PdfEvidenceError("word", "The page view requires a Word source.");
    const state = await inspectCanonicalTextReadiness(root, source, record);
    if (record.currentVersion !== identity.versionId || identity.canonicalRevision !== state.version.canonicalRevision) {
      throw new PdfEvidenceError("word", "The cited Word source publication changed. Refresh the citation; the old page cannot be reused.");
    }
    const view = await loadDocxPageView(root, identity.renderId, state.version, record);
    if (request.page > view.pageCount) throw new PdfEvidenceError("word", "The cited page is outside the retained Word view.");
    return { status: "current", pageBasis: "retained_writer_render", target: resolvePdfPageTarget(root, new URLSearchParams({ path: view.pdfPath, page: String(request.page) }).toString()) };
  }
  const target = resolvePdfPageTarget(root, new URLSearchParams({ path: source, page: String(request.page) }).toString());
  const current = record.versions[record.currentVersion];
  if (await fileSha256(await safeProjectFile(root, source)) !== current.sourceSha256) {
    throw new PdfEvidenceError("changed", "The original changed since registration; refresh its registration before opening this evidence link.");
  }
  if (!Object.hasOwn(record.versions, identity.versionId)) throw new PdfEvidenceError("unregistered", "The source version in this evidence link is not registered.");
  if (record.currentVersion !== identity.versionId || identity.canonicalRevision !== undefined && identity.canonicalRevision !== current.canonicalRevision) {
    return { status: "version_changed", currentTarget: target,
      reason: "The source version or canonical text changed. The cited location has not been verified in the current version. Opening the current document will use the original cited page number." };
  }
  return { status: "current", target };
}
