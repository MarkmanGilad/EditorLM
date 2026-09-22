import * as vscode from "vscode";

/** Activation is not a Trust acknowledgement. Never finish installation before native approval. */
export async function waitForInstallerTrust(): Promise<void> {
  if (vscode.workspace.isTrusted) return;
  const panel = vscode.window.createWebviewPanel("editorlm.installerTrust", "EditorLM — approval required", vscode.ViewColumn.Active, { enableScripts: true });
  panel.webview.html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-editorlm-trust'">
    <style>body{font-family:var(--vscode-font-family);padding:32px;line-height:1.6;color:var(--vscode-foreground)}
    .notice{background:#78d4ff;color:#082b40;padding:32px;border-radius:12px;font-size:32px;font-weight:700;border:3px solid #29b6f6}
    button{margin-top:20px;padding:12px 20px;background:var(--vscode-button-background,#007acc);color:var(--vscode-button-foreground,#fff);border:0;cursor:pointer;font-size:16px}</style></head>
    <body><div class="notice"><strong>Click Restricted Mode</strong><br>
    In VS Code, click <strong>Restricted Mode</strong>, then choose <strong>Trust</strong> and confirm that you trust this setup window.</div>
    <p>Installation will continue automatically after your approval. Approve only if you trust this EditorLM setup window.</p>
    <button id="trust">Open Trust settings</button>
    <script nonce="editorlm-trust">const api=acquireVsCodeApi();document.getElementById('trust').onclick=()=>api.postMessage({action:'trust'});</script></body></html>`;
  const message = panel.webview.onDidReceiveMessage(async data => {
    if (data?.action === "trust") await vscode.commands.executeCommand("workbench.trust.manage");
  });
  try {
    await new Promise<void>(resolve => {
      const granted = vscode.workspace.onDidGrantWorkspaceTrust(() => { granted.dispose(); resolve(); });
      if (vscode.workspace.isTrusted) { granted.dispose(); resolve(); }
    });
  } finally { message.dispose(); panel.dispose(); }
}
