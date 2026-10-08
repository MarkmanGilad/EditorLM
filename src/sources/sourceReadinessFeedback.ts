import { isReservedSourceMaterialPath, type ProjectLayoutVersion } from "../core/projectLayout.js";
import { coverageDomainComplete, sourceCoverageComplete } from "../shared/sourceCoverage.js";
import { validPdfInventoryBinding } from "../shared/pdfReview.js";
import { sourceStateSnapshot, type DomainStatus, type SourceLifecycle } from "../shared/sourceState.js";
import { visualCoverageComplete } from "../shared/visualSourceContract.js";
import { isSupportedSourcePath } from "../shared/sourceFormats.js";
import type { SourceIndexReadiness } from "../embedding/indexStore.js";
import { isSystemSource } from "./regulationsDescription.js";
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
  detail?: string;
}
export interface SourceFeedbackSummary {
  total: number;
  textAvailable: number;
  embedded: number;
  processing: number;
  visualReview: number;
  failed: number;
  ocrPages: number;
  visualItems: number;
  unknownReviews: number;
  otherChecks: number;
  unavailable?: boolean;
}
export interface ObservedSourceStats { size: number; mtimeMs: number }
const count = (value: unknown): number | null => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
const done = (status: DomainStatus | "unknown") => status === "finished" || status === "not_required";

export function isFeedbackSource(source: string, layout: ProjectLayoutVersion): boolean {
  return source.startsWith("sources/") && !source.startsWith("sources/excluded/")
    && !isReservedSourceMaterialPath(source, layout) && !source.split("/").some(part => !part || part === "." || part === "..")
    && !source.split("/").at(-1)!.startsWith("~$");
}

/** Display projection only. No text/map reads, publication, index rebuild or provider calls. */
export function sourceFeedback(source: string, record?: RegistryRecord, stats?: ObservedSourceStats,
  unresolvedIdentity = false, indexed?: SourceIndexReadiness): SourceFeedback {
  const base: SourceFeedback = { path: source, color: "gray", system: false, textAvailable: false, embedded: false,
    visualReview: false, checksComplete: false, automaticPending: false, extraction: "unknown", embedding: "unknown",
    ocrPages: null, visualItems: null };
  if (!record) return { ...base, extraction: "pending", automaticPending: !unresolvedIdentity && isSupportedSourcePath(source),
    ...(unresolvedIdentity ? { detail: "identity" } : {}) };
  const lifecycle = record as RegistryRecord & SourceLifecycle;
  const version = lifecycle.versions?.[lifecycle.currentVersion];
  if (!version) return base;
  const state = sourceStateSnapshot(lifecycle), p = record.lastProcessed;
  const changed = Boolean(state.registrationPending || unresolvedIdentity || !stats || p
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
  return { ...base, system: isSystemSource(source, record), color, textAvailable, embedded, visualReview, checksComplete,
    automaticPending: Boolean(!failure && stats && ((changed || extraction === "pending" || extraction === "processing")
      && (isSupportedSourcePath(source) || record.extractionRequest || record.activeOperations?.extraction)
      || textAvailable && !embedded && ["pending", "processing"].includes(embedding))), extraction, embedding,
    ocrPages, visualItems: checksComplete ? visualItems ?? 0 : visualItems,
    ...(failure ? { detail: failure[0] } : unresolvedIdentity ? { detail: "identity" }
      : record.relocationRecovery || record.migrationHold ? { detail: "recovery" } : !stats ? { detail: "unknown" } : {}) };
}

export function summarizeSourceFeedback(sources: Iterable<SourceFeedback>, unavailable = false): SourceFeedbackSummary {
  const summary: SourceFeedbackSummary = { total: 0, textAvailable: 0, embedded: 0, processing: 0,
    visualReview: 0, failed: 0, ocrPages: 0, visualItems: 0, unknownReviews: 0, otherChecks: 0,
    ...(unavailable ? { unavailable: true } : {}) };
  for (const source of sources) {
    if (source.system) continue;
    summary.total++;
    if (source.textAvailable) summary.textAvailable++;
    if (source.embedded) summary.embedded++;
    if (source.automaticPending && !source.textAvailable) summary.processing++;
    if (source.visualReview) summary.visualReview++;
    if (source.color === "red") summary.failed++;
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

export function sourceFeedbackTooltip(source: SourceFeedback, he: boolean): string {
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  const status = (value: DomainStatus | "unknown") => ({ pending: t("Waiting", "ממתין"), processing: t("In progress", "מתבצע"),
    finished: t("Finished", "הסתיים"), not_required: t("Not required", "לא נדרש"), failed: t("Failed", "נכשל"), unknown: t("Not yet known", "טרם נקבע") })[value];
  const lines = ["EditorLM", `${t("Text processing", "עיבוד טקסטואלי")}: ${source.textAvailable ? t("Text available", "הטקסט זמין") : status(source.extraction)}`,
    `${t("Embedding", "הטמעה")}: ${source.embedded ? t("Current", "מעודכנת") : status(source.embedding)}`,
    `${t("Required checks", "בדיקות נדרשות")}: ${source.checksComplete ? t("Completed", "הושלמו") : source.visualReview ? t("Visual review required", "נדרשת בדיקה חזותית") : t("Not completed or not yet assessed", "טרם הושלמו או טרם נקבעו")}`];
  if (source.visualReview || source.textAvailable && !source.checksComplete) {
    lines.push(`${t("OCR pages awaiting review", "עמודי OCR לבדיקה")}: ${source.ocrPages ?? t("Unknown", "לא ידוע")}`,
      `${t("Visual items awaiting review", "פריטים חזותיים לבדיקה")}: ${source.visualItems ?? t("Unknown / inventory incomplete", "לא ידוע / המיפוי אינו שלם")}`);
  }
  if (source.detail) lines.push(source.detail === "identity" ? t("Source identity needs resolution", "זהות המקור דורשת בירור")
    : source.detail === "recovery" ? t("Source artifacts need recovery", "תוצרי המקור דורשים שחזור")
    : source.detail === "unknown" ? t("Original file status could not be read", "לא ניתן לקרוא את מצב קובץ המקור")
    : `${t("Failure in", "תקלה בתחום")}: ${source.detail === "extraction" ? t("Text processing", "עיבוד טקסטואלי") : source.detail === "embedding" ? t("Embedding", "הטמעה") : t("Required checks", "בדיקות נדרשות")}`);
  if (source.textAvailable) lines.push(t("Questions can use the available text; respect any remaining review limitations.", "אפשר לשאול על הטקסט הזמין; יש לשמור על מגבלות הבדיקות שנותרו."));
  return lines.join("\n");
}

export function sourceFeedbackSummaryText(summary: SourceFeedbackSummary, he: boolean): string {
  if (summary.unavailable) return he ? "לא ניתן לקרוא את מצב המקורות" : "Source status could not be read";
  if (!summary.total) return he ? "אין מקורות משתמש" : "No user sources";
  return he ? `מקורות: ${summary.textAvailable}/${summary.total} זמינים · ${summary.embedded} מוטמעים · ${summary.processing} בעיבוד · ${summary.visualReview} לבדיקה · ${summary.failed} תקלות`
    : `Sources: ${summary.textAvailable}/${summary.total} available · ${summary.embedded} embedded · ${summary.processing} processing · ${summary.visualReview} review · ${summary.failed} failed`;
}
