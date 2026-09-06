import { randomBytes } from "node:crypto";

import type { SourceInventory } from "../sources/sourceDiscovery.js";
import type { BasicProcessingSummary } from "../sources/basicProcessing.js";
import type { EditorLmAccountState } from "../gateway/accountService.js";
import type { EditorLmAccountDisplay } from "../gateway/accountSnapshot.js";
import { getSignInFormHtml, getSignInFormScript, signInFormStyles, type SignInFormState } from "./signInForm.js";
export type PanelAction = "open-setup" | "open-welcome" | "start-sign-in" | "sign-in-email-changed" | "sign-out" | "my-account" | "refresh-account";

export interface EditorLmPanelState {
  initialized: boolean;
  usageConsentAccepted?: boolean;
  accountState?: EditorLmAccountState;
  accountStatusError?: string;
  accountDisplay?: EditorLmAccountDisplay;
  signInEmail?: string;
  signInForm?: SignInFormState;
  interfaceLocale?: string;
  primaryAction?: PanelAction;
  sourceInventory?: SourceInventory;
  basicProcessing?: BasicProcessingSummary;
}

export function getEditorLmPanelHtml(state: EditorLmPanelState): string {
  const nonce = randomBytes(16).toString("base64");
  const usageConsentAccepted = state.usageConsentAccepted ?? true;
  const accountState = state.accountState ?? "active";
  const setupAllowed = accountState === "active";
  const snapshotExpiry = state.accountDisplay?.snapshot && !state.accountDisplay.stale
    ? Date.parse(state.accountDisplay.snapshot.expiresAt) : NaN;
  const refreshDelay = Number.isFinite(snapshotExpiry) ? Math.max(1, Math.min(300_001, snapshotExpiry - Date.now() + 1)) : undefined;
  const action = !usageConsentAccepted
    ? '<button class="primary" data-command="open-welcome">Review Usage Terms</button>'
    : state.primaryAction && setupAllowed
      ? getActionButton(state.primaryAction)
      : getAccountAction(accountState, { sentEmail: state.signInEmail, ...state.signInForm }, state.interfaceLocale);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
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
    .account-balance { border-top: 1px solid var(--vscode-widget-border); margin: 12px 0; padding-top: 12px; }
    .account-balance p { margin: 5px 0; }
    .account-balance strong { font-size: 22px; overflow-wrap: anywhere; }
    .account-balance details, .account-options { font-size: 12px; margin: 10px 0; }
    summary { cursor: pointer; padding: 4px 0; }
    .account-options button { margin-top: 8px; }
    .account-time { font-size: 11px; color: var(--vscode-descriptionForeground); }
    :focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 3px; }
    ${signInFormStyles}
  </style>
</head>
<body>
  <main>
    <p class="status">Project: ${state.initialized ? "initialized" : "not initialized"}</p>
    ${getAccountStatusHtml(accountState, state.accountStatusError)}
    ${state.signInEmail ? `<div class="notice"><p><strong>Check your email to finish registration.</strong></p><p>EditorLM sent a confirmation link to <code>${escapeHtml(state.signInEmail)}</code>.</p><p>Open the email, click the link, and allow the browser to return to VS Code. Keep VS Code open. If it does not arrive, check Spam or Junk.</p></div>` : ""}
    ${action}
    ${state.initialized && usageConsentAccepted ? '<div class="agent-direction">Ask the agent how to continue</div>' : ""}
    ${getAccountBalanceHtml(state.accountDisplay)}
    ${!["signed-out", "unconfigured"].includes(accountState) ? `<button data-command="my-account">My Account</button><p><button data-command="sign-out">${state.interfaceLocale === "he" ? "התנתק או החלף חשבון" : "Sign out or change account"}</button></p><details class="account-options"><summary>Account options</summary><button data-command="refresh-account">Refresh balance</button></details>` : ""}
    ${state.initialized && state.sourceInventory ? getSourceInventoryHtml(state.sourceInventory, state.basicProcessing) : ""}
  </main>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    ${getSignInFormScript(state.interfaceLocale)}
    ${refreshDelay === undefined ? "" : `setTimeout(() => vscode.postMessage({ command: 'refresh-account' }), ${refreshDelay});`}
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
    : accountState === "invited"
      ? "Your account is awaiting activation. Contact the beta owner."
      : accountState === "suspended"
        ? "Your account is paused. Your tokens and local files are kept. Open My Account or contact the beta owner."
      : accountState === "closing"
        ? "Your account is closing. New service work is disabled. Open My Account to check its progress."
      : accountState === "deleted"
        ? "Your account is closed. Your local project files are unchanged."
      : accountState === "missing"
        ? "You are signed in, but your EditorLM account record was not found. Retry, or contact the beta owner."
      : accountState === "unavailable"
        ? `EditorLM could not verify your account status.${statusError ? ` ${accountStatusDetail(statusError)}` : ""}`
        : "Sign in to your EditorLM account.";
  return `<p class="warning"><strong>EditorLM account</strong><br>${escapeHtml(message)}</p>`;
}

function accountStatusDetail(error: string): string {
  if (error === "editorlm_account_refresh_busy") return "Another VS Code window is refreshing it; wait briefly and retry.";
  if (error === "editorlm_account_refresh_timeout") return "The refresh timed out; check the connection and retry.";
  if (error === "editorlm_account_configuration_invalid" || error === "editorlm_account_response_invalid") return "Please retry. If this continues, contact the beta owner.";
  return "Check your connection and retry.";
}

function getAccountAction(accountState: EditorLmAccountState, signInForm: SignInFormState, locale?: string): string {
  if (accountState === "unavailable" || accountState === "missing") return '<button class="primary" data-command="refresh-account">Retry connection</button>';
  if (accountState !== "signed-out") return "";
  return getSignInFormHtml("start-sign-in", signInForm, locale);
}

function getAccountBalanceHtml(display?: EditorLmAccountDisplay): string {
  if (!display || display.state === "signed-out" || display.state === "unconfigured") return "";
  const snapshot = display.snapshot;
  if (!snapshot) return '<p class="account-time">Embedding balance unavailable. Open My Account or retry.</p>';
  const available = snapshot.allowanceTokens - snapshot.usedTokens - snapshot.reservedTokens;
  const updated = escapeHtml(new Date(snapshot.fetchedAt).toLocaleString());
  return `<section class="account-balance" aria-label="Embedding tokens">
    ${display.stale ? '<p class="warning">Last known balance — not refreshed.</p>' : ""}
    <p>Available embedding tokens</p><strong>${available.toLocaleString("en-US")}</strong>
    <details><summary>Balance details</summary>
      <p>Used: ${snapshot.usedTokens.toLocaleString("en-US")}</p>
      <p>Reserved for work in progress: ${snapshot.reservedTokens.toLocaleString("en-US")}</p>
      <p class="account-time">Updated: ${updated}</p>
    </details>
    ${display.stale ? `<p class="account-time">Last updated: ${updated}</p>` : ""}
    ${!display.stale && display.state === "active" && available === 0 ? '<p class="notice">No embedding tokens available. Open My Account to request more. Running out of tokens does not disable managed skills.</p>' : ""}
  </section>`;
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
