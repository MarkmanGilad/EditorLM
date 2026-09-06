import { randomBytes } from "node:crypto";

import type { EditorLmAccountState } from "../gateway/accountService.js";
import { getSignInFormHtml, getSignInFormScript, signInFormStyles, type SignInFormState } from "./signInForm.js";

export interface WelcomeState {
  workspaceOpen: boolean;
  initialized: boolean;
  accountState: EditorLmAccountState;
  usageConsentAccepted?: boolean;
  signInEmail?: string;
  signInForm?: SignInFormState;
  interfaceLocale?: string;
}

export const welcomeStartupDelayMs = 750;

export function shouldShowWelcome(state: WelcomeState): boolean {
  return !state.initialized || state.usageConsentAccepted === false;
}

export function getWelcomeHtml(state: WelcomeState): string {
  const nonce = randomBytes(16).toString("base64");
  const usageConsentAccepted = state.usageConsentAccepted ?? true;
  const accountReady = state.accountState === "active";
  const accountAction = state.accountState === "signed-out"
    ? getSignInFormHtml("editorlm-sign-in", { sentEmail: state.signInEmail, ...state.signInForm }, state.interfaceLocale)
    : state.accountState === "unavailable" || state.accountState === "missing"
      ? '<button class="primary" data-command="refresh-account">Retry connection</button>'
      : accountReady
        ? '<p class="success">EditorLM account registered.</p>'
        : '<p class="status">EditorLM account service is unavailable.</p>';
  const currentStep = !usageConsentAccepted
    ? `<h2>Before you continue</h2>
      <p>Please accept both conditions. You’ll choose your AI assistant later. This does not approve a purchase or an assistant download.</p>
      <label class="consent"><input id="local-tools-consent" type="checkbox"> Allow EditorLM's local tools, including embedding and semantic search, for my projects. Native agent trust controls still apply.</label>
      <label class="consent"><input id="editorlm-token-consent" type="checkbox"> Embedding and semantic search use my EditorLM token allowance. This beta includes 2,000,000 tokens; I can request more from the beta owner. Codex or Claude subscriptions are paid separately to their providers.</label>
      <div class="buttons"><button class="primary" data-command="accept-usage-consent" disabled>Accept and Continue</button></div>`
    : !accountReady
    ? state.accountState === "invited"
      ? '<h2>Your account is awaiting access</h2><p>You’re signed in. Contact the beta owner to activate your account.</p>'
      : state.accountState === "suspended" || state.accountState === "closing" || state.accountState === "deleted"
        ? `<h2>${state.accountState === "suspended" ? "Your account is paused" : state.accountState === "closing" ? "Your account is closing" : "Your account is closed"}</h2><p>Your local files are unchanged. Open My Account to check the account status.</p><div class="buttons"><button class="primary" data-command="my-account">My Account</button></div>`
      : state.accountState === "missing"
        ? `<h2>Your account needs attention</h2><p>You’re signed in, but the EditorLM account record was not found. Retry, or contact the beta owner.</p><div class="buttons">${accountAction}</div>`
      : state.accountState === "unavailable" || state.accountState === "unconfigured"
        ? `<h2>We couldn’t connect to EditorLM</h2><p>Check your internet connection. If this continues, contact EditorLM support.</p><div class="buttons">${accountAction}</div>`
        : state.signInEmail
          ? `<h2>Check your email</h2>
            <div class="notice"><p>We sent a sign-in link to <strong>${escapeHtml(state.signInEmail)}</strong>.</p>
            <p>Open the email and click its confirmation link. Allow the browser to return you to VS Code.</p></div>
            <p class="status">Keep this window open.</p><details${state.signInForm?.busy || state.signInForm?.error ? " open" : ""}><summary>Email hasn’t arrived?</summary><p>Check Spam or Junk and make sure the address is correct.</p>${accountAction}</details>`
          : `<h2>Sign in to get started</h2><p>Enter your email and we’ll send you a sign-in link. No password to remember.</p>${accountAction}`
    : !state.workspaceOpen
      ? `<h2>Let’s set up your project</h2><p>Choose your languages and AI assistant, then a folder for your documents.</p>
        <div class="buttons"><button class="primary" data-command="open-setup">Continue setup</button></div>`
      : !state.initialized
        ? `<h2>Set up this folder</h2><p>Choose your languages and AI assistant for this project.</p>
          <div class="buttons"><button class="primary" data-command="open-setup">Continue setup</button></div>`
        : '<div class="agent-direction">Ask the agent how to continue</div>';
  return `<!DOCTYPE html>
<html lang="en">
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
    .steps { font-size: 15px; line-height: 1.6; padding-left: 24px; }
    .consent { display: block; font-size: 14px; line-height: 1.45; margin: 12px 0; }
    .status { color: var(--vscode-descriptionForeground); }
    details { margin-top: 24px; } summary { cursor: pointer; color: var(--vscode-textLink-foreground,#70baff); padding: 8px 0; }
    strong { overflow-wrap:anywhere; } :focus-visible { outline:2px solid var(--vscode-focusBorder,#70baff); outline-offset:3px; }
    @media(max-width:520px) { main { padding:28px 18px; } h1 { font-size:27px; } }
    .success { color: var(--vscode-testing-iconPassed); font-weight: 600; }
    .agent-direction { background: var(--vscode-button-background); border-radius: 8px; color: var(--vscode-button-foreground); font-size: 34px; font-weight: 800; line-height: 1.2; margin-top: 34px; padding: 28px; text-align: center; }
    code { color: var(--vscode-textPreformat-foreground); }
    button { background: var(--vscode-button-secondaryBackground); border: 0; border-radius: 3px; color: var(--vscode-button-secondaryForeground); cursor: pointer; font: inherit; padding: 9px 14px; }
    button:hover { background: var(--vscode-button-secondaryHoverBackground); }
    button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    button.primary:hover { background: var(--vscode-button-hoverBackground); }
    button:disabled { cursor: default; opacity: .55; }
    ${signInFormStyles}
  </style>
</head>
<body>
  <main>
    <h1>Welcome to EditorLM</h1>
    <p class="lead">Write with confidence, using your own documents.</p>
    ${currentStep}
    ${!["signed-out", "unconfigured"].includes(state.accountState) ? `<p><button data-command="sign-out">${state.interfaceLocale === "he" ? "התנתק או החלף חשבון" : "Sign out or change account"}</button></p>` : ""}
  </main>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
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
