export interface WelcomeState {
  workspaceOpen: boolean;
  initialized: boolean;
}

export const welcomeStartupDelayMs = 750;

export function shouldShowWelcome(state: WelcomeState): boolean {
  return !state.initialized;
}

export function getWelcomeHtml(): string {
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
    .note { background: var(--vscode-textBlockQuote-background); border-radius: 4px; margin-top: 26px; padding: 14px 18px; }
    code { color: var(--vscode-textPreformat-foreground); }
  </style>
</head>
<body>
  <main>
    <h1>Welcome to EditorLM</h1>
    <p class="lead">A source-grounded writing workspace: your files stay in VS Code, while Codex helps you develop the work.</p>
    <div class="buttons">
      <button data-command="explorer">Open Explorer</button>
    </div>

    <h2>Start here</h2>
    <ol class="steps">
      <li>Open or create a folder for your project.</li>
      <li>In <strong>Explorer</strong>, find the EditorLM panel below the normal project file tree.</li>
      <li>Select <strong>Set Up EditorLM Project</strong> in the EditorLM panel. Choose conversation and artifact languages; EditorLM keeps <code>sources/</code> and your Markdown work visible, while it hides its skills, tools, and processing files inside <code>.editorlm/</code>.</li>
      <li>After setup, use Codex to develop the Project Subject. Add source documents; EditorLM automatically records each supported source locally. PDFs open in VS Code through the included PDF viewer; DOCX, XLSX, and PPTX files open through the included Office Viewer. Then ask Codex to <strong>Assess Source Processing</strong>; it will recommend a scope and ask for approval.</li>
    </ol>
    <h2>Where things are</h2>
    <div class="location">
      <p><strong>Explorer</strong> is the normal VS Code icon near the top of the left Activity Bar. Select it whenever you want to browse project folders and files.</p>
    </div>
    <div class="location">
      <p><strong>EditorLM</strong> appears as its own section below the standard file tree in Explorer. Before setup it has one button, <strong>Set Up EditorLM Project</strong>. After setup it shows project status and the prompt for the next Codex session.</p>
    </div>
    <div class="note">
      <strong>Codex stays on the right.</strong> After setup, if Codex asks you to sign in, complete sign-in in the Codex panel using your ChatGPT account. EditorLM does not access, store, or manage your account. Once signed in, use Codex freely to ask questions, create Markdown documents, and work with your project.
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
