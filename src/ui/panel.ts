import { direction, isLocale, type InterfaceLocale } from "./interfaceLocale.js";
import { languageSelector, languageSelectorCss } from "./languageSelector.js";
import { homeLanguageScript } from "./homeLanguage.js";
import { homeText } from "./homeMessages.js";
import { attentionText, panelText } from "./panelMessages.js";
import { accountPlanStatus } from "./accountMessages.js";
import type { AgentInstallation } from "./agentInstallation.js";
import type { DesktopUpdateStatus } from "../gateway/desktopSession.js";
import { snapshotUnits } from "../gateway/accountSnapshot.js";
import { randomBytes } from "node:crypto";

import type { SourceInventory } from "../sources/sourceDiscovery.js";
import type { BasicProcessingSummary } from "../sources/basicProcessing.js";
import { sourceFeedbackSummaryText, type SourceFeedbackSummary } from "../sources/sourceReadinessFeedback.js";
import type { EditorLmAccountState } from "../gateway/accountService.js";
import type { EditorLmAccountDisplay } from "../gateway/accountSnapshot.js";
import { getSignInFormHtml, getSignInFormScript, signInFormStyles, type SignInFormState } from "./signInForm.js";
import { homePresentationScript, usageReviewHtml, usageReviewScript } from "./usageReview.js";
export type PanelAction = "interface-language" | "connect-classroom" | "install-school" | "disable-school" | "show-source-failures" | "show-desktop-update" | "check-desktop-update" | "download-desktop-update" | "upgrade-project" | "recover-project-upgrade" | "open-setup" | "open-welcome" | "start-sign-in" | "sign-out" | "my-account" | "refresh-account" | "account-menu" | "help" | "receive-transfers" | "guide-codex" | "guide-claude" | "guide-copilot";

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
  const language = isLocale(locale) ? locale : "en";
  const nonce = randomBytes(16).toString("base64");
  return `<!DOCTYPE html><html lang="${language}" dir="${direction(language)}"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; style-src 'nonce-${nonce}';">
<style nonce="${nonce}">body { padding:14px; color:var(--vscode-foreground); font-family:var(--vscode-font-family); line-height:1.5; }
 a { display:inline-block; color:var(--vscode-button-foreground); background:var(--vscode-button-background); border-radius:3px; padding:8px 12px; text-decoration:none; }
 a:hover { background:var(--vscode-button-hoverBackground); }</style>
</head><body><main><p role="alert">${panelText(language, "loadFailed")}</p>
<a href="command:workbench.action.reloadWindow">${panelText(language, "reload")}</a></main>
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

/** Render the exact, truncated credit amount without converting a large balance to Number. */
export function panelAmount(snapshot: NonNullable<EditorLmAccountDisplay["snapshot"]>, kind: "available" | "used" | "reserved", language = "en"): string {
  const locale = isLocale(language) ? language : "en";
  const amount = snapshotUnits(snapshot, kind);
  if (snapshot.balanceUnit !== "microcredits") return amount.toLocaleString(locale);
  const cents = (amount % 1_000_000n / 10_000n).toLocaleString(locale, {minimumIntegerDigits: 2});
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    .formatToParts(amount / 1_000_000n).map(part => part.type === "fraction" ? cents : part.value).join("");
}

/** What the user can do now, then what is still waiting. Zero counts are not mentioned. */
function sourceTexts(state: EditorLmPanelState, locale: InterfaceLocale): { headline: string; next: string; issues: string } {
  const t = panelText.bind(null, locale);
  const n = (count: number) => count.toLocaleString(locale);
  const join = (items: string[]) => items.filter(Boolean).join(" · ");
  const inventory = state.sourceInventory, processing = state.basicProcessing, summary = state.sourceFeedback;
  const files = inventory ? inventory.unprocessed.length + inventory.unsupported.length : 0;
  // A failed processing attempt can be a registered file whose text could
  // not be read. Prefer the current readiness count over that older attempt.
  const issues = inventory ? join([
    !summary || summary.unavailable ? attentionText(locale, processing?.failed ?? 0) : "",
    inventory.unsupported.length === 1 ? t("oneFileUnsupported")
      : inventory.unsupported.length ? t("filesUnsupported", {count: n(inventory.unsupported.length)}) : "",
    inventory.pathCollisions.length ? t("conflicts", {count: n(inventory.pathCollisions.length)}) : "",
    inventory.needsPlacementReview.length ? t("placement", {count: n(inventory.needsPlacementReview.length)}) : "",
  ]) : "";
  if (summary && !summary.unavailable) {
    // Text can be readable before semantic search is ready. Visual review is independent of both.
    const searchPending = Math.max(0, Math.min(summary.textAvailable, summary.total) - summary.embedded - (summary.searchStopped ?? 0));
    const searchNote = searchPending === 0 ? ""
      : searchPending === 1 ? t(summary.total === 1 ? "preparingSearch" : "oneSearchPending")
      : t("searchPending", {count: n(searchPending)});
    return {
      headline: summary.total === 0 ? t("noSources") : t("searchable", {count: n(summary.embedded), total: n(summary.total)}),
      next: summary.total === 0 ? t("addSources")
        : join([searchNote, summary.visualReview ? t("review", {count: n(summary.visualReview)}) : "",
          summary.processing ? t("processing", {count: n(summary.processing)}) : "",
          attentionText(locale, summary.needsAttention ?? summary.failed)])
          || (summary.unknownReviews || summary.otherChecks ? t("otherChecksWaiting")
            : summary.embedded >= summary.total && !summary.failed && !issues ? t("allReady") : ""),
      issues,
    };
  }
  if (summary?.unavailable) return { headline: t("unavailable"), next: "", issues };
  return { headline: inventory ? t("registered", {count: n(processing?.registered ?? 0), total: n(files)}) : "", next: "", issues };
}

export function getPanelData(state: EditorLmPanelState) {
  const locale = isLocale(state.interfaceLocale) ? state.interfaceLocale : "en";
  const t = panelText.bind(null, locale);
  const n = (count: number) => count.toLocaleString(locale);
  const display = state.accountDisplay, snapshot = display?.snapshot;
  const texts: Record<string, string> = {};
  if (state.desktopUpdate?.phase) texts.updateProgress = updateProgressText(state.desktopUpdate, locale);
  if (snapshot) {
    const updated = new Date(snapshot.fetchedAt).toLocaleString(locale);
    texts.available = panelAmount(snapshot, "available", locale);
    texts.used = `${t("used")}: ${panelAmount(snapshot, "used", locale)}`;
    texts.reserved = `${t("reserved")}: ${panelAmount(snapshot, "reserved", locale)}`;
    texts.updated = `${t("updated")}: ${updated}`;
    texts.staleUpdated = `${t("lastUpdated")}: ${updated}`;
  }
  const inventory = state.sourceInventory, processing = state.basicProcessing;
  if (state.sourceFeedback || inventory) {
    const sources = sourceTexts(state, locale);
    texts.sourceHeadline = sources.headline; texts.sourceNext = sources.next; texts.sourceIssues = sources.issues;
    texts.sourceFailureAction = state.sourceFailureAction && !state.sourceFeedback?.unavailable ? t("filesToCheck") : "";
  }
  if (state.sourceFeedback) {
    const summary = state.sourceFeedback;
    texts.sourceReadySummary = sourceFeedbackSummaryText(summary, locale);
    for (const key of ["total", "textAvailable", "embedded", "processing", "visualReview", "failed"] as const) {
      texts[`sourceReady-${key}`] = summary.unavailable ? "—" : n(summary[key]);
    }
    texts.sourceReadyReviews = summary.unavailable ? "" : [
      `${t("ocrPages")}: ${n(summary.ocrPages)}`, `${t("visualItems")}: ${n(summary.visualItems)}`,
      summary.unknownReviews ? t("unknownReviews", {count: n(summary.unknownReviews)}) : "",
      summary.otherChecks ? t("otherChecks", {count: n(summary.otherChecks)}) : "",
    ].filter(Boolean).join(" · ");
  }
  const metrics = inventory ? [inventory.unprocessed.length + inventory.unsupported.length, processing?.registered ?? 0,
    processing?.pendingRegistration ?? (inventory.unprocessed.length + inventory.unsupported.length), processing?.failed ?? 0,
    inventory.unsupported.length, inventory.pathCollisions.length, inventory.needsPlacementReview.length, inventory.excludedCount].map(n) : [];
  const expiry = snapshot && !display?.stale ? Date.parse(snapshot.expiresAt) : NaN;
  return { texts, metrics, expiresAt: Number.isFinite(expiry) ? expiry : null,
    ...(state.reviewUsageInPlace ? { reviewUpdate: desktopUpdatePresentation(state, locale) ?? null,
      reviewInstalling: Boolean(state.desktopInstallation?.some(row => row.phase !== "ready")) } : {}) };
}

export function getEditorLmPanelHtml(state: EditorLmPanelState, documentId = 0): string {
  const locale = isLocale(state.interfaceLocale) ? state.interfaceLocale : "en";
  const t = panelText.bind(null, locale);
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
  const {texts, metrics} = getPanelData(state);
  const status = getAccountStatusHtml(retry ? "unavailable" : accountState, state.accountStatusError, locale);
  const action = review || retry ? "" : !usageConsentAccepted
    ? `<button class="primary" data-command="open-welcome">${t("reviewTerms")}</button>`
    : state.primaryAction && setupAllowed
      ? getActionButton(state.primaryAction, locale)
      : getAccountAction(accountState, state.signInForm ?? {}, state.interfaceLocale);
  return `<!DOCTYPE html>
