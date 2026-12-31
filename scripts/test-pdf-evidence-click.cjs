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
  }, assetRoot + '/', 1);
}

const received = [];
let wrapperOrigin;
const server = http.createServer((req, res) => {
  const key = new URL(req.url, 'http://localhost').pathname;
  if (wrapperOrigin) res.setHeader('Access-Control-Allow-Origin', wrapperOrigin);
  if (key === '/fixture.pdf') {
    received.push(req.headers.range);
    res.setHeader('Content-Type', 'application/pdf');
    return res.end(fs.readFileSync(pdf));
  }
  const file = path.resolve(root, '.' + key);
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, {throwIfNoEntry:false})?.isFile()) {
    res.writeHead(404); return res.end();
  }
  res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
  res.end(fs.readFileSync(file));
});

async function check(browser, url, web) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(String(err)));
  page.on('console', m => { if (/Content Security Policy|worker failed|fake worker/i.test(m.text())) errors.push(m.text()); });
  const requests = received.length;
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
    if (web) {
      await page.evaluate(() => document.getElementById('printButton').click());
      assert.equal(await page.evaluate(() => window.events.filter(m => m.printPdf).length), 1);
    } else {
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
      await check(browser, wrapperOrigin, false);
      await check(browser, wrapperOrigin, true);
      console.log('PDF evidence click, navigation on reload, range requests and browser print passed under the provider CSP.');
    }, wrapper);
  } finally { server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
