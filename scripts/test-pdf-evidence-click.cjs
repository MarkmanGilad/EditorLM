if (require.main === module) require('./test-report.cjs').superviseEntry('test-pdf-evidence-click');
// Exercise the real provider HTML under a webview CSP. Keep the document
// and its local assets on different loopback origins, as in VS Code.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createRequire } = require('node:module');
const { runInNewContext } = require('node:vm');
const assert = require('node:assert/strict');
const puppeteer = require('../vendor/rtf-markdown-editor/node_modules/puppeteer-core');
const [pdf, expected] = process.argv.slice(2);
const extensionPath = path.resolve(__dirname, '..');
const root = path.join(extensionPath, 'resources/pdf-viewer/assets');
const mime = { '.css': 'text/css', '.html': 'text/html', '.mjs': 'text/javascript', '.json': 'application/json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.ftl': 'text/plain' };

function viewerHtml(assetRoot, web) {
  const Uri = { joinPath: (uri, ...parts) => ({ fsPath: path.join(uri.fsPath, ...parts) }) };
  const api = {
    Uri, env: { uiKind: web ? 2 : 1 }, UIKind: { Web: 2 }, window: { createOutputChannel: () => ({}) },
    workspace: { getConfiguration: () => ({ get: (_, fallback) => fallback }) },
  };
  const loaded = { exports: {} };
  const entry = path.join(extensionPath, 'out/src/integrations/pdfViewer.js');
  const localRequire = createRequire(entry);
  runInNewContext(fs.readFileSync(entry, 'utf8'), {
    module: loaded, exports: loaded.exports, URLSearchParams, process,
    require: id => id === 'vscode' ? api : localRequire(id),
  });
  const provider = new loaded.exports.EditorLmPdfViewerProvider({
    extensionPath, extensionUri: { fsPath: extensionPath }, subscriptions: [],
  });
  const source = { fsPath: path.resolve(pdf), with() { return this; } };
  return provider.getHtml(source, {
    cspSource: assetRoot,
    asWebviewUri(uri) {
      if (uri === source) return assetRoot + '/fixture.pdf';
      const name = path.relative(root, uri.fsPath).split(path.sep).join('/');
      assert(!name.startsWith('..') && !path.isAbsolute(name));
      return assetRoot + '/' + name;
    },
  }, assetRoot + '/', 1, web ? 'en' : 'ar');
}

const received = [];
let wrapperOrigin, workerFault;
const server = http.createServer((req, res) => {
  const key = new URL(req.url, 'http://localhost').pathname;
  if (wrapperOrigin) res.setHeader('Access-Control-Allow-Origin', wrapperOrigin);
  if (workerFault && key === '/pdf.js/build/pdf.worker.mjs') {
    res.setHeader('Content-Type', 'application/javascript');
    return res.end(workerFault);
  }
  if (key === '/fixture.pdf') {
    received.push(req.headers.range);
    res.setHeader('Content-Type', 'application/pdf');
    const data = fs.readFileSync(pdf);
    if (req.headers.range) {
      // The desktop webview streams a 206 response without Content-Length.
      res.writeHead(206, { 'Content-Range': 'bytes 0-' + (data.length - 1) + '/' + data.length });
      res.write(data);
      return res.end();
    }
    return res.end(data);
  }
  const file = path.resolve(root, '.' + key);
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, {throwIfNoEntry:false})?.isFile()) {
    res.writeHead(404); return res.end();
  }
  res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
  res.end(fs.readFileSync(file));
});

