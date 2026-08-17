import type { SourceInventory } from "../sources/sourceDiscovery.js";
import type { BasicProcessingSummary } from "../sources/basicProcessing.js";

export type PanelAction = "initialize" | "process";

export interface EditorLmPanelState {
  initialized: boolean;
  nextMessage: string;
  primaryAction?: PanelAction;
  codexPrompt?: string;
  sourceInventory?: SourceInventory;
  basicProcessing?: BasicProcessingSummary;
  selectedSourcePaths?: readonly string[];
}

export function getEditorLmPanelHtml(state: EditorLmPanelState): string {
  const action = state.primaryAction ? getActionButton(state.primaryAction) : "";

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
    .codex-setup { background: var(--vscode-editorWarning-background); border-left: 3px solid var(--vscode-editorWarning-foreground); border-radius: 4px; color: var(--vscode-foreground); font-size: 13px; line-height: 1.45; margin: 0 0 14px; padding: 10px; }
    .codex-setup p { margin: 0 0 6px; }
    .codex-setup p:last-child { margin-bottom: 0; }
    .source-status { color: var(--vscode-descriptionForeground); font-size: 12px; line-height: 1.5; margin: 0 0 12px; }
    .warning { border-left: 3px solid var(--vscode-editorWarning-foreground); color: var(--vscode-editorWarning-foreground); font-size: 12px; line-height: 1.45; margin: 0 0 14px; padding: 8px 10px; }
    .warning strong { color: var(--vscode-editorWarning-foreground); }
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
    <p class="next">${escapeHtml(state.nextMessage)}</p>
    ${!state.initialized ? '<div class="codex-setup"><p><strong>Before initializing, check the Codex panel on the right.</strong></p><p>If it shows Codex first-time setup, click <strong>Next</strong> and then <strong>Sign In</strong> with your ChatGPT account. Complete Codex setup there, then return here to initialize the project.</p></div>' : ""}
    ${state.codexPrompt ? `<div class="prompt"><p>In the Codex chat, type:</p><code>${escapeHtml(state.codexPrompt)}</code></div>` : ""}
    ${state.sourceInventory ? getSourceInventoryHtml(state.sourceInventory, state.basicProcessing) : ""}
    ${state.selectedSourcePaths ? getSelectionPreviewHtml(state.selectedSourcePaths) : ""}
    ${action}
  </main>
  <script>
    const vscode = acquireVsCodeApi();
    document.querySelectorAll('button[data-command]').forEach((button) => {
      button.addEventListener('click', () => vscode.postMessage({ command: button.dataset.command }));
    });
  </script>
</body>
</html>`;
}

function getSourceInventoryHtml(
  inventory: SourceInventory,
  basicProcessing?: BasicProcessingSummary,
): string {
  const sourceLabel = `${inventory.unprocessed.length} detected source${inventory.unprocessed.length === 1 ? "" : "s"} in <code>sources</code>`;
  const unsupportedLabel = `${inventory.unsupported.length} unsupported file${inventory.unsupported.length === 1 ? "" : "s"}`;
  const basicLines = basicProcessing
    ? `<br>${basicProcessing.locallyPrepared} locally prepared text source${basicProcessing.locallyPrepared === 1 ? "" : "s"}<br>${basicProcessing.awaitingAi} source${basicProcessing.awaitingAi === 1 ? "" : "s"} awaiting AI processing${basicProcessing.failed > 0 ? `<br>${basicProcessing.failed} local processing failure${basicProcessing.failed === 1 ? "" : "s"}` : ""}`
    : "";
  const summary = `<p class="source-status">${sourceLabel}${basicLines}<br>${unsupportedLabel}</p>`;

  if (inventory.needsPlacementReview.length === 0) {
    return summary;
  }

  return `${summary}<div class="warning"><strong>Possible source outside <code>sources</code></strong><br>These files will not be included in Source Processing. Move them yourself, or ask Codex to propose the move.<ul class="paths">${getPathItems(inventory.needsPlacementReview.map((source) => source.path))}</ul></div>`;
}

function getSelectionPreviewHtml(paths: readonly string[]): string {
  if (paths.length === 0) {
    return '<p class="source-status">No supported source files match the selected scope.</p>';
  }
  return `<div class="prompt"><p>${paths.length} source${paths.length === 1 ? "" : "s"} selected for a future processing run:</p><ul class="paths">${getPathItems(paths)}</ul></div>`;
}

function getPathItems(paths: readonly string[]): string {
  return paths.map((path) => `<li><code>${escapeHtml(path)}</code></li>`).join("");
}

function getActionButton(action: PanelAction): string {
  if (action === "initialize") {
    return '<button class="primary" data-command="initialize">Initialize EditorLM Project</button>';
  }

  return '<button class="primary" data-command="process">Process Sources</button>';
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
  })[character] ?? character);
}
