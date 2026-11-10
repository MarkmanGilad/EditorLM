import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import * as path from "node:path";
import test from "node:test";

async function preview(source = "vscode-remote://workspace/srv/project/work/guide.md") {
  const listeners = new Map<string, { callback: (event: any) => void; capture: boolean }[]>();
  const timers: (() => void)[] = [];
  const window = { addEventListener(type: string, callback: (event: any) => void, capture = false) {
    const list = listeners.get(type) ?? []; list.push({ callback, capture }); listeners.set(type, list);
  } };
  const script = await readFile("resources/markdown-preview/pdf-page-links.js", "utf8");
  const context = { window, document: { getElementById: () => ({ getAttribute: () => JSON.stringify({ source }) }) },
    URL, URLSearchParams, crypto: { randomUUID }, setTimeout: (callback: () => void) => timers.push(callback) };
  runInNewContext(script, context);
  // Contributed scripts can be evaluated again after a preview refresh.
  runInNewContext(script, context);
  assert.equal(listeners.get("click")?.length, 1);
  assert.equal(listeners.get("click")?.[0].capture, true);
  function click(href: string, dataHref?: string, eventOverrides = {}) {
    const attrs = new Map<string, string>([["href", href]]);
    if (dataHref !== undefined) attrs.set("data-href", dataHref);
    const anchor = { getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute: (name: string, value: string) => attrs.set(name, value), removeAttribute: (name: string) => attrs.delete(name) };
    listeners.get("click")![0].callback({ button: 0, defaultPrevented: false,
      target: { closest: () => anchor }, ...eventOverrides });
    // Markdown's capture handler delegates relative hrefs to its resolver;
    // absolute local hrefs reach the existing webview link opener instead.
    const forwarded = attrs.get("data-href") ?? attrs.get("href")!;
    const nativeResolution = !/^[a-z-]+:/i.test(forwarded);
    while (timers.length) timers.shift()!();
    assert.equal(attrs.get("href"), href, "the visible/copyable link must be restored");
    assert.equal(attrs.get("data-href"), dataHref);
    return { href: forwarded, nativeResolution };
  }
  return { click, changeSource: (next: string) => listeners.get("message")![0].callback({ data: { type: "updateContent", source: next } }) };
}

test("native Markdown page links retain encoded paths and a fresh PDF view for every click", async () => {
  const renderer = await preview();
  const raw = "../sources/Intro%2BFourierI_slides%20%D7%90%2520.pdf#page=20";
  const one = renderer.click(raw), two = renderer.click(raw), three = renderer.click(raw.replace("page=20", "page=7"));
  assert.equal(one.nativeResolution, false, "the native relative resolver drops query parameters");
  const links = [one, two, three].map(value => new URL(value.href));
  assert.deepEqual(links.map(value => value.searchParams.get("page")), ["20", "20", "7"]);
  assert.equal(new Set(links.map(value => value.searchParams.get("editorlmPdfView"))).size, 3);
  for (const link of links) {
    assert.equal(link.pathname, "/srv/project/sources/Intro%2BFourierI_slides%20%D7%90%2520.pdf");
    assert.equal(link.protocol, "vscode-remote:"); assert.equal(link.host, "workspace"); assert.equal(link.hash, "");
  }
});

test("native preview follows document changes and uses the original data-href", async () => {
  const renderer = await preview();
  renderer.changeSource("vscode-remote://workspace/srv/second/work/nested/guide.md");
  const opened = new URL(renderer.click("https://webview/resource", "../../sources/×ž×¡×ž×š.pdf#page=4").href);
  assert.equal(decodeURIComponent(opened.pathname), "/srv/second/sources/×ž×¡×ž×š.pdf");
  assert.equal(opened.searchParams.get("page"), "4");
  const fileRenderer = await preview("file:///srv/project/work/guide.md");
  assert.equal(new URL(fileRenderer.click("../sources/slides.PDF#page=2").href).protocol, "file:");
});