async function checkWorkerFailure(browser, url, stalled) {
  const page = await browser.newPage();
  const before = received.length;
  const start = Date.now();
  try {
    await page.evaluateOnNewDocument(() => {
      window.events = [];
      window.acquireVsCodeApi = () => ({ postMessage: m => events.push(m) });
      window.workerProbe = { created: 0, stopped: 0, released: 0 };
      const revoke = URL.revokeObjectURL.bind(URL);
      URL.revokeObjectURL = value => {
        if (value === workerProbe.url) workerProbe.released++;
        revoke(value);
      };
      window.Worker = class extends Worker {
        constructor(url, options) {
          super(url, options);
          workerProbe.url = url;
          workerProbe.created++;
        }
        terminate() { workerProbe.stopped++; super.terminate(); }
      };
    });
    workerFault = stalled ? '/* no startup message */' : 'throw new Error("synthetic PDF worker crash");';
    await page.goto(url + '/desktop');
    await page.waitForFunction(() => {
      const error = document.querySelector('#viewer-alert.editorlm-worker-error');
      return error?.textContent.trim() && error.getBoundingClientRect().height && workerProbe.released === 1;
    }, { timeout: stalled ? 21000 : 7000 });
    const state = await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      return { created: workerProbe.created, stopped: workerProbe.stopped, released: workerProbe.released,
        ready: events.some(e => e.pdfViewerReady || e.pdfPageApplied) };
    });
    assert.deepEqual(state, { created: 1, stopped: 1, released: 1, ready: false });
    assert.equal(received.length, before);
    console.log(stalled ? 'No worker handshake' : 'Worker startup crash', Date.now() - start, 'ms, cleaned up without false ready');
  } finally {
    workerFault = undefined;
    await page.close();
  }
}

async function checkLanguages(page, web) {
  // Verify a real bundled Fluent string rather than just the document attributes.
  const labels = { ar: 'السابقة', en: 'Previous', es: 'Anterior', fr: 'Précédent', he: 'קודם' };
  async function translated(lang) {
    await page.waitForFunction((lang, label) => {
      const html = document.documentElement;
      return html.lang === lang && html.dir === (['ar', 'he'].includes(lang) ? 'rtl' : 'ltr')
        && document.querySelector('#previous > span').textContent.trim() === label;
    }, { timeout: 5000 }, lang, labels[lang]);
  }
  await translated(web ? 'en' : 'ar');
  const prior = await page.evaluate(() => {
    const app = window.PDFViewerApplication;
    const viewport = app.pdfViewer.container;
    document.getElementById('findInput').value = 'Ref ٢٠٢٧ – מסמך';
    viewport.scrollTop = Math.min(viewport.scrollTop + 20, viewport.scrollHeight - viewport.clientHeight);
    window.originalPdf = app.pdfDocument;
    return { page: app.pdfViewer.currentPageNumber, top: viewport.scrollTop };
  });
  for (const locale of (web ? ['he', 'fr', 'en'] : ['es', 'he', 'fr', 'en', 'ar'])) {
    await page.evaluate(locale => window.postMessage({ action: 'setLocale', locale }, '*'), locale);
    await translated(locale);
    const state = await page.evaluate(() => {
      const app = window.PDFViewerApplication;
      return { page: app.pdfViewer.currentPageNumber, top: app.pdfViewer.container.scrollTop,
        term: document.getElementById('findInput').value, same: app.pdfDocument === window.originalPdf,
        ready: window.events.filter(m => m.pdfViewerReady).length };
    });
    assert.deepEqual(state, { ...prior, term: 'Ref ٢٠٢٧ – מסמך', same: true, ready: 1 });
  }
  await page.evaluate(() => { delete window.originalPdf; });
  console.log('PDF language changes preserved search text, scroll, page, document and a single ready message.');
}

