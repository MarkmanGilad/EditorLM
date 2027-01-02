import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { desktopHelpHtml } from "../src/ui/desktopHelp.js";
import { gettingStartedHtml } from "../src/ui/gettingStarted.js";
import type { TranscriptionRates } from "../src/transcription/provider.js";
import type { TranscriptionGatewayClient } from "../src/gateway/transcriptionGatewayClient.js";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function prices(read: (signal: AbortSignal) => Promise<TranscriptionRates>) {
  let open!: (language?: unknown) => void, changed!: () => void;
  const account = { displaySessionRevision: 0, onDidChangeAccount(fn: () => void) { changed = fn; return { dispose() {} }; } };
  const commands = new Map<string, typeof open>();
  const timers = new Set<() => void>();
  function createWebviewPanel(id: string, title: string, _where: number, options: import("vscode").WebviewOptions) {
    assert.equal(id, "editorlm.creditPrices");
    assert.equal(title, "EditorLM price list");
    assert.equal(options.enableCommandUris, false);
    assert.equal(options.localResourceRoots?.length, 0);
    const page = { title, visible: true, reveals: 0, reveal() { this.reveals++; },
      webview: { html: "", onDidReceiveMessage(cb: (message: unknown) => void) { page.message = cb; } },
      message(_message: unknown) {}, dispose() {}, onDidDispose(cb: () => void) { page.dispose = cb; } };
    pages.push(page);
    return page;
  }
  const pages: Array<{ title: string; visible: boolean; reveals: number; message(m: unknown): void;
    dispose(): void; webview: { html: string } }> = [];
  const vscode = { window: { createWebviewPanel }, ViewColumn: { Active: 1 }, commands: {
    registerCommand(name: string, action: typeof open) {
      assert.ok(!commands.has(name));
      commands.set(name, action);
      if (name === "editorlm.creditPrices") open = action;
      return { dispose() {} };
    }
  } };
  const api = {} as typeof import("../src/ui/creditPrices.js");
  runInNewContext(readFileSync(require.resolve("../src/ui/creditPrices.js"), "utf8"), {
    exports: api, AbortController, require: (id: string) => id === "vscode" ? vscode : id === "./interfaceLocale.js"
      ? { getInterfaceLocale: () => "en" } : id.startsWith("node:") ? require(id) : require("../src/ui/" + id),
    setTimeout: (fn: () => void) => { timers.add(fn); return fn; }, clearTimeout: (fn: () => void) => timers.delete(fn),
  });
  api.registerCreditPrices({ subscriptions: [] }, account, read);
  assert.equal(commands.size, 2);
  assert.equal(commands.get("editorlm.creditPricesHe"), open);
  return { open, pages, changed, account, timers };
}

test("the palette shows one localized price command and both Help pages open the same price list", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8")).contributes;
  const commands = manifest.commands.filter((c: { command: string }) => c.command.startsWith("editorlm.creditPrices"));
  assert.equal(commands.length, 5);
  const titles = { en: /transcription credit price list/i, fr: /transcription en crédits \(en anglais\)/, es: /transcripción en créditos \(en inglés\)/,
    ar: /التفريغ الصوتي بالأرصدة \(بالإنجليزية\)/, he: /מחירון תמלול בקרדיטים \(באנגלית\)/ };
  const links = { en: "Transcription prices", fr: "Tarifs de transcription (en anglais)", es: "Precios de transcripción (en inglés)",
    ar: "أسعار التفريغ الصوتي (بالإنجليزية)", he: "מחירון תמלול (באנגלית)" };
  for (const locale of ["en", "fr", "es", "ar", "he"] as const) {
    const id = "editorlm.creditPrices" + (locale === "en" ? "" : locale[0].toUpperCase() + locale[1]);
    const item = commands.find((c: { command: string }) => c.command === id);
    assert.match(item.title, titles[locale]);
    assert.doesNotMatch(item.title, locale === "he" ? /[a-z]/i : /[א-ת]/);
    const visible = manifest.menus.commandPalette.filter((c: { command: string }) => c.command === id);
    assert.equal(visible.length, 1);
    assert.equal(visible[0].when, locale === "en"
      ? "editorlm.interfaceLocale != he && (!editorlm.desktopPilot || (editorlm.interfaceLocale != fr && editorlm.interfaceLocale != es && editorlm.interfaceLocale != ar))"
      : (locale === "he" ? "" : "editorlm.desktopPilot && ") + "editorlm.interfaceLocale == " + locale);
    const pages = [desktopHelpHtml(locale, [])];
    if (locale === "he" || locale === "en") pages.push(gettingStartedHtml(locale));
    for (const page of pages) {
      assert.equal(page.match(/data-command="credit-prices"/g)?.length, 1);
      assert.ok(page.includes(">" + links[locale] + "</button>"));
      assert.doesNotMatch(page, /microcreditsPerMinute|Credits per minute of audio|קרדיטים לדקת שמע/);
      const button = { dataset: { command: "credit-prices" }, onclick() {} };
      const actions: string[] = [];
      runInNewContext(page.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1], {
        acquireVsCodeApi: () => ({ getState() {}, postMessage: (m: { command: string }) => actions.push(m.command) }),
        document: { querySelectorAll: (s: string) => s === "button[data-command]" ? [button] : [],
          querySelector: () => null, getElementById: () => ({}) },
      });
      assert.deepEqual(actions, []);
      button.onclick();
      assert.deepEqual(actions, ["credit-prices"]);
    }
  }
});

