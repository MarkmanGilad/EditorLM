import { direction, isLocale } from "./interfaceLocale.js";
import { languageSelector, languageSelectorCss } from "./languageSelector.js";
import { homeText } from "./homeMessages.js";
import { homeLanguageScript } from "./homeLanguage.js";
import { installationCopy } from "./installationMessages.js";
import { desktopStarterHosts } from "../core/agentHosts.js";
import { mountAgentInstallation, type AgentInstallation } from "./agentInstallation.js";
import { randomBytes } from "node:crypto";
import { editorGuideHtml, editorGuideStyles } from "./editorGuide.js";

import type { EditorLmAccountState } from "../gateway/accountService.js";
import { getSignInFormHtml, getSignInFormScript, signInFormStyles, type SignInFormState } from "./signInForm.js";
import { usageReviewHtml, usageReviewScript } from "./usageReview.js";

export interface WelcomeState {
  desktopInstallation?: AgentInstallation[];
  desktopStage?: import("../integrations/desktopStartup.js").DesktopStartStage;
  workspaceOpen: boolean;
  savedSetup?: boolean;
  workspaceTrusted?: boolean;
  initialized: boolean;
  incompleteSetup?: boolean;
  accountState: EditorLmAccountState;
  usageConsentAccepted?: boolean;
  signInForm?: SignInFormState;
  interfaceLocale?: string;
}

export const welcomeStartupDelayMs = 750;

// The EditorLM page mark, inline so the welcome page needs no resource access.
const brandMark = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="6" fill="#132650"/><rect x="6.5" y="4.5" width="11" height="15" rx="2" fill="none" stroke="#acc8ff" stroke-width="1.6"/><path d="M9 9h6M9 12h6M9 15h4" stroke="#fff" stroke-width="1.4" stroke-linecap="round"/></svg>`;

export function shouldShowWelcome(state: WelcomeState): boolean {
  return !state.initialized || state.usageConsentAccepted === false;
}

export function getWelcomeHtml(state: WelcomeState, documentId = 0): string {
  const locale = isLocale(state.interfaceLocale) ? state.interfaceLocale : "en";
  const t = homeText.bind(null, locale);
  const termsInEnglish = locale !== "en";
  const nonce = randomBytes(16).toString("base64");
  const usageConsentAccepted = state.usageConsentAccepted ?? true;
  const accountReady = state.accountState === "active";
  const trustRequired = state.workspaceOpen && state.workspaceTrusted === false;
  const desktopTrustRequired = Boolean(state.desktopInstallation && trustRequired);
  const trustNotice = `<section class="trust-required" role="alert" aria-labelledby="trust-heading">
    <h2 id="trust-heading">${t("trustPending")}</h2>
    <p>${t("restricted")}</p>
    <p>${t("trustInstructions")}</p>
    <button class="primary" data-command="manage-trust">${t("openTrust")}</button>
  </section>`;
  const accountAction = state.accountState === "signed-out"
    ? getSignInFormHtml("editorlm-sign-in", state.signInForm ?? {}, state.interfaceLocale)
    : state.accountState === "unavailable"
      ? `<button class="primary" data-command="refresh-account">${t("retry")}</button>`
      : accountReady
        ? `<p class="success">${t("registered")}</p>`
        : `<p class="status">${t("serviceUnavailable")}</p>`;
  const currentStep = !usageConsentAccepted
    ? usageReviewHtml(locale)
    : !accountReady
    ? state.accountState === "invited"
      ? `<h2>${t("accessPending")}</h2><p>${t("contactOwner")}</p>`
      : state.accountState === "suspended" || state.accountState === "closing" || state.accountState === "deleted"
        ? `<h2>${state.accountState === "suspended" ? t("paused") : state.accountState === "closing" ? t("closing") : t("closed")}</h2><p>${t("checkAccount")}</p><div class="buttons"><button class="primary" data-command="my-account">${t("myAccount")}</button></div>`
      : state.accountState === "missing"
        ? `<section><h2>${t("signInAgain")}</h2><p${locale === "he" ? ' lang="en" dir="ltr"' : ""}>${t("missingAccount")}</p></section>`
      : state.accountState === "unavailable" || state.accountState === "unconfigured"
        ? `<h2>${t("connectionFailed")}</h2><p>${t("checkConnection")}</p><div class="buttons">${accountAction}</div>`
        : `<h2>${t("signInTitle")}</h2><p>${t("signInLead")}</p>${accountAction}`
    : state.savedSetup && !state.workspaceOpen
      ? `<h2>${t("settingsSaved")}</h2>
        <p>${t("savedDescription")}</p>
        <div class="buttons"><button class="primary" data-command="guide-open-folder">${t("openFolder")}</button><button data-command="open-setup">${t("changeSettings")}</button></div>`
    : !state.workspaceOpen
      ? `<h2>${t("newProject")}</h2><p>${t("newProjectHint")}</p>
        <div class="buttons"><button class="primary" data-command="open-setup">${t("continueSetup")}</button><button data-command="guide-open-folder">${t("openExisting")}</button></div>`
      : !state.initialized
        ? `${trustRequired ? trustNotice : state.incompleteSetup ? `<section class="trust-required" role="alert"><h2>${t("incompleteSetup")}</h2><p>${t("incompleteHint")}</p></section>` : `<h2>${t("setupFolder")}</h2><p>${state.savedSetup ? t("savedFolderHint") : t("chooseSettings")}</p>`}
          <div class="buttons"><button class="primary" data-command="open-setup"${trustRequired ? ' disabled aria-describedby="trust-heading"' : ""}>${state.incompleteSetup ? t("completeSetup") : t("continueSetup")}</button><button data-command="guide-open-folder">${t("anotherFolder")}</button></div>`
        : `<div class="agent-direction">${t("askAgent")}</div>`;
  return `<!DOCTYPE html>
