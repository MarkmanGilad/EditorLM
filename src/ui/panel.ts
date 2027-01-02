import type { AgentInstallation } from "./agentInstallation.js";
import type { DesktopUpdateStatus } from "../gateway/desktopSession.js";
import { snapshotUnits, formatSnapshotAmount } from "../gateway/accountSnapshot.js";
import { randomBytes } from "node:crypto";

import type { SourceInventory } from "../sources/sourceDiscovery.js";
import type { BasicProcessingSummary } from "../sources/basicProcessing.js";
import { sourceFeedbackSummaryText, type SourceFeedbackSummary } from "../sources/sourceReadinessFeedback.js";
import type { EditorLmAccountState } from "../gateway/accountService.js";
import type { EditorLmAccountDisplay } from "../gateway/accountSnapshot.js";
import { getSignInFormHtml, getSignInFormScript, signInFormStyles, type SignInFormState } from "./signInForm.js";
import { missingAccountMessage } from "./signOut.js";
import { homePresentationScript, usageReviewHtml, usageReviewScript } from "./usageReview.js";
export type PanelAction = "connect-classroom" | "install-school" | "disable-school" | "show-source-failures" | "show-desktop-update" | "check-desktop-update" | "download-desktop-update" | "upgrade-project" | "recover-project-upgrade" | "open-setup" | "open-welcome" | "start-sign-in" | "sign-out" | "my-account" | "refresh-account" | "account-menu" | "help" | "receive-transfers" | "guide-codex" | "guide-claude" | "guide-copilot";

export interface EditorLmPanelState {
  desktopUpdate?: DesktopUpdateStatus;
  school?: {version?:string;conflict?:boolean;needsUpdate?:boolean};
  checkingDesktopUpdate?: boolean;
  confirmedDesktopVersion?: string;
  desktopInstallation?: AgentInstallation[];
  migration?: { state: string; reasons: string[]; running?: boolean; operationId?: string };
  initialized: boolean;
  usageConsentAccepted?: boolean;
  reviewUsageInPlace?: boolean;
  retryAccountInPlace?: boolean | "initial-session";
  accountState?: EditorLmAccountState;
  accountStatusError?: string;
  accountDisplay?: EditorLmAccountDisplay;
  signInForm?: SignInFormState;
  interfaceLocale?: string;
  primaryAction?: PanelAction;
  sourceInventory?: SourceInventory;
  basicProcessing?: BasicProcessingSummary;
  sourceFeedback?: SourceFeedbackSummary;
  sourceFailureAction?: boolean;
  sourceRegistrationUnavailable?: boolean;
  /** Project transfers waiting for this account; shown as one direction only. */
  pendingTransfers?: number;
}

/** A bounded failure state uses no cached account or source claims. */
export function getPanelLoadErrorHtml(locale: string): string {
  const he = locale === "he", nonce = randomBytes(16).toString("base64");
  return `<!DOCTYPE html><html lang="${he ? "he" : "en"}" dir="${he ? "rtl" : "ltr"}"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; style-src 'nonce-${nonce}';">
<style nonce="${nonce}">body { padding:14px; color:var(--vscode-foreground); font-family:var(--vscode-font-family); line-height:1.5; }
 a { display:inline-block; color:var(--vscode-button-foreground); background:var(--vscode-button-background); border-radius:3px; padding:8px 12px; text-decoration:none; }
 a:hover { background:var(--vscode-button-hoverBackground); }</style>
</head><body><main><p role="alert">${he ? "לא ניתן לטעון כרגע את פרטי הפרויקט והחשבון. רענן את חלון העורך כדי להתחבר מחדש." : "Project and account details could not load. Reload the editor window to reconnect."}</p>
<a href="command:workbench.action.reloadWindow">${he ? "רענון חלון העורך" : "Reload editor window"}</a></main>
</body></html>`;
}

/** Only layout/account transitions replace the document; live counters do not. */
export function getPanelLayoutKey(state: EditorLmPanelState, signInFormRevision: number): string {
  const display = state.accountDisplay, snapshot = display?.snapshot;
  // Background installation and update checks only change existing controls.
  // Replacing this document would discard the user's unfinished selection.
  if (state.reviewUsageInPlace) return JSON.stringify({
    review: true, locale: state.interfaceLocale, pendingTransfers: state.pendingTransfers,
  });
  return JSON.stringify({ ...state, signInForm: undefined, signInFormRevision,
    desktopUpdate: state.desktopUpdate && {...state.desktopUpdate, percent:undefined},
    sourceInventory: Boolean(state.sourceInventory), basicProcessing: undefined, sourceFeedback: Boolean(state.sourceFeedback),
    sourceFailureAction: state.sourceFailureAction !== undefined,
    accountDisplay: display && { state: display.state, stale: display.stale, snapshot: Boolean(snapshot),
      balanceUnit: snapshot?.balanceUnit, planName: snapshot?.planName, planStatus: snapshot?.planStatus, planEndsAt: snapshot?.planEndsAt,
      unmeteredAccess: snapshot?.unmeteredAccess,
      desktopEdition: snapshot?.desktopEdition,
      planActive: snapshot?.planActive, managedSkillsAllowed: snapshot?.managedSkillsAllowed,
      empty: snapshot ? snapshotUnits(snapshot, "available") === 0n : false } });
}

/** Credits read as money in the panel: two decimals, never rounded up. Tokens stay whole. */
export function panelAmount(snapshot: NonNullable<EditorLmAccountDisplay["snapshot"]>, kind: "available" | "used" | "reserved"): string {
  const exact = formatSnapshotAmount(snapshot, kind);
  if (snapshot.balanceUnit !== "microcredits") return exact;
  const [whole, fraction = ""] = exact.split(".");
  return `${whole}.${(fraction + "00").slice(0, 2)}`;
}

