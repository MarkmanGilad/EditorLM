export type PanelAction = "initialize" | "process";

export interface EditorLmPanelState {
  initialized: boolean;
  nextMessage: string;
  primaryAction?: PanelAction;
  codexPrompt?: string;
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
    code { color: var(--vscode-textPreformat-foreground); font-family: var(--vscode-editor-font-family); }
    button { background: var(--vscode-button-background); border: 0; border-radius: 3px; color: var(--vscode-button-foreground); cursor: pointer; font: inherit; padding: 8px 10px; text-align: left; width: 100%; }
    button:hover { background: var(--vscode-button-hoverBackground); }
  </style>
</head>
<body>
  <main>
    <p class="status">Project: ${state.initialized ? "initialized" : "not initialized"}</p>
    <p class="next">${escapeHtml(state.nextMessage)}</p>
    ${state.codexPrompt ? `<div class="prompt"><p>In the Codex chat, type:</p><code>${escapeHtml(state.codexPrompt)}</code></div>` : ""}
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
