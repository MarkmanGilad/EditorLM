import assert from "node:assert/strict";
import * as path from "node:path";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";

import { buildPdfPageLink, splitDesktopEvidenceQuery, resolvePdfPageTarget } from "../src/integrations/pdfPageNavigation.js";
import { getInterfaceLocale, locales, setInterfaceLocale } from "../src/ui/interfaceLocale.js";

test("separate PDF citation views keep their own pages when resolved out of order or restored", async t => {
  const originalLocale = getInterfaceLocale();
  class Uri {
    constructor(readonly fsPath: string, readonly query = "", readonly fragment = "") {}
    static file(file: string) { return new Uri(file); }
    static joinPath(uri: Uri, ...parts: string[]) { return new Uri(path.join(uri.fsPath, ...parts)); }
    with(parts: { query?: string; fragment?: string }) { return new Uri(this.fsPath, parts.query ?? this.query, parts.fragment ?? this.fragment); }
    get path() { return this.fsPath; }
    readonly scheme = "file";
    toString() { return this.fsPath + (this.query ? `?${this.query}` : "") + (this.fragment ? `#${this.fragment}` : ""); }
  }
  const api = {
    Uri,
    commands: { executeCommand(_command: string, uri: Uri) { openedConfig = resolvePanel(uri.with({ fragment: "" })); } },
    env: { uiKind: 1 }, UIKind: { Desktop: 1, Web: 2 },
    window: { createOutputChannel: () => ({ appendLine() {}, dispose() {} }) },
    workspace: { getConfiguration: () => ({ get: (_: string, fallback: unknown) => fallback }) },
  };
  const loaded = { exports: {} as any };
  const localRequire = createRequire(path.resolve("out/src/integrations/pdfViewer.js"));
  runInNewContext(await readFile("out/src/integrations/pdfViewer.js", "utf8"), {
    module: loaded, exports: loaded.exports, URLSearchParams, process,
    setTimeout: () => 0,
    require: (id: string) => id === "vscode" ? api : localRequire(id),
  });
  const provider = new loaded.exports.EditorLmPdfViewerProvider({
    extensionPath: process.cwd(), extensionUri: Uri.file(process.cwd()), subscriptions: [],
  });
  const source = Uri.file(path.resolve("sources", "דוח.pdf"));
  const first = provider.prepareOpenAtPage(source, 7);
  const second = provider.prepareOpenAtPage(source, 91);
  const messages: number[] = [];
  const panels: any[] = [];
  t.after(() => {
    for (const panel of panels) panel.dispose();
    setInterfaceLocale(originalLocale);
  });
  let openedConfig: { initialPage: number } | undefined;
  function resolvePanel(uri: Uri) {
    const disposed = new Set<() => void>();
    const changes: string[] = [];
    const panel = { receive: async (_message: unknown) => {}, active: false, visible: true, viewColumn: 1, lastPage: undefined as number | undefined,
      changes, onDidDispose(listener: () => void) { disposed.add(listener); },
      dispose() { for (const callback of disposed) callback(); disposed.clear(); },
      reveal() { panel.active = true; }, webview: {
      options: {}, html: "", asWebviewUri: (value: Uri) => value,
      onDidReceiveMessage(listener: (message: unknown) => Promise<void>) { panel.receive = listener; },
      postMessage(message: { action: string; page: number; locale: string }) {
        if (message.action === "setLocale") { changes.push(message.locale); return; }
        assert.equal(message.action, "goToPage");
        panel.lastPage = message.page;
        messages.push(message.page);
      },
    } };
    panels.push(panel);
    const subscribe = () => ({ dispose() {} });
    provider.resolveCustomEditor({ uri, onDidChange: subscribe, onDidDelete: subscribe }, panel);
    const encoded = /data-config="([^"]+)"/.exec(panel.webview.html)![1];
    return JSON.parse(encoded.replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
  }
  function resolve(request: number, page: number) {
    return resolvePanel(source.with({ query: `editorlmPdfView=view-${request}&request=${request}&page=${page}` }));
  }
  await Promise.all([2, 4].map(page => provider.openPreviewPage(source.with({ fragment: `page=${page}` }))));
  assert.equal(openedConfig?.initialPage, 4, "latest preview click survives fragment stripping without consuming a citation");
  await provider.openPreviewPage(source.with({ fragment: "page=8" }));
  assert.deepEqual(messages, [8], "repeat click navigates the existing preview");
  assert.equal(resolve(second, 91).initialPage, 91);
  const firstConfig = resolve(first, 7);
  assert.equal(firstConfig.initialPage, 7);
  assert.equal(firstConfig.url, source.toString(), "view identity must not enter the source-file URL");
  assert.equal(resolve(999, 42).initialPage, 42, "restored tabs need no live pending request");
  for (const panel of panels) panel.active = false;
  panels.at(-1).active = true;
  const panelCount = panels.length;
  assert.equal(await provider.navigateOpenPanel(source, 16), true);
  assert.equal(panels.length, panelCount, "a citation should reuse a matching open PDF panel");
  assert.equal(messages.at(-1), 16);
  assert.equal(panels.at(-1).lastPage, 16, "the active citation panel receives the next page");
  assert.equal(panels.at(-1).active, true);
  await provider.openPreviewPage(source.with({ fragment: "page=18" }));
  assert.equal(panels.length, panelCount, "a Markdown PDF link should reuse a citation tab of the same file");
  assert.equal(panels.at(-1).lastPage, 18);
  assert.equal(resolve(1000, -1).initialPage, undefined);
  for (const fragment of ["page=0", "page=-1", "page=4.2", "page=2&page=4", "page=9007199254740993", "chapter"]) {
    assert.equal(resolvePanel(source.with({ fragment })).initialPage, undefined);
  }
  const direct = resolvePanel(source.with({ fragment: "page=4" }));
  assert.equal(direct.initialPage, 4);
  assert.equal(direct.url, source.toString());
  const panel = panels.at(-1);
  assert.doesNotMatch(panel.webview.html, /href="(?:locale\/locale.json|viewer\.css)"|src="(?:viewer|\.\.\/build\/pdf)\.mjs"/);
  assert.match(panel.webview.html, /script-src [^;]*'wasm-unsafe-eval'/);
  assert.doesNotMatch(panel.webview.html, /script-src [^;]*'unsafe-inline'|img-src \*/);
  const count = panels.length;
  for (const open of ["https://example.invalid/sample.pdf", direct.resourceRoot + "invalid.txt",
    direct.resourceRoot + "%2e%2e%2freport.pdf", direct.resourceRoot + "bad%ZZ.pdf"]) {
    await panel.receive({ open });
  }
  assert.equal(panels.length, count, "only a local sibling PDF can open through the viewer");
  await panel.receive({ open: direct.resourceRoot + encodeURIComponent("דוח נוסף #2.pdf") + "#page=3" });
  assert.equal(panels.length, count + 1);
  assert.equal(openedConfig?.initialPage, 3);
  assert.equal(resolvePanel(source.with({ query: "editorlmPdfView=v&page=8", fragment: "page=2" })).initialPage, 8);

  const multilingual = Uri.file(path.resolve("sources", "تقرير – données (2027).pdf"));
  for (const locale of locales) {
    setInterfaceLocale(locale);
    const opened = resolvePanel(multilingual.with({ fragment: "page=5" }));
    const viewer = panels.at(-1);
    assert.equal(opened.locale, locale);
    assert.equal(opened.initialPage, 5);
    assert.match(viewer.webview.html, new RegExp(`<html lang="${locale}" dir="${["ar", "he"].includes(locale) ? "rtl" : "ltr"}"`));
    assert.match(opened.url, /تقرير – données \(2027\)\.pdf$/);
  }
  setInterfaceLocale("he");
  resolvePanel(multilingual);
  const active = panels.at(-1);
  const html = active.webview.html;
  // Explicitly target the active panel when multiple tabs share a source.
  for (const candidate of panels) candidate.active = candidate === active;
  await provider.openPreviewPage(multilingual.with({ fragment: "page=19" }));
  setInterfaceLocale("es");
  assert.deepEqual(active.changes, ["es"]);
  assert.equal(active.webview.html, html, "live locale changes must leave the document and edits in place");
  assert.equal(active.lastPage, 19);
  await active.receive({ pdfViewerReady: true });
  assert.deepEqual(active.changes, ["es", "es"], "replay a missed update when reviving a hidden tab");
  assert.equal(active.lastPage, 19);
  active.dispose();
  setInterfaceLocale("ar");
  assert.deepEqual(active.changes, ["es", "es"], "a closed view must not receive further updates");
});

