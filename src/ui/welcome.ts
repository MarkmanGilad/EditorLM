import { randomBytes } from "node:crypto";

import type { EditorLmAccountState } from "../gateway/accountService.js";

export interface WelcomeState {
  workspaceOpen: boolean;
  initialized: boolean;
  accountState: EditorLmAccountState;
  usageConsentAccepted?: boolean;
  setupInProgress?: boolean;
  signInEmail?: string;
}

export const welcomeStartupDelayMs = 750;

export function shouldShowWelcome(state: WelcomeState): boolean {
  return !state.initialized || state.usageConsentAccepted === false;
}

export function getWelcomeHtml(state: WelcomeState): string {
  const nonce = randomBytes(16).toString("base64");
  const usageConsentAccepted = state.usageConsentAccepted ?? true;
  const accountReady = state.accountState === "active";
  const accountAction = state.accountState === "signed-out" || state.accountState === "unavailable"
    ? `<button class="primary" data-command="editorlm-sign-in">${state.signInEmail ? "Send Another Registration Email" : "Register or Sign In to EditorLM"}</button>`
    : state.accountState === "pending"
      ? '<p class="status">Signed in. Your EditorLM beta invitation is still required.</p>'
      : accountReady
        ? '<p class="success">EditorLM account registered.</p>'
        : '<p class="status">EditorLM account service is unavailable.</p>';
  const currentStep = !usageConsentAccepted
    ? `<h2>Before you continue</h2>
      <p>Confirm both usage conditions. This also registers and allows EditorLM's five local Codex tools so they can run without repeated prompts. You can remove them later. This does not authorize a future token purchase.</p>
      <label class="consent"><input id="chatgpt-consent" type="checkbox"> Codex uses my ChatGPT account and is subject to my ChatGPT plan and usage limits.</label>
      <label class="consent"><input id="editorlm-token-consent" type="checkbox"> Embeddings and semantic search consume EditorLM tokens; any applicable token charges are paid to EditorLM under my EditorLM plan.</label>
      <div class="buttons"><button class="primary" data-command="accept-usage-consent" disabled>Accept and Continue</button></div>`
    : !accountReady
    ? state.signInEmail
      ? `<h2>Check your email to finish registration</h2>
        <div class="notice"><p>EditorLM sent a registration link to <code>${escapeHtml(state.signInEmail)}</code>.</p>
        <ol class="steps"><li>Wait for the EditorLM email to arrive.</li><li>Open the email and click its confirmation link.</li><li>Allow the browser to return you to VS Code. Keep this window open until EditorLM confirms that the account is registered.</li></ol>
        <p>If the message does not arrive, check Spam or Junk, verify the address, then send another registration email.</p></div>
        <div class="buttons">${accountAction}</div>`
      : `<h2>Register your EditorLM account</h2>
        <p>Registration uses a secure email confirmation link:</p>
        <ol class="steps"><li>Click <strong>Register or Sign In to EditorLM</strong> and enter your email address.</li><li>Wait for the EditorLM email to arrive.</li><li>Open the email and click its confirmation link.</li><li>Allow the browser to return you to VS Code to complete registration.</li></ol>
        <p class="status">Keep VS Code open. If the email does not arrive, check Spam or Junk before requesting another link.</p>
        <div class="buttons">${accountAction}</div>`
    : !state.workspaceOpen
      ? `<h2>Choose your project folder</h2><p>Open an existing folder or create a new one.</p>
        <div class="buttons"><button class="primary" data-command="open-folder">Open or Create Project Folder</button></div>`
      : !state.initialized && state.setupInProgress
        ? `<h2>Choose project languages</h2><p>The EditorLM panel opens automatically on the left. Choose the conversation and artifact languages there, then click <strong>Create EditorLM Project</strong>. If the panel is hidden, click the EditorLM icon in the Activity Bar.</p>`
      : !state.initialized
        ? `<h2>Set up this folder</h2><p>Create the local EditorLM environment and register files already present under <code>sources/</code>.</p>
          <div class="buttons"><button class="primary" data-command="open-setup">Set Up EditorLM Project</button></div>`
        : '<div class="agent-direction">Ask the agent how to continue</div>';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <style nonce="${nonce}">
    body { color: var(--vscode-foreground); font-family: var(--vscode-font-family); margin: 0; }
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
    .success { color: var(--vscode-testing-iconPassed); font-weight: 600; }
    .agent-direction { background: var(--vscode-button-background); border-radius: 8px; color: var(--vscode-button-foreground); font-size: 34px; font-weight: 800; line-height: 1.2; margin-top: 34px; padding: 28px; text-align: center; }
    code { color: var(--vscode-textPreformat-foreground); }
    button { background: var(--vscode-button-secondaryBackground); border: 0; border-radius: 3px; color: var(--vscode-button-secondaryForeground); cursor: pointer; font: inherit; padding: 9px 14px; }
    button:hover { background: var(--vscode-button-secondaryHoverBackground); }
    button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    button.primary:hover { background: var(--vscode-button-hoverBackground); }
    button:disabled { cursor: default; opacity: .55; }
  </style>
</head>
<body>
  <main>
    <h1>Welcome to EditorLM</h1>
    <p class="lead">Register the account, initialize the folder, and register local source files.</p>
    <p class="status">Codex needs its own sign-in too: if it asks, complete Next and Sign In in Codex's own panel.</p>
    ${currentStep}
  </main>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const chatGptConsent = document.getElementById('chatgpt-consent');
    const tokenConsent = document.getElementById('editorlm-token-consent');
    const consentButton = document.querySelector('button[data-command="accept-usage-consent"]');
    const updateConsentButton = () => {
      if (consentButton) consentButton.disabled = !(chatGptConsent?.checked && tokenConsent?.checked);
    };
    chatGptConsent?.addEventListener('change', updateConsentButton);
    tokenConsent?.addEventListener('change', updateConsentButton);
    document.querySelectorAll('button[data-command]').forEach((button) => {
      button.addEventListener('click', () => vscode.postMessage({
        command: button.dataset.command,
        chatGptAccountAccepted: chatGptConsent?.checked === true,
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
