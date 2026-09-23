import * as fs from "node:fs/promises";
import { fingerprintCanonicalLocations, publishCanonicalRevision, publishDomainState, sourceRevision, type SourceLifecycle, type SourceApproval, summaryApprovals, selectedSummaryApprovals } from "../shared/sourceState.js";
import { canonicalValid, fileSha256, safeProjectFile, samePublicationVersion, type RegistryRecord, readSourceRegistry } from "./sourceRegistry.js";
import { inspectCanonicalTextReadiness } from "./canonicalTextReadiness.js";

export function hasRecordedSourceReview(processed: RegistryRecord["lastProcessed"]): boolean {
  return Boolean((processed?.visualCoverage?.occurrenceCount ?? 0) > 0 || (processed?.ocrRequiredReviewCount ?? 0) > 0 || (processed?.ocrRecordedDecisionCount ?? 0) > 0
    || (processed?.markdownImageInventory?.images?.length ?? 0) > 0 || processed?.coverage?.domains?.some((d: any) => d.visualKind === "linked-image" || ["img", "image", "input"].includes(d.objectType)));
}

/** Counts are separate obligations; one physical page can occur in both categories. */
export async function pendingCompletionNote(root: string, source: string, record: RegistryRecord): Promise<string> {
  let counts = "Review counts unavailable; inspect current source artifacts.";
  try {
    const { reviewState } = await inspectCanonicalTextReadiness(root, source, record);
    counts = `Mandatory review remaining: OCR pages ${reviewState.pendingOcrPages + reviewState.unresolvedOcrPages}; visual occurrences ${reviewState.pendingVisualItems ?? "unknown"}.`;
  } catch { /* Preserve honest unknown counts when canonical evidence is unavailable. */ }
  return `${counts} Other coverage gaps may remain; inspect the current review queue and coverage gaps.${scanDetectionNote(record) ? " " + scanDetectionNote(record) : ""}`;
}

/** Per-source limitation, never an additional review obligation. Bound the list. */
export function scanDetectionNote(record: RegistryRecord): string {
  const p = record.lastProcessed, coverage = p?.coverage;
  if (record.format !== "pdf" || coverage?.sourceSha256 !== record.sourceSha256 || coverage?.canonicalTextSha256 !== p?.canonicalTextSha256) return "";
  const items = coverage?.domains?.find((d: any) => d.id === "appearance")?.scanDetectionLimits;
  if (!Array.isArray(items)) return "";
  const pages = [...new Set<number>(items.map((item: any) => item.pageNumber).filter((page: any) => Number.isSafeInteger(page) && page > 0))].sort((a, b) => a - b);
  if (!pages.length) return "";
  const groups: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    const first = pages[i]!; let last = first;
    while (pages[i + 1] === last + 1) last = pages[++i]!;
    groups.push(first === last ? String(first) : `${first}-${last}`);
  }
  const locations = groups.slice(0, 20).join(", ") + (groups.length > 20 ? `; ${groups.length - 20} more ranges in the inventory` : "");
  return `Page-scan detection limit (pages ${locations}): visual content inside scans is detected only through available OCR review reasons; embedded selectable text is not visual verification.`;
}

/** Called by a registry writer under its lock, never by a status read. The
 * detailed processing/coverage records stay authoritative in their own fields. */
export async function synchronizePublishedSourceState(root: string, source: string, record: RegistryRecord, approvals?: Record<string, SourceApproval>): Promise<void> {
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
    // Reconciliation of an existing pointer is not a new worker publication.
    // A save for another source must not mark a queued/running replacement done.
    const extractionBefore = current.domains.extraction;
    const completionBefore = current.domains.completion;
    const canonicalChanged = publishCanonicalRevision(lifecycle, sourceRevision(lifecycle), {
      canonicalTextSha256: processed.canonicalTextSha256, locationMapSha256: processed.locationMapSha256 ?? null,
      locationsSha256, parsedTextPath: processed.parsedTextPath ?? source,
      ...(processed.locationMapPath ? { locationMapPath: processed.locationMapPath } : {}),
    }, finished ? { status: hadReview ? "finished" : "not_required", note: "Current coverage has no remaining mandatory obligations." + (scanDetectionNote(record) ? " " + scanDetectionNote(record) : "") }
      : { status: "pending", note: await pendingCompletionNote(root, source, record) });
    if (!changedArtifacts) {
      if (record.extractionRequest || record.activeOperations?.extraction || extractionBefore.status === "failed") current.domains.extraction = extractionBefore;
      if (record.activeOperations?.completion) current.domains.completion = completionBefore;
    }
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
  await synchronizeSummaryState(root, source, record, approvals);
}

/** Reconcile the summary owner's publication independently of aggregate source
 * completion. Readiness readers call this only on their private record copy. */
export async function synchronizeSummaryState(root: string, source: string, record: RegistryRecord, approvals?: Record<string, SourceApproval>): Promise<void> {
  const lifecycle = record as RegistryRecord & SourceLifecycle;
  const current = lifecycle.versions[lifecycle.currentVersion]!;
  const decisions = approvals ?? (await readSourceRegistry(root)).approvals;
  const selected = selectedSummaryApprovals(lifecycle, decisions);
  if (!selected.length) {
    const mapping = summaryApprovals(lifecycle, decisions).some(item => item.requiresScopeMapping);
    publishDomainState(lifecycle, sourceRevision(lifecycle), "summary", { status: "not_required", note: mapping ? "Summary scope needs mapping to the current version." : "Summary not selected." });
    return;
  }
  if (current.domains.summary.status === "not_required") publishDomainState(lifecycle, sourceRevision(lifecycle), "summary", { status: "pending", note: "Selected summary is pending." });
  const nav = record.navigation;
  const receipt = nav?.summaryPublication;
  let valid = false;
  if (receipt && receipt.path === nav.generalSummaryPath && receipt.sha256 === nav.summaryHashes?.[receipt.path]) {
    try {
      const canonical = await inspectCanonicalTextReadiness(root, source, record);
      valid = canonical.usableText && samePublicationVersion(receipt.version, canonical.version)
        && selected.filter(item => !item.approval.contexts.length).every(item => receipt.approvalIds?.includes(item.id))
        && await fileSha256(await safeProjectFile(root, receipt.path)) === receipt.sha256;
    } catch { /* Missing or changed artifacts cannot attest a current summary. */ }
  }
  if (!selected.some(item => !item.approval.contexts.length)) valid = true;
  for (const id of new Set(selected.some(item => !item.approval.contexts.length) ? [] : selected.flatMap(item => item.approval.contexts))) {
    const context = nav?.contextSummaries?.[id];
    try {
      valid = valid && Boolean(context?.complete && !context.stale && selected.filter(item => item.approval.contexts.includes(id)).every(item => context.approvalIds?.includes(item.id)) && samePublicationVersion(context.version, (await inspectCanonicalTextReadiness(root, source, record)).version)
        && context.sha256 === await fileSha256(await safeProjectFile(root, context.path)));
    } catch { valid = false; }
  }
  if (valid) {
    publishDomainState(lifecycle, sourceRevision(lifecycle), "summary", { status: "finished", note: selected.some(item => !item.approval.contexts.length) ? "The registered combined summary is current." : "The selected context summaries are current." });
  } else if (current.domains.summary.status === "finished") {
    publishDomainState(lifecycle, sourceRevision(lifecycle), "summary", { status: "pending", note: "The summary needs reconciliation with the current canonical publication." });
  }
}
