import { sourceFailureMessage, sourceLocale, sourceNumber, sourceText } from "../ui/sourceMessages.js";
import { isReservedSourceMaterialPath, type ProjectLayoutVersion } from "../core/projectLayout.js";
import { coverageDomainComplete, sourceCoverageComplete } from "../shared/sourceCoverage.js";
import { validPdfInventoryBinding } from "../shared/pdfReview.js";
import { sourceStateSnapshot, type DomainStatus, type SourceLifecycle } from "../shared/sourceState.js";
import { visualCoverageComplete } from "../shared/visualSourceContract.js";
import { isRegisterableSourcePath, isSupportedSourcePath, unreadableOfficePackage } from "../shared/sourceFormats.js";
import type { SourceIndexReadiness } from "../embedding/indexStore.js";
import { embeddingMaintenanceEligible, readEmbeddingFailure } from "../embedding/embeddingFailure.js";
import { isSystemSource } from "./regulationsDescription.js";
import { failedOcrJournalRename, failedOcrRoute, type OcrRetryRoute } from "./sourceProcessingRequests.js";
import type { RegistryRecord, SourceRegistry } from "./sourceRegistry.js";

export type SourceFeedbackColor = "gray" | "blue" | "orange" | "green" | "red";
export interface SourceFeedback {
  path: string;
  color: SourceFeedbackColor;
  system: boolean;
  textAvailable: boolean;
  embedded: boolean;
  visualReview: boolean;
  checksComplete: boolean;
  automaticPending: boolean;
  extraction: DomainStatus | "unknown";
  embedding: DomainStatus | "unknown";
  ocrPages: number | null;
  visualItems: number | null;
  conversionQueued?: boolean;
  detail?: string;
  errors?: { domain: string; code: string; automaticRetry?: boolean }[];
  sourceId?: string;
  versionId?: string;
  completion?: DomainStatus;
  ocrRetry?: OcrRetryRoute | "settings_unknown";
}
export interface SourceFeedbackSummary {
  total: number;
  textAvailable: number;
  embedded: number;
  processing: number;
  visualReview: number;
  failed: number;
  /** Readable sources whose search indexing stopped without an automatic retry. */
  searchStopped?: number;
  /** Distinct sources requiring action, including a pending account block. */
  needsAttention?: number;
  ocrPages: number;
  visualItems: number;
  unknownReviews: number;
  otherChecks: number;
  unavailable?: boolean;
}
export interface ObservedSourceStats { size: number; mtimeMs: number; stamp?: string }
const count = (value: unknown): number | null => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
const done = (status: DomainStatus | "unknown") => status === "finished" || status === "not_required";

export function isFeedbackSource(source: string, layout: ProjectLayoutVersion): boolean {
  return source.startsWith("sources/") && !source.startsWith("sources/excluded/")
    && !isReservedSourceMaterialPath(source, layout) && !source.split("/").some(part => !part || part === "." || part === "..")
    && isRegisterableSourcePath(source);
}

