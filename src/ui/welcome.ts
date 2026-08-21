import type { EditorLmAccountState } from "../gateway/accountService.js";

export interface WelcomeState {
  workspaceOpen: boolean;
  initialized: boolean;
  accountState: EditorLmAccountState;
  setupInProgress?: boolean;
}

export const welcomeStartupDelayMs = 750;

export function shouldShowWelcome(state: WelcomeState): boolean {
  return !state.initialized;
}

export function getWelcomeHtml(state: WelcomeState): string {
  const accountReady = state.accountState === "active";
  const accountAction = state.accountState === "signed-out" || state.accountState === "unavailable"
    ? '<button class="primary" data-command="editorlm-sign-in">Sign In to EditorLM</button>'
    : state.accountState === "pending"
      ? '<p class="status">Signed in. Your EditorLM beta invitation is still required.</p>'
      : accountReady
        ? '<p class="success">EditorLM account registered.</p>'
        : '<p class="status">EditorLM account service is unavailable.</p>';
  const currentStep = !accountReady
    ? `<h2>Connect your EditorLM account</h2><p>Register or verify the EditorLM account used by this installation.</p><div class="buttons">${accountAction}</div>`
    : !state.workspaceOpen
      ? `<h2>Choose your project folder</h2><p>Open an existing folder or create a new one.</p>
        <div class="buttons"><button class="primary" data-command="open-folder">Open or Create Project Folder</button></div>`
      : !state.initialized && state.setupInProgress
        ? `<h2>Choose project languages</h2><p>Use the EditorLM panel on the left to choose the conversation and artifact languages, then create the project.</p>`
      : !state.initialized
        ? `<h2>Set up this folder</h2><p>Create the local EditorLM environment and register files already present under <code>sources/</code>.</p>
          <div class="buttons"><button class="primary" data-command="open-setup">Set Up EditorLM Project</button></div>`
        : '<div class="agent-direction">Ask the agent how to continue</div>';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { color: var(--vscode-foreground); font-family: var(--vscode-font-family); margin: 0; }
    main { max-width: 680px; margin: 0 auto; padding: 48px 32px 72px; }
    h1 { font-size: 32px; margin: 0 0 8px; }
    h2 { font-size: 20px; margin: 28px 0 12px; }
    p { font-size: 15px; line-height: 1.6; }
    .lead { color: var(--vscode-descriptionForeground); font-size: 17px; margin-top: 0; }
    .buttons { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 18px; }
    .status { color: var(--vscode-descriptionForeground); }
    .success { color: var(--vscode-testing-iconPassed); font-weight: 600; }
    .agent-direction { background: var(--vscode-button-background); border-radius: 8px; color: var(--vscode-button-foreground); font-size: 34px; font-weight: 800; line-height: 1.2; margin-top: 34px; padding: 28px; text-align: center; }
    code { color: var(--vscode-textPreformat-foreground); }
    button { background: var(--vscode-button-secondaryBackground); border: 0; border-radius: 3px; color: var(--vscode-button-secondaryForeground); cursor: pointer; font: inherit; padding: 9px 14px; }
    button:hover { background: var(--vscode-button-secondaryHoverBackground); }
    button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    button.primary:hover { background: var(--vscode-button-hoverBackground); }
  </style>
</head>
<body>
  <main>
    <h1>EditorLM Setup</h1>
    <p class="lead">Register the account, initialize the folder, and register local source files.</p>
    ${currentStep}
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
