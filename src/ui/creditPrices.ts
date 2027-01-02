import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { EditorLmAccountService } from "../gateway/accountService.js";
import type { TranscriptionRates } from "../transcription/provider.js";
import { estimatedCredits } from "../transcription/transcriptionTools.js";

type Page = "loading" | "changed" | "unavailable" | TranscriptionRates;
const title = "EditorLM price list";

function priceHtml(state: Page): string {
  const nonce = randomBytes(16).toString("base64");
  const price = (rate: string | null) => {
    if (typeof rate !== "string" || !/^[1-9][0-9]{0,17}$/.test(rate)) return "Unavailable";
    return `<bdi dir="ltr">${estimatedCredits(rate, 60_000)}</bdi>`;
  };
  const content = typeof state === "object" ? `<table aria-label="Transcription prices">
    <thead><tr><th scope="col">Provider</th><th scope="col">Credits per minute of audio</th></tr></thead>
    <tbody><tr><th scope="row">OpenAI</th><td>${price(state.openai)}</td></tr>
    <tr><th scope="row">Microsoft Azure</th><td>${price(state.azure)}</td></tr></tbody></table>`
    : `<p role="status">${state === "loading" ? "Loading prices…"
      : state === "changed" ? "Account details changed. Refresh to see current prices."
      : "Couldn’t load prices. Check your connection and sign-in, then try again."}</p>`;
  return `<!DOCTYPE html><html lang="en" dir="ltr"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
    <style nonce="${nonce}">
      body{color:var(--vscode-foreground);background:var(--vscode-editor-background);font:14px/1.5 var(--vscode-font-family)}
      main{max-width:38rem;margin:1.5rem auto;padding:0 .5rem;overflow-wrap:anywhere}
      h1{font-size:1.6em;margin:0}h2{font-size:1.12em;margin:0 0 .25em}p{margin:.25em 0}
      section{margin-top:1.2em}section+section{padding-top:1em;border-top:1px solid var(--vscode-panel-border)}
      table{border-collapse:collapse;width:100%;margin:.75em 0;font-variant-numeric:tabular-nums}
      th,td{padding:.5em .65em;text-align:left}thead{background:var(--vscode-textBlockQuote-background)}
      tbody th{font-weight:400}tbody tr{border-bottom:1px solid var(--vscode-panel-border)}
      td,th[scope=col]:last-child{text-align:right}
      button{font:inherit;padding:.35em .85em;cursor:pointer;color:var(--vscode-button-foreground);background:var(--vscode-button-background);border:1px solid var(--vscode-contrastBorder,transparent);border-radius:3px}
      button:hover{background:var(--vscode-button-hoverBackground);color:var(--vscode-button-foreground)}
      button:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:3px}
    </style></head><body><main><h1>${title}</h1>
    <section><h2>Transcription</h2>
    <p>These rates apply to audio files and the audio track of a video.</p>
    ${content}
    ${state === "loading" ? "" : `<button type="button" id="refresh">${state === "unavailable" ? "Try again" : "Refresh prices"}</button>
    <script nonce="${nonce}">const api=acquireVsCodeApi();document.getElementById("refresh").onclick=()=>api.postMessage("refresh");</script>`}
    </section>
    <section><h2>Document processing</h2>
    <p>In <strong>My Account</strong>, see <strong>Credit history</strong> for OCR charges and <strong>Embedding usage details</strong> for indexing charges.</p></section>
    <section><h2>AI agents</h2>
    <p>Each AI provider sets its own prices for agent use. EditorLM does not set those prices.</p></section>
    </main></body></html>`;
}

export function registerCreditPrices(context: Pick<vscode.ExtensionContext, "subscriptions">,
  account: Pick<EditorLmAccountService, "displaySessionRevision" | "onDidChangeAccount">,
  readRates: (signal: AbortSignal) => Promise<TranscriptionRates>): void {
  let panel: vscode.WebviewPanel | undefined;
  let pending: AbortController | undefined;
  function cancel(): void {
    pending?.abort();
    pending = undefined;
  }
  async function refresh(page: vscode.WebviewPanel): Promise<void> {
    cancel();
    const revision = account.displaySessionRevision;
    const request = new AbortController();
    pending = request;
    page.webview.html = priceHtml("loading");
    const timeout = setTimeout(() => {
      if (pending !== request) return;
      cancel();
      page.webview.html = priceHtml("unavailable");
    }, 15_000);
    request.signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
    let result: Page;
    try { result = await readRates(request.signal); }
    catch { result = "unavailable"; }
    if (pending !== request) return;
    clearTimeout(timeout);
    pending = undefined;
    page.webview.html = priceHtml(account.displaySessionRevision === revision ? result : "changed");
  }
  function open(): void {
    if (!panel) {
      const page = panel = vscode.window.createWebviewPanel("editorlm.creditPrices", title,
        vscode.ViewColumn.Active, { enableScripts: true, enableCommandUris: false, localResourceRoots: [] });
      page.onDidDispose(() => { if (panel === page) { cancel(); panel = undefined; } });
      page.webview.onDidReceiveMessage(message => {
        if (message === "refresh" && panel === page && page.visible && !pending) void refresh(page);
      });
    } else {
      panel.reveal();
    }
    void refresh(panel);
  }
  context.subscriptions.push(
    vscode.commands.registerCommand("editorlm.creditPrices", open),
    vscode.commands.registerCommand("editorlm.creditPricesHe", open),
    account.onDidChangeAccount(() => {
      if (panel) { cancel(); panel.webview.html = priceHtml("changed"); }
    }),
    { dispose: () => panel?.dispose() },
  );
}