/** Display projection only. No text/map reads, publication, index rebuild or provider calls. */
export function sourceFeedback(source: string, record?: RegistryRecord, stats?: ObservedSourceStats,
  unresolvedIdentity = false, indexed?: SourceIndexReadiness): SourceFeedback {
  const base: SourceFeedback = { path: source, color: "gray", system: false, textAvailable: false, embedded: false,
    visualReview: false, checksComplete: false, automaticPending: false, extraction: "unknown", embedding: "unknown",
    ocrPages: null, visualItems: null };
  if (!record) return { ...base, extraction: "pending", automaticPending: !unresolvedIdentity && isSupportedSourcePath(source),
    ...(unresolvedIdentity ? { detail: "identity" } : {}) };
  if (isSystemSource(source, record) && !unresolvedIdentity) return { ...base, system: true, color: "green",
    checksComplete: true, extraction: "not_required", embedding: "not_required", ocrPages: 0, visualItems: 0 };
  const lifecycle = record as RegistryRecord & SourceLifecycle;
  const version = lifecycle.versions?.[lifecycle.currentVersion];
  if (!version) return base;
  const state = sourceStateSnapshot(lifecycle), p = record.lastProcessed;
  const changed = Boolean(state.registrationPending || unresolvedIdentity || !stats
    || record.sourceFileStamp && stats.stamp && record.sourceFileStamp !== stats.stamp || p
    && (stats.size !== p.sourceSizeBytes || Math.abs(stats.mtimeMs - p.sourceModifiedAtMs) >= 1));
  const extraction = !stats ? "unknown" : changed ? "pending" : state.domains.extraction.status;
  let embedding: DomainStatus | "unknown" = !stats ? "unknown" : changed ? "pending" : state.domains.embedding.status;
  const failure = !changed && Object.entries(state.domains).find(([, domain]) => domain.status === "failed");
  const matchingText = !changed && !record.relocationRecovery?.canonical && !record.migrationHold && version.canonicalRevision > 0
    && version.canonicalTextSha256 !== null && p?.sourceSha256 === state.sourceSha256
    && p.canonicalTextSha256 === version.canonicalTextSha256 && (p.locationMapSha256 ?? null) === version.locationMapSha256;
  const textAvailable = Boolean(matchingText && done(extraction) && !record.activeOperations?.extraction
    && !record.extractionRequest && count(p.characterCount) !== null && p.characterCount > 0);
  const indexCurrent = indexed?.complete && indexed.sourcePath === source
    && ["sourceId", "versionId", "sourceSha256", "canonicalRevision"].every(key => indexed.sourceRevision?.[key as keyof typeof indexed.sourceRevision] === state[key as keyof typeof state]);
  const embedded = Boolean(textAvailable && embedding === "finished" && !record.activeOperations?.embedding && indexCurrent);
  if (textAvailable && embedding === "finished" && !embedded) embedding = "pending";
  const coverage = matchingText && p.coverage?.sourceSha256 === state.sourceSha256
    && p.coverage?.canonicalTextSha256 === version.canonicalTextSha256 ? p.coverage : undefined;
  const domains: any[] = coverage?.domains ?? [];
  const ocrPending = matchingText ? count(p.ocrReviewPendingCount) : null;
  const ocrUnresolved = matchingText ? count(p.ocrUnresolvedCount) : null;
  const ocrPages = matchingText && !(p.ocrReviewStatus && p.ocrReviewStatus !== "complete"
    && (p.ocrRequiredReviewCount ?? 0) > 0 && (ocrPending === null || ocrUnresolved === null))
    ? (ocrPending ?? 0) + (ocrUnresolved ?? 0) : null;
  const visual = matchingText && p.visualCoverage?.sourceSha256 === state.sourceSha256
    && p.visualCoverage?.canonicalTextSha256 === version.canonicalTextSha256
    && p.visualCoverage?.locationMapSha256 === version.locationMapSha256 ? p.visualCoverage : undefined;
  const linkedImages = domains.filter(domain => domain.visualKind === "linked-image" || ["img", "image", "input"].includes(domain.objectType));
  const knownVisualItems = visual && count(visual.pendingCount) !== null && count(visual.unresolvedCount) !== null
    ? visual.pendingCount + visual.unresolvedCount : linkedImages.length ? linkedImages.filter(domain => !coverageDomainComplete(domain, record.format)).length : null;
  const inventoryKnown = record.format !== "pdf" || validPdfInventoryBinding(record) && visual?.inventoryScanComplete !== false;
  const visualItems = matchingText && inventoryKnown ? knownVisualItems : null;
  const visualReview = Boolean(matchingText && ((ocrPages ?? 0) > 0 || (knownVisualItems ?? 0) > 0
    || p.ocrReviewStatus && p.ocrReviewStatus !== "complete" && (p.ocrRequiredReviewCount ?? 0) > 0
    || domains.some(domain => !coverageDomainComplete(domain, record.format) && domain.presence === "present"
      && (domain.visualKind === "linked-image" || ["img", "image", "input"].includes(domain.objectType)
        || ["appearance", "visuals", "presentation"].includes(domain.domain) && (domain.occurrenceCount ?? 0) > 0))));
  const checksComplete = Boolean(textAvailable && done(state.domains.completion.status) && !record.activeOperations?.completion
    && !visualReview && sourceCoverageComplete(record, source) && visualCoverageComplete(record, source)
    && (!p.ocrReviewStatus || p.ocrReviewStatus === "complete"));
  const color: SourceFeedbackColor = failure ? "red" : visualReview ? "orange" : !textAvailable ? "gray"
    : !embedded && ["pending", "processing"].includes(embedding) ? "blue" : embedded && checksComplete ? "green" : "gray";
  const errors = changed ? [] : Object.entries(state.domains).flatMap(([domain, value]) => {
    const diagnostic = domain === "embedding" ? readEmbeddingFailure(value.note) : undefined;
    const blocked = value.status === "pending" && diagnostic && ["allowance_exhausted", "insufficient_credits",
      "insufficient_tokens", "entitlement_required", "usage_consent_required", "authentication_required",
      "account_inactive", "account_unverified"].includes(diagnostic.code);
    if (value.status !== "failed" && !blocked) return [];
    // Node's rename error contains private paths. Project just the confirmed operation and errno.
    const renameDenied = domain === "extraction" && /^EPERM: [^,\r\n]+, rename '/.test(value.note);
    const unreadableOffice = domain === "extraction" && unreadableOfficePackage(source, value.note);
    const raw = renameDenied ? "source_rename_eperm" : unreadableOffice ? "source_office_unreadable"
      : diagnostic?.code ?? (/^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(value.note) ? value.note
      : domain === "extraction" && record.lastAttempt?.outcome === "failed" ? record.lastAttempt.errorCode : undefined);
    return [{ domain, code: typeof raw === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(raw) ? raw : "unknown_error",
      ...(domain === "embedding" && value.status === "failed" && embeddingMaintenanceEligible(value) ? { automaticRetry: true } : {}) }];
  });
  const ocrRetry = extraction === "failed" && record.lastAttempt?.errorCode !== "source_review_route_conflict"
    ? failedOcrRoute(record) ?? (failedOcrJournalRename(record) ? "settings_unknown" : undefined) : undefined;
  return { ...base, system: isSystemSource(source, record), color, textAvailable, embedded, visualReview, checksComplete,
    ...(!changed || !stats && !state.registrationPending && !unresolvedIdentity
      ? { sourceId: state.sourceId, versionId: state.versionId } : {}),
    ...(!changed ? { completion: state.domains.completion.status } : {}),
    ...(ocrRetry ? { ocrRetry } : {}),
    automaticPending: Boolean(!failure && stats && ((changed || extraction === "pending" || extraction === "processing")
      && (isSupportedSourcePath(source) || record.extractionRequest || record.activeOperations?.extraction)
      || textAvailable && !embedded && ["pending", "processing"].includes(embedding))), extraction, embedding,
    ocrPages, visualItems: checksComplete ? visualItems ?? 0 : visualItems,
    ...(errors.length ? { errors } : {}),
    conversionQueued: Boolean(!changed && record.extractionRequest?.sourceId === state.sourceId
      && record.extractionRequest?.versionId === state.versionId && record.extractionRequest?.sourceSha256 === state.sourceSha256
      && ["pending", "processing"].includes(extraction)),
    ...(failure ? { detail: failure[0] } : unresolvedIdentity ? { detail: "identity" }
      : record.relocationRecovery || record.migrationHold ? { detail: "recovery" } : !stats ? { detail: "unknown" } : {}) };
}