<html lang="${locale}" dir="${direction(locale)}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <style nonce="${nonce}">
    body { color: var(--vscode-foreground,#e7e7e7); background:var(--vscode-editor-background,#181818); font-family: var(--vscode-font-family,system-ui); margin: 0; }
    main { max-width: 680px; margin: 0 auto; padding: 28px 32px 72px; overflow-wrap: anywhere; }
    h1 { font-size: 32px; margin: 0 0 8px; }
    h2 { font-size: 20px; margin: 28px 0 12px; }
    p { font-size: 15px; line-height: 1.6; }
    .lead { color: var(--vscode-descriptionForeground); font-size: 17px; margin-top: 0; }
    .buttons { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 18px; }
    .notice { background: var(--vscode-textBlockQuote-background); border-inline-start: 4px solid var(--vscode-button-background); padding: 12px 16px; }
    .trust-required { margin-top: 28px; padding: 20px; border: 2px solid var(--vscode-editorWarning-foreground,#e9b949); border-radius: 8px; background: var(--vscode-inputValidation-warningBackground,#352a16); color: var(--vscode-inputValidation-warningForeground,var(--vscode-foreground,#e7e7e7)); }
    .trust-required h2 { margin: 0 0 14px; font-size: 24px; line-height: 1.3; }
    .trust-required p { font-size: 16px; }
    .steps { font-size: 15px; line-height: 1.6; padding-inline-start: 24px; }
    .consent { display: block; font-size: 14px; line-height: 1.45; margin: 12px 0; }
    .status { color: var(--vscode-descriptionForeground); }
    details { margin-top: 24px; } summary { cursor: pointer; color: var(--vscode-textLink-foreground,#70baff); padding: 8px 0; }
    strong { overflow-wrap:anywhere; } :focus-visible { outline:2px solid var(--vscode-focusBorder,#70baff); outline-offset:3px; }
    @media(max-width:520px) { main { padding:28px 18px; } h1 { font-size:27px; } }
    .success { color: var(--vscode-testing-iconPassed); font-weight: 600; }
    .hero { padding-bottom: 6px; }
    .eyebrow { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--vscode-descriptionForeground); margin-bottom: 12px; }
    .eyebrow svg { width: 22px; height: 22px; border-radius: 6px; }
    .how { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin-top: 30px; padding: 0; list-style: none; counter-reset: how; }
    .how li { counter-increment: how; padding: 14px 16px; border: 1px solid var(--vscode-widget-border,#555); border-radius: 10px; font-size: 14px; line-height: 1.5; }
    .how li::before { content: counter(how); display: inline-grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; margin-bottom: 8px; font-weight: 700; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
    .how strong { display: block; margin-bottom: 2px; }
    .how span { color: var(--vscode-descriptionForeground); }
    .editor-guide { border-color: var(--vscode-widget-border,#555) !important; background: transparent !important; }
    .editor-guide h2 { font-size: 20px !important; }
    .agent-direction { background: var(--vscode-button-background); border-radius: 8px; color: var(--vscode-button-foreground); font-size: 34px; font-weight: 800; line-height: 1.2; margin-top: 34px; padding: 28px; text-align: center; }
    code { color: var(--vscode-textPreformat-foreground); }
    button { background: var(--vscode-button-secondaryBackground); border: 0; border-radius: 3px; color: var(--vscode-button-secondaryForeground); cursor: pointer; font: inherit; padding: 9px 14px; }
    button:hover { background: var(--vscode-button-secondaryHoverBackground); }
    button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    button.primary:hover { background: var(--vscode-button-hoverBackground); }
    button:disabled { cursor: default; opacity: .55; }
    ${signInFormStyles}
    ${languageSelectorCss}
    .language { display: flex; justify-content: flex-end; margin-bottom: 12px; }
    @media(max-width:340px) { .how { grid-template-columns: minmax(0,1fr); } .agent-direction { font-size:24px; padding:14px; } }

    .install { margin: 0 0 28px; } .install h1 { margin-bottom: 12px; }
    .install-rows { display: grid; gap: 10px; margin-top: 20px; }
    .install-row { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,2fr); align-items: center; gap: 10px 16px; padding: 14px 16px; border: 1px solid var(--vscode-widget-border,#555); border-radius: 10px; background: var(--vscode-sideBar-background, transparent); }
    .install-row[data-phase="downloading"], .install-row[data-phase="installing"], .install-row[data-phase="connecting"] { border-color: var(--vscode-focusBorder,#70baff); }
    .install-row strong { font-size: 15px; }
    .install-row strong::before { content: "○"; display: inline-block; width: 18px; margin-inline-end: 8px; color: var(--vscode-descriptionForeground); }
    .install-row[data-phase="ready"] strong::before { content: "✓"; color: var(--vscode-testing-iconPassed); }
    .install-row span { color: var(--vscode-descriptionForeground); } .install-row[data-phase="ready"] span { color: var(--vscode-testing-iconPassed); }
    .install-row[data-phase="failed"] span { color: var(--vscode-errorForeground); }
    .install-row progress { grid-column: 1 / -1; width: 100%; height: 5px; accent-color: var(--vscode-progressBar-background); }
    #install-retry { margin-top: 18px; } [hidden] { display: none !important; }
    .install-row progress { min-width: 0; }
    @media(max-width:420px) { .install-row { grid-template-columns: minmax(0,1fr); } }
    ${editorGuideStyles}
  </style>
</head>
<body>
  <main>
    <div class="language">${languageSelector(locale)}</div>
    ${desktopTrustRequired ? `<section class="install" aria-labelledby="trust-heading">
          <h1 id="trust-heading">${t("confirmFolder")}</h1>
          <p class="lead">${t("confirmFolderHint")}</p>
          <button class="primary" data-command="manage-trust">${t("openConfirmation")}</button>
        </section>` : state.desktopInstallation ? `<section class="install" aria-labelledby="install-title">
          <h1 id="install-title">${t("installingAssistants")}</h1>
          ${termsInEnglish ? `<p id="install-language-notice" hidden>${t("reviewEnglish")}</p>` : ""}
          <p id="install-help" class="lead"></p>
          <div class="install-rows">${state.desktopInstallation.map((agent,i) => `<div class="install-row" id="install-row-${i}">
            <strong dir="ltr">${escapeHtml(agent.name)}</strong><span id="install-state-${i}" role="status"></span>
            <progress id="install-progress-${i}" aria-label="${escapeHtml(agent.name)}" hidden></progress>
          </div>`).join("")}</div>
          <button class="primary" data-command="manage-trust" id="install-trust" hidden>${t("openInstallTrust")}</button>
          <button class="primary" data-command="approve-desktop-starter" id="install-approve" hidden>${t("approveStarter")}</button>
          <button class="primary" data-command="retry-desktop-agents" id="install-retry" hidden>${t("retryInstall")}</button>
        </section><section id="desktop-next" data-required="${!usageConsentAccepted || !accountReady}" hidden>${currentStep}</section>` : `<header class="hero"><div class="eyebrow">${brandMark}<span>EditorLM</span></div><h1>${t("welcome")}</h1>
    <p class="lead">${t("lead")}</p></header>
    ${currentStep}
    ${state.workspaceOpen && !state.initialized && accountReady && usageConsentAccepted && !trustRequired ? `<ol class="how" aria-label="${t("how")}">
      <li><strong>${t("setup")}</strong><span>${t("foldersHint")}</span></li>
      <li><strong>${t("sources")}</strong><span>${t("copySources")}</span></li>
      <li><strong>${t("assistant")}</strong><span>${t("askHow")}</span></li>
    </ol>` : ""}
    ${!state.initialized ? editorGuideHtml(state.interfaceLocale, usageConsentAccepted && accountReady && !trustRequired,
      process.env.EDITORLM_DESKTOP_SESSION_FILE ? desktopStarterHosts() : undefined) : ""}`}
  </main>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    ${homeLanguageScript(documentId)}
    ${state.desktopInstallation && !desktopTrustRequired ? `(${mountAgentInstallation.toString()})(${JSON.stringify(installationCopy(locale)).replace(/</g, "\\u003c")}, ${JSON.stringify(state.desktopInstallation).replace(/</g, "\\u003c")}, ${JSON.stringify(state.desktopStage) ?? "undefined"}); vscode.postMessage({command:"desktop-installation-status"});` : ""}
    ${getSignInFormScript(state.interfaceLocale)}
    ${usageConsentAccepted ? "" : usageReviewScript(documentId)}
    document.querySelectorAll('button[data-command]').forEach((button) => {
      if (button.dataset.command === 'accept-usage-consent') return;
      button.addEventListener('click', event => {
        const command = button.dataset.command;
        if (command === 'approve-desktop-starter') {
          if (!event.isTrusted || button.hidden || button.disabled) return;
          vscode.postMessage({ command, documentId: ${documentId} });
        } else vscode.postMessage({ command });
      });
    });
  </script>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>\"]/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
  })[character] ?? character);
}
