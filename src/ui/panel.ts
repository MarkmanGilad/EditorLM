import { randomBytes } from "node:crypto";

import type { SourceInventory } from "../sources/sourceDiscovery.js";
import type { BasicProcessingSummary } from "../sources/basicProcessing.js";
import type { EditorLmAccountState } from "../gateway/accountService.js";
export type PanelAction = "open-setup" | "open-welcome" | "start-sign-in" | "sign-out";

export interface EditorLmPanelState {
  initialized: boolean;
  usageConsentAccepted?: boolean;
  accountState?: EditorLmAccountState;
  accountStatusError?: string;
  signInEmail?: string;
  primaryAction?: PanelAction;
  sourceInventory?: SourceInventory;
  basicProcessing?: BasicProcessingSummary;
}

export function getEditorLmPanelHtml(state: EditorLmPanelState): string {
  const nonce = randomBytes(16).toString("base64");
  const usageConsentAccepted = state.usageConsentAccepted ?? true;
  const accountState = state.accountState ?? "active";
  const setupAllowed = accountState === "active";
  const action = !usageConsentAccepted
    ? '<button class="primary" data-command="open-welcome">Review Usage Terms</button>'
    : state.primaryAction && setupAllowed
      ? getActionButton(state.primaryAction)
      : getAccountAction(accountState, state.signInEmail);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <style nonce="${nonce}">
    body { color: var(--vscode-foreground); font-family: var(--vscode-font-family); margin: 0; }
    main { padding: 14px; }
    .status { color: var(--vscode-descriptionForeground); font-size: 12px; margin: 0 0 8px; text-transform: uppercase; }
    .account-active { color: var(--vscode-testing-iconPassed); }
    .agent-direction { background: var(--vscode-button-background); border-radius: 6px; color: var(--vscode-button-foreground); font-size: 26px; font-weight: 800; line-height: 1.2; margin: 16px 0; padding: 20px 14px; text-align: center; }
    .notice { background: var(--vscode-textBlockQuote-background); border-radius: 4px; font-size: 13px; line-height: 1.45; margin: 0 0 14px; padding: 10px; }
    .notice p { margin: 0 0 6px; }
    .warning { border-left: 3px solid var(--vscode-editorWarning-foreground); color: var(--vscode-editorWarning-foreground); font-size: 12px; line-height: 1.45; margin: 0 0 14px; padding: 8px 10px; }
    .metrics { border-top: 1px solid var(--vscode-widget-border); margin-top: 14px; padding-top: 10px; }
    .metric { align-items: baseline; display: flex; font-size: 13px; gap: 8px; justify-content: space-between; margin: 7px 0; }
    .metric span { color: var(--vscode-descriptionForeground); }
    .metric strong { font-size: 15px; }
    code { color: var(--vscode-textPreformat-foreground); font-family: var(--vscode-editor-font-family); }
    button { background: var(--vscode-button-background); border: 0; border-radius: 3px; color: var(--vscode-button-foreground); cursor: pointer; font: inherit; padding: 8px 10px; text-align: left; width: 100%; }
    button:hover { background: var(--vscode-button-hoverBackground); }
  </style>
</head>
<body>
  <main>
    <p class="status">Project: ${state.initialized ? "initialized" : "not initialized"}</p>
    ${getAccountStatusHtml(accountState, state.accountStatusError)}
    ${accountState === "active" ? '<button data-command="sign-out">Sign Out or Change Account</button>' : ""}
    ${state.signInEmail ? `<div class="notice"><p><strong>Check your email to finish registration.</strong></p><p>EditorLM sent a confirmation link to <code>${escapeHtml(state.signInEmail)}</code>.</p><p>Open the email, click the link, and allow the browser to return to VS Code. Keep VS Code open. If it does not arrive, check Spam or Junk.</p></div>` : ""}
    ${action}
    ${state.initialized && usageConsentAccepted ? '<div class="agent-direction">Ask the agent how to continue</div>' : ""}
    ${state.initialized && state.sourceInventory ? getSourceInventoryHtml(state.sourceInventory, state.basicProcessing) : ""}
  </main>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.querySelectorAll('button[data-command]').forEach((button) => {
      button.addEventListener('click', () => vscode.postMessage({ command: button.dataset.command, language: button.dataset.language }));
    });
  </script>
</body>
</html>`;
}

function getAccountStatusHtml(accountState: EditorLmAccountState, statusError?: string): string {
  if (accountState === "active") {
    return '<p class="status account-active">EditorLM account: registered</p>';
  }
  const message = accountState === "unconfigured"
    ? "EditorLM account service is not configured."
    : accountState === "pending"
      ? "Your EditorLM account is waiting for a beta invitation."
      : accountState === "unavailable"
        ? `EditorLM could not verify your account status.${statusError ? ` ${accountStatusDetail(statusError)}` : ""}`
        : "Sign in to your EditorLM account.";
  return `<p class="warning"><strong>EditorLM account</strong><br>${escapeHtml(message)}</p>`;
}

function accountStatusDetail(error: string): string {
  if (error === "editorlm_account_refresh_busy") return "Another VS Code window is refreshing it; wait briefly and retry.";
  if (error === "editorlm_account_refresh_timeout") return "The refresh timed out; check the connection and retry.";
  return error;
}

function getAccountAction(accountState: EditorLmAccountState, signInEmail?: string): string {
  if (accountState !== "signed-out" && accountState !== "unavailable") return "";
  const label = accountState === "unavailable"
    ? "Sign In Again to EditorLM"
    : signInEmail ? "Send Another Registration Email" : "Register or Sign In to EditorLM";
  return `<button class="primary" data-command="start-sign-in">${label}</button>`;
}

function getActionButton(action: PanelAction): string {
  if (action === "open-welcome") return '<button class="primary" data-command="open-welcome">Review Usage Terms</button>';
  return action === "open-setup"
    ? '<button class="primary" data-command="open-setup">Choose Languages and Agents</button>'
    : "";
}

function getSourceInventoryHtml(
  inventory: SourceInventory,
  basicProcessing?: BasicProcessingSummary,
): string {
  const registered = basicProcessing?.registered ?? 0;
  const pending = basicProcessing?.pendingRegistration ?? inventory.unprocessed.length;
  const failed = basicProcessing?.failed ?? 0;
  return `<section class="metrics">
    <p class="status">File registration</p>
    ${getMetric("Source files", inventory.unprocessed.length)}
    ${getMetric("Registered", registered)}
    ${getMetric("Pending registration", pending)}
    ${getMetric("Registration failures", failed)}
    ${getMetric("Unsupported files", inventory.unsupported.length)}
    ${getMetric("Possible files outside <code>sources</code>", inventory.needsPlacementReview.length)}
    ${getMetric("Excluded files", inventory.excludedCount)}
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