<html lang="${locale}" dir="${direction(locale)}">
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
    .warning { border-inline-start: 3px solid var(--vscode-editorWarning-foreground); color: var(--vscode-editorWarning-foreground); font-size: 12px; line-height: 1.45; margin: 0 0 14px; padding: 8px 10px; }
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
    #usage-review { margin: 0 0 16px; font-size: max(13px, 1em); line-height: 1.45; }
    #usage-heading { margin: 0; font-size: 1.25em; }
    #usage-review p, #usage-review .consent { display:block; margin: 10px 0; }
    #usage-review input { margin: 0; margin-inline-end: 4px; vertical-align: middle; }
    #usage-review button { text-align: center; min-height: 32px; }
    .desktop-update p:empty { display:none; }` : ""}
    ${signInFormStyles}
    ${languageSelectorCss}
    main, button, .panel-head > * { min-width:0; overflow-wrap:anywhere; }
    main button { box-sizing:border-box; max-width:100%; white-space:normal; }
    .panel-head .language-selector { align-self:center; margin-inline-start:auto; }
    .language { display:flex; justify-content:flex-end; margin-block-end:8px; }
    .metric strong, .account-balance strong[data-panel-text="available"], code { direction:ltr; unicode-bidi:isolate; }
    @media(max-width:260px) { main { padding:10px; } .card { padding:10px; } .footer-actions { gap:4px; } }
  </style>
</head>
<body>
  <main>
    ${review ? `<div class="language">${languageSelector(locale)}</div>${usageReviewHtml(locale)}` : ""}
    <header class="panel-head"><p class="status">${t("project")}: ${state.initialized ? t("initialized") : t("notInitialized")}</p>
    ${review ? "" : languageSelector(locale)}
    ${retry ? `<div id="account-retry" tabindex="-1" role="alert">${status}${getAccountAction("unavailable", {}, state.interfaceLocale)}</div>` : status}</header>
    ${getDesktopUpdateHtml(state, locale)}
    ${state.school?.version && state.school.needsUpdate && !state.school.conflict ? `<button type="button" data-command="install-school">${t("schoolUpdate")}</button>` : ""}
    ${state.school?.version && !state.school.conflict && !state.school.needsUpdate ? `<p>${t("fictional")}</p><button type="button" data-command="connect-classroom">${t("practice")}</button>` : ""}
    ${state.school ? `<details data-disclosure="school"><summary>${t("school")} ${escapeHtml(state.school.version || "")}</summary>
      <p>${t("testData")}</p>
      ${state.school.conflict ? t("checkCodex") :
        `${state.school.needsUpdate ? "" : `<button data-command="install-school">${state.school.version ? t("installUpdate") : t("install")}</button>`}
        ${state.school.version ? `<button data-command="disable-school">${t("disconnect")}</button>` : ""}`}
    </details>` : ""}
    ${state.migration ? `<div class="notice"><strong>${state.migration.running ? t("upgrading") : state.migration.state === "upgrade_available" ? t("upgradeRequired") : t("recoveryRequired")}</strong><p>${state.migration.state === "upgrade_available" ? t("upgradeHint") : t("recoveryHint")}</p><details><summary>${t("technicalDetails")}</summary><p dir="ltr">${escapeHtml(state.migration.reasons.join(" "))}</p></details>${!state.migration.running && state.migration.state === "upgrade_available" ? `<button data-command="upgrade-project">${t("upgradeProject")}</button>` : !state.migration.running && state.migration.operationId ? `<button data-command="recover-project-upgrade">${t("restore")}</button>` : ""}</div>` : action}
    ${state.migration && (!usageConsentAccepted || ["signed-out", "unconfigured"].includes(accountState)) ? action : ""}
    ${state.initialized && usageConsentAccepted && !state.migration ? `<div class="agent-direction">${homeText(locale, "askAgent")}<small>${t("nextStep")}</small></div>` : ""}
    ${state.pendingTransfers && !["signed-out", "unconfigured"].includes(accountState) ? `<div class="notice"><strong>${state.pendingTransfers === 1 ? t("transfer") : t("transfers", {count: state.pendingTransfers.toLocaleString(locale)})}</strong><button data-command="receive-transfers">${t("receiveProject")}</button></div>` : ""}
    ${state.desktopInstallation ? (state.initialized ? `<div class="agent-buttons">${state.desktopInstallation.filter(agent => agent.phase === "ready" && agent.name !== "Codex Audio").map(agent => `<button type="button" data-command="${agent.name === "Copilot" ? "guide-copilot" : agent.name === "Codex" ? "guide-codex" : "guide-claude"}" dir="ltr">${escapeHtml(agent.name)}</button>`).join("")}</div>` : "") : `<div class="agent-buttons"><button type="button" data-command="guide-codex" dir="ltr">Codex</button><button type="button" data-command="guide-claude" dir="ltr">Claude Code</button><button type="button" data-command="guide-copilot" dir="ltr">GitHub Copilot</button></div>`}
    ${review || installing ? `<button${review ? " data-review-installation" : ""}${installing ? ' data-command="open-welcome"' : " hidden disabled"}>${t("installation")}</button>` : ""}
    ${state.sourceRegistrationUnavailable ? `<div class="warning" role="alert">${t("registryFailed")}</div>` : ""}
    ${state.initialized && (state.sourceInventory || state.sourceFeedback) ? getSourcesCardHtml(state, locale, texts, metrics) : ""}
    ${!state.desktopInstallation || state.initialized ? getAccountBalanceHtml(state.accountDisplay, locale, texts) : ""}
    <footer class="panel-footer">
      <div class="footer-actions">
        <button type="button" data-command="help" title="${t("help")}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9 8a3 3 0 0 1 6 0c0 2-3 2-3 5m0 2v2"/></svg>${t("help")}</button>
        ${state.initialized && usageConsentAccepted && setupAllowed ? `<button data-command="open-setup" title="${t("settings")}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 3 1-2h4l1 2 3 2 2 .5 2 3-1 2v3l1 2-2 3-2 .5-3 2-1 2h-4l-1-2-3-2-2-.5-2-3 1-2v-3l-1-2 2-3 2-.5Z" transform="translate(1 1) scale(.9)"/><circle cx="12" cy="12" r="3.5"/></svg>${t("settings")}</button>` : ""}
        ${!["signed-out", "unconfigured"].includes(accountState) ? `<button type="button" data-command="account-menu" title="${t("accountOptions")}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="4"/><path d="M4 22v-3a8 8 0 0 1 16 0v3"/></svg>${t("account")}</button>` : ""}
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
        vscode.setState({ disclosures: disclosureState, focusLanguage: vscode.getState()?.focusLanguage });
      });
    });
    ${homeLanguageScript(documentId)}
    ${getSignInFormScript(locale)}
    ${review ? usageReviewScript(documentId, true) : retry ? homePresentationScript(documentId, true) : ""}
    document.querySelectorAll('button[data-command]${review ? ", button[data-review-installation]" : ""}').forEach((button) => {
      if (button.dataset.command === 'accept-usage-consent') return;
      button.addEventListener('click', () => {
        ${review ? "if (!button.dataset.command) return;" : ""}
        if (button.dataset.command === 'download-desktop-update' && button.dataset.reveal !== 'true') {
          button.disabled = true;
          button.textContent = button.dataset.installerReady === 'true' ? ${JSON.stringify(t("checkSaved"))} : ${JSON.stringify(t("openDownload"))};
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

export function updateProgressText(status: DesktopUpdateStatus, language: string): string {
  const locale = isLocale(language) ? language : "en";
  const t = panelText.bind(null, locale);
  if (status.phase === "downloading") {
    const progress = status.percent === undefined ? "…"
      : " · " + new Intl.NumberFormat(locale, {style: "percent"}).format(status.percent / 100);
    return t("downloading") + progress;
  }
  return t(status.phase ?? "updateStatus");
}

function desktopUpdatePresentation(state: EditorLmPanelState, locale: InterfaceLocale, rich = false) {
  const {desktopUpdate: status, checkingDesktopUpdate, confirmedDesktopVersion} = state;
  if (!status) return;
  const t = panelText.bind(null, locale);
  const version = (value: string) => rich ? `<bdi dir="ltr">${escapeHtml(value)}</bdi>` : `\u2066${value}\u2069`;
  const available = status.availableVersion;
  const size = status.sizeMB ? status.sizeMB.toLocaleString(locale) + " MB" : "";
  const sizeLabel = size && direction(locale) === "rtl" ? "\u2066" + size + "\u2069" : size;
  // Without a live window only offer a status check. Do not start a second installer.
  const download = available && !status.componentReady && !status.busy;
  const restart = status.componentReady && status.componentRestart && !status.busy;
  const reveal = status.busy && status.phase;
  const disabled = Boolean(checkingDesktopUpdate);
  const label = checkingDesktopUpdate ? t("checking")
    : restart ? t("showOptions")
    : reveal ? t("showWindow")
    : status.busy ? updateProgressText(status, locale)
    : !download ? t("checkUpdate")
    : status.installerReady ? t("openInstaller")
    : t("download") + (sizeLabel ? " · " + sizeLabel : "");
  const base = status.baseVersion ? `${t("activeVersion")} ${version(status.currentVersion!)} · ${t("base")} ${version(status.baseVersion)}` : "";
  const offer = status.componentReady ? `${t("downloaded")} ${version(available!)} · ${status.componentRestart ? t("restartReady") : t("reopen")}`
    : available ? `${status.componentUpdate ? t("componentsAvailable") : t("updateAvailable")} ${rich ? `<strong>${version(available)}</strong>` : version(available)}`
    : status.currentVersion && !status.baseVersion ? `${t("version")} ${version(status.currentVersion)}` : "";
  const warning = status.unsigned ? t("unsigned") : "";
  const result = !checkingDesktopUpdate && !status.busy && !available && confirmedDesktopVersion && confirmedDesktopVersion === status.currentVersion
    ? t("upToDate") : "";
  return {base, offer, warning, result, label, disabled, available: Boolean(available), reveal: Boolean(reveal),
    installerReady: Boolean(download && status.installerReady),
    command: reveal || restart ? "show-desktop-update" : download ? "download-desktop-update" : "check-desktop-update"};
}

function getDesktopUpdateHtml(state: EditorLmPanelState, locale: InterfaceLocale): string {
  const display = desktopUpdatePresentation(state, locale, true);
  if (!display && !state.reviewUsageInPlace) return "";
  const {base, offer, warning, result, label, disabled, available, reveal, installerReady, command} = display ?? {};
  const live = state.reviewUsageInPlace;
  const line = (name: string, text?: string, role = "") => live || text
    ? `<p${live ? ` data-update="${name}"` : ""}${role}>${text ?? ""}</p>` : "";
  return `<section class="desktop-update${available ? " available" : ""}" aria-label="${panelText(locale, "desktopUpdate")}"${display ? "" : " hidden"}>
    ${line("base", base)}
    ${!live && offer && !available ? `<span>${offer} · </span>` : line("offer", offer)}
    ${line("warning", warning)}
    ${line("progress", reveal ? updateProgressText(state.desktopUpdate!, locale) : "", ' role="status" data-panel-text="updateProgress"')}
    <button type="button" class="${command === "download-desktop-update" ? "update-download" : "update-check"}" data-command="${command ?? "check-desktop-update"}"${reveal ? ' data-reveal="true"' : installerReady ? ' data-installer-ready="true"' : ''}${disabled ? ' disabled aria-busy="true"' : ""}>${label ?? ""}</button>
    ${line("result", result, ' role="status"')}
  </section>`;
}

function getAccountStatusHtml(accountState: EditorLmAccountState, statusError?: string, locale: InterfaceLocale = "en"): string {
  const t = panelText.bind(null, locale);
  if (accountState === "active") {
    return `<p class="status account-active">${t("accountRegistered")}</p>`;
  }
  const message = accountState === "unconfigured"
    ? t("accountUnconfigured")
    : accountState === "invited"
      ? t("invited")
      : accountState === "suspended"
        ? t("accountPaused")
      : accountState === "closing"
        ? t("accountClosing")
      : accountState === "deleted"
        ? t("accountClosed")
      : accountState === "missing"
        ? homeText(locale, "missingAccount")
      : accountState === "unavailable"
        ? `${t("accountUnverified")}${statusError ? ` ${accountStatusDetail(statusError, locale)}` : ""}`
        : t("signInHint");
  return `<p class="warning"${accountState === "missing" && locale === "he" ? ' lang="en" dir="ltr"' : ""}><strong>${t("accountLabel")}</strong><br>${escapeHtml(message)}</p>`;
}

function accountStatusDetail(error: string, locale: InterfaceLocale): string {
  const t = panelText.bind(null, locale);
  if (error === "editorlm_account_refresh_busy") return t("accountBusy");
  if (error === "editorlm_account_refresh_timeout") return t("timeout");
  if (error === "editorlm_account_configuration_invalid" || error === "editorlm_account_response_invalid") return t("accountRetry");
  return t("retryConnection");
}

function getAccountAction(accountState: EditorLmAccountState, signInForm: SignInFormState, locale?: string): string {
  if (accountState === "unavailable") return `<button class="primary" data-command="refresh-account">${homeText(locale, "retry")}</button>`;
  if (accountState !== "signed-out") return "";
  return getSignInFormHtml("start-sign-in", signInForm, locale);
}

function getAccountBalanceHtml(display: EditorLmAccountDisplay | undefined, locale: InterfaceLocale, texts: Record<string, string>): string {
  const t = panelText.bind(null, locale);
  if (!display || display.state === "signed-out" || display.state === "unconfigured" || display.state === "missing") return "";
  const snapshot = display.snapshot;
  if (!snapshot) return `<p class="account-time">${t("balanceUnavailable")}</p>`;
  const available = snapshotUnits(snapshot, "available");
  const planStatus = accountPlanStatus(locale, snapshot.planStatus);
  return `<section class="card account-balance" aria-label="${t("embeddingTokens")}">
    ${display.stale ? `<p class="warning">${t("staleBalance")}</p>` : ""}
    ${snapshot.planStatus === "administrator" ? `<p><strong>${t("admin")}</strong></p>` : ""}
    ${snapshot.unmeteredAccess ? `<p><strong>${t("unlimited")}</strong></p>` : ""}
    ${snapshot.planName ? `<p><strong><bdi>${escapeHtml(snapshot.planName)}</bdi></strong>${planStatus ? " · " + planStatus : ""}</p>` : ""}
    ${snapshot.planEndsAt && !snapshot.unmeteredAccess ? `<p>${snapshot.planStatus === "retrying" ? t("paidUntil") : t("ends")}: <bdi dir="ltr">${escapeHtml(new Date(snapshot.planEndsAt).toISOString().replace("T", " ").slice(0, 16))}</bdi></p>` : ""}
    ${snapshot.planStatus === "retrying" ? `<p>${t("paymentHint")}</p>` : ""}
    ${!display.stale && display.state === "active" && snapshot.planActive === false ? `<p class="notice">${snapshot.desktopEdition ? t("expiredDesktop") : snapshot.balanceUnit === "microcredits"
      ? t("cloudRenew")
      : t("inactive")}</p>` : ""}
    <p>${snapshot.balanceUnit === "microcredits" ? t("credits") : t("availableTokens")}</p><strong data-panel-text="available">${escapeHtml(texts.available)}</strong>
    <details data-disclosure="balance-details"><summary>${t("balanceDetails")}</summary>
      <p data-panel-text="used">${escapeHtml(texts.used)}</p>
      <p data-panel-text="reserved">${escapeHtml(texts.reserved)}</p>
      <p class="account-time" data-panel-text="updated">${escapeHtml(texts.updated)}</p>
    </details>
    ${display.stale ? `<p class="account-time" data-panel-text="staleUpdated">${escapeHtml(texts.staleUpdated)}</p>` : ""}
    ${!display.stale && display.state === "active" && snapshot.planActive !== false && !snapshot.unmeteredAccess && available === 0n ? `<p class="notice">${snapshot.balanceUnit === "microcredits" ? t("emptyCredits") : t("emptyTokens")}</p>` : ""}
  </section>`;
}

function getActionButton(action: PanelAction, locale: InterfaceLocale): string {
  if (action === "open-welcome") return `<button class="primary" data-command="open-welcome">${panelText(locale, "reviewTerms")}</button>`;
  return action === "open-setup"
    ? `<button class="primary" data-command="open-setup">${panelText(locale, "settings")}</button>`
    : "";
}

function getSourcesCardHtml(state: EditorLmPanelState, locale: InterfaceLocale, texts: Record<string, string>, metrics: string[]): string {
  const t = panelText.bind(null, locale);
  return `<section class="card sources-card" aria-label="${homeText(locale, "sources")}">
    <p class="card-title">${homeText(locale, "sources")}</p>
    <p class="headline" data-panel-text="sourceHeadline">${escapeHtml(texts.sourceHeadline ?? "")}</p>
    <p class="next" data-panel-text="sourceNext">${escapeHtml(texts.sourceNext ?? "")}</p>
    <p class="issues" role="status" data-panel-text="sourceIssues">${escapeHtml(texts.sourceIssues ?? "")}</p>
    ${state.sourceFailureAction === undefined ? "" : `<button type="button" class="source-failures" data-command="show-source-failures" data-panel-text="sourceFailureAction">${escapeHtml(texts.sourceFailureAction ?? "")}</button>`}
    <details data-disclosure="source-details"><summary>${t("details")}</summary>
      ${state.sourceInventory ? getSourceInventoryHtml(metrics, locale) : ""}
      ${state.sourceFeedback ? getSourceFeedbackHtml(texts, locale) : ""}
    </details>
  </section>`;
}

function getSourceInventoryHtml(metrics: string[], locale: InterfaceLocale): string {
  const t = panelText.bind(null, locale);
  const labels = [t("sourceFiles"), t("filesRegistered"), t("pendingRegistration"), t("processingFailures"),
    t("noConverter"), t("conflictingNames"), t("outside", {folder: "<code>sources</code>"}), t("excluded")];
  return `<section class="metrics">
    <p class="status">${t("fileRegistration")}</p>
    ${labels.map((label, i) => `<div class="metric"><span>${label}</span><strong>${metrics[i]}</strong></div>`).join("")}
  </section>`;
}

function getSourceFeedbackHtml(texts: Record<string, string>, locale: InterfaceLocale): string {
  const t = panelText.bind(null, locale);
  const labels = { total: t("total"), textAvailable: t("textAvailable"), embedded: t("embedded"),
    processing: t("textPending"), visualReview: t("visualReview"), failed: t("failed") };
  return `<section class="source-readiness">
    <p class="status">${t("ready")}</p>
    <p data-panel-text="sourceReadySummary">${escapeHtml(texts.sourceReadySummary)}</p>
    ${Object.entries(labels).map(([key, label]) => `<div class="metric"><span>${label}</span><strong data-panel-text="sourceReady-${key}">${escapeHtml(texts[`sourceReady-${key}`])}</strong></div>`).join("")}
    <p data-panel-text="sourceReadyReviews">${escapeHtml(texts.sourceReadyReviews)}</p>
    <p>${t("overlap")}</p>
  </section>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>\"]/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
  })[character] ?? character);
}