/** What the user can do now, then what is still waiting. Zero counts are not mentioned. */
function sourceTexts(state: EditorLmPanelState, he: boolean): { headline: string; next: string; issues: string } {
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  const parts = (rows: Array<[number, string, string]>) => rows.filter(([count]) => count > 0)
    .map(([count, en, hebrew]) => `${count} ${t(en, hebrew)}`).join(" · ");
  const inventory = state.sourceInventory, processing = state.basicProcessing, summary = state.sourceFeedback;
  const files = inventory ? inventory.unprocessed.length + inventory.unsupported.length : 0;
  const attention = (count: number) => count === 1 ? t("One document needs attention", "מסמך אחד דורש טיפול")
    : count ? t(`${count} documents need attention`, `${count} מסמכים דורשים טיפול`) : "";
  // A failed processing attempt can be a registered file whose text could
  // not be read. Prefer the current readiness count over that older attempt.
  const issues = inventory ? [!summary || summary.unavailable ? attention(processing?.failed ?? 0) : "", parts([
    [inventory.unsupported.length, inventory.unsupported.length === 1 ? "file has no built-in converter" : "files have no built-in converter", "קבצים בלי ממיר מובנה"],
    [inventory.pathCollisions.length, "conflicting source names", "התנגשויות בשמות מקורות"],
    [inventory.needsPlacementReview.length, "possible sources outside sources/", "קבצים לבדיקה מחוץ ל־sources"],
  ])].filter(Boolean).join(" · ") : "";
  if (summary && !summary.unavailable) {
    // Text can be readable before semantic search is ready; say so instead of "all ready".
    const searchPending = Math.max(0, Math.min(summary.textAvailable, summary.total) - summary.embedded - (summary.searchStopped ?? 0));
    const next = parts([
      [summary.visualReview, "sources awaiting review", "מקורות ממתינים לבדיקה"],
      [summary.processing, "being processed", "בעיבוד"],
    ]);
    const searchNote = searchPending === 0 ? ""
      : searchPending === 1 && summary.total === 1 ? t("The text is available. Semantic search is being prepared.", "הטקסט זמין. החיפוש הסמנטי בהכנה.")
      : searchPending === 1 ? t("One source: text available, semantic search being prepared", "מקור אחד: הטקסט זמין, החיפוש הסמנטי בהכנה")
      : t(`${searchPending} sources: text available, semantic search being prepared`, `${searchPending} מקורות: הטקסט זמין, החיפוש הסמנטי בהכנה`);
    return {
      headline: summary.total === 0 ? t("No sources yet", "עדיין אין מקורות")
        : t(`${summary.embedded} of ${summary.total} sources available for search`, `${summary.embedded} מתוך ${summary.total} מקורות זמינים לחיפוש`),
      next: summary.total === 0 ? t("Add files to the sources folder; they are processed automatically.", "מוסיפים קבצים לתיקייה sources, והם מעובדים אוטומטית.")
        : [searchNote, next, attention(summary.needsAttention ?? summary.failed)].filter(Boolean).join(" · ") ||
          (summary.embedded >= summary.total && !summary.failed && !issues ? t("All sources are ready.", "כל המקורות מוכנים.") : ""),
      issues,
    };
  }
  if (summary?.unavailable) return { headline: t("Source status is unavailable right now", "מצב המקורות אינו זמין כרגע"), next: "", issues };
  return { headline: inventory ? t(`${processing?.registered ?? 0} of ${files} files registered`, `${processing?.registered ?? 0} מתוך ${files} קבצים נרשמו`) : "", next: "", issues };
}

export function getPanelData(state: EditorLmPanelState) {
  const he = state.interfaceLocale === "he", display = state.accountDisplay, snapshot = display?.snapshot;
  const texts: Record<string, string> = {};
  if (state.desktopUpdate?.phase) texts.updateProgress = updateProgressText(state.desktopUpdate, he);
  if (snapshot) {
    const updated = new Date(snapshot.fetchedAt).toLocaleString(he ? "he-IL" : "en-US");
    texts.available = panelAmount(snapshot, "available");
    texts.used = `${he ? "נוצלו" : "Used"}: ${panelAmount(snapshot, "used")}`;
    texts.reserved = `${he ? "שמורים לעבודה בתהליך" : "Reserved for work in progress"}: ${panelAmount(snapshot, "reserved")}`;
    texts.updated = `${he ? "עודכן" : "Updated"}: ${updated}`;
    texts.staleUpdated = `${he ? "עדכון אחרון" : "Last updated"}: ${updated}`;
  }
  const inventory = state.sourceInventory, processing = state.basicProcessing;
  if (state.sourceFeedback || inventory) {
    const sources = sourceTexts(state, he);
    texts.sourceHeadline = sources.headline; texts.sourceNext = sources.next; texts.sourceIssues = sources.issues;
    texts.sourceFailureAction = state.sourceFailureAction && !state.sourceFeedback?.unavailable
      ? (he ? "הצגת קבצים לטיפול" : "Show affected files") : "";
  }
  if (state.sourceFeedback) {
    const summary = state.sourceFeedback;
    texts.sourceReadySummary = sourceFeedbackSummaryText(summary, he);
    for (const key of ["total", "textAvailable", "embedded", "processing", "visualReview", "failed"] as const) {
      texts[`sourceReady-${key}`] = summary.unavailable ? "—" : String(summary[key]);
    }
    texts.sourceReadyReviews = summary.unavailable ? "" : `${he ? "עמודי OCR לבדיקה" : "OCR pages awaiting review"}: ${summary.ocrPages}; ${he ? "פריטים חזותיים לבדיקה" : "Visual items awaiting review"}: ${summary.visualItems}${summary.unknownReviews ? `; ${summary.unknownReviews} ${he ? "מקורות עם היקף בדיקות לא ידוע" : "sources with unknown review coverage"}` : ""}${summary.otherChecks ? `; ${summary.otherChecks} ${he ? "מקורות עם בדיקות נוספות או שטרם הוערכו" : "sources with other checks or awaiting assessment"}` : ""}`;
  }
  const metrics = inventory ? [inventory.unprocessed.length + inventory.unsupported.length, processing?.registered ?? 0,
    processing?.pendingRegistration ?? (inventory.unprocessed.length + inventory.unsupported.length), processing?.failed ?? 0,
    inventory.unsupported.length, inventory.pathCollisions.length, inventory.needsPlacementReview.length, inventory.excludedCount].map(String) : [];
  const expiry = snapshot && !display?.stale ? Date.parse(snapshot.expiresAt) : NaN;
  return { texts, metrics, expiresAt: Number.isFinite(expiry) ? expiry : null,
    ...(state.reviewUsageInPlace ? { reviewUpdate: desktopUpdatePresentation(state, he) ?? null,
      reviewInstalling: Boolean(state.desktopInstallation?.some(row => row.phase !== "ready")) } : {}) };
}