export function summarizeSourceFeedback(sources: Iterable<SourceFeedback>, unavailable = false): SourceFeedbackSummary {
  const summary: SourceFeedbackSummary = { total: 0, textAvailable: 0, embedded: 0, processing: 0, needsAttention: 0,
    visualReview: 0, failed: 0, ocrPages: 0, visualItems: 0, unknownReviews: 0, otherChecks: 0,
    ...(unavailable ? { unavailable: true } : {}) };
  for (const source of sources) {
    if (source.system) continue;
    summary.total++;
    if (source.textAvailable) summary.textAvailable++;
    if (source.embedded) summary.embedded++;
    if (source.textAvailable && !source.embedded && source.errors?.some(e => e.domain === "embedding" && !e.automaticRetry))
      summary.searchStopped = (summary.searchStopped ?? 0) + 1;
    if (source.automaticPending && !source.textAvailable) summary.processing++;
    if (source.visualReview) summary.visualReview++;
    if (source.color === "red") summary.failed++;
    if (source.errors?.some(e => !e.automaticRetry) || (source.color === "red" && !source.errors?.length))
      summary.needsAttention = (summary.needsAttention ?? 0) + 1;
    summary.ocrPages += source.ocrPages ?? 0;
    summary.visualItems += source.visualItems ?? 0;
    if (source.textAvailable && !source.checksComplete && (source.ocrPages === null || source.visualItems === null)) summary.unknownReviews++;
    if (source.textAvailable && !source.checksComplete && !source.visualReview) summary.otherChecks++;
  }
  return summary;
}

