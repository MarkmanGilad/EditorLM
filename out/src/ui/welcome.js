"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.welcomeStartupDelayMs = void 0;
exports.shouldShowWelcome = shouldShowWelcome;
exports.getWelcomeHtml = getWelcomeHtml;
exports.welcomeStartupDelayMs = 750;
function shouldShowWelcome(state) {
    return !state.initialized;
}
function getWelcomeHtml(canInitialize) {
    const initializeButton = canInitialize
        ? '<button class="primary" data-command="initialize">Initialize this folder (optional)</button>'
        : '<button class="primary" data-command="open-folder">Open a folder first</button>';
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
    .codex-setup { background: var(--vscode-editorWarning-background); border-left: 4px solid var(--vscode-editorWarning-foreground); border-radius: 5px; margin: 28px 0 30px; padding: 18px 22px; }
    .codex-setup h2 { color: var(--vscode-editorWarning-foreground); margin: 0 0 8px; }
    .codex-setup p { margin: 0; }
    .steps { border-left: 3px solid var(--vscode-focusBorder); padding-left: 24px; }
    .steps li { margin: 14px 0; }
    .buttons { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 18px; }
    .location { align-items: center; display: flex; gap: 14px; margin: 14px 0; }
    .location p { margin: 0; }
    .activity-icon { align-items: center; background: var(--vscode-sideBar-background); border: 1px solid var(--vscode-widget-border); border-radius: 5px; display: inline-flex; flex: 0 0 auto; height: 38px; justify-content: center; width: 38px; }
    .activity-icon svg { fill: var(--vscode-icon-foreground); height: 24px; width: 24px; }
    button { background: var(--vscode-button-secondaryBackground); border: 0; border-radius: 3px; color: var(--vscode-button-secondaryForeground); cursor: pointer; font: inherit; padding: 9px 14px; }
    button:hover { background: var(--vscode-button-secondaryHoverBackground); }
    button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    button.primary:hover { background: var(--vscode-button-hoverBackground); }
    .note { background: var(--vscode-textBlockQuote-background); border-radius: 4px; margin-top: 26px; padding: 14px 18px; }
    code { color: var(--vscode-textPreformat-foreground); }
  </style>
</head>
<body>
  <main>
    <h1>Welcome to EditorLM</h1>
    <p class="lead">A source-grounded writing workspace: your files stay in VS Code, while Codex helps you develop the work.</p>

    <section class="codex-setup">
      <h2>Set up Codex before initializing</h2>
      <p>Look at the Codex panel on the right. If it shows first-time setup, click <strong>Next</strong> and then <strong>Sign In</strong> with your ChatGPT account. Complete this in Codex before creating the EditorLM project.</p>
    </section>

    <h2>Start here</h2>
    <ol class="steps">
      <li>Open or create a folder for your project.</li>
      <li>Open Explorer. The EditorLM panel appears below the normal project file tree; initialize the folder there. This creates the project folders, language policy, and editable skills.</li>
      <li>Use Codex to develop the project subject. Then add source documents and choose <strong>Process Sources</strong> when you are ready.</li>
    </ol>
    <div class="buttons">
      ${initializeButton}
    </div>

    <h2>Where things are</h2>
    <div class="location">
      <span class="activity-icon" role="img" aria-label="Explorer icon"><svg viewBox="0 0 24 24"><path d="M3 4.5C3 3.7 3.7 3 4.5 3h5l2 2h8C20.3 5 21 5.7 21 6.5v2H3v-4Zm0 5h18v8.75c0 .97-.78 1.75-1.75 1.75H4.75C3.78 20 3 19.22 3 18.25V9.5Zm3 3v4h5v-4H6Zm7 0v4h5v-4h-5Z"/></svg></span>
      <p><strong>Explorer</strong> is the normal VS Code icon near the top of the left Activity Bar. Select it whenever you want to browse project folders and files.</p>
    </div>
    <div class="location">
      <p><strong>EditorLM</strong> appears as its own section below the standard file tree in Explorer. It shows project status, the next suggested step, and later <strong>Process Sources</strong>.</p>
    </div>
    <div class="buttons">
      <button data-command="explorer">Open Explorer</button>
    </div>

    <div class="note">
      <strong>Codex stays on the right.</strong> EditorLM checks that the Codex extension is installed and opens it. If Codex asks you to sign in, complete sign-in in the Codex panel using your ChatGPT account. EditorLM does not access, store, or manage your account. Once signed in, use Codex freely to ask questions, create Markdown documents, and work with your project.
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
