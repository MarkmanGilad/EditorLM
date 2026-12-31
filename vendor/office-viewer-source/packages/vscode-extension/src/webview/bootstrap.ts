/**
 * Webview bootstrap script.
 *
 * Runs inside the VSCode Webview iframe. Receives the file bytes via the
 * `ooxml-init` message and instantiates the appropriate viewer:
 *   - docx / pptx: their virtualized continuous-scroll viewers.
 *   - xlsx: its sheet-based scrolling viewer.
 *
 * All three satisfy the shared ZoomableViewer contract, which drives the
 * extension toolbar's zoom-out / zoom-in controls.
 */

declare const __OOXML_FILE_TYPE__: 'docx' | 'xlsx' | 'pptx';
declare const __OOXML_SELECTION_SESSION__: number;

declare function acquireVsCodeApi(): {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
};

import { XlsxViewer } from '@silurus/ooxml-xlsx';
import { DocxDocument, DocxScrollViewer, googleFonts } from '@silurus/ooxml-docx';
import { createDocumentLinkHandler } from './documentLinks';
import { prepareDocxPreview } from './docxAnchors';
import { openWordViewport } from './docxViewport';
import { loadParserAsset } from './parserAsset';
import { PptxScrollViewer } from '@silurus/ooxml-pptx';
import { svgExtents, type ZoomableViewer } from '@silurus/ooxml-core';
import { loadAtContainerFit } from './naturalScale';
import { enableWordReading } from './wordReading.js';
import { installReadingTags } from '../../../../../../resources/pdf-viewer/assets/readingTags.mjs';
import { enableSlideNavigation } from './slideNavigation.js';
import { captureUnhandledWheelZoom } from './wheelZoomFallback';
import { FindPopupController, type FindableViewer } from './findPopup';
import { fullRenderers } from './advancedChartRenderers';
// Side-effect import: bundles the self-contained MathJax + STIX Two Math engine
// into the webview and sets globalThis.__ooxmlStix2. The library renders OMML
// equations only when handed a `math` engine; its built-in engine loads lazily
// by injecting a <script>, which this webview's nonce CSP blocks — so we bundle
// the engine inline instead and pass the adapter below to the viewers.
import '@silurus/ooxml-core/mathjax-stix2';

const math = {
  loadMathJax: async (): Promise<void> => {
    /* engine bundled by the import above; globalThis.__ooxmlStix2 is set */
  },
  mathMLToSvg: async (mathml: string) => {
    if (!__ooxmlStix2) throw new Error('Math engine failed to initialize');
    const svg = __ooxmlStix2.mathml2svg(mathml);
    return { svg, ...svgExtents(svg) };
  },
};

const vscodeApi = acquireVsCodeApi();
const fileType = __OOXML_FILE_TYPE__;
const selectionSession = __OOXML_SELECTION_SESSION__;

function publishSelectionContext(context: unknown): void {
  vscodeApi.postMessage({
    type: 'selection-context',
    fileType,
    selectionSession,
    context,
  });
}

function publishViewerLocation(location: unknown): void {
  vscodeApi.postMessage({
    type: 'viewer-location',
    fileType,
    selectionSession,
    location,
  });
}

const statusEl = document.getElementById('status')!;
const viewerContainer = document.getElementById('viewer-container')!;
const zoomOutButton = document.getElementById('zoom-out') as HTMLButtonElement;
const zoomInButton = document.getElementById('zoom-in') as HTMLButtonElement;
const zoomLabel = document.getElementById('zoom-label')!;
const findHighlightColors = {
  match: 'var(--vscode-ooxmlViewer-findMatchBackground, rgba(255, 214, 0, 0.42))',
  active: 'var(--vscode-ooxmlViewer-findActiveMatchBackground, rgba(255, 140, 0, 0.55))',
};
let activeViewer: ZoomableViewer | null = null;

function showError(msg: string): void {
  statusEl.dataset.state = 'error';
  statusEl.textContent = msg;
  statusEl.style.display = '';
}

function hideStatus(): void {
  statusEl.style.display = 'none';
}

function updateZoomLabel(scale: number): void {
  zoomLabel.textContent = `${Math.round(scale * 100)}%`;
}

