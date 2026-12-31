/*
 * Copyright 2021 Mathematic, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { PDFViewerApplicationOptions, editorlmHost as vscode } from "./pdf.js/web/viewer.mjs";

import { attachPdfTags } from "./pdfReadingTags.mjs";

let detachTags;
function enableReading() {
  try { detachTags = attachPdfTags(window.PDFViewerApplication, vscode); }
  catch { /* A missing tagging capability must never break ordinary PDF navigation. */ }
}

function loadConfig() {
  const elem = document.getElementById("pdf-view-config");
  if (elem) {
    return JSON.parse(elem.getAttribute("data-config"));
  }
  throw new Error("Could not load configuration.");
}

const config = loadConfig();
// The desktop webview caches ordinary GETs by file size and modified time.
// A sync client can preserve both when it replaces a PDF.
if (!config.browserPrint) config.httpHeaders = { Range: "bytes=0-" };

document.addEventListener("click", event => {
  const href = event.target.closest?.("a[data-editorlm-evidence]")?.dataset.editorlmEvidence;
  if (!href) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  vscode.postMessage({ evidenceLink: href });
}, true);

// Browser-hosted webviews cannot open print dialogs. Open the bound PDF in
// the browser's own viewer through the host, without changing its sandbox.
if (config.browserPrint) {
  for (const id of ["printButton", "secondaryPrint"]) {
    document.getElementById(id)?.addEventListener("click", event => {
      event.preventDefault();
      event.stopImmediatePropagation();
      vscode.postMessage({ printPdf: true });
    }, true);
  }
}

PDFViewerApplicationOptions.set("defaultUrl", "");
PDFViewerApplicationOptions.set("disablePreferences", true);
// The webview document has a different origin from its local modules.
// Keep optional fonts, CMaps, colour profiles and workers on the same asset root.
for (const [key, relative] of Object.entries({
  workerSrc: "build/pdf.worker.mjs",
  sandboxBundleSrc: "build/pdf.sandbox.mjs",
  cMapUrl: "web/cmaps/",
  iccUrl: "web/iccs/",
  standardFontDataUrl: "web/standard_fonts/",
  wasmUrl: "web/wasm/",
  imageResourcesPath: "web/images/",
})) {
  PDFViewerApplicationOptions.set(key, new URL("./pdf.js/" + relative, import.meta.url).href);
}
PDFViewerApplicationOptions.set(
  "defaultZoomValue",
  config.defaultZoomValue ?? "auto"
);
PDFViewerApplicationOptions.set(
  "sidebarViewOnLoad",
  config.sidebarViewOnLoad ?? 0
);

// Prevent pdf.js from intercepting Ctrl+P/Cmd+P and triggering the print dialog.
document.addEventListener(
  "keydown",
  (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "p") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (config.browserPrint) vscode.postMessage({ printPdf: true });
    }
  },
  true
);

async function applyPage(page) {
  await window.PDFViewerApplication.initializedPromise;
  await window.PDFViewerApplication.pdfViewer.pagesPromise;
  if (!Number.isInteger(page) || page < 1) return;
  const pagesCount = window.PDFViewerApplication.pdfViewer.pagesCount;
  if (page > pagesCount) {
    console.error(`Requested PDF page ${page} exceeds page count ${pagesCount}.`);
    return;
  }
  window.PDFViewerApplication.pdfViewer.currentPageNumber = page;
  vscode.postMessage({ pdfPageApplied: page });
}

let pendingViewUpdate = (async () => {
  await window.PDFViewerApplication.initializedPromise;
  await window.PDFViewerApplication.open(config);
  await window.PDFViewerApplication.pdfViewer.pagesPromise;
  if (Number.isInteger(config.initialPage)) {
    await applyPage(config.initialPage);
  } else {
    const [, hash] = config.url.split("#");
    if (hash) window.PDFViewerApplication.pdfLinkService.setHash(
      decodeURIComponent(hash)
    );
  }
  vscode.postMessage({ pdfViewerReady: true });
  enableReading();
})().catch(console.error);

window.addEventListener("message", event => {
  // The desktop host may dispatch a synthetic message with an empty origin.
  if (event.origin && event.origin !== window.origin) return;
  if (!["goToPage", "reload"].includes(event.data?.action)) return;
  pendingViewUpdate = pendingViewUpdate.then(() => updateView(event)).catch(console.error);
});

async function updateView(event) {
  await window.PDFViewerApplication.initializedPromise;
  const currentPageNumber =
    window.PDFViewerApplication.pdfViewer.currentPageNumber;
  switch (event.data.action) {
    case "goToPage":
      await applyPage(event.data.page);
      break;
    case "reload":
      detachTags?.();
      detachTags = undefined;
      await window.PDFViewerApplication.open(config);
      await window.PDFViewerApplication.pdfViewer.pagesPromise;
      window.PDFViewerApplication.pdfViewer.currentPageNumber = Math.min(
        currentPageNumber,
        window.PDFViewerApplication.pdfViewer.pagesCount
      );
      enableReading();
      break;
  }
}

window.addEventListener("error", (error) => {
  console.error(error);
});