export function getEditorLmPanelHtml(state: EditorLmPanelState, documentId = 0): string {
  const he = state.interfaceLocale === "he";
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  const nonce = randomBytes(16).toString("base64");
  const usageConsentAccepted = state.usageConsentAccepted ?? true;
  const accountState = state.accountState ?? "active";
  const setupAllowed = accountState === "active";
  const snapshotExpiry = state.accountDisplay?.snapshot && !state.accountDisplay.stale
    ? Date.parse(state.accountDisplay.snapshot.expiresAt) : NaN;
  const refreshDelay = Number.isFinite(snapshotExpiry) ? Math.max(1, Math.min(300_001, snapshotExpiry - Date.now() + 1)) : undefined;
  const review = state.reviewUsageInPlace && state.usageConsentAccepted === false && state.accountState === "active"
    && !state.initialized && !state.migration;
  const installing = state.desktopInstallation?.some(row => row.phase !== "ready");
  const retry = !state.initialized && !state.migration &&
    ((state.retryAccountInPlace === true && accountState === "unavailable") ||
      (state.retryAccountInPlace === "initial-session" && accountState === "signed-out"));
  const status = getAccountStatusHtml(retry ? "unavailable" : accountState, state.accountStatusError, he);
  const action = review || retry ? "" : !usageConsentAccepted
    ? `<button class="primary" data-command="open-welcome">${t("Review Usage Terms", "עיון בתנאי השימוש")}</button>`
    : state.primaryAction && setupAllowed
      ? getActionButton(state.primaryAction, he)
      : getAccountAction(accountState, state.signInForm ?? {}, state.interfaceLocale);
  return `<!DOCTYPE html>
<html lang="${he ? "he" : "en"}" dir="${he ? "rtl" : "ltr"}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <style nonce="${nonce}">
    body { color: var(--vscode-foreground); font-family: var(--vscode-font-family); margin: 0; }
    main { padding: 14px; min-height: 100vh; box-sizing: border-box; display: flex; flex-direction: column; }
    .status { color: var(--vscode-descriptionForeground); font-size: 12px; margin: 0 0 8px; text-transform: uppercase; }
    .account-active { color: var(--vscode-testing-iconPassed); }
    .agent-buttons { display:flex; flex-wrap:wrap; gap:6px; margin:0 0 12px; }.agent-buttons button { width:auto; flex:1; border-radius:7px; text-align:center; }
    .panel-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 10px; padding-bottom: 10px; border-bottom: 1px solid var(--vscode-widget-border); }
    .panel-head .status { margin: 0; text-transform: none; }
    #account-retry { flex: 1 1 100%; min-width: 0; overflow-wrap: anywhere; }
    .panel-head .warning { flex-basis: 100%; margin: 6px 0 0; }
    .agent-direction { background: linear-gradient(160deg, #1d3266, #132650); border: 1px solid #2f4a8a; border-radius: 10px; color: #ffffff; font-size: 15px; font-weight: 600; line-height: 1.35; margin: 14px 0 10px; padding: 12px 14px; }
    .agent-direction small { display: block; margin-top: 4px; color: #c3d0ef; font-size: 12px; font-weight: 400; }
    .card { border: 1px solid var(--vscode-widget-border); border-radius: 10px; margin: 10px 0; padding: 12px 14px; background: var(--vscode-sideBarSectionHeader-background, transparent); }
    .card-title { color: var(--vscode-descriptionForeground); font-size: 12px; font-weight: 600; margin: 0 0 6px; }
    .sources-card .headline { font-size: 15px; font-weight: 600; margin: 0; }
    .sources-card .next { color: var(--vscode-descriptionForeground); font-size: 12.5px; margin: 4px 0 0; }
    .sources-card .issues { border-inline-start: 3px solid var(--vscode-editorWarning-foreground); color: var(--vscode-editorWarning-foreground); font-size: 12px; margin: 8px 0 0; padding: 4px 8px; }
    .sources-card .next:empty, .sources-card .issues:empty, .sources-card .source-failures:empty { display: none; }
    .sources-card .source-failures { margin-top: 8px; }
    .sources-card details { margin-top: 8px; font-size: 12px; }
    .sources-card .metrics, .sources-card .source-readiness { margin-top: 8px; }
    .notice { background: var(--vscode-textBlockQuote-background); border-radius: 4px; font-size: 13px; line-height: 1.45; margin: 0 0 14px; padding: 10px; }
    .notice p { margin: 0 0 6px; }
    .warning { border-left: 3px solid var(--vscode-editorWarning-foreground); color: var(--vscode-editorWarning-foreground); font-size: 12px; line-height: 1.45; margin: 0 0 14px; padding: 8px 10px; }
    .metrics, .source-readiness { border-top: 1px solid var(--vscode-widget-border); margin-top: 14px; padding-top: 10px; }
    .metric { align-items: baseline; display: flex; font-size: 13px; gap: 8px; justify-content: space-between; margin: 7px 0; }
    .metric span { color: var(--vscode-descriptionForeground); }
    .metric strong { font-size: 15px; }
    code { color: var(--vscode-textPreformat-foreground); font-family: var(--vscode-editor-font-family); }
    button { background: var(--vscode-button-background); border: 0; border-radius: 3px; color: var(--vscode-button-foreground); cursor: pointer; font: inherit; padding: 8px 10px; text-align: start; width: 100%; }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button:disabled { cursor: default; opacity: .65; }
    .desktop-update { margin: 10px 0 0; font-size: 12px; color: var(--vscode-descriptionForeground); }
    .desktop-update p { margin: 0 0 8px; line-height: 1.5; }
    .desktop-update.available { padding: 10px; border: 1px solid var(--vscode-focusBorder); border-radius: 7px; }
    .desktop-update.available p { color: var(--vscode-foreground); }
    .desktop-update button { text-align: center; }
    .desktop-update .update-check { background: transparent; color: var(--vscode-textLink-foreground); width: auto; padding: 3px 0; font-size: 12px; }
    .desktop-update .update-check:hover { text-decoration: underline; }
    .account-balance { margin: 10px 0; }
    .account-balance p { margin: 5px 0; }
    .account-balance strong { font-weight: 600; overflow-wrap: anywhere; }
    .account-balance strong[data-panel-text="available"] { display: block; font-size: 22px; }
    .account-balance details, .account-options { font-size: 12px; margin: 10px 0; }
    summary { cursor: pointer; padding: 4px 0; }
    .account-options button { margin-top: 8px; }
    .panel-footer { margin-top: auto; padding-top: 16px; }
    .footer-actions { display: flex; flex-wrap: wrap; gap: 10px; border-top: 1px solid var(--vscode-widget-border); padding-top: 10px; }
    .footer-actions button { width: auto; display: inline-flex; align-items: center; gap: 7px; background: transparent; color: var(--vscode-foreground); }
    .footer-actions button:hover { background: var(--vscode-toolbar-hoverBackground); }
    .footer-actions svg { width: 20px; height: 20px; flex-shrink: 0; fill: none; stroke: currentColor; stroke-width: 1.7; }
    [hidden] { display: none !important; }
    .account-time { font-size: 11px; color: var(--vscode-descriptionForeground); }
    :focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 3px; }
    ${review ? `
    main { overflow-wrap:anywhere; }
    #usage-review { margin: 0 0 16px; font-size: max(13px, 1em); line-height: 1.45; }
    #usage-heading { margin: 0; font-size: 1.25em; }
    #usage-review p, #usage-review .consent { display:block; margin: 10px 0; }
    #usage-review input { margin: 0; margin-inline-end: 4px; vertical-align: middle; }
    #usage-review button { text-align: center; min-height: 32px; }
    .desktop-update p:empty { display:none; }
    main button { box-sizing: border-box; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
    @media (max-width: 260px) { main { padding: 10px; } }` : ""}
    ${signInFormStyles}
  </style>
</head>
<body>
  <main>
    ${review ? usageReviewHtml(he) : ""}
    <header class="panel-head"><p class="status">${t("Project", "פרויקט")}: ${state.initialized ? t("initialized", "מוגדר") : t("not initialized", "טרם הוגדר")}</p>
    ${retry ? `<div id="account-retry" tabindex="-1" role="alert">${status}${getAccountAction("unavailable", {}, state.interfaceLocale)}</div>` : status}</header>
    ${getDesktopUpdateHtml(state, he)}
    ${state.school?.version && state.school.needsUpdate && !state.school.conflict ? `<button type="button" data-command="install-school">${t("Update the School add-on", "עדכון תוסף המורה")}</button>` : ""}
    ${state.school?.version && !state.school.conflict && !state.school.needsUpdate ? `<p>${t("Fictional data only. Do not connect school systems or work accounts.","לנתונים בדויים בלבד. אין לחבר מערכות בית ספר או חשבונות ארגוניים.")}</p><button type="button" data-command="connect-classroom">${t("Classroom, practice or grade import", "פתיחת תרגול, Classroom או ייבוא ציונים")}</button>` : ""}
    ${state.school ? `<details data-disclosure="school"><summary>${t("School MCP", "חיבור לבית הספר")} ${escapeHtml(state.school.version || "")}</summary>
      <p>${t("Private testing with fictional data only. Do not connect school or organizational accounts or enter personal information.", "לניסוי פרטי בנתונים בדויים בלבד. אין לחבר מערכות בית ספר או חשבונות ארגוניים ואין להזין פרטים מזהים.")}</p>
      ${state.school.conflict ? t("Check your existing Codex configuration.", "יש לבדוק את הגדרות Codex הקיימות.") :
        `${state.school.needsUpdate ? "" : `<button data-command="install-school">${state.school.version ? t("Check and install update", "בדיקה והתקנה של עדכון") : t("Install and enable", "התקנה והפעלה")}</button>`}
        ${state.school.version ? `<button data-command="disable-school">${t("Disconnect", "ניתוק")}</button>` : ""}`}
    </details>` : ""}
    ${state.migration ? `<div class="notice"><strong>${state.migration.running ? t("Upgrading…", "משדרג…") : state.migration.state === "upgrade_available" ? t("Project upgrade required", "הפרויקט דורש שדרוג") : t("Project recovery required", "נדרשת בדיקה לפני המשך העבודה")}</strong><p>${state.migration.state === "upgrade_available" ? t("This project was created with an earlier version of EditorLM. Upgrade it to continue. A backup of changed and removed files will be saved first.", "הפרויקט נוצר בגרסה קודמת של EditorLM. יש לשדרג אותו כדי להמשיך. לפני השינוי יישמר גיבוי של הקבצים שיוחלפו או יימחקו.") : t("This project needs recovery or a compatibility check before work can continue. Keep its files intact.", "נדרש שחזור או בירור תאימות לפני המשך העבודה. יש לשמור את קובצי הפרויקט כפי שהם.")}</p><details><summary>${t("Technical details", "פרטים טכניים")}</summary><p dir="ltr">${escapeHtml(state.migration.reasons.join(" "))}</p></details>${!state.migration.running && state.migration.state === "upgrade_available" ? `<button data-command="upgrade-project">${t("Upgrade Project", "שדרוג הפרויקט")}</button>` : !state.migration.running && state.migration.operationId ? `<button data-command="recover-project-upgrade">${t("Restore before upgrade", "שחזור למצב שלפני השדרוג")}</button>` : ""}</div>` : action}
    ${state.migration && (!usageConsentAccepted || ["signed-out", "unconfigured"].includes(accountState)) ? action : ""}
    ${state.initialized && usageConsentAccepted && !state.migration ? `<div class="agent-direction">${t("Ask the agent how to continue", "שאל את הסוכן כיצד להמשיך")}<small>${t("The agent knows your sources and suggests the next step.", "הסוכן מכיר את המקורות ומציע את הצעד הבא.")}</small></div>` : ""}
    ${state.pendingTransfers && !["signed-out", "unconfigured"].includes(accountState) ? `<div class="notice"><strong>${state.pendingTransfers === 1 ? t("A project transfer is waiting for you", "משלוח פרויקט ממתין לקבלה") : t(`${state.pendingTransfers} project transfers are waiting for you`, `${state.pendingTransfers} משלוחי פרויקט ממתינים לקבלה`)}</strong><button data-command="receive-transfers">${t("Receive project", "קבלת הפרויקט")}</button></div>` : ""}
    ${state.desktopInstallation ? (state.initialized ? `<div class="agent-buttons">${state.desktopInstallation.filter(agent => agent.phase === "ready" && agent.name !== "Codex Audio").map(agent => `<button type="button" data-command="${agent.name === "Copilot" ? "guide-copilot" : agent.name === "Codex" ? "guide-codex" : "guide-claude"}" dir="ltr">${escapeHtml(agent.name)}</button>`).join("")}</div>` : "") : `<div class="agent-buttons"><button type="button" data-command="guide-codex" dir="ltr">Codex</button><button type="button" data-command="guide-claude" dir="ltr">Claude Code</button><button type="button" data-command="guide-copilot" dir="ltr">GitHub Copilot</button></div>`}
    ${review || installing ? `<button${review ? " data-review-installation" : ""}${installing ? ' data-command="open-welcome"' : " hidden disabled"}>${t("Assistant installation", "התקנת הסוכנים")}</button>` : ""}
    ${state.sourceRegistrationUnavailable ? `<div class="warning" role="alert">${t("Source registration status could not be read. Ask the agent to check this project's registry; do not delete or reset it.", "לא ניתן לקרוא את מצב רישום המקורות. בקש מהסוכן לבדוק את מאגר הרישום של הפרויקט; אין למחוק או לאפס אותו.")}</div>` : ""}
    ${state.initialized && (state.sourceInventory || state.sourceFeedback) ? getSourcesCardHtml(state, he) : ""}
    ${!state.desktopInstallation || state.initialized ? getAccountBalanceHtml(state.accountDisplay, he) : ""}
    <footer class="panel-footer">
      <div class="footer-actions">
        <button type="button" data-command="help" title="${t("Help", "עזרה")}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9 8a3 3 0 0 1 6 0c0 2-3 2-3 5m0 2v2"/></svg>${t("Help", "עזרה")}</button>
        ${state.initialized && usageConsentAccepted && setupAllowed ? `<button data-command="open-setup" title="${t("Settings", "הגדרות")}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 3 1-2h4l1 2 3 2 2 .5 2 3-1 2v3l1 2-2 3-2 .5-3 2-1 2h-4l-1-2-3-2-2-.5-2-3 1-2v-3l-1-2 2-3 2-.5Z" transform="translate(1 1) scale(.9)"/><circle cx="12" cy="12" r="3.5"/></svg>${t("Settings", "הגדרות")}</button>` : ""}
        ${!["signed-out", "unconfigured"].includes(accountState) ? `<button type="button" data-command="account-menu" title="${t("Account options", "אפשרויות החשבון")}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="4"/><path d="M4 22v-3a8 8 0 0 1 16 0v3"/></svg>${t("Account", "חשבון")}</button>` : ""}
      </div>
    </footer>
  </main>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    // Host refreshes replace this document; persist only disclosure preferences,
    // never account data or credentials, through the webview's native state API.
    const disclosureState = vscode.getState()?.disclosures || {};
    document.querySelectorAll('details[data-disclosure]').forEach((details) => {
      details.open = disclosureState[details.dataset.disclosure] === true;
      details.addEventListener('toggle', () => {
        disclosureState[details.dataset.disclosure] = details.open;
        vscode.setState({ disclosures: disclosureState });
      });
    });
    ${getSignInFormScript(state.interfaceLocale)}
    ${review ? usageReviewScript(documentId, true) : retry ? homePresentationScript(documentId, true) : ""}
    document.querySelectorAll('button[data-command]${review ? ", button[data-review-installation]" : ""}').forEach((button) => {
      if (button.dataset.command === 'accept-usage-consent') return;
      button.addEventListener('click', () => {
        ${review ? "if (!button.dataset.command) return;" : ""}
        if (button.dataset.command === 'download-desktop-update' && button.dataset.reveal !== 'true') {
          button.disabled = true;
          button.textContent = button.dataset.installerReady === 'true' ? ${JSON.stringify(t("Checking saved installer…", "בודקים את המתקין השמור…"))} : ${JSON.stringify(t("Opening download…", "פותחים הורדה…"))};
        }
        vscode.postMessage({ command: button.dataset.command, language: button.dataset.language });
      });
    });
  </script>
  <script nonce="${nonce}">
    // Patch the live fields without replacing focus, disclosures or choices.
    ${refreshDelay === undefined ? "" : `let expiryTimer;function armExpiry(expiresAt){clearTimeout(expiryTimer);if(Number.isFinite(expiresAt))expiryTimer=setTimeout(()=>vscode.postMessage({command:'refresh-account'}),Math.max(1,Math.min(300001,expiresAt-Date.now()+1)));}armExpiry(${snapshotExpiry});`}
    window.addEventListener('message', event => {
      const data=event.data;if(data?.type!=='panel-data'||data.documentId!==${documentId})return;
      ${review ? `
      if (typeof data.reviewInstalling === 'boolean') {
        document.querySelectorAll('[data-review-installation]').forEach(button => {
          button.hidden = button.disabled = !data.reviewInstalling;
          if (data.reviewInstalling) button.dataset.command = 'open-welcome';
          else delete button.dataset.command;
        });
      }
      if (data.reviewUpdate !== undefined) {
        const box = document.querySelector('.desktop-update');
        const update = data.reviewUpdate;
        box.hidden = !update;
        if (update && ['check-desktop-update','download-desktop-update','show-desktop-update'].includes(update.command)) {
          box.classList.toggle('available', update.available === true);
          box.querySelectorAll('[data-update]').forEach(node => {
            const key = node.dataset.update;
            node.textContent = (key === 'progress' ? data.texts?.updateProgress : update[key]) || '';
          });
          const button = box.querySelector('button');
          button.textContent = update.label;
          button.disabled = update.disabled;
          button.setAttribute('aria-busy', String(update.disabled));
          button.dataset.command = update.command;
          button.dataset.reveal = String(update.reveal);
          button.dataset.installerReady = String(update.installerReady);
          button.className = update.command === 'download-desktop-update' ? 'update-download' : 'update-check';
        }
      }` : ""}
      document.querySelectorAll('[data-panel-text]').forEach(node=>{
        const text=data.texts?.[node.dataset.panelText];if(typeof text==='string'&&node.textContent!==text)node.textContent=text;
      });
      document.querySelectorAll('.metrics .metric strong').forEach((node,index)=>{
        const text=data.metrics?.[index];if(typeof text==='string'&&node.textContent!==text)node.textContent=text;
      });
      ${refreshDelay === undefined ? "" : "armExpiry(data.expiresAt);"}
    });
    vscode.postMessage({command:'panel-ready',documentId:${documentId}});
  </script>
</body>
</html>`;
}

export function updateProgressText(status: DesktopUpdateStatus, he: boolean): string {
  switch (status.phase) {
    case "checking": return he ? "בודקים עדכונים…" : "Checking for updates…";
    case "connecting": return he ? "מתחברים להורדה…" : "Connecting to download…";
    case "retrying": return he ? "החיבור נקטע. מנסים שוב…" : "Connection interrupted. Retrying…";
    case "downloading": return (he ? "מורידים עדכון" : "Downloading update") +
      (status.percent === undefined ? "…" : " · " + status.percent + "%");
    case "verifying": return he ? "מאמתים את ההורדה…" : "Verifying download…";
    case "verified": return he ? "הקובץ מוכן. בחרו מתי להתקין." : "Download ready. Choose when to install.";
    case "saving": return he ? "שומרים את העבודה לפני ההתקנה…" : "Saving your work before installation…";
    case "opening": return he ? "פותחים את המתקין…" : "Opening installer…";
    case "waitingWindows": return he ? "ממתינים ל־Windows. אם כבר אישרתם, המתינו. אחרת חפשו חלון אישור ב־Alt+Tab." : "Waiting for Windows. If you already approved, please wait. Otherwise check Alt+Tab for a prompt.";
    default: return he ? "בדיקת מצב העדכון" : "Check update status";
  }
}

function desktopUpdatePresentation(state: EditorLmPanelState, he: boolean, rich = false) {
  const {desktopUpdate: status, checkingDesktopUpdate, confirmedDesktopVersion} = state;
  if (!status) return;
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  const version = (value: string) => rich ? `<bdi dir="ltr">${escapeHtml(value)}</bdi>` : `\u2066${value}\u2069`;
  const available = status.availableVersion;
  // Without a live window only offer a status check. Do not start a second installer.
  const download = available && !status.componentReady && !status.busy;
  const restart = status.componentReady && status.componentRestart && !status.busy;
  const reveal = status.busy && status.phase;
  const disabled = Boolean(checkingDesktopUpdate);
  const label = checkingDesktopUpdate ? t("Checking for updates…", "בודקים עדכונים…")
    : restart ? t("Show update options", "הצגת אפשרויות העדכון")
    : reveal ? t("Show update window", "הצגת חלון העדכון")
    : status.busy ? updateProgressText(status, he)
    : !download ? t("Check for update", "בדיקת עדכון")
    : status.installerReady ? t("Open downloaded installer", "פתיחת המתקין שהורד")
    : t("Download update", "הורדת עדכון") + (status.sizeMB ? " · " + status.sizeMB + " MB" : "");
  const base = status.baseVersion ? `${t("Active version", "גרסה פעילה")} ${version(status.currentVersion!)} · ${t("Base", "בסיס")} ${version(status.baseVersion)}` : "";
  const offer = status.componentReady ? `${t("Downloaded", "הורד")} ${version(available!)} · ${status.componentRestart ? t("Ready to restart", "מוכן להפעלה מחדש") : t("Reopen EditorLM to apply. Reload Window is not enough.", "יש לסגור את כל חלונות EditorLM ולפתוח מחדש. רענון חלון אינו מספיק.")}`
    : available ? `${status.componentUpdate ? t("Component update available", "עדכון רכיבים זמין") : t("Update available", "זמין עדכון")} ${rich ? `<strong>${version(available)}</strong>` : version(available)}`
    : status.currentVersion && !status.baseVersion ? `${t("Version", "גרסה")} ${version(status.currentVersion)}` : "";
  const warning = status.unsigned ? t("Unsigned Windows installer. Windows may show a warning or block it.", "המתקין אינו חתום. Windows עשוי להציג אזהרה או לחסום אותו.") : "";
  const result = !checkingDesktopUpdate && !status.busy && !available && confirmedDesktopVersion && confirmedDesktopVersion === status.currentVersion
    ? t("The editor is up to date.", "העורך מעודכן.") : "";
  return {base, offer, warning, result, label, disabled, available: Boolean(available), reveal: Boolean(reveal),
    installerReady: Boolean(download && status.installerReady),
    command: reveal || restart ? "show-desktop-update" : download ? "download-desktop-update" : "check-desktop-update"};
}

function getDesktopUpdateHtml(state: EditorLmPanelState, he: boolean): string {
  const display = desktopUpdatePresentation(state, he, true);
  if (!display && !state.reviewUsageInPlace) return "";
  const {base, offer, warning, result, label, disabled, available, reveal, installerReady, command} = display ?? {};
  const live = state.reviewUsageInPlace;
  const line = (name: string, text?: string, role = "") => live || text
    ? `<p${live ? ` data-update="${name}"` : ""}${role}>${text ?? ""}</p>` : "";
  return `<section class="desktop-update${available ? " available" : ""}" aria-label="${he ? "עדכון EditorLM" : "EditorLM update"}"${display ? "" : " hidden"}>
    ${line("base", base)}
    ${!live && offer && !available ? `<span>${offer} · </span>` : line("offer", offer)}
    ${line("warning", warning)}
    ${line("progress", reveal ? updateProgressText(state.desktopUpdate!, he) : "", ' role="status" data-panel-text="updateProgress"')}
    <button type="button" class="${command === "download-desktop-update" ? "update-download" : "update-check"}" data-command="${command ?? "check-desktop-update"}"${reveal ? ' data-reveal="true"' : installerReady ? ' data-installer-ready="true"' : ''}${disabled ? ' disabled aria-busy="true"' : ""}>${label ?? ""}</button>
    ${line("result", result, ' role="status"')}
  </section>`;
}

function getAccountStatusHtml(accountState: EditorLmAccountState, statusError?: string, he = false): string {
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  if (accountState === "active") {
    return `<p class="status account-active">${t("EditorLM account: registered", "חשבון EditorLM: רשום")}</p>`;
  }
  const message = accountState === "unconfigured"
    ? t("EditorLM account service is not configured.", "שירות חשבון EditorLM אינו מוגדר.")
    : accountState === "invited"
      ? t("Your account is awaiting activation. Contact the beta owner.", "החשבון ממתין להפעלה. פנה למנהל הבטא.")
      : accountState === "suspended"
        ? t("Your account is paused. Your tokens and local files are kept. Open My Account or contact the beta owner.", "החשבון מושהה. הטוקנים והקבצים המקומיים נשמרו. פתח את החשבון שלי או פנה למנהל הבטא.")
      : accountState === "closing"
        ? t("Your account is closing. New service work is disabled. Open My Account to check its progress.", "החשבון בתהליך סגירה. פעולות שירות חדשות מושבתות. פתח את החשבון שלי לבדיקת ההתקדמות.")
      : accountState === "deleted"
        ? t("Your account is closed. Your local project files are unchanged.", "החשבון סגור. קובצי הפרויקט המקומיים לא שונו.")
      : accountState === "missing"
        ? missingAccountMessage
      : accountState === "unavailable"
        ? `${t("EditorLM could not verify your account status.", "EditorLM לא הצליח לבדוק את מצב החשבון.")}${statusError ? ` ${accountStatusDetail(statusError, he)}` : ""}`
        : t("Sign in to your EditorLM account.", "התחבר לחשבון EditorLM שלך.");
  return `<p class="warning"${accountState === "missing" ? ' lang="en" dir="ltr"' : ""}><strong>${t("EditorLM account", "חשבון EditorLM")}</strong><br>${escapeHtml(message)}</p>`;
}

function accountStatusDetail(error: string, he: boolean): string {
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  if (error === "editorlm_account_refresh_busy") return t("Another VS Code window is refreshing it; wait briefly and retry.", "חלון אחר של VS Code מרענן את החשבון. המתן מעט ונסה שוב.");
  if (error === "editorlm_account_refresh_timeout") return t("The refresh timed out; check the connection and retry.", "תם הזמן לרענון. בדוק את החיבור ונסה שוב.");
  if (error === "editorlm_account_configuration_invalid" || error === "editorlm_account_response_invalid") return t("Please retry. If this continues, contact the beta owner.", "נסה שוב. אם התקלה נמשכת, פנה למנהל הבטא.");
  return t("Check your connection and retry.", "בדוק את החיבור ונסה שוב.");
}

function getAccountAction(accountState: EditorLmAccountState, signInForm: SignInFormState, locale?: string): string {
  if (accountState === "unavailable") return `<button class="primary" data-command="refresh-account">${locale === "he" ? "נסה להתחבר שוב" : "Retry connection"}</button>`;
  if (accountState !== "signed-out") return "";
  return getSignInFormHtml("start-sign-in", signInForm, locale);
}

function getAccountBalanceHtml(display?: EditorLmAccountDisplay, he = false): string {
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  if (!display || display.state === "signed-out" || display.state === "unconfigured" || display.state === "missing") return "";
  const snapshot = display.snapshot;
  if (!snapshot) return `<p class="account-time">${t("Embedding balance unavailable. Open My Account or retry.", "יתרת טוקני ההטמעה אינה זמינה. פתח את החשבון שלי או נסה שוב.")}</p>`;
  const available = snapshotUnits(snapshot, "available");
  const updated = escapeHtml(new Date(snapshot.fetchedAt).toLocaleString(he ? "he-IL" : "en-US"));
  return `<section class="card account-balance" aria-label="${t("Embedding tokens", "טוקני הטמעה")}">
    ${display.stale ? `<p class="warning">${t("Last known balance — not refreshed.", "היתרה האחרונה הידועה — לא רועננה.")}</p>` : ""}
    ${snapshot.planStatus === "administrator" ? `<p><strong>${t("Administrator account", "חשבון מנהל")}</strong></p>` : ""}
    ${snapshot.unmeteredAccess ? `<p><strong>${t("Free unlimited access", "גישה חינמית בלתי מוגבלת")}</strong></p>` : ""}
    ${snapshot.planName ? `<p><strong>${escapeHtml(snapshot.planName)}</strong>${({ active: t("Active", "בתוקף"), scheduled: t("Scheduled", "טרם התחילה"), expired: t("Expired", "הסתיימה"), revoked: t("Ended", "בוטלה"), retrying: t("Payment retry in progress", "ניסיון גבייה בתהליך"), none: "", legacy: "", administrator: "" } as Record<string, string>)[snapshot.planStatus ?? "none"]?.replace(/^(?=.)/, " · ") ?? ""}</p>` : ""}
    ${snapshot.planEndsAt && !snapshot.unmeteredAccess ? `<p>${snapshot.planStatus === "retrying" ? t("Paid through (UTC)", "שולם עד (UTC)") : t("Ends (UTC)", "תאריך סיום (UTC)")}: <bdi>${escapeHtml(new Date(snapshot.planEndsAt).toISOString().replace("T", " ").slice(0, 16))}</bdi></p>` : ""}
    ${snapshot.planStatus === "retrying" ? `<p>${t("Plan access and purchased credits are retained during payment retries. New monthly credits require successful payment.", "הגישה לפי התוכנית ויתרת הטעינות נשמרות בזמן ניסיונות הגבייה. מכסה חודשית חדשה דורשת תשלום מוצלח.")}</p>` : ""}
    ${!display.stale && display.state === "active" && snapshot.planActive === false ? `<p class="notice">${snapshot.desktopEdition ? t("Desktop access has expired. Open My Account to request an extension. Your local files are preserved.", "תוקף הגישה לשולחן העבודה פג. פתח את החשבון שלי לבקשת הארכה. הקבצים המקומיים נשמרים.") : snapshot.balanceUnit === "microcredits"
      ? t("Cloud access requires an active plan and available credits. Open My Account to renew access.", "הגישה לענן דורשת תוכנית בתוקף ויתרת קרדיטים זמינה. פתח את החשבון שלי לחידוש הגישה.")
      : t("No active plan. New embedding, semantic searches needing a new query vector and managed skill delivery are unavailable. Local files, editing, text search and cached results remain. Open My Account for extension guidance.", "אין תוכנית בתוקף. הטמעה חדשה, חיפוש סמנטי שדורש וקטור חדש ומסירת כישורים מנוהלים אינם זמינים. הקבצים, העריכה, חיפוש הטקסט והתוצאות שבמטמון נשמרים. פתח את החשבון שלי להנחיות לבקשת הארכה.")}</p>` : ""}
    <p>${snapshot.balanceUnit === "microcredits" ? t("Available credits", "קרדיטים זמינים") : t("Available embedding tokens", "טוקני הטמעה זמינים")}</p><strong data-panel-text="available">${panelAmount(snapshot, "available")}</strong>
    <details data-disclosure="balance-details"><summary>${t("Balance details", "פירוט היתרה")}</summary>
      <p data-panel-text="used">${t("Used", "נוצלו")}: ${panelAmount(snapshot, "used")}</p>
      <p data-panel-text="reserved">${t("Reserved for work in progress", "שמורים לעבודה בתהליך")}: ${panelAmount(snapshot, "reserved")}</p>
      <p class="account-time" data-panel-text="updated">${t("Updated", "עודכן")}: ${updated}</p>
    </details>
    ${display.stale ? `<p class="account-time" data-panel-text="staleUpdated">${t("Last updated", "עדכון אחרון")}: ${updated}</p>` : ""}
    ${!display.stale && display.state === "active" && snapshot.planActive !== false && !snapshot.unmeteredAccess && available === 0n ? `<p class="notice">${snapshot.balanceUnit === "microcredits" ? t("No credits available. Open My Account to add credits.", "אין קרדיטים זמינים. פתח את החשבון שלי להוספת קרדיטים.") : t("No embedding tokens available. Open My Account to request more. Running out of tokens does not disable managed skills.", "אין טוקני הטמעה זמינים. פתח את החשבון שלי לבקשת תוספת. הסקילים המנוהלים נשארים זמינים גם ללא יתרת טוקנים.")}</p>` : ""}
  </section>`;
}

function getActionButton(action: PanelAction, he: boolean): string {
  if (action === "open-welcome") return `<button class="primary" data-command="open-welcome">${he ? "עיון בתנאי השימוש" : "Review Usage Terms"}</button>`;
  return action === "open-setup"
    ? `<button class="primary" data-command="open-setup">${he ? "הגדרות" : "Settings"}</button>`
    : "";
}

function getSourcesCardHtml(state: EditorLmPanelState, he: boolean): string {
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  const texts = getPanelData(state).texts;
  return `<section class="card sources-card" aria-label="${t("Sources", "מקורות")}">
    <p class="card-title">${t("Sources", "מקורות")}</p>
    <p class="headline" data-panel-text="sourceHeadline">${escapeHtml(texts.sourceHeadline ?? "")}</p>
    <p class="next" data-panel-text="sourceNext">${escapeHtml(texts.sourceNext ?? "")}</p>
    <p class="issues" role="status" data-panel-text="sourceIssues">${escapeHtml(texts.sourceIssues ?? "")}</p>
    ${state.sourceFailureAction === undefined ? "" : `<button type="button" class="source-failures" data-command="show-source-failures" data-panel-text="sourceFailureAction">${escapeHtml(texts.sourceFailureAction ?? "")}</button>`}
    <details data-disclosure="source-details"><summary>${t("Details", "פירוט")}</summary>
      ${state.sourceInventory ? getSourceInventoryHtml(state.sourceInventory, state.basicProcessing, he) : ""}
      ${state.sourceFeedback ? getSourceFeedbackHtml(state, he) : ""}
    </details>
  </section>`;
}

function getSourceInventoryHtml(
  inventory: SourceInventory,
  basicProcessing?: BasicProcessingSummary,
  he = false,
): string {
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  const registered = basicProcessing?.registered ?? 0;
  const pending = basicProcessing?.pendingRegistration ?? (inventory.unprocessed.length + inventory.unsupported.length);
  const failed = basicProcessing?.failed ?? 0;
  return `<section class="metrics">
    <p class="status">${t("File registration", "רישום קבצים")}</p>
    ${getMetric(t("Source files", "קובצי מקור"), inventory.unprocessed.length + inventory.unsupported.length)}
    ${getMetric(t("Registered", "רשומים"), registered)}
    ${getMetric(t("Pending registration", "ממתינים לרישום"), pending)}
    ${getMetric(t("Processing failures", "כשלים בעיבוד"), failed)}
    ${getMetric(t("No built-in converter", "ללא ממיר מובנה"), inventory.unsupported.length)}
    ${getMetric(t("Conflicting source names", "התנגשויות בשמות מקורות"), inventory.pathCollisions.length)}
    ${getMetric(t("Possible files outside <code>sources</code>", "קבצים לבדיקה מחוץ ל־<code>sources</code>"), inventory.needsPlacementReview.length)}
    ${getMetric(t("Excluded files", "קבצים מוחרגים"), inventory.excludedCount)}
  </section>`;
}

function getSourceFeedbackHtml(state: EditorLmPanelState, he: boolean): string {
  const texts = getPanelData(state).texts;
  const labels: Record<string, string> = he ? { total: "סך מקורות המשתמש", textAvailable: "טקסט זמין", embedded: "הטמעה מעודכנת",
    processing: "ממתינים לעיבוד או בעיבוד", visualReview: "דורשים בדיקה חזותית", failed: "מקורות עם תקלה" }
    : { total: "User sources", textAvailable: "Text available", embedded: "Current embedding", processing: "Waiting for text or processing",
      visualReview: "Visual review required", failed: "Sources with failures" };
  return `<section class="source-readiness">
    <p class="status">${he ? "מצב המקורות" : "Source readiness"}</p>
    <p data-panel-text="sourceReadySummary">${escapeHtml(texts.sourceReadySummary)}</p>
    ${Object.entries(labels).map(([key, label]) => `<div class="metric"><span>${label}</span><strong data-panel-text="sourceReady-${key}">${escapeHtml(texts[`sourceReady-${key}`])}</strong></div>`).join("")}
    <p data-panel-text="sourceReadyReviews">${escapeHtml(texts.sourceReadyReviews)}</p>
    <p>${he ? "הספירות חופפות: מקור מוטמע יכול עדיין לדרוש בדיקה חזותית." : "Counts overlap: an embedded source may still need visual review."}</p>
  </section>`;
}

function getMetric(label: string, count: number): string {
  return `<div class="metric"><span>${label}</span><strong>${count}</strong></div>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>\"]/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
  })[character] ?? character);
}
