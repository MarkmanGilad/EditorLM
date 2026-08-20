import type { EditorLmAccountState } from "../gateway/accountService.js";

export interface WelcomeState {
  workspaceOpen: boolean;
  initialized: boolean;
  accountState: EditorLmAccountState;
}

export const welcomeStartupDelayMs = 750;

export function shouldShowWelcome(_state: WelcomeState): boolean {
  return true;
}

export function getWelcomeHtml(state: WelcomeState): string {
  const accountReady = state.accountState === "active";
  const accountAction = state.accountState === "signed-out" || state.accountState === "unavailable"
    ? '<button class="primary" data-command="editorlm-sign-in">Sign In to EditorLM</button>'
    : state.accountState === "pending"
      ? '<p class="status">Signed in. Your EditorLM beta invitation is still required.</p>'
      : accountReady
        ? '<p class="success">EditorLM account connected.</p>'
        : '<p class="status">EditorLM account service is unavailable.</p>';
  const folderAction = accountReady
    ? '<button class="primary" data-command="open-folder">Open or Create Project Folder</button>'
    : '<button data-command="open-folder" disabled>Open or Create Project Folder</button>';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { color: var(--vscode-foreground); font-family: var(--vscode-font-family); margin: 0; }
    main { max-width: 760px; margin: 0 auto; padding: 48px 32px 72px; }
    h1 { font-size: 32px; margin: 0 0 8px; }
    h2 { font-size: 18px; margin: 36px 0 12px; }
    p, li { font-size: 15px; line-height: 1.6; }
    .lead { color: var(--vscode-descriptionForeground); font-size: 17px; margin-top: 0; }
    .steps { border-left: 3px solid var(--vscode-focusBorder); padding-left: 24px; }
    .steps li { margin: 14px 0; }
    .buttons { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 18px; }
    .location { margin: 14px 0; }
    .location p { margin: 0; }
    button { background: var(--vscode-button-secondaryBackground); border: 0; border-radius: 3px; color: var(--vscode-button-secondaryForeground); cursor: pointer; font: inherit; padding: 9px 14px; }
    button:hover { background: var(--vscode-button-secondaryHoverBackground); }
    button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    button.primary:hover { background: var(--vscode-button-hoverBackground); }
    button:disabled { cursor: not-allowed; opacity: 0.45; }
    .status { color: var(--vscode-descriptionForeground); }
    .success { color: var(--vscode-testing-iconPassed); font-weight: 600; }
    .note { background: var(--vscode-textBlockQuote-background); border-radius: 4px; margin-top: 26px; padding: 14px 18px; }
    code { color: var(--vscode-textPreformat-foreground); }
  </style>
</head>
<body>
  <main>
    <h1>Welcome to EditorLM</h1>
    <p class="lead">A source-grounded writing workspace: your files stay in VS Code, while Codex helps you develop the work.</p>
    <h2>Start here</h2>
    <ol class="steps">
      <li><strong>Connect Codex.</strong> In the panel on the right, select <strong>Next</strong> and complete ChatGPT sign-in.</li>
      <li><strong>Connect EditorLM.</strong><div class="buttons">${accountAction}</div></li>
      <li><strong>Start your project.</strong><div class="buttons">${folderAction}</div></li>
      <li>In the expanded <strong>EditorLM</strong> section in Explorer, select <strong>Set Up EditorLM Project</strong> and choose your languages.</li>
    </ol>
    <h2>Where things are</h2>
    <div class="location">
      <p><strong>Explorer</strong> is the normal VS Code icon near the top of the left Activity Bar. Select it whenever you want to browse project folders and files.</p>
    </div>
    <div class="location">
      <p><strong>EditorLM</strong> appears as an expanded section below the standard file tree in Explorer. It shows your account, project status, and the one action you need next.</p>
    </div>
    <div class="note">
      <strong>Two separate accounts.</strong> Codex uses your ChatGPT account. EditorLM uses its own passwordless account for EditorLM services. EditorLM does not access or manage your ChatGPT account.
    </div>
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