export function projectSourceFeedback(registry: SourceRegistry, paths: Iterable<string>, layout: ProjectLayoutVersion,
  stats: ReadonlyMap<string, ObservedSourceStats>, index: ReadonlyMap<string, SourceIndexReadiness> = new Map()): Map<string, SourceFeedback> {
  return new Map([...new Set(paths)].filter(source => isFeedbackSource(source, layout)).map(source => [source,
    sourceFeedback(source, registry.sources[source], stats.get(source), Boolean(registry.unresolvedIdentities[source]), index.get(source))]));
}

export function sourceFeedbackTooltip(source: SourceFeedback, language: string | boolean): string {
  const locale = sourceLocale(language);
  const t = sourceText.bind(null, locale);
  if (source.system) return t("reference");
  const status = (value: DomainStatus | "unknown") => ({ pending: t("waiting"), processing: t("inProgress"),
    finished: t("finished"), not_required: t("notRequired"), failed: t("failed"), unknown: t("notKnown") })[value];
  const lines = ["EditorLM", `${t("textProcessing")}: ${source.textAvailable ? t("textAvailable") : source.conversionQueued ? t("converting") : status(source.extraction)}`,
    `${t("embedding")}: ${source.embedded ? t("current") : status(source.embedding)}`,
    `${t("checks")}: ${source.checksComplete ? t("completed") : source.visualReview ? t("visualReview") : t("incomplete")}`];
  if (source.visualReview || source.textAvailable && !source.checksComplete) {
    lines.push(`${t("ocrPages")}: ${source.ocrPages === null ? t("unknown") : sourceNumber(locale, source.ocrPages)}`,
      `${t("visualItems")}: ${source.visualItems === null ? t("inventoryIncomplete") : sourceNumber(locale, source.visualItems)}`);
  }
  if (source.detail) lines.push(source.detail === "identity" ? t("identity")
    : source.detail === "recovery" ? t("recovery")
    : source.detail === "unknown" ? t("fileUnavailable")
    : `${t("failureIn")}: ${source.detail === "extraction" ? t("textProcessing") : source.detail === "embedding" ? t("embedding") : t("checks")}`);
  if (source.textAvailable) lines.push(t("readable"));
  if (source.errors?.length) {
    lines.push("", t("errorDetails"));
    for (const error of source.errors) {
      const domain = error.domain === "extraction" ? t("textProcessing")
        : error.domain === "embedding" ? t("embedding") : t("checks");
      lines.push(`${domain}: ${sourceFailureMessage(locale, error.code)}`);
    }
  }
  return lines.join("\n");
}

export function sourceFeedbackSummaryText(summary: SourceFeedbackSummary, language: string | boolean): string {
  const locale = sourceLocale(language);
  if (summary.unavailable) return sourceText(locale, "unavailable");
  if (!summary.total) return sourceText(locale, "empty");
  const n = (count: number) => sourceNumber(locale, count);
  return sourceText(locale, "summary", {
    available: n(summary.textAvailable), total: n(summary.total), embedded: n(summary.embedded),
    processing: n(summary.processing), review: n(summary.visualReview), failed: n(summary.failed),
  });
}

export function unreadableOfficeHelp(language: string | boolean): string {
  return sourceText(sourceLocale(language), "unreadableOffice");
}
