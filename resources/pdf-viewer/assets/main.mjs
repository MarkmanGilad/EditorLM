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

// The interface language belongs to the local viewer, never to a PDF request.
const { locale: initialLocale, ...config } = loadConfig();
const supportedLocales = new Set(["ar", "en", "es", "fr", "he"]);
if (supportedLocales.has(initialLocale)) {
  PDFViewerApplicationOptions.set("localeProperties", { lang: initialLocale });
}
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

// A desktop webview can fetch the bundled module, but the cross-origin
// import() inside PDF.js's tiny bootstrap worker can stall in VSCodium.
// Decode off the UI thread, sharing one real worker across document reloads.
let workerStopped = false;
async function prepareDesktopWorker() {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let worker;
  function stop() {
    workerStopped = true;
    lifetime.abort();
    worker?.terminate();
    PDFViewerApplicationOptions.set("workerPort", null);
  }
  function failed() {
    if (signal.aborted) return;
    stop();
    detachTags?.();
    // Keep the last rendered page. Never report a successful page change
    // after a crash or silently switch to parsing the file on the UI thread.
    const notice = document.getElementById("viewer-alert");
    notice.classList.remove("visuallyHidden");
    notice.setAttribute("data-l10n-id", "pdfjs-loading-error");
    notice.classList.add("editorlm-worker-error");
  }
  window.addEventListener("pagehide", event => {
    if (!event.persisted) stop();
  }, { signal });
  const deadline = setTimeout(failed, 15000);
  let script;
  try {
    const source = new URL("./pdf.js/build/pdf.worker.mjs", import.meta.url);
    const response = await fetch(source, { redirect: "error", signal });
    if (!response.ok || !/^(?:application|text)\/javascript(?:;|$)/i.test(response.headers.get("content-type") || "")) {
      throw new Error("Unable to load the packaged PDF worker.");
    }
    const blob = await response.blob();
    signal.throwIfAborted();
    script = URL.createObjectURL(blob);
    worker = new Worker(script, { type: "module" });
    worker.addEventListener("error", failed, { signal });
    worker.addEventListener("messageerror", failed, { signal });
    await new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      worker.addEventListener("message", ({ data }) => {
        if (data?.action === "ready") resolve();
        else reject(new Error("Unexpected PDF worker startup message."));
      }, { once: true, signal });
    });
    PDFViewerApplicationOptions.set("workerPort", worker);
  } catch (error) {
    failed();
    throw error;
  } finally {
    clearTimeout(deadline);
    if (script) URL.revokeObjectURL(script);
  }
}

async function applyPage(page) {
  await window.PDFViewerApplication.initializedPromise;
  await window.PDFViewerApplication.pdfViewer.pagesPromise;
  if (workerStopped || !Number.isInteger(page) || page < 1) return;
  const pagesCount = window.PDFViewerApplication.pdfViewer.pagesCount;
  if (page > pagesCount) {
    console.error(`Requested PDF page ${page} exceeds page count ${pagesCount}.`);
    return;
  }
  window.PDFViewerApplication.pdfViewer.currentPageNumber = page;
  vscode.postMessage({ pdfPageApplied: page });
}

// Use the bundled Fluent catalogues. Serialise language changes separately so
// a slow resource read can never delay opening a page or invalidate edits.
let localeUpdates = Promise.resolve();
function setViewerLocale(locale) {
  if (!supportedLocales.has(locale)) return;
  localeUpdates = localeUpdates.then(async () => {
    const app = window.PDFViewerApplication;
    await app.initializedPromise;
    const previous = app.l10n;
    if (previous.getLanguage().split("-")[0] === locale) return;
    PDFViewerApplicationOptions.set("localeProperties", { lang: locale });
    const next = await app.externalServices.createL10n();
    // Load the replacement before disconnecting the current DOM observer.
    if (!await next.get("pdfjs-previous-button-label")) return;
    await previous.destroy();
    app.l10n = next;
    for (const control of [app.pdfViewer, app.pdfDocumentProperties, app.pdfThumbnailViewer]) {
      if (control?.l10n === previous) control.l10n = next;
    }
    const viewport = app.pdfViewer.container;
    // Chromium uses negative scrollLeft from the right edge in RTL.
    const rightOrigin = () => getComputedStyle(viewport).direction === "rtl"
      ? Math.max(0, viewport.scrollWidth - viewport.clientWidth) : 0;
    const left = viewport.scrollLeft + rightOrigin(), top = viewport.scrollTop;
    document.documentElement.lang = locale;
    document.documentElement.dir = next.getDirection();
    viewport.scrollLeft = left - rightOrigin();
    viewport.scrollTop = top;
    await next.translate(app.appConfig.appContainer || document.documentElement);
  }).catch(console.error);
}

// If the module was evaluated after viewer startup, reconcile the initial
// locale without recreating the webview or reopening its document.
setViewerLocale(initialLocale);

let pendingViewUpdate = (async () => {
  await window.PDFViewerApplication.initializedPromise;
  if (!config.browserPrint) await prepareDesktopWorker();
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
  if (workerStopped) return;
  vscode.postMessage({ pdfViewerReady: true });
  enableReading();
})().catch(console.error);

window.addEventListener("message", event => {
  // The desktop host may dispatch a synthetic message with an empty origin.
  if (event.origin && event.origin !== window.origin) return;
  if (event.data?.action === "setLocale") return setViewerLocale(event.data.locale);
  if (workerStopped || !["goToPage", "reload"].includes(event.data?.action)) return;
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