test("PDF page links retain a Unicode project-relative path and exact page", () => {
  const relativePath = "sources/Medical Report/מסמכים רפואיים.pdf";
  const link = buildPdfPageLink(relativePath, 40);
  const uri = new URL(link);
  const target = resolvePdfPageTarget("C:\\project", uri.search.slice(1));

  assert.equal(uri.protocol, "vscode:");
  assert.equal(uri.hostname, "editorlm.editorlm");
  assert.equal(uri.pathname, "/open-pdf");
  assert.equal(target.relativePath, relativePath);
  assert.equal(target.page, 40);
  assert.equal(target.absolutePath, path.resolve("C:\\project", relativePath));
});

test("managed guidance documents the production PDF-page link contract", async () => {
  const readme = await readFile("Docs/Project_Book/06_MCP_and_Local_Tools.md", "utf8");
  assert.match(
    readme,
    /vscode:\/\/editorlm\.editorlm\/open-pdf\?sourceId=<registered sourceId>&versionId=<registered versionId>&page=<1-based page>/,
  );

  const link = buildPdfPageLink("sources/evidence.pdf", 3);
  const parsed = new URL(link);
  assert.equal(`${parsed.protocol}//${parsed.host}${parsed.pathname}`, "vscode://editorlm.editorlm/open-pdf");
  assert.equal(parsed.searchParams.get("path"), "sources/evidence.pdf");
  assert.equal(parsed.searchParams.get("page"), "3");
});

