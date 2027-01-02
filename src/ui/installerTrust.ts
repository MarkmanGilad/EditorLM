import * as vscode from "vscode";
import { direction, getInterfaceLocale, onInterfaceLocaleChanged } from "./interfaceLocale.js";
import { homeText } from "./homeMessages.js";

/** Activation is not a Trust acknowledgement. Never finish installation before native approval. */
export async function waitForInstallerTrust(): Promise<void> {
  if (vscode.workspace.isTrusted) return;
  const title = () => "EditorLM — " + homeText(getInterfaceLocale(), "trustTitle");
  const panel = vscode.window.createWebviewPanel("editorlm.installerTrust", title(), vscode.ViewColumn.Active, { enableScripts: true });
  const render = () => {
    const locale = getInterfaceLocale();
    panel.title = title();
    panel.webview.html = `<!DOCTYPE html><html lang="${locale}" dir="${direction(locale)}"><head><meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-editorlm-trust'">
    <style>body{font-family:var(--vscode-font-family);padding:32px;line-height:1.6;color:var(--vscode-foreground)}
    .notice{background:#78d4ff;color:#082b40;padding:clamp(12px,4vw,32px);border-radius:12px;font-size:32px;font-weight:700;border:3px solid #29b6f6;overflow-wrap:anywhere}
    button{margin-top:20px;padding:12px 20px;background:var(--vscode-button-background,#007acc);color:var(--vscode-button-foreground,#fff);border:0;cursor:pointer;font-size:16px}</style></head>
    <body><div class="notice">${homeText(locale, "trustedInstaller")}</div>
    <p>${homeText(locale, "installerContinues")}</p>
    <button id="trust">${homeText(locale, "openInstallTrust")}</button>
    <script nonce="editorlm-trust">const api=acquireVsCodeApi();document.getElementById('trust').onclick=()=>api.postMessage({action:'trust'});</script></body></html>`;
  };
  render();
  const language = onInterfaceLocaleChanged(render);
  const closed = panel.onDidDispose(() => language.dispose());
  const message = panel.webview.onDidReceiveMessage(async data => {
    if (data?.action === "trust") await vscode.commands.executeCommand("workbench.trust.manage");
  });
  try {
    await new Promise<void>(resolve => {
      const granted = vscode.workspace.onDidGrantWorkspaceTrust(() => { granted.dispose(); resolve(); });
      if (vscode.workspace.isTrusted) { granted.dispose(); resolve(); }
    });
  } finally { language.dispose(); closed.dispose(); message.dispose(); panel.dispose(); }
}
