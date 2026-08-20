import type { SourceInventory } from "../sources/sourceDiscovery.js";
import type { BasicProcessingSummary } from "../sources/basicProcessing.js";
import type { EditorLmAccountState } from "../gateway/accountService.js";

export type PanelAction = "open-folder" | "open-setup" | "set-conversation" | "set-artifact" | "create-project" | "copy-prompt" | "restore-workflow-defaults" | "start-sign-in";

export interface SetupLanguages {
  conversation: "English" | "Hebrew";
  artifact: "English" | "Hebrew";
}

export interface EditorLmPanelState {
  initialized: boolean;
  accountState?: EditorLmAccountState;
  accountStatusError?: string;
  signInEmail?: string;
  nextMessage: string;
  primaryAction?: PanelAction;
  setupLanguages?: SetupLanguages;
  codexPrompt?: string;
  sourceInventory?: SourceInventory;
  basicProcessing?: BasicProcessingSummary;
}

export function getEditorLmPanelHtml(state: EditorLmPanelState): string {
  const accountState = state.accountState ?? "active";
  const setupAllowed = accountState === "active";
  const action = state.setupLanguages
    ? getSetupHtml(state.setupLanguages)
    : state.primaryAction && setupAllowed ? getActionButton(state.primaryAction) : getAccountAction(accountState, state.initialized, state.signInEmail);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { color: var(--vscode-foreground); font-family: var(--vscode-font-family); margin: 0; }
    main { padding: 14px; }
    .status { color: var(--vscode-descriptionForeground); font-size: 12px; margin: 0 0 10px; text-transform: uppercase; }
    .next { font-size: 13px; line-height: 1.45; margin: 0 0 14px; }
    .prompt { background: var(--vscode-textBlockQuote-background); border-radius: 4px; font-size: 13px; line-height: 1.45; margin: 0 0 14px; padding: 10px; }
    .prompt p { margin: 0 0 6px; }
    .prompt-line { align-items: center; display: flex; gap: 8px; }
    .copy-prompt { background: transparent; color: var(--vscode-icon-foreground); flex: 0 0 auto; padding: 3px; width: auto; }
    .copy-prompt:hover { background: var(--vscode-toolbar-hoverBackground); }
    .copy-prompt svg { display: block; fill: currentColor; height: 16px; width: 16px; }
    .source-status { color: var(--vscode-descriptionForeground); font-size: 12px; line-height: 1.5; margin: 0 0 12px; }
    .warning { border-left: 3px solid var(--vscode-editorWarning-foreground); color: var(--vscode-editorWarning-foreground); font-size: 12px; line-height: 1.45; margin: 0 0 14px; padding: 8px 10px; }
    .warning strong { color: var(--vscode-editorWarning-foreground); }
    .setup-group { margin: 0 0 16px; }
    .settings { border-top: 1px solid var(--vscode-widget-border); margin-top: 18px; padding-top: 12px; }
    .settings .status { margin-bottom: 7px; }
    .setup-group p { font-size: 13px; font-weight: 600; margin: 0 0 7px; }
    .choices { display: flex; gap: 7px; }
    .choice { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); width: auto; }
    .choice.selected { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .paths { margin: 6px 0 0; padding-left: 18px; }
    .paths li { margin: 2px 0; overflow-wrap: anywhere; }
    code { color: var(--vscode-textPreformat-foreground); font-family: var(--vscode-editor-font-family); }
    button { background: var(--vscode-button-background); border: 0; border-radius: 3px; color: var(--vscode-button-foreground); cursor: pointer; font: inherit; padding: 8px 10px; text-align: left; width: 100%; }
    button:hover { background: var(--vscode-button-hoverBackground); }
  </style>
</head>
<body>
  <main>
    <p class="status">Project: ${state.initialized ? "initialized" : "not initialized"}</p>
    ${getAccountStatusHtml(accountState, state.accountStatusError)}
    ${state.signInEmail ? `<div class="prompt"><p><strong>Check your email.</strong></p><p>We sent an EditorLM sign-in link to <code>${escapeHtml(state.signInEmail)}</code>. Open it in this device's browser to return to VS Code.</p></div>` : ""}
    ${setupAllowed && !state.codexPrompt ? `<p class="next">${escapeHtml(state.nextMessage)}</p>` : ""}
    ${action}
    ${setupAllowed && state.codexPrompt ? getCodexPromptHtml(state.codexPrompt) : ""}
    ${setupAllowed && state.sourceInventory ? getSourceInventoryHtml(state.sourceInventory, state.basicProcessing) : ""}
    ${setupAllowed && state.initialized ? '<div class="prompt"><p><strong>Continue with Codex.</strong> Codex will explain the next step at the end of each response. You may always ask it to work on a specific source, folder, or artifact.</p></div>' : ""}
    ${setupAllowed && state.initialized ? '<section class="settings"><p class="status">EditorLM Settings</p><button class="choice" data-command="restore-workflow-defaults">Restore EditorLM Workflow Defaults</button></section>' : ""}
  </main>
  <script>
    const vscode = acquireVsCodeApi();
    document.querySelectorAll('button[data-command]').forEach((button) => {
      button.addEventListener('click', () => vscode.postMessage({ command: button.dataset.command, language: button.dataset.language, text: button.dataset.text }));
    });
  </script>
</body>
</html>`;
}

function getAccountStatusHtml(accountState: EditorLmAccountState, statusError?: string): string {
  if (accountState === "active") return "";
  const message = accountState === "unconfigured"
    ? "EditorLM account service is not configured."
    : accountState === "pending"
      ? "Your EditorLM account is waiting for a beta invitation."
      : accountState === "unavailable"
        ? `EditorLM could not verify your account status.${statusError ? ` ${statusError}` : ""}`
        : "Sign in to your EditorLM account before project setup.";
  return `<p class="warning"><strong>EditorLM account</strong><br>${message}</p>`;
}

function getAccountAction(accountState: EditorLmAccountState, _initialized: boolean, signInEmail?: string): string {
  if (accountState !== "signed-out" && accountState !== "unavailable") return "";
  const label = accountState === "unavailable"
    ? "Sign In Again to EditorLM"
    : signInEmail ? "Send Another Sign-In Link" : "Sign In to EditorLM";
  return `<button class="primary" data-command="start-sign-in">${label}</button>`;
}

function getActionButton(action: PanelAction): string {
  if (action === "open-folder") return '<button class="primary" data-command="open-folder">Open or Create Project Folder</button>';
  return action === "open-setup"
    ? '<button class="primary" data-command="open-setup">Set Up EditorLM Project</button>'
    : "";
}

function getSetupHtml(languages: SetupLanguages): string {
  return `<section class="prompt"><p><strong>Project setup</strong></p>
    ${getLanguageChoices("Conversation language", "set-conversation", languages.conversation)}
    ${getLanguageChoices("Artifact language", "set-artifact", languages.artifact)}
    <button class="primary" data-command="create-project">Create EditorLM Project</button>
  </section>`;
}

function getCodexPromptHtml(prompt: string): string {
  const escapedPrompt = escapeHtml(prompt);
  return `<div class="prompt"><p>In the Codex chat, type:</p><div class="prompt-line"><code>${escapedPrompt}</code><button class="copy-prompt" data-command="copy-prompt" data-text="${escapedPrompt}" aria-label="Copy ${escapedPrompt}" title="Copy to clipboard"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 1.5A1.5 1.5 0 0 0 3.5 3v8A1.5 1.5 0 0 0 5 12.5h1v-1H5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5h6a.5.5 0 0 1 .5.5v1h1V3A1.5 1.5 0 0 0 11 1.5H5Z"/><path d="M8 5.5A1.5 1.5 0 0 0 6.5 7v6A1.5 1.5 0 0 0 8 14.5h5a1.5 1.5 0 0 0 1.5-1.5V7A1.5 1.5 0 0 0 13 5.5H8Zm-.5 1.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 .5.5v6a.5.5 0 0 1-.5.5H8a.5.5 0 0 1-.5-.5V7Z"/></svg></button></div></div>`;
}