test("PDF page requests reject traversal, absolute paths, non-PDF files, and invalid pages", () => {
  assert.throws(() => resolvePdfPageTarget("C:\\project", "path=..%2Fsecret.pdf&page=1"), /inside the open project/);
  assert.throws(() => resolvePdfPageTarget("C:\\project", "path=C%3A%5Csecret.pdf&page=1"), /relative/);
  assert.throws(() => resolvePdfPageTarget("C:\\project", "path=sources%2Fnotes.txt&page=1"), /not a PDF/);
  assert.throws(() => resolvePdfPageTarget("C:\\project", "path=sources%2Fpaper.pdf&page=0"), /positive integer/);
});

test("the packaged EditorLM viewer waits for PDF.js pages before applying the requested page", async () => {
  const viewerScript = await readFile("resources/pdf-viewer/assets/main.mjs", "utf8");
  const providerSource = await readFile("src/integrations/pdfViewer.ts", "utf8");
  const extensionSource = await readFile("src/extension.ts", "utf8");
  const license = await readFile("resources/pdf-viewer/LICENSE.txt", "utf8");

  const waitIndex = viewerScript.indexOf("pdfViewer.pagesPromise");
  const pageIndex = viewerScript.indexOf("currentPageNumber = page");
  assert.ok(waitIndex >= 0 && pageIndex > waitIndex);
  assert.match(viewerScript, /case "goToPage":[\s\S]*applyPage\(event\.data\.page\)/);
  assert.match(viewerScript, /vscode\.postMessage\(\{ pdfPageApplied: page \}\)/);
  assert.match(providerSource, /editorlm\.pdfView/);
  assert.match(providerSource, /prepareOpenAtPage/);
  assert.match(providerSource, /initialPage/);
  assert.match(providerSource, /supportsMultipleEditorsPerDocument:\s*true/);
  assert.match(providerSource, /const requests = this\.pendingPages\.get\(key\) \?\? \[\]/);
  assert.match(providerSource, /EditorLM PDF Navigation/);
  assert.match(extensionSource, /prepareOpenAtPage\(resource, target\.page\)[\s\S]*"vscode\.openWith",\s*viewResource,[\s\S]*preview:\s*false,\s*viewColumn:\s*vscode\.ViewColumn\.Active/);
  assert.match(extensionSource, /navigateOpenPanel\(resource, target\.page\)/);
  assert.match(extensionSource, /editorlmPdfView: randomUUID\(\)/);
  assert.doesNotMatch(extensionSource, /matchingTabs/);
  assert.doesNotMatch(extensionSource, /resource\.with\(\{ fragment: `page=/);
  assert.match(license, /Apache License/);
});

test("desktop citations disclose only identities and retain the evidence version across formats", () => {
  const project = "5291bb2f-312d-4acd-8aa5-930bc649c7ba";
  const identity = { sourceId: "source-1", versionId: "v2", canonicalRevision: 3 };
  const url = new URL(buildPdfPageLink("sources/private.pdf", 17, identity, project));
  assert.equal(url.protocol, "editorlm:");
  assert.equal(url.host, "editorlm.editorlm");
  assert.ok(!url.href.includes("private"));
  const decoded = splitDesktopEvidenceQuery(url.search);
  assert.equal(decoded.projectId, project);
  const params = new URLSearchParams(decoded.evidence);
  assert.deepEqual(Object.fromEntries(params), { page: "17", ...identity, canonicalRevision: "3" });
  for (const suffix of ["&projectId=" + project, "&path=other.pdf", "&page=2", "&other=1"]) {
    assert.throws(() => splitDesktopEvidenceQuery(url.search + suffix));
  }
});
