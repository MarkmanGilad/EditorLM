import { parsePdfEvidenceQuery, resolvePdfPageTarget, type PdfPageTarget } from "../integrations/pdfPageNavigation.js";
import { canonicalEvidenceSourcePath } from "../core/projectLayout.js";
import { fileSha256, readSourceRegistry, safeProjectFile, type SourceRegistry } from "./sourceRegistry.js";

export type PdfEvidenceResolution =
  | { status: "current"; target: PdfPageTarget }
  | { status: "path_only"; target: PdfPageTarget }
  | { status: "version_changed"; currentTarget: PdfPageTarget; reason: string };

/** Read only. Never recover a missing identity from a filename or rewrite old links. */
export async function resolvePdfEvidenceLink(root: string, query: string, snapshot?: SourceRegistry): Promise<PdfEvidenceResolution> {
  const request = parsePdfEvidenceQuery(root, query);
  const registry = snapshot ?? await readSourceRegistry(root);
  if (!request.identity) {
    const target = request.hint!;
    if (Object.hasOwn(registry.unresolvedIdentities, target.relativePath)) throw new Error("Resolve the source identity before opening it as evidence.");
    await safeProjectFile(root, target.relativePath);
    return { status: "path_only", target };
  }
  const identity = request.identity;
  if (Object.values(registry.unresolvedIdentities).some(inquiry => Array.isArray(inquiry.candidateSourceIds) && inquiry.candidateSourceIds.includes(identity.sourceId))) {
    throw new Error("The evidence target has an unresolved identity; resolve it before opening this link.");
  }
  const entry = Object.entries(registry.sources).find(([, record]) => record.sourceId === identity.sourceId);
  if (!entry) {
    if (Object.hasOwn(registry.deletedSources, identity.sourceId)) throw new Error("The document referenced by this link was deleted.");
    throw new Error("The source identity in this evidence link is not registered.");
  }
  const [source, record] = entry;
  if (Object.hasOwn(registry.unresolvedIdentities, source)) throw new Error("Resolve the source identity before opening it as evidence.");
  if (canonicalEvidenceSourcePath(source) !== source) throw new Error("The registered target is not an evidence source.");
  const target = resolvePdfPageTarget(root, new URLSearchParams({ path: source, page: String(request.page) }).toString());
  const current = record.versions[record.currentVersion];
  if (await fileSha256(await safeProjectFile(root, source)) !== current.sourceSha256) {
    throw new Error("The original changed since registration; refresh its registration before opening this evidence link.");
  }
  if (!Object.hasOwn(record.versions, identity.versionId)) throw new Error("The source version in this evidence link is not registered.");
  if (record.currentVersion !== identity.versionId || identity.canonicalRevision !== undefined && identity.canonicalRevision !== current.canonicalRevision) {
    return { status: "version_changed", currentTarget: target,
      reason: "The source version or canonical text changed. The cited location has not been verified in the current version. Opening the current document will use the original cited page number." };
  }
  return { status: "current", target };
}
