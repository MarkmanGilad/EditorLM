import assert from "node:assert/strict";
import * as path from "node:path";
import test from "node:test";
import { readFile } from "node:fs/promises";

import { buildPdfPageLink, resolvePdfPageTarget } from "../src/integrations/pdfPageNavigation.js";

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
  const readme = await readFile("gateway/skill-service/tool-guide/TOOL_GUIDE.md", "utf8");
  assert.match(
    readme,
    /vscode:\/\/editorlm\.editorlm\/open-pdf\?path=<URL-encoded project-relative PDF path>&page=<1-based page>/,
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
  assert.match(extensionSource, /prepareOpenAtPage\(resource, target\.page\)[\s\S]*"vscode\.openWith",\s*resource,[\s\S]*viewColumn:\s*vscode\.ViewColumn\.Beside/);
  assert.doesNotMatch(extensionSource, /navigateOpenPanel\(resource, target\.page\)/);
  assert.doesNotMatch(extensionSource, /matchingTabs/);
  assert.doesNotMatch(extensionSource, /resource\.with\(\{ fragment: `page=/);
  assert.match(license, /Apache License/);
});
