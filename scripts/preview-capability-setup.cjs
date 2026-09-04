// Local visual test harness only. Never installs packages or contacts the service.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { capabilitySetupHtml } = require("../out/src/ui/capabilitySetup.js");
const releases = ["editorlm.core", "provider.codex", "provider.claude-code", "medical.il-disability", "ocr.fra"].map(id => {
  const envelope = JSON.parse(fs.readFileSync(path.join(__dirname, "../gateway/skill-service/capability-releases", id, "1.4.0/envelope.json"), "utf8"));
  return JSON.parse(Buffer.from(envelope.payloadBase64, "base64"));
});
http.createServer((request, response) => {
  const locale = new URL(request.url, "http://localhost").searchParams.get("locale") === "he" ? "he" : "en";
  let html = capabilitySetupHtml(releases, "", locale, { ids: ["provider.codex"] });
  const nonce = html.match(/<script nonce="([^"]+)"/)[1];
  const shim = `window.acquireVsCodeApi=()=>({getState:()=>JSON.parse(sessionStorage.getItem('selection')||'null'),setState:value=>sessionStorage.setItem('selection',JSON.stringify(value)),postMessage:message=>{if(message.action==='locale')location.href='/?locale='+message.locale;if(message.action==='install')setTimeout(()=>window.postMessage({confirmationId:'preview-only',summary:'PREVIEW ONLY — no installation\\nEditorLM 1.4.0\\nCodex 1.4.0\\nDownload: 0 bytes\\nProject: isolated preview'},'*'),50);if(message.action==='confirmSetup')window.postMessage({state:message.accepted?'awaiting_host_reload':'cancelled'},'*');}});`;
  html = html.replace("</head>", `<style nonce="${nonce}">:root{--vscode-font-size:14px;--vscode-font-family:Arial,sans-serif;--vscode-foreground:#e2e2e2;--vscode-descriptionForeground:#b9b9b9;--vscode-editor-background:#181818;--vscode-widget-border:#555;--vscode-focusBorder:#75beff;--vscode-dropdown-border:#666;--vscode-dropdown-background:#252526;--vscode-dropdown-foreground:#eee;--vscode-button-background:#176a94;--vscode-button-foreground:#fff;--vscode-list-inactiveSelectionBackground:#30363a}</style><script nonce="${nonce}">${shim}</script></head>`);
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(html);
}).listen(43141, "127.0.0.1", () => console.log("Setup preview: http://127.0.0.1:43141 (no real installation)"));
