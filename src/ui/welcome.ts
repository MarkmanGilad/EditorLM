import type { EditorLmAccountState } from "../gateway/accountService.js";
import type { WorkflowStep } from "../core/projectWorkflow.js";

export interface WelcomeState {
  workspaceOpen: boolean;
  initialized: boolean;
  accountState: EditorLmAccountState;
  workflowStep: WorkflowStep;
  workflowMessage: string;
  setupInProgress?: boolean;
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
  const currentStep = !accountReady
    ? `<h2>Connect your accounts</h2>
      <p>Complete ChatGPT setup in the Codex panel on the right. Codex does not expose its sign-in status to EditorLM.</p>
      <p>Then connect the separate EditorLM account:</p><div class="buttons">${accountAction}</div>`
    : !state.workspaceOpen
      ? `<h2>Choose your project folder</h2><p>Open an existing folder or create a new one for this writing project.</p>
        <div class="buttons"><button class="primary" data-command="open-folder">Open or Create Project Folder</button></div>`
      : !state.initialized && state.setupInProgress
        ? `<h2>Choose project languages</h2><p>Use the EditorLM panel on the left to choose the conversation and artifact languages, then create the project.</p>`
      : !state.initialized
        ? `<h2>Set up this folder</h2><p>The folder is open and your EditorLM account is connected. Create the local EditorLM project shell and choose your languages.</p>
          <div class="buttons"><button class="primary" data-command="open-setup">Set Up EditorLM Project</button></div>`
        : getWorkflowStepHtml(state.workflowStep, state.workflowMessage);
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
    .roadmap { list-style: none; margin: 0; padding: 0; }
    .roadmap li { border-left: 2px solid var(--vscode-widget-border); margin: 0; padding: 8px 0 18px 18px; }
    .roadmap li:last-child { padding-bottom: 8px; }
    .roadmap strong { display: block; }
    .roadmap span { color: var(--vscode-descriptionForeground); display: block; margin-top: 3px; }
    code { color: var(--vscode-textPreformat-foreground); }
  </style>
</head>
<body>
  <main>
    <h1>EditorLM Help</h1>
    <p class="lead">Your live guide to a source-grounded writing project. The current action below stays synchronized with the EditorLM panel.</p>
    <div class="steps">${currentStep}</div>
    <h2>Complete EditorLM workflow</h2>
    <ol class="roadmap">
      <li><strong>1. Connect Codex and EditorLM</strong><span>Complete ChatGPT setup in Codex, then connect your passwordless EditorLM account.</span></li>
      <li><strong>2. Open or create a project folder</strong><span>Use one local folder for the project and its writing files.</span></li>
      <li><strong>3. Initialize the EditorLM project</strong><span>Choose conversation and artifact languages. EditorLM creates the local project shell.</span></li>
      <li><strong>4. Add source documents</strong><span>Place supported material under <code>sources/</code>. EditorLM automatically registers it locally and warns about likely misplaced sources without reading or sending their contents elsewhere.</span></li>
      <li><strong>5. Define the Project Subject</strong><span>With the registered corpus visible, use Codex to clarify the purpose, scope, audience, requirements, and boundaries; review and approve <code>PROJECT_SUBJECT.md</code>.</span></li>
      <li><strong>6. Assess and approve source processing</strong><span>Ask Codex to assess the smallest useful processing scope using the approved Project Subject. Processing begins only after your approval.</span></li>
      <li><strong>7. Review evidence gaps</strong><span>Check whether the local corpus supports the intended work. Codex asks before any web search or external material.</span></li>
      <li><strong>8. Plan the document</strong><span>Create and review <code>PLAN.md</code>, connecting sections and claims to available evidence before drafting.</span></li>
      <li><strong>9. Draft with sources</strong><span>Write in Markdown with Codex, using the approved plan and local source-grounding artifacts.</span></li>
      <li><strong>10. Verify the draft</strong><span>Check claims, source locations, citations, completeness, structure, and unsupported statements.</span></li>
      <li><strong>11. Revise and finalize</strong><span>Resolve verification findings, polish the document, and produce the final approved artifact.</span></li>
    </ol>
    <h2>Where things are</h2>
    <div class="location">
      <p><strong>Explorer</strong> is the normal VS Code icon near the top of the left Activity Bar. Select it whenever you want to browse project folders and files.</p>
    </div>
    <div class="location">
      <p><strong>EditorLM</strong> appears below Outline and Timeline near the bottom of Explorer. If it is collapsed, click the arrow beside <strong>EditorLM</strong>. The panel shows your account, project status, and the one action you need next.</p>
    </div>
    <div class="note">
      <strong>Two separate accounts.</strong> Codex uses your ChatGPT account. EditorLM uses its own passwordless account for EditorLM services. EditorLM does not access or manage your ChatGPT account.
    </div>
  </main>
  <script>
    const vscode = acquireVsCodeApi();
    document.querySelectorAll('button[data-command]').forEach((button) => {
      button.addEventListener('click', () => vscode.postMessage({ command: button.dataset.command, text: button.dataset.text }));
    });
  </script>
</body>
</html>`;
}

function getWorkflowStepHtml(step: WorkflowStep, message: string): string {
  const prompt = step === "define-subject"
    ? "Start Project Definition"
    : step === "assess-processing"
      ? "Assess Source Processing"
      : step === "review-evidence"
        ? "Review Evidence Gaps"
        : undefined;
  const action = step === "add-sources"
    ? '<p>Use Windows File Explorer or VS Code Explorer to place files under <code>sources/</code>. EditorLM registers supported files automatically.</p>'
    : prompt
    ? `<div class="buttons"><button class="primary" data-command="copy-prompt" data-text="${prompt}">Copy “${prompt}”</button></div>`
    : "";
  return `<h2>Continue your project</h2><p>${escapeHtml(message)}</p>${action}<p>Use Codex on the right for this step. The EditorLM panel shows the same project status.</p>`;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