async function check(browser, url, web, urlForAssets) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(String(err)));
  page.on('console', m => { if (/Content Security Policy|worker failed|fake worker/i.test(m.text())) errors.push(m.text()); });
  const requests = received.length;
  const workerReads = [];
  page.on('request', request => {
    if (request.url() === urlForAssets + '/pdf.js/build/pdf.worker.mjs') workerReads.push(request.resourceType());
  });
  await page.evaluateOnNewDocument(() => {
    window.events = [];
    let acquired = false;
    window.acquireVsCodeApi = () => {
      if (acquired) throw Error('The webview API is already acquired');
      acquired = true;
      return { postMessage: m => window.events.push(m) };
    };
  });
  await page.goto(url + (web ? '/web' : '/desktop'));
  const selector = 'a[data-editorlm-evidence]';
  try {
    await page.waitForSelector(selector, { visible: true, timeout: 12000 });
    await page.click(selector);
    assert.equal(await page.evaluate(() => window.events.find(m => m.evidenceLink)?.evidenceLink), expected);
    assert.equal(await page.evaluate(() => window.events.find(m => m.pdfPageApplied)?.pdfPageApplied), 1);
    assert.equal(received[requests], web ? undefined : 'bytes=0-');
    await checkLanguages(page, web);
    assert.equal(received.length, requests + 1, 'changing language must not request the PDF again');
    if (web) {
      await page.evaluate(() => document.getElementById('printButton').click());
      assert.equal(await page.evaluate(() => window.events.filter(m => m.printPdf).length), 1);
    } else {
      // VSCodium grants the document access to the packaged module. A
      // dynamic import from a tiny bootstrap worker can stall before the
      // document request. Prove the module came through the webview and
      // that real decoding stayed in a single dedicated worker.
      assert.deepEqual(workerReads, ['fetch']);
      const [worker] = page.workers();
      assert.ok(worker && worker.url().startsWith('blob:'));
      const assets = await worker.evaluate(async root => {
        const local = async name => {
          const response = await fetch(new URL(name, root), { redirect: "error" });
          if (!response.ok) throw new Error("Missing local decoder asset " + name);
          return response.arrayBuffer();
        };
        const decoder = await WebAssembly.compile(await local("wasm/jbig2.wasm"));
        const cmap = await local("cmaps/78-EUC-H.bcmap");
        return decoder instanceof WebAssembly.Module && cmap.byteLength > 0;
      }, new URL('/pdf.js/web/', urlForAssets).href);
      assert.ok(assets);
      // Navigate an already open document and hold its last page across a
      // replacement, while another navigation arrives during the reload.
      const pages = await page.evaluate(() => window.PDFViewerApplication.pdfViewer.pagesCount);
      await page.evaluate(n => {
        window.postMessage({ action: 'goToPage', page: n }, '*');
        window.postMessage({ action: 'reload' }, '*');
        window.postMessage({ action: 'goToPage', page: 1 }, '*');
      }, pages);
      await page.waitForFunction(() => window.events.filter(m => m.pdfPageApplied).length >= 3);
      assert.deepEqual(await page.evaluate(() => window.events.filter(m => m.pdfPageApplied).map(m => m.pdfPageApplied)), [1, pages, 1]);
      assert.equal(received.length, requests + 2);
      assert.equal(received.at(-1), 'bytes=0-');
      assert.deepEqual(workerReads, ['fetch']);
      assert.equal(page.workers().length, 1);
      assert.equal(page.workers()[0], worker);
      // A frozen view may be restored. Only a final pagehide releases the worker.
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
      assert.equal(page.workers()[0], worker);
      const stopped = new Promise(resolve => page.once('workerdestroyed', resolve));
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
      assert.equal(await Promise.race([stopped, new Promise(done => setTimeout(done, 3000))]), worker);
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error('Webview errors', errors);
    throw error;
  } finally { await page.close(); }
}

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let desktopHtml, browserHtml;
  const wrapper = http.createServer((req, res) => {
    if (!['/desktop', '/web'].includes(req.url)) { res.writeHead(204); return res.end(); }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(req.url === '/web' ? browserHtml : desktopHtml);
  });
  try {
    desktopHtml = viewerHtml(origin, false);
    browserHtml = viewerHtml(origin, true);
    await new Promise(resolve => wrapper.listen(0, '127.0.0.1', resolve));
    wrapperOrigin = 'http://127.0.0.1:' + wrapper.address().port;
    await require('./qa-browser.cjs').withTestBrowser(puppeteer, async browser => {
      await check(browser, wrapperOrigin, false, origin);
      await check(browser, wrapperOrigin, true, origin);
      await checkWorkerFailure(browser, wrapperOrigin, false);
      await checkWorkerFailure(browser, wrapperOrigin, true);
      console.log('PDF evidence click, navigation on reload, range requests and browser print passed under the provider CSP.');
    }, wrapper);
  } finally { server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