function assertEnglishPage(page: { title: string; webview: { html: string } }) {
  const body = page.webview.html;
  assert.equal(page.title, "EditorLM price list");
  assert.match(body, /<html lang="en" dir="ltr">/);
  assert.doesNotMatch(body, /[א-ת]|dir="rtl"|<a\s|https?:/);
  assert.ok(body.includes("Each AI provider sets its own prices for agent use. EditorLM does not set those prices."));
  assert.match(body, /audio track of a video/);
  assert.match(body, /My Account.*Credit history.*OCR charges.*Embedding usage details.*indexing charges/);
}

test("every language opens one English page even when rates are unavailable", async () => {
  let calls = 0;
  const ui = prices(async () => { calls++; return { openai: null, azure: null }; });
  for (const locale of ["he", "en", "es", "fr", "ar", undefined]) {
    ui.open(locale);
    assertEnglishPage(ui.pages[0]);
    await tick();
    assertEnglishPage(ui.pages[0]);
    assert.equal(ui.pages[0].webview.html.match(/>Unavailable</g)?.length, 2);
    assert.match(ui.pages[0].webview.html, />Refresh prices</);
  }
  assert.equal(ui.pages.length, 1);
  assert.equal(calls, 6);
});

test("registration is passive, prices are exact, reopening reuses one English panel, disabled never means free", async () => {
  const responses = [{ openai: "1", azure: "999999999999999999" }, { openai: null, azure: "1250000" },
    { openai: "1000000", azure: null }, { openai: null, azure: null }];
  const ui = prices(async () => responses.shift()!);
  assert.equal(ui.pages.length, 0);
  assert.equal(responses.length, 4);
  ui.open("he");
  const page = ui.pages[0];
  assertEnglishPage(page);
  assert.match(page.webview.html, /Loading prices/);
  await tick();
  const body = page.webview.html;
  assertEnglishPage(page);
  assert.match(body, /Credits per minute of audio/);
  assert.match(body, /OpenAI.*>0\.000001</);
  assert.match(body, /Microsoft Azure.*>999999999999\.999999</);
  const policy = /default-src 'none'; form-action 'none'; style-src 'nonce-([^']+)'; script-src 'nonce-\1';/.exec(body)!;
  assert.ok(policy && body.includes('<script nonce="' + policy[1] + '">'));
  assert.doesNotMatch(body, /fetch\(|https?:|command:|localStorage|<input|<form|microcredits|per page|per token/i);
  assert.equal(body.match(/<td>/g)?.length, 2);
  ui.open("bad-locale");
  await tick();
  assert.equal(ui.pages.length, 1);
  assert.equal(page.reveals, 1);
  assertEnglishPage(page);
  assert.doesNotMatch(page.webview.html, /[א-ת]/);
  assert.match(page.webview.html, /OpenAI.*>Unavailable</);
  assert.match(page.webview.html, /Microsoft Azure.*>1\.25</);
  assert.ok(!page.webview.html.includes(policy[1]));
  const refresh = { onclick() {} };
  runInNewContext(page.webview.html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1], {
    acquireVsCodeApi: () => ({ postMessage: page.message }), document: { getElementById: () => refresh },
  });
  page.message({ command: "refresh" });
  page.visible = false; refresh.onclick();
  assert.equal(responses.length, 2);
  page.visible = true; refresh.onclick(); refresh.onclick();
  await tick();
  assert.match(page.webview.html, /OpenAI.*>1</);
  assert.match(page.webview.html, /Microsoft Azure.*>Unavailable</);
  ui.open("he");
  await tick();
  assert.equal(page.webview.html.match(/>Unavailable</g)?.length, 2);
  assert.doesNotMatch(page.webview.html, />0</);
  assert.equal(ui.timers.size, 0);
});

