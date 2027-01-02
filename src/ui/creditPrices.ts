import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { EditorLmAccountService } from "../gateway/accountService.js";
import type { TranscriptionRates } from "../transcription/provider.js";
import { estimatedCredits } from "../transcription/transcriptionTools.js";
import { getInterfaceLocale, type InterfaceLocale } from "./interfaceLocale.js";

type Page = "loading" | "changed" | "unavailable" | TranscriptionRates;
const title = (locale: InterfaceLocale) => locale === "he" ? "מחירון תמלול בקרדיטים" : "Transcription credit prices";

function priceHtml(locale: InterfaceLocale, state: Page): string {
  const he = locale === "he", t = (english: string, hebrew: string) => he ? hebrew : english;
  const nonce = randomBytes(16).toString("base64");
  const price = (rate: string | null) => {
    if (typeof rate !== "string" || !/^[1-9][0-9]{0,17}$/.test(rate)) return t("Unavailable", "לא זמין");
    return `<bdi dir="ltr">${estimatedCredits(rate, 60_000)}</bdi>`;
  };
  const content = typeof state === "object" ? `<table>
    <thead><tr><th scope="col">${t("Provider", "ספק")}</th><th scope="col">${t("Credits per minute of audio", "קרדיטים לדקת שמע")}</th></tr></thead>
    <tbody><tr><th scope="row"><bdi>OpenAI</bdi></th><td>${price(state.openai)}</td></tr>
    <tr><th scope="row"><bdi>Microsoft Azure</bdi></th><td>${price(state.azure)}</td></tr></tbody></table>`
    : `<p role="status">${state === "loading" ? t("Loading prices…", "טוען את המחירון…")
      : state === "changed" ? t("Account details changed. Refresh to see current prices.", "פרטי החשבון השתנו. יש לרענן את המחירון.")
      : t("Couldn’t load prices. Check your connection and sign-in, then try again.", "טעינת המחירון נכשלה. יש לבדוק את החיבור לרשת ואת הכניסה לחשבון ולנסות שוב.")}</p>`;
  return `<!DOCTYPE html><html lang="${locale}" dir="${he ? "rtl" : "ltr"}"><head>
    <meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
    <style nonce="${nonce}">
      main{max-width:38rem;margin:2rem auto;overflow-wrap:anywhere}h1{font-size:1.45em}
      table{border-collapse:collapse;width:100%;margin:1rem 0; font-variant-numeric:tabular-nums}
      th,td{padding:.75em .5em;text-align:start;border-bottom:1px solid var(--vscode-panel-border)}
      td,th[scope=col]:last-child{text-align:end}
      button{font:inherit;padding:.45em 1em;cursor:pointer;color:var(--vscode-button-foreground);background:var(--vscode-button-background);border:1px solid var(--vscode-contrastBorder,transparent)}
      button:hover{background:var(--vscode-button-hoverBackground)}button:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}
    </style></head><body><main><h1>${title(locale)}</h1>${content}
    ${state === "loading" ? "" : `<button type="button" id="refresh">${state === "unavailable" ? t("Try again", "ניסיון חוזר") : t("Refresh prices", "רענון המחירון")}</button>
    <script nonce="${nonce}">const api=acquireVsCodeApi();document.getElementById("refresh").onclick=()=>api.postMessage("refresh");</script>`}
    </main></body></html>`;
}

export function registerCreditPrices(context: Pick<vscode.ExtensionContext, "subscriptions">,
  account: Pick<EditorLmAccountService, "displaySessionRevision" | "onDidChangeAccount">,
  readRates: (signal: AbortSignal) => Promise<TranscriptionRates>): void {
  let panel: vscode.WebviewPanel | undefined, locale: InterfaceLocale;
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
    page.webview.html = priceHtml(locale, "loading");
    const timeout = setTimeout(() => {
      if (pending !== request) return;
      cancel();
      page.webview.html = priceHtml(locale, "unavailable");
    }, 15_000);
    request.signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
    let result: Page;
    try { result = await readRates(request.signal); }
    catch { result = "unavailable"; }
    if (pending !== request) return;
    clearTimeout(timeout);
    pending = undefined;
    page.webview.html = priceHtml(locale, account.displaySessionRevision === revision ? result : "changed");
  }
  function open(selected?: unknown): void {
    locale = selected === "he" || selected === "en" ? selected : getInterfaceLocale();
    if (!panel) {
      const page = panel = vscode.window.createWebviewPanel("editorlm.creditPrices", title(locale),
        vscode.ViewColumn.Active, { enableScripts: true, enableCommandUris: false, localResourceRoots: [] });
      page.onDidDispose(() => { if (panel === page) { cancel(); panel = undefined; } });
      page.webview.onDidReceiveMessage(message => {
        if (message === "refresh" && panel === page && page.visible && !pending) void refresh(page);
      });
    } else {
      panel.title = title(locale);
      panel.reveal();
    }
    void refresh(panel);
  }
  context.subscriptions.push(
    vscode.commands.registerCommand("editorlm.creditPrices", open),
    vscode.commands.registerCommand("editorlm.creditPricesHe", open),
    account.onDidChangeAccount(() => {
      if (panel) { cancel(); panel.webview.html = priceHtml(locale, "changed"); }
    }),
    { dispose: () => panel?.dispose() },
  );
}
