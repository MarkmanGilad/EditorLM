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

export function sourceFeedbackTooltip(source: SourceFeedback, he: boolean): string {
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  if (source.system) return t("EditorLM system reference: supplied by an installed capability. Ready; no embedding or source review is required.",
    "מקור מערכת של EditorLM מחבילה מותקנת. זמין לשימוש; אינו דורש הטמעה או בדיקת מקור.");
  const status = (value: DomainStatus | "unknown") => ({ pending: t("Waiting", "ממתין"), processing: t("In progress", "מתבצע"),
    finished: t("Finished", "הסתיים"), not_required: t("Not required", "לא נדרש"), failed: t("Failed", "נכשל"), unknown: t("Not yet known", "טרם נקבע") })[value];
  const lines = ["EditorLM", `${t("Text processing", "עיבוד טקסטואלי")}: ${source.textAvailable ? t("Text available", "הטקסט זמין") : source.conversionQueued ? t("Conversion in progress (including queue and cloud wait)", "בתהליך המרה (כולל תור והמתנה לענן)") : status(source.extraction)}`,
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
  if (source.errors?.length) {
    lines.push("", t("Error details:", "פירוט השגיאה:"));
    for (const error of source.errors) {
      const domain = error.domain === "extraction" ? t("Text processing", "עיבוד טקסטואלי")
        : error.domain === "embedding" ? t("Embedding", "הטמעה") : t("Required checks", "בדיקות נדרשות");
      lines.push(`${domain}: ${sourceFailureMessage(error.code, he)}`);
    }
  }
  return lines.join("\n");
}

export function sourceFeedbackSummaryText(summary: SourceFeedbackSummary, he: boolean): string {
  if (summary.unavailable) return he ? "לא ניתן לקרוא את מצב המקורות" : "Source status could not be read";
  if (!summary.total) return he ? "אין מקורות משתמש" : "No user sources";
  return he ? `מקורות: ${summary.textAvailable}/${summary.total} זמינים · ${summary.embedded} מוטמעים · ${summary.processing} בעיבוד · ${summary.visualReview} לבדיקה · ${summary.failed} תקלות`
    : `Sources: ${summary.textAvailable}/${summary.total} available · ${summary.embedded} embedded · ${summary.processing} processing · ${summary.visualReview} review · ${summary.failed} failed`;
}

/** Fixed product messages only: never expose raw exceptions or provider bodies in Explorer. */
export function unreadableOfficeHelp(he: boolean): string {
  return he
    ? "לא ניתן לקרוא את מסמך Office. בדוק שהסנכרון הושלם ושהקובץ נפתח ללא סיסמה. במידת הצורך, שמור את המקור בנפרד והחלף את הקובץ בתיקיית המקורות בעותק תקין באותו שם. העיבוד יתחדש אוטומטית."
    : "This Office document could not be read. Check that it finished syncing and opens without a password. If needed, keep the original separately and replace the file in sources with a working copy under the same name. Processing will resume automatically.";
}

function sourceFailureMessage(code: string, he: boolean): string {
  if (code === "source_office_unreadable") return unreadableOfficeHelp(he);
  const messages: Record<string, [string, string]> = {
    source_file_unstable: ["The file is still changing or locked. Wait for copying or syncing to finish, then retry.", "הקובץ עדיין משתנה או נעול. המתינו לסיום ההעתקה או הסנכרון ונסו שוב."],
    azure_ocr_allowance_required: ["OCR is blocked by the account's page allowance or eligibility. Check the allowance with support, then retry processing.", "ה־OCR נחסם עקב מכסת עמודים או זכאות בחשבון. יש לבדוק ולהסדיר את המכסה מול התמיכה, ואז לנסות שוב."],
    azure_ocr_consent_required: ["In My Account, open OCR processing approval and review the terms for sending scanned pages to Azure. After approval, ask the agent to retry.", "ב״חשבון שלי״ יש לפתוח את ״אישור עיבוד OCR״ ולעיין בתנאים לשליחת עמודים סרוקים ל־Azure. לאחר האישור אפשר לבקש מהסוכן לנסות שוב."],
    allowance_exhausted: ["The embedding token allowance is insufficient. Open My Account to check and increase the balance, then retry.", "יתרת הטוקנים להטמעה אינה מספיקה. פתח את החשבון שלי לבדיקת היתרה והגדלתה, ואז נסה שוב."],
    insufficient_tokens: ["The token balance is insufficient. Open My Account to add tokens, then retry.", "יתרת הטוקנים אינה מספיקה. פתח את החשבון שלי להוספת טוקנים, ואז נסה שוב."],
    insufficient_credits: ["The credit balance is insufficient. Open My Account to purchase credits, then retry.", "יתרת הקרדיטים אינה מספיקה. פתח את החשבון שלי לרכישת קרדיטים, ואז נסה שוב."],
    entitlement_required: ["An active EditorLM plan is required. Open My Account to renew or extend access.", "נדרשת תוכנית EditorLM פעילה. פתח את החשבון שלי לחידוש או להארכת הגישה."],
    authentication_required: ["Sign in to your EditorLM account, then retry.", "יש להתחבר לחשבון EditorLM ולנסות שוב."],
    account_inactive: ["The account is inactive. Open My Account to resolve account access.", "החשבון אינו פעיל. פתח את החשבון שלי להסדרת הגישה."],
    account_unverified: ["Verify your account email, then retry.", "יש לאמת את כתובת הדוא״ל בחשבון ולנסות שוב."],
    usage_consent_required: ["Usage consent is required. Open My Account and approve usage.", "נדרש אישור שימוש. פתח את החשבון שלי ואשר שימוש."],
    azure_ocr_unavailable: ["The OCR service is temporarily unavailable. Try again shortly.", "שירות ה־OCR אינו זמין כרגע. יש לנסות שוב בעוד זמן קצר."],
    azure_ocr_provider_failed: ["Azure could not recognize this batch. Retry; if it repeats, contact support.", "Azure לא הצליח לזהות את האצווה. יש לנסות שוב; אם התקלה חוזרת, פנה לתמיכה."],
    azure_ocr_submission_unknown: ["The submission outcome is uncertain. Contact support to reconcile it before resubmitting.", "מצב השליחה ל־Azure אינו ודאי. יש לפנות לתמיכה לבדיקתו לפני שליחה נוספת."],
    azure_ocr_payload_missing: ["The local OCR input is missing. Wait for folder sync or restore the project backup before retrying.", "קובץ ההכנה לזיהוי הטקסט חסר. יש להמתין לסנכרון התיקייה או לשחזר את גיבוי הפרויקט לפני ניסיון נוסף."],
    azure_ocr_result_missing: ["The saved OCR result is missing. Finish syncing the project or restore it from backup before retrying.", "תוצאת זיהוי הטקסט חסרה. יש להמתין לסיום הסנכרון או לשחזר מגיבוי ולנסות שוב."],
    azure_ocr_receipt_missing: ["The OCR receipt is missing. Wait for sync or restore it from backup to avoid a duplicate upload.", "חסר אישור זיהוי הטקסט. יש להמתין לסנכרון או לשחזר מגיבוי. ההעלאה נעצרה כדי למנוע כפילות."],
    azure_ocr_result_invalid: ["The saved OCR result does not match its receipt. Check the project backup or contact support.", "תוצאת זיהוי הטקסט אינה תואמת לאישור השמור. יש לבדוק את הגיבוי או לפנות לתמיכה."],
    azure_ocr_result_expired: ["The OCR result expired before it was saved. Contact support to resume processing.", "תוצאת ה־OCR פגה לפני שנשמרה. יש לפנות לתמיכה לחידוש העיבוד."],
    azure_ocr_page_too_large: ["A page exceeds the OCR upload limit. Contact support.", "עמוד חורג ממגבלת ההעלאה ל־OCR. יש לפנות לתמיכה."],
    embedding_unavailable: ["The embedding service is unavailable. Try again shortly; if it repeats, contact support.", "שירות ההטמעה אינו זמין. יש לנסות שוב בעוד זמן קצר; אם התקלה חוזרת, פנה לתמיכה."],
    account_service_unavailable: ["The account service is unavailable. Try again shortly.", "שירות החשבון אינו זמין כרגע. יש לנסות שוב בעוד זמן קצר."],
    source_file_access_failed: ["The source or processing files could not be accessed. Check file availability and permissions.", "לא ניתן לגשת לקובץ המקור או לתוצרי העיבוד. יש לבדוק זמינות והרשאות."],
    source_rename_eperm: ["The operating system refused to rename a processing file (EPERM).", "מערכת ההפעלה דחתה שינוי שם של קובץ עיבוד (EPERM)."],
    registry_busy: ["The source registry is busy. Wait briefly and retry.", "רישום המקורות תפוס כעת. יש להמתין מעט ולנסות שוב."],
    unknown_error: ["A technical error occurred; its cause was not identified. Contact support. This does not establish a balance shortage.", "אירעה תקלה טכנית שסיבתה לא זוהתה. יש לפנות לתמיכה; אין בכך קביעה שחסרה יתרה."],
  };
  const aliases: Record<string,string> = { azure_ocr_authentication_required: "authentication_required", unauthenticated: "authentication_required",
    azure_ocr_retry_exhausted: "azure_ocr_unavailable" };
  const key = aliases[code] ?? code;
  const message = messages[key] ?? messages.unknown_error!;
  return `${message[he ? 1 : 0]} (${messages[key] ? code : "unknown_error"})`;
}
