import * as fs from "node:fs/promises";
import { fingerprintCanonicalLocations, publishCanonicalRevision, publishDomainState, sourceRevision, type SourceLifecycle } from "../shared/sourceState.js";
import { canonicalValid, fileSha256, safeProjectFile, samePublicationVersion, type RegistryRecord } from "./sourceRegistry.js";
import { summaryWaived } from "./summaryPolicy.js";
import { inspectCanonicalTextReadiness } from "./canonicalTextReadiness.js";

export function hasRecordedSourceReview(processed: RegistryRecord["lastProcessed"]): boolean {
  return Boolean((processed?.visualCoverage?.occurrenceCount ?? 0) > 0 || (processed?.ocrRequiredReviewCount ?? 0) > 0 || (processed?.ocrRecordedDecisionCount ?? 0) > 0
    || (processed?.markdownImageInventory?.images?.length ?? 0) > 0 || processed?.coverage?.domains?.some((d: any) => d.visualKind === "linked-image" || ["img", "image", "input"].includes(d.objectType)));
}

/** Called by a registry writer under its lock, never by a status read. The
 * detailed processing/coverage records stay authoritative in their own fields. */
export async function synchronizePublishedSourceState(root: string, source: string, record: RegistryRecord): Promise<void> {
  const lifecycle = record as RegistryRecord & SourceLifecycle;
  const current = lifecycle.versions[lifecycle.currentVersion]!;
  const processed = record.lastProcessed;
  if (!record.relocationRecovery?.canonical && processed?.sourceSha256 === record.sourceSha256 && processed.canonicalTextSha256) {
    const changedArtifacts = current.canonicalTextSha256 !== processed.canonicalTextSha256
      || current.locationMapSha256 !== (processed.locationMapSha256 ?? null)
      || current.parsedTextPath !== (processed.parsedTextPath ?? source)
      || current.locationMapPath !== processed.locationMapPath;
    let locationsSha256 = current.locationsSha256;
    if (changedArtifacts) {
      if (await fileSha256(await safeProjectFile(root, processed.parsedTextPath ?? source)) !== processed.canonicalTextSha256) {
        throw new Error("Canonical publication changed before registry commit.");
      }
      locationsSha256 = null;
      if (processed.locationMapPath) {
        const target = await safeProjectFile(root, processed.locationMapPath);
        if (await fileSha256(target) !== processed.locationMapSha256) throw new Error("Location map changed before registry commit.");
        const map = JSON.parse(await fs.readFile(target, "utf8"));
        if (map.sourcePath !== source || map.sourceSha256 !== record.sourceSha256
          || map.canonicalTextSha256 !== processed.canonicalTextSha256 || !Array.isArray(map.entries)) {
          throw new Error("Location map is not bound to the canonical publication.");
        }
        locationsSha256 = fingerprintCanonicalLocations(map.entries);
      }
    }
    const pendingOcr = Boolean(processed.ocrReviewPendingCount || processed.ocrUnresolvedCount
      || processed.ocrReviewStatus && processed.ocrReviewStatus !== "complete");
    const finished = !pendingOcr && await canonicalValid(root, source, record);
    const hadReview = hasRecordedSourceReview(processed);
    const canonicalChanged = publishCanonicalRevision(lifecycle, sourceRevision(lifecycle), {
      canonicalTextSha256: processed.canonicalTextSha256, locationMapSha256: processed.locationMapSha256 ?? null,
      locationsSha256, parsedTextPath: processed.parsedTextPath ?? source,
      ...(processed.locationMapPath ? { locationMapPath: processed.locationMapPath } : {}),
    }, finished ? { status: hadReview ? "finished" : "not_required", note: "Current coverage has no remaining mandatory obligations." }
      : { status: "pending", note: "Completion is not established; inspect the current review queue and coverage gaps." });
    if (canonicalChanged && record.navigation) {
      record.navigation.complete = false;
      record.navigation.stale = true;
      for (const summary of Object.values(record.navigation.contextSummaries ?? {})) { summary.complete = false; summary.stale = true; }
    }
  }
  if (record.lastAttempt?.outcome === "failed") {
    publishDomainState(lifecycle, sourceRevision(lifecycle), "extraction", { status: "failed", note: String(record.lastAttempt.error ?? "Local processing failed.").slice(0, 4000) });
  }
  if (record.relocationRecovery?.canonical) {
    publishDomainState(lifecycle, sourceRevision(lifecycle), "extraction", { status: "pending", note: "Restore missing or invalid canonical artifacts from the registered original." });
    publishDomainState(lifecycle, sourceRevision(lifecycle), "embedding", { status: "pending", note: "Canonical artifacts need recovery; existing vectors are retained." });
  }
  if (record.relocationRecovery) publishDomainState(lifecycle, sourceRevision(lifecycle), "completion", { status: "pending", note: "Source artifacts need recovery before completion can be established." });
  await synchronizeSummaryState(root, source, record);
}

/** Reconcile the summary owner's publication independently of aggregate source
 * completion. Readiness readers call this only on their private record copy. */
export async function synchronizeSummaryState(root: string, source: string, record: RegistryRecord): Promise<void> {
  const lifecycle = record as RegistryRecord & SourceLifecycle;
  const current = lifecycle.versions[lifecycle.currentVersion]!;
  if (summaryWaived(record)) publishDomainState(lifecycle, sourceRevision(lifecycle), "summary", { status: "not_required", note: "A current summary waiver applies." });
  else if (current.domains.summary.status === "not_required") publishDomainState(lifecycle, sourceRevision(lifecycle), "summary", { status: "pending", note: "A summary is required." });
  const nav = record.navigation;
  const receipt = nav?.summaryPublication;
  let valid = false;
  if (!summaryWaived(record) && receipt && receipt.path === nav.generalSummaryPath && receipt.sha256 === nav.summaryHashes?.[receipt.path]) {
    try {
      const canonical = await inspectCanonicalTextReadiness(root, source, record);
      valid = canonical.usableText && samePublicationVersion(receipt.version, canonical.version)
        && await fileSha256(await safeProjectFile(root, receipt.path)) === receipt.sha256;
    } catch { /* Missing or changed artifacts cannot attest a current summary. */ }
  }
  if (valid) {
    publishDomainState(lifecycle, sourceRevision(lifecycle), "summary", { status: "finished", note: "The registered combined summary is current." });
  } else if (!summaryWaived(record) && current.domains.summary.status === "finished") {
    publishDomainState(lifecycle, sourceRevision(lifecycle), "summary", { status: "pending", note: "The summary needs reconciliation with the current canonical publication." });
  }
}
