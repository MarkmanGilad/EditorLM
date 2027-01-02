import { installReadingTags } from './readingTags.mjs';

// Rebuild ranges from the current text layer. Search and zoom replace its DOM,
// and a recycled page can remain mounted while its old text has been removed.
function readPage({ surface }) {
  if (!surface.matches('.textLayer')) return [];
  const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const runs = [], joins = [];
  let line = [], text = '';
  function finish() {
    if (!line.length) return;
    // PDF.js normalizes each directional span, but Word and Chromium PDFs
    // can leave the spans on an RTL line in left-to-right paint order.
    // Reorder the *boxes*, never characters or the pieces of a search hit.
    // Coordinates here precede PDF.js's parent rotation. The host must still
    // match every grapheme of the whole physical page before accepting it.
    // Arabic-Indic digits, punctuation and combining marks are not strong
    // letters. Keep them in the actual runs, but never use them to sort boxes.
    const sample = line.map(part => part.box.textContent).join('').replace(/[^\p{L}]/gu, '');
    const rtl = (sample.match(/[\p{Script=Hebrew}\p{Script=Arabic}]/gu) || []).length;
    const latin = (sample.match(/\p{Script=Latin}/gu) || []).length;
    if (line.length > 1 && rtl > latin && line.every(r => Math.abs(r.top - line[0].top) <= 2)) {
      line.sort((a, b) => b.left - a.left);
    }
    if (text) text += '\n';
    for (const part of line) {
      if (text && !/\s$/u.test(text) && !/^\s/u.test(part.box.textContent)) joins.push(text.length);
      for (const node of part.nodes) {
        const start = text.length;
        text += node.data;
        runs.push({ node, start, end: text.length });
      }
    }
    line = [];
  }
  for (let node; (node = walker.nextNode());) {
    if (node.nodeName === 'BR') { finish(); continue; }
    if (node.nodeType !== Node.TEXT_NODE || !node.length || node.parentElement.closest('.endOfContent')) continue;
    const box = node.parentElement.closest('span[dir]') || node.parentElement;
    if (line.at(-1)?.box !== box) line.push({ box, top: box.offsetTop, left: box.offsetLeft, nodes: [] });
    line.at(-1).nodes.push(node);
  }
  finish();
  return text.trim() ? [{ key: 'pdf', text, runs, joins }] : [];
}

export function attachPdfTags(app, api) {
  const viewer = app.pdfViewer;
  const document = app.pdfDocument;
  const refreshes = new Map();
  const events = ['textlayerrendered', 'pagerendered', 'rotationchanging', 'scalechanging', 'pagesloaded'];
  let digest, changed;
  return installReadingTags({
    root: viewer.container,
    current: () => viewer.currentPageNumber,
    async identity() {
      digest ??= document.getData().then(bytes => crypto.subtle.digest('SHA-256', bytes)).then(hash =>
        Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join(''));
      return { sha256: await digest };
    },
    watch(schedule) {
      changed = ({ pageNumber } = {}) => {
        if (pageNumber) refreshes.set(pageNumber, (refreshes.get(pageNumber) || 0) + 1);
        schedule();
      };
      for (const event of events) app.eventBus.on(event, changed);
    },
    dispose() {
      for (const event of events) app.eventBus.off(event, changed);
    },
    visible() {
      const pages = [];
      for (const { id: number, view } of viewer._getVisiblePages().views) {
        const parent = view.div, surface = view.textLayer?.div || parent;
        if (!view.pdfPage || !parent.isConnected || !surface.isConnected || !parent.querySelector('canvas')
          || view.renderingState !== 3 || surface.hidden) continue;
        const original = view.pdfPage.getViewport({ scale: 1 });
        const { width, height } = original;
        const viewport = view.viewport;
        // PDF.js moves .endOfContent between parents during selection. This is
        // not a page redraw (and changes childElementCount for tagged PDFs).
        // PDF.js can complete another canvas pass over the same empty text
        // layer during an OCR drag. Keep the original word surfaces until
        // the page, geometry or text actually changes.
        const empty = surface.matches('.textLayer') && !surface.querySelector('span[dir]');
        const stamp = [viewport.width, viewport.height, viewport.rotation, empty ? 0 : refreshes.get(number)].join('/');
        pages.push({
          number, surface, parent, stamp, width, height,
          // The local text layer uses CSS pixels. Revert the full PageViewport
          // transform, including crop origin, current rotation, zoom and UserUnit.
          pdfQuad(rect, bounds) {
            const { left, top, right, bottom } = rect;
            const corners = [[left, top], [right, top], [right, bottom], [left, bottom]];
            const head = ((viewport.rotation - original.rotation + 360) % 360) / 90;
            return corners.map((_, i) => corners[(i + head) % 4]).flatMap(([x, y]) =>
              viewport.convertToPdfPoint((x - bounds.left) * viewport.width / bounds.width,
                (y - bounds.top) * viewport.height / bounds.height));
          },
          sourceQuad(polygon) {
            const points = [];
            for (let i = 0; i < polygon.length; i += 2) {
              points.push(...original.convertToPdfPoint(polygon[i] * width, polygon[i + 1] * height));
            }
            return points;
          },
          toDisplay(polygon) {
            const points = [];
            for (let i = 0; i < polygon.length; i += 2) {
              const native = original.convertToPdfPoint(polygon[i] * width, polygon[i + 1] * height);
              const [x, y] = viewport.convertToViewportPoint(...native);
              points.push([x / viewport.width, y / viewport.height]);
            }
            return points;
          },
        });
      }
      return pages;
    },
    read: readPage,
    go(page) {
      if (page < 1 || page > viewer.pagesCount) throw Error('Invalid PDF page');
      viewer.scrollPageIntoView({ pageNumber: page });
    },
  }, api);
}