function getLanguageChoices(
  label: string,
  command: "set-conversation" | "set-artifact",
  selected: SetupLanguages["conversation"],
): string {
  return `<div class="setup-group"><p>${label}</p><div class="choices">${(["English", "Hebrew"] as const)
    .map((language) => `<button class="choice${language === selected ? " selected" : ""}" data-command="${command}" data-language="${language}">${language}</button>`)
    .join("")}</div></div>`;
}

function getSourceInventoryHtml(
  inventory: SourceInventory,
  basicProcessing?: BasicProcessingSummary,
): string {
  const sourceLabel = `${inventory.unprocessed.length} detected source${inventory.unprocessed.length === 1 ? "" : "s"} in <code>sources</code>`;
  const unsupportedLabel = `${inventory.unsupported.length} unsupported file${inventory.unsupported.length === 1 ? "" : "s"}`;
  const basicLines = basicProcessing
    ? `<br>${basicProcessing.locallyPrepared} locally registered source${basicProcessing.locallyPrepared === 1 ? "" : "s"}<br>${basicProcessing.awaitingAi} source${basicProcessing.awaitingAi === 1 ? "" : "s"} awaiting local registration${basicProcessing.failed > 0 ? `<br>${basicProcessing.failed} local registration failure${basicProcessing.failed === 1 ? "" : "s"}` : ""}`
    : "";
  const summary = `<p class="source-status">${sourceLabel}${basicLines}<br>${unsupportedLabel}</p>`;

  if (inventory.needsPlacementReview.length === 0) {
    return summary;
  }

  return `${summary}<div class="warning"><strong>Possible source outside <code>sources</code></strong><br>These files will not be included in Source Processing. Move them yourself, or ask Codex to propose the move.<ul class="paths">${getPathItems(inventory.needsPlacementReview.map((source) => source.path))}</ul></div>`;
}

function getPathItems(paths: readonly string[]): string {
  return paths.map((path) => `<li><code>${escapeHtml(path)}</code></li>`).join("");
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
  })[character] ?? character);
}