test("native PDF routing leaves unrelated or malformed links and other mouse actions unchanged", async () => {
  const renderer = await preview();
  for (const raw of ["#heading", "../sources/a.pdf", "../sources/a.pdf#page=0", "../sources/a.pdf#page=-1",
    "../sources/a.pdf#page=2.5", "../sources/a.pdf#page=9007199254740992", "../sources/a.pdf#page=%FF",
    "../sources/a.pdf?download=1#page=2", "../work/a.md#page=2", "https://example.org/a.pdf#page=2",
    "//example.org/a.pdf#page=2", "command:doSomething", "vscode://editorlm.editorlm/open-pdf?sourceId=a&versionId=v1&page=2",
    "/sources/a.pdf#page=2"]) assert.equal(renderer.click(raw).href, raw);
  assert.equal(renderer.click("../sources/a.pdf#page=2", undefined, { button: 1 }).href, "../sources/a.pdf#page=2");
  assert.equal(renderer.click("../sources/a.pdf#page=2", undefined, { defaultPrevented: true }).href, "../sources/a.pdf#page=2");
});

test("native Markdown and RTF page requests reach the same PDF provider without contaminating file URLs", async () => {
  class Uri {
    constructor(readonly fsPath: string, readonly query = "") {}
    static file(file: string) { return new Uri(file); }
    static joinPath(uri: Uri, ...parts: string[]) { return new Uri(path.join(uri.fsPath, ...parts)); }
    with(parts: { query?: string }) { return new Uri(this.fsPath, parts.query ?? this.query); }
    toString() { return this.fsPath + (this.query ? `?${this.query}` : ""); }
  }
  const api = { Uri, env: { uiKind: 2 }, UIKind: { Desktop: 1, Web: 2 },
    window: { createOutputChannel: () => ({ appendLine() {}, dispose() {} }) },
    workspace: { getConfiguration: () => ({ get: (_: string, fallback: unknown) => fallback }) } };
  const loaded = { exports: {} as any };
  const localRequire = createRequire(path.resolve("out/src/integrations/pdfViewer.js"));
  runInNewContext(await readFile("out/src/integrations/pdfViewer.js", "utf8"), {
    module: loaded, exports: loaded.exports, URLSearchParams, process, setTimeout: () => 0,
    require: (id: string) => id === "vscode" ? api : localRequire(id),
  });
  const provider = new loaded.exports.EditorLmPdfViewerProvider({
    extensionPath: process.cwd(), extensionUri: Uri.file(process.cwd()), subscriptions: [],
  });
  const file = Uri.file(path.resolve("sources", "Intro+FourierI_slides.pdf"));
  function resolve(query: string) {
    const panel = { onDidDispose() {}, webview: { options: {}, html: "", asWebviewUri: (uri: Uri) => uri,
      onDidReceiveMessage() {}, postMessage() {} } };
    provider.resolveCustomEditor({ uri: file.with({ query }), onDidChange() {}, onDidDelete() {} }, panel);
    const encoded = /data-config="([^"]+)"/.exec(panel.webview.html)![1];
    const config = JSON.parse(encoded.replace(/&quot;/g, '\"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
    assert.equal(config.url, file.toString());
    return config.initialPage;
  }
  // The RTF command queues a request; a native preview must never consume it.
  const request = provider.prepareOpenAtPage(file, 9);
  const renderer = await preview();
  for (const page of [20, 7, 20]) {
    const target = new URL(renderer.click(`../sources/Intro%2BFourierI_slides.pdf#page=${page}`).href);
    assert.equal(resolve(target.search.slice(1)), page);
  }
  assert.equal(resolve(`editorlmPdfView=rtf&request=${request}&page=9`), 9);
});

test("the packaged extension contributes the native preview script", async () => {
  const manifest = JSON.parse(await readFile("package.json", "utf8"));
  assert.ok(manifest.contributes["markdown.previewScripts"].includes("./resources/markdown-preview/pdf-page-links.js"));
});
