import { randomBytes } from "node:crypto";

/** Foreground handoff while a newly opened folder is waiting for project setup. */
export function initializationWaitHtml(locale: string): string {
  const he = locale === "he";
  const nonce = randomBytes(16).toString("base64");
  return `<!DOCTYPE html>
<html lang="${he ? "he" : "en"}" dir="${he ? "rtl" : "ltr"}">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}';">
<style nonce="${nonce}">
body { margin: 0; color: var(--vscode-foreground); background: var(--vscode-editor-background); font-family: var(--vscode-font-family,system-ui); }
main { box-sizing: border-box; min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 32px; text-align: center; }
.spinner { width: 32px; height: 32px; border: 3px solid var(--vscode-widget-border,#777); border-top-color: var(--vscode-progressBar-background,#3b82f6); border-radius: 50%; animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
h1 { font-size: 24px; margin: 24px 0 8px; } p { max-width: 560px; line-height: 1.5; margin: 0; }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
</style></head>
<body><main role="status" aria-live="polite"><div class="spinner" aria-hidden="true"></div>
<h1>${he ? "מכינים את סביבת הפרויקט" : "Preparing your project"}</h1>
<p>${he ? "EditorLM מכין את תיקיות הפרויקט, ההגדרות והיכולות. יש להמתין לסיום ההכנה לפני תחילת העבודה." : "EditorLM is preparing project folders, settings, and capabilities. Please wait until setup is complete before working."}</p>
</main></body></html>`;
}