test("account changes, stale responses, timeouts and closing never restore obsolete prices", async () => {
  const pending: { signal: AbortSignal; finish: (rates: TranscriptionRates) => void }[] = [];
  const ui = prices(signal => new Promise(finish => pending.push({ signal, finish })));
  const rates = { openai: "3790000", azure: null };
  ui.open();
  const page = ui.pages[0];
  ui.changed();
  assert.ok(pending[0].signal.aborted);
  assert.equal(ui.timers.size, 0);
  assert.equal(pending.length, 1);
  page.message("refresh");
  ui.account.displaySessionRevision++;
  pending[1].finish(rates); pending[0].finish(rates);
  await tick();
  assertEnglishPage(page);
  assert.match(page.webview.html, /Account details changed/);
  assert.doesNotMatch(page.webview.html, /3\.79/);
  ui.open(); ui.open("he");
  assert.ok(pending[2].signal.aborted);
  pending[3].finish(rates); pending[2].finish({ openai: "1", azure: "2" });
  await tick();
  assert.match(page.webview.html, />3\.79</);
  ui.changed();
  assert.doesNotMatch(page.webview.html, /3\.79/);
  ui.open();
  for (const expire of ui.timers) expire();
  assert.ok(pending[4].signal.aborted);
  pending[4].finish(rates);
  await tick();
  assertEnglishPage(page);
  assert.match(page.webview.html, /Try again/);
  page.message("refresh");
  page.dispose();
  assert.ok(pending[5].signal.aborted);
  ui.open();
  page.message("refresh");
  assert.equal(pending.length, 7);
  pending[5].finish(rates);
  await tick();
  assert.match(ui.pages[1].webview.html, /Loading/);
  ui.pages[1].dispose();
  assert.equal(ui.timers.size, 0);
});

test("only validated numerical rates, never response metadata or errors, can reach the page", async () => {
  const ui = prices(async () => ({ openai: "<b>private-fixture</b>", azure: "0", account: "private-fixture" }));
  ui.open();
  await tick();
  assert.doesNotMatch(ui.pages[0].webview.html, /private-fixture|>0</);
  const failed = prices(async () => { throw Error("server/private-fixture"); });
  failed.open("he");
  await tick();
  assertEnglishPage(failed.pages[0]);
  assert.match(failed.pages[0].webview.html, /Try again/);
  assert.doesNotMatch(failed.pages[0].webview.html, /private-fixture|server|<table/);
});

test("the real rate client performs a bounded status GET, renews credentials once and honors cancellation", async () => {
  const api = {} as { TranscriptionGatewayClient: typeof TranscriptionGatewayClient };
  runInNewContext(readFileSync(require.resolve("../src/gateway/transcriptionGatewayClient.js"), "utf8"), {
    exports: api, AbortSignal, require: (id: string) => id === "./serviceDeployment.js" ? {
      serviceDeployment: () => ({ name: "credits-new-azure", origins: { "account-web": "https://test.invalid" } }),
    } : require("../src/gateway/" + id),
  });
  const refresh: boolean[] = [];
  const session = { async getActiveAccessToken(force = false) { refresh.push(force); return "fixture"; } };
  const gateway = new api.TranscriptionGatewayClient(session, async (url, options) => {
    assert.equal(url, "https://test.invalid/editorlm-transcription/v1/status");
    assert.equal(options?.method, "GET");
    assert.equal(options.body, undefined);
    assert.equal(options.redirect, "error");
    if (refresh.length === 1) return new Response(null, { status: 401 });
    return Response.json({ privateField: "private-fixture", balanceUnit: "microcredits", providers: {
      openai: { enabled: true, microcreditsPerMinute: "1500000" }, azure: { enabled: false, microcreditsPerMinute: "202020" },
    } });
  });
  const ui = prices(signal => gateway.creditRates(signal));
  ui.open();
  await tick();
  assert.deepEqual(refresh, [false, true]);
  assert.match(ui.pages[0].webview.html, /OpenAI.*>1\.5</);
  assert.match(ui.pages[0].webview.html, /Microsoft Azure.*>Unavailable</);
  assert.doesNotMatch(ui.pages[0].webview.html, /private-fixture|202020|microcredits/);
  let signal!: AbortSignal;
  const waiting = new api.TranscriptionGatewayClient(session, async (_, options) => {
    signal = options!.signal!;
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const late = prices(signal => waiting.creditRates(signal));
  late.open();
  await tick();
  assert.ok(signal && !signal.aborted);
  late.changed();
  assert.ok(signal.aborted);
  await tick();
  assert.match(late.pages[0].webview.html, /Account details changed/);
});
