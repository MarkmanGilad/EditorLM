import { desktopStarterHosts } from "../core/agentHosts.js";
import { mountAgentInstallation, type AgentInstallation } from "./agentInstallation.js";
import { randomBytes } from "node:crypto";
import { editorGuideHtml, editorGuideStyles } from "./editorGuide.js";

import type { EditorLmAccountState } from "../gateway/accountService.js";
import { getSignInFormHtml, getSignInFormScript, signInFormStyles, type SignInFormState } from "./signInForm.js";
import { missingAccountMessage } from "./signOut.js";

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

export function getWelcomeHtml(state: WelcomeState): string {
  const he = state.interfaceLocale === "he";
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  const nonce = randomBytes(16).toString("base64");
  const usageConsentAccepted = state.usageConsentAccepted ?? true;
  const accountReady = state.accountState === "active";
  const trustRequired = state.workspaceOpen && state.workspaceTrusted === false;
  const desktopTrustRequired = Boolean(state.desktopInstallation && trustRequired);
  const trustNotice = `<section class="trust-required" role="alert" aria-labelledby="trust-heading">
    <h2 id="trust-heading">${t("Setup is waiting for folder trust", "ההגדרה ממתינה לאישור אמון בתיקייה")}</h2>
    <p>${t("VS Code is in Restricted Mode. Continue setup is disabled until you approve trust for this folder.", "VS Code פועל במצב מוגבל (Restricted Mode). כפתור המשך הגדרה מושבת עד לאישור אמון בתיקייה הזו.")}</p>
    <p>${t("Open the trust settings below and choose Trust if you trust this folder. Then return here to continue setup.", "פתח את הגדרות האמון באמצעות הכפתור למטה ובחר Trust אם אתה סומך על התיקייה. לאחר האישור חזור לכאן להמשך ההגדרה.")}</p>
    <button class="primary" data-command="manage-trust">${t("Open Folder Trust", "פתיחת אישור האמון בתיקייה")}</button>
  </section>`;
  const accountAction = state.accountState === "signed-out"
    ? getSignInFormHtml("editorlm-sign-in", state.signInForm ?? {}, state.interfaceLocale)
    : state.accountState === "unavailable"
      ? `<button class="primary" data-command="refresh-account">${t("Retry connection", "נסה להתחבר שוב")}</button>`
      : accountReady
        ? `<p class="success">${t("EditorLM account registered.", "חשבון EditorLM רשום.")}</p>`
        : `<p class="status">${t("EditorLM account service is unavailable.", "שירות חשבון EditorLM אינו זמין.")}</p>`;
  const currentStep = !usageConsentAccepted
    ? `<h2>${t("Before you continue", "לפני שממשיכים")}</h2>
      <p>${t("Please accept both conditions. You’ll choose your AI assistant later. This does not approve a purchase or an assistant download.", "יש לאשר את שני התנאים. בחירת סוכן ה־AI תיעשה בהמשך. אישור זה אינו מאשר רכישה או הורדת סוכן.")}</p>
      <label class="consent"><input id="local-tools-consent" type="checkbox"> ${t("Allow EditorLM's local tools, including embedding and semantic search, for my projects. Native agent trust controls still apply.", "אני מאשר שימוש בכלים המקומיים של EditorLM, כולל הטמעה וחיפוש סמנטי, בפרויקטים שלי. בקרות האמון של הסוכן עדיין חלות.")}</label>
      <label class="consent"><input id="editorlm-token-consent" type="checkbox"> ${t("Embedding and semantic search use my EditorLM token allowance. My trial allowance and expiry are shown on the EditorLM website; I can request an extension from support. Codex or Claude subscriptions are paid separately to their providers. Copilot usage follows your GitHub plan.", "הטמעה וחיפוש סמנטי משתמשים במכסת הטוקנים שלי ב־EditorLM. הקצאת הניסיון ותוקפה מוצגים באתר EditorLM; אפשר לבקש הארכה מהתמיכה. מנויי Codex או Claude משולמים בנפרד לספקים שלהם. השימוש ב־Copilot הוא לפי תוכנית GitHub שלך.")}</label>
      <div class="buttons"><button class="primary" data-command="accept-usage-consent" disabled>${t("Accept and Continue", "אשר והמשך")}</button></div>`
    : !accountReady
    ? state.accountState === "invited"
      ? `<h2>${t("Your account is awaiting access", "החשבון ממתין לאישור גישה")}</h2><p>${t("You’re signed in. Contact the beta owner to activate your account.", "התחברת. פנה למנהל הבטא להפעלת החשבון.")}</p>`
      : state.accountState === "suspended" || state.accountState === "closing" || state.accountState === "deleted"
        ? `<h2>${state.accountState === "suspended" ? t("Your account is paused", "החשבון מושהה") : state.accountState === "closing" ? t("Your account is closing", "החשבון בתהליך סגירה") : t("Your account is closed", "החשבון סגור")}</h2><p>${t("Your local files are unchanged. Open My Account to check the account status.", "הקבצים המקומיים לא שונו. פתח את החשבון שלי לבדיקת מצב החשבון.")}</p><div class="buttons"><button class="primary" data-command="my-account">${t("My Account", "החשבון שלי")}</button></div>`
      : state.accountState === "missing"
        ? `<section lang="en" dir="ltr"><h2>Sign out and sign in again</h2><p>${missingAccountMessage}</p></section>`
      : state.accountState === "unavailable" || state.accountState === "unconfigured"
        ? `<h2>${t("We couldn’t connect to EditorLM", "לא הצלחנו להתחבר ל־EditorLM")}</h2><p>${t("Check your internet connection. If this continues, contact EditorLM support.", "בדוק את החיבור לאינטרנט. אם התקלה נמשכת, פנה לתמיכת EditorLM.")}</p><div class="buttons">${accountAction}</div>`
        : `<h2>${t("Sign in to get started", "התחבר כדי להתחיל")}</h2><p>${t("Sign in or register on the EditorLM website. Keep this window open.", "היכנס או הירשם באתר EditorLM. השאר חלון זה פתוח.")}</p>${accountAction}`
    : state.savedSetup && !state.workspaceOpen
      ? `<h2>${t("Your settings are saved", "ההגדרות שלך נשמרו")}</h2>
        <p>${t("Your languages and optional packages are saved for new projects. Open a folder or change your settings.", "השפות והחבילות שבחרת נשמרו לפרויקטים חדשים. אפשר לפתוח תיקייה או לשנות הגדרות.")}</p>
        <div class="buttons"><button class="primary" data-command="guide-open-folder">${t("Open a folder", "פתיחת תיקייה")}</button><button data-command="open-setup">${t("Change settings", "שינוי הגדרות")}</button></div>`
    : !state.workspaceOpen
      ? `<h2>${t("Let’s set up your project", "נגדיר את הפרויקט שלך")}</h2><p>${t("Open an existing folder, or continue setup to create a project folder for your documents.", "פתח תיקייה קיימת, או המשך בהגדרה כדי ליצור תיקיית פרויקט למסמכים שלך.")}</p>
        <div class="buttons"><button class="primary" data-command="open-setup">${t("Continue setup", "המשך הגדרה")}</button><button data-command="guide-open-folder">${t("Open existing folder", "פתיחת תיקייה קיימת")}</button></div>`
      : !state.initialized
        ? `${trustRequired ? trustNotice : state.incompleteSetup ? `<section class="trust-required" role="alert"><h2>${t("This folder's setup is incomplete", "ההגדרה של התיקייה הזו לא הושלמה")}</h2><p>${t("Saved settings were found, but project setup has not finished. Complete setup to review your choices and install the missing components. Existing files are preserved.", "נמצאו הגדרות שמורות, אך הגדרת הפרויקט לא הושלמה. לחץ על ״השלמת ההגדרה״ כדי לבדוק את הבחירות ולהתקין את הרכיבים החסרים. הקבצים הקיימים נשמרים.")}</p></section>` : `<h2>${t("Set up this folder", "הגדרת התיקייה הזו")}</h2><p>${state.savedSetup ? t("Your choices are saved, but this folder has not been initialized. Continue setup to review and apply them here.", "הבחירות שלך נשמרו, אך התיקייה הזו עדיין לא אותחלה. המשך בהגדרה כדי לבדוק ולהחיל אותן כאן.") : t("Choose your languages and optional packages for this project.", "בחר שפות וחבילות נוספות לפרויקט הזה.")}</p>`}
          <div class="buttons"><button class="primary" data-command="open-setup"${trustRequired ? ' disabled aria-describedby="trust-heading"' : ""}>${state.incompleteSetup ? t("Complete setup", "השלמת ההגדרה") : t("Continue setup", "המשך הגדרה")}</button><button data-command="guide-open-folder">${t("Open another folder", "פתיחת תיקייה אחרת")}</button></div>`
        : `<div class="agent-direction">${t("Ask the agent how to continue", "שאל את הסוכן כיצד להמשיך")}</div>`;
  return `<!DOCTYPE html>
<html lang="${he ? "he" : "en"}" dir="${he ? "rtl" : "ltr"}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <style nonce="${nonce}">
    body { color: var(--vscode-foreground,#e7e7e7); background:var(--vscode-editor-background,#181818); font-family: var(--vscode-font-family,system-ui); margin: 0; }
    main { max-width: 680px; margin: 0 auto; padding: 48px 32px 72px; }
    h1 { font-size: 32px; margin: 0 0 8px; }
    h2 { font-size: 20px; margin: 28px 0 12px; }
    p { font-size: 15px; line-height: 1.6; }
    .lead { color: var(--vscode-descriptionForeground); font-size: 17px; margin-top: 0; }
    .buttons { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 18px; }
    .notice { background: var(--vscode-textBlockQuote-background); border-left: 4px solid var(--vscode-button-background); padding: 12px 16px; }
    .trust-required { margin-top: 28px; padding: 20px; border: 2px solid var(--vscode-editorWarning-foreground,#e9b949); border-radius: 8px; background: var(--vscode-inputValidation-warningBackground,#352a16); color: var(--vscode-inputValidation-warningForeground,var(--vscode-foreground,#e7e7e7)); }
    .trust-required h2 { margin: 0 0 14px; font-size: 24px; line-height: 1.3; }
    .trust-required p { font-size: 16px; }
    .steps { font-size: 15px; line-height: 1.6; padding-left: 24px; }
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
    .install { margin: 0 0 28px; } .install h1 { margin-bottom: 12px; }
    .install-rows { display: grid; gap: 10px; margin-top: 20px; }
    .install-row { display: grid; grid-template-columns: minmax(86px,1fr) auto; align-items: center; gap: 10px 16px; padding: 14px 16px; border: 1px solid var(--vscode-widget-border,#555); border-radius: 10px; background: var(--vscode-sideBar-background, transparent); }
    .install-row[data-phase="downloading"], .install-row[data-phase="installing"], .install-row[data-phase="connecting"] { border-color: var(--vscode-focusBorder,#70baff); }
    .install-row strong { font-size: 15px; }
    .install-row strong::before { content: "○"; display: inline-block; width: 18px; margin-inline-end: 8px; color: var(--vscode-descriptionForeground); }
    .install-row[data-phase="ready"] strong::before { content: "✓"; color: var(--vscode-testing-iconPassed); }
    .install-row span { color: var(--vscode-descriptionForeground); } .install-row[data-phase="ready"] span { color: var(--vscode-testing-iconPassed); }
    .install-row[data-phase="failed"] span { color: var(--vscode-errorForeground); }
    .install-row progress { grid-column: 1 / -1; width: 100%; height: 5px; accent-color: var(--vscode-progressBar-background); }
    #install-retry { margin-top: 18px; } [hidden] { display: none !important; }
    ${editorGuideStyles}
  </style>
</head>
<body>
  <main>
    ${desktopTrustRequired ? `<section class="install" aria-labelledby="trust-heading">
          <h1 id="trust-heading">${t("Confirm your project folder", "אישור תיקיית הפרויקט")}</h1>
          <p class="lead">${t("Assistants run only in folders you trust. Choose Trust in the editor’s window if you recognize this folder; setup then finishes automatically.", "הסוכנים עובדים רק בתיקייה שאישרת. בחר Trust בחלון של העורך אם אתה מזהה את התיקייה, וההכנה תסתיים אוטומטית.")}</p>
          <button class="primary" data-command="manage-trust">${t("Open folder confirmation", "פתיחת חלון האישור")}</button>
        </section>` : state.desktopInstallation ? `<section class="install" aria-labelledby="install-title">
          <h1 id="install-title">${t("Installing your AI assistants", "מתקינים את סוכני ה־AI שלך")}</h1>
          <p id="install-help" class="lead"></p>
          <div class="install-rows">${state.desktopInstallation.map((agent,i) => `<div class="install-row" id="install-row-${i}">
            <strong dir="ltr">${escapeHtml(agent.name)}</strong><span id="install-state-${i}" role="status"></span>
            <progress id="install-progress-${i}" aria-label="${escapeHtml(agent.name)}" hidden></progress>
          </div>`).join("")}</div>
          <button class="primary" data-command="manage-trust" id="install-trust" hidden>${t("Open Folder Trust", "אישור אמון בתיקייה")}</button>
          <button class="primary" data-command="approve-desktop-starter" id="install-approve" hidden>${t("Approve and continue", "אישור והמשך")}</button>
          <button class="primary" data-command="retry-desktop-agents" id="install-retry" hidden>${t("Retry installation", "ניסיון התקנה נוסף")}</button>
        </section><section id="desktop-next" data-required="${!usageConsentAccepted || !accountReady}" hidden>${currentStep}</section>` : `<header class="hero"><div class="eyebrow">${brandMark}<span>EditorLM</span></div><h1>${t("Welcome to EditorLM", "ברוכים הבאים ל־EditorLM")}</h1>
    <p class="lead">${t("Write with confidence, using your own documents.", "כתוב בביטחון, על בסיס המסמכים שלך.")}</p></header>
    ${currentStep}
    ${state.workspaceOpen && !state.initialized && accountReady && usageConsentAccepted && !trustRequired ? `<ol class="how" aria-label="${t("How it works", "איך זה עובד")}">
      <li><strong>${t("Set up", "הגדרה")}</strong><span>${t("EditorLM adds sources and work to this folder. Existing files stay in place.", "EditorLM מוסיף לתיקייה את sources ו־work. הקבצים הקיימים נשארים במקומם.")}</span></li>
      <li><strong>${t("Sources", "מקורות")}</strong><span>${t("Copy your documents into sources. They are processed automatically.", "מעתיקים את המסמכים אל sources, והם מעובדים אוטומטית.")}</span></li>
      <li><strong>${t("Assistant", "סוכן")}</strong><span>${t("Ask your assistant how to continue.", "שואלים את הסוכן כיצד להמשיך.")}</span></li>
    </ol>` : ""}
    ${!state.initialized ? editorGuideHtml(state.interfaceLocale, usageConsentAccepted && accountReady && !trustRequired,
      process.env.EDITORLM_DESKTOP_SESSION_FILE ? desktopStarterHosts() : undefined) : ""}`}
  </main>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    ${state.desktopInstallation && !desktopTrustRequired ? `(${mountAgentInstallation.toString()})(${he}, ${JSON.stringify(state.desktopInstallation).replace(/</g, "\\u003c")}, ${JSON.stringify(state.desktopStage) ?? "undefined"}); vscode.postMessage({command:"desktop-installation-status"});` : ""}
    ${getSignInFormScript(state.interfaceLocale)}
    const localToolsConsent = document.getElementById('local-tools-consent');
    const tokenConsent = document.getElementById('editorlm-token-consent');
    const consentButton = document.querySelector('button[data-command="accept-usage-consent"]');
    const updateConsentButton = () => {
      if (consentButton) consentButton.disabled = !(localToolsConsent?.checked && tokenConsent?.checked);
    };
    localToolsConsent?.addEventListener('change', updateConsentButton);
    tokenConsent?.addEventListener('change', updateConsentButton);
    document.querySelectorAll('button[data-command]').forEach((button) => {
      button.addEventListener('click', () => vscode.postMessage({
        command: button.dataset.command,
        localToolsAccepted: localToolsConsent?.checked === true,
        editorLmTokenCostsAccepted: tokenConsent?.checked === true,
      }));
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