const findPopup = new FindPopupController(
  {
    root: document.getElementById('find-popup')!,
    input: document.getElementById('find-input') as HTMLInputElement,
    status: document.getElementById('find-status')!,
    previous: document.getElementById('find-previous') as HTMLButtonElement,
    next: document.getElementById('find-next') as HTMLButtonElement,
    close: document.getElementById('find-close') as HTMLButtonElement,
  },
  window,
  (err) => showError(`Error: ${err instanceof Error ? err.message : String(err)}`),
);

function bindZoomViewer(viewer: ZoomableViewer & FindableViewer): void {
  activeViewer = viewer;
  findPopup.setViewer(viewer);
  zoomOutButton.disabled = false;
  zoomInButton.disabled = false;
  updateZoomLabel(viewer.getScale());
}

async function runZoom(action: 'zoomIn' | 'zoomOut'): Promise<void> {
  if (!activeViewer) return;
  try {
    await activeViewer[action]();
    updateZoomLabel(activeViewer.getScale());
  } catch (err) {
    showError(`Error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

zoomOutButton.addEventListener('click', () => {
  void runZoom('zoomOut');
});
zoomInButton.addEventListener('click', () => {
  void runZoom('zoomIn');
});

// Chromium normally sends a trackpad pinch as Ctrl+wheel to the viewer-owned
// scroll host. VS Code's webview can target the frame instead, so capture it at
// the window and fall back only when the viewer's own handler did not run.
window.addEventListener(
  'wheel',
  (event) => {
    captureUnhandledWheelZoom(event, activeViewer, undefined, (err) => {
      showError(`Error: ${err instanceof Error ? err.message : String(err)}`);
    });
  },
  { capture: true, passive: false },
);

// A recreated iframe must load again even when its HTML session is unchanged.
let initializationStarted = false;

window.addEventListener('message', async (event: MessageEvent) => {
  const msg = event.data;
  if (msg.type === 'show-find') {
    findPopup.open();
    return;
  }
  if (msg.type !== 'ooxml-init') return;
  if (msg.selectionSession !== selectionSession) return;
  if (initializationStarted) return;
  initializationStarted = true;

  // Opt-in flag forwarded from the extension host (gated by the
  // `ooxmlViewer.useGoogleFonts` setting AND workspace trust). When false the
  // viewers never touch the network — the matching CSP keeps the webview offline.
  const useGoogleFonts: boolean = msg.useGoogleFonts === true;

  let buffer: ArrayBuffer;
  try {
    // A full range bypasses stale webview bytes after same-size, same-mtime saves.
    const res = await fetch(msg.url, { headers: { Range: 'bytes=0-' } });
    if (!res.ok) throw new Error(`Fetch failed: ${res.status} ${res.statusText}`);
    buffer = await res.arrayBuffer();
  } catch (err) {
    showError(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  try {
    if (fileType === 'docx') {
      await initDocx(buffer, useGoogleFonts);
    } else if (fileType === 'xlsx') {
      await initXlsx(buffer, useGoogleFonts);
    } else if (fileType === 'pptx') {
      await initPptx(buffer, useGoogleFonts);
    }
  } catch (err) {
    showError(`Error: ${err instanceof Error ? err.message : String(err)}`);
  }
});

// Announce readiness only after the init listener is installed.
vscodeApi.postMessage({ type: 'webview-ready', selectionSession });

// ── XLSX ─────────────────────────────────────────────────────────────────────

async function initXlsx(buffer: ArrayBuffer, useGoogleFonts: boolean): Promise<void> {
  const viewer = new XlsxViewer(viewerContainer, {
    wasmUrl: await loadParserAsset('xlsx'),
    math,
    ...fullRenderers,
    ...(useGoogleFonts ? { fonts: [googleFonts()] } : {}),
    showZoomSlider: false,
    enableElementSelection: true,
    findHighlightColors,
    onScaleChange: updateZoomLabel,
    onError(err) {
      showError(`Error: ${err.message}`);
    },
    onSelectionContextChange: publishSelectionContext,
    onSheetChange(index) {
      publishViewerLocation({
        format: 'xlsx',
        sheetIndex: index,
        sheetName: viewer?.sheetNames[index] ?? '',
      });
    },
  });

  await viewer.load(buffer);
  bindZoomViewer(viewer);
  hideStatus();
  publishSelectionContext(viewer.getSelectionContext({
    maxCells: 1_000,
    maxTextCharacters: 65_536,
  }));
  publishViewerLocation({
    format: 'xlsx',
    sheetIndex: viewer.sheetIndex,
    sheetName: viewer.sheetNames[viewer.sheetIndex] ?? '',
  });

}

// ── DOCX (virtualized continuous scroll) ─────────────────────────────────────

async function initDocx(buffer: ArrayBuffer, useGoogleFonts: boolean): Promise<void> {
  // The parser transfers the ArrayBuffer. Hash the original bytes before normalization.
  const digest = crypto.subtle.digest('SHA-256', buffer).then(bytes =>
    Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('')).catch(() => '');
  const document = await DocxDocument.load(await prepareDocxPreview(buffer), {
    wasmUrl: await loadParserAsset('docx'),
    math,
    ...fullRenderers,
    ...(useGoogleFonts ? { fonts: [googleFonts()] } : {}),
    progressiveLayout: true,
    mode: 'main',
  });
  const links = createDocumentLinkHandler(
    (url) => vscodeApi.postMessage({ type: 'open-document-link', url, fileType, selectionSession }),
    async (ref) => {
      if (!document.layoutComplete) await document.waitUntilLayoutComplete();
      return document.getBookmarkPage(ref);
    },
    (page) => viewer.scrollToPage(page),
    (err) => showError(`Error: ${err instanceof Error ? err.message : String(err)}`),
  );
  let viewer: ReturnType<typeof DocxScrollViewer.fromDocument>;
  try {
    viewer = DocxScrollViewer.fromDocument(viewerContainer, document, {
      enableTextSelection: true,
      enableElementSelection: true,
      findHighlightColors,
      refitOnResize: false,
      background: 'var(--vscode-editor-background)',
      onHyperlinkClick: (target) => { void links.click(target); },
      onScaleChange: updateZoomLabel,
      onSelectionContextChange: publishSelectionContext,
      onVisiblePageChange(pageIndex) {
        publishViewerLocation({ format: 'docx', pageIndex });
      },
      onError(err) {
        showError(`Error: ${err.message}`);
      },
    });
    viewer.setScale(1);
    openWordViewport(viewerContainer, vscodeApi, selectionSession, digest);
  } catch (error) {
    links.dispose();
    document.destroy();
    throw error;
  }
  window.addEventListener('pagehide', () => {
    links.dispose();
    viewer.destroy();
    document.destroy();
  }, { once: true });
  bindZoomViewer(viewer);
  hideStatus();
  publishSelectionContext(viewer.getSelectionContext());
  publishViewerLocation({ format: 'docx', pageIndex: viewer.topVisiblePage });
  enableWordReading(viewer, document, viewerContainer, digest, vscodeApi, selectionSession, installReadingTags);
}

// ── PPTX (virtualized continuous scroll) ─────────────────────────────────────

async function initPptx(buffer: ArrayBuffer, useGoogleFonts: boolean): Promise<void> {
  const viewer = new PptxScrollViewer(viewerContainer, {
    wasmUrl: await loadParserAsset('pptx'),
    math,
    ...fullRenderers,
    ...(useGoogleFonts ? { fonts: [googleFonts()] } : {}),
    progressiveLayout: true,
    enableTextSelection: true,
    enableElementSelection: true,
    findHighlightColors,
    enableMediaPlayback: true,
    mediaOverscan: 1,
    refitOnResize: true,
    background: 'var(--vscode-editor-background)',
    onScaleChange: updateZoomLabel,
    onSelectionContextChange: publishSelectionContext,
    onVisibleSlideChange(slideIndex) {
      publishViewerLocation({ format: 'pptx', slideIndex });
    },
    onError(err) {
      showError(`Error: ${err.message}`);
    },
  });
  // Presentations default to the available editor width. The viewer subtracts
  // its built-in desk gutters, leaving a small margin without horizontal scroll.
  await loadAtContainerFit(viewer, buffer);
  enableSlideNavigation(viewer, vscodeApi, selectionSession);
  bindZoomViewer(viewer);
  hideStatus();
  publishSelectionContext(viewer.getSelectionContext());
  publishViewerLocation({ format: 'pptx', slideIndex: viewer.topVisibleSlide });
}
