// Offline acceptance against the actual webview HTML and built/packaged renderer.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const build = path.join(root, 'vendor/office-viewer-build');
const JSZip = require(path.join(build, 'node_modules/jszip'));
const esbuild = require(path.join(build, 'node_modules/esbuild'));
const puppeteer = require(path.join(root, 'vendor/rtf-markdown-editor/node_modules/puppeteer-core'));

(async () => {
  const output = path.join(root, 'output/playwright/pptx-media');
  fs.mkdirSync(output, { recursive: true });
  const fixturePath = path.join(output, 'media-fixture.pptx');
  execFileSync(process.env.EDITORLM_TEST_SERVICE_PYTHON || 'python', [path.join(root, 'test/pptx_media_test.py'), '--fixture', fixturePath]);
  const fixture = await JSZip.loadAsync(fs.readFileSync(fixturePath));
  const packagePath = process.argv[2];
  const originalPath = process.argv[3];
  const packaged = packagePath ? await JSZip.loadAsync(fs.readFileSync(packagePath)) : null;
  const htmlModule = await esbuild.build({ entryPoints: [path.join(root, 'vendor/office-viewer-source/packages/vscode-extension/src/webviewHtml.ts')],
    bundle: true, platform: 'node', format: 'cjs', external: ['vscode'], write: false });
  const exports = {};
  const module = { exports };
  vm.runInNewContext(htmlModule.outputFiles[0].text, { module, exports, require: name => {
    assert.equal(name, 'vscode'); return { Uri: { joinPath: (base, ...parts) => base + '/' + parts.join('/') } };
  } });
  let bytes, html;
  const server = http.createServer(async (req, res) => {
    if (req.url === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(html); }
    if (req.url === '/fixture.pptx') return res.end(bytes);
    if (req.url?.startsWith('/dist/')) {
      const name = req.url.slice(6);
      if (name.includes('..')) { res.statusCode = 400; return res.end(); }
      const asset = packaged ? await packaged.file('extension/dist/' + name)?.async('nodebuffer')
        : fs.existsSync(path.join(build, 'extension/dist', name)) && fs.readFileSync(path.join(build, 'extension/dist', name));
      if (asset) { res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript'); return res.end(asset); }
    }
    res.statusCode = 404; res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  html = module.exports.getWebviewHtml({ cspSource: origin, asWebviewUri: uri => uri }, origin, 'pptx', false, 1);
  const browser = await puppeteer.launch({ executablePath: process.env.EDITORLM_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true,
    userDataDir: fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'editorlm-pptx-qa-')), args: ['--disable-background-networking', '--no-first-run'] });
  const reports = [];
  try {
    const recorder = await browser.newPage();
    const video = await recorder.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 36;
      const context = canvas.getContext('2d');
      const stream = canvas.captureStream(10), chunks = [];
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
      recorder.ondataavailable = e => chunks.push(e.data);
      const stopped = new Promise(resolve => recorder.onstop = resolve);
      recorder.start();
      for (let i = 0; i < 10; i++) { context.fillStyle = i % 2 ? 'red' : 'blue'; context.fillRect(0, 0, 64, 36); await new Promise(r => setTimeout(r, 100)); }
      recorder.stop(); await stopped; stream.getTracks().forEach(track => track.stop());
      return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
    });
    await recorder.close();
    for (const scenario of (originalPath ? ['original'] : ['healthy-after-missing', 'decode-failure'])) {
      fixture.file('ppt/media/media3.mp4', scenario === 'healthy-after-missing' ? Buffer.from(video) : Buffer.from('invalid video'));
      fixture.file('[Content_Types].xml', (await fixture.file('[Content_Types].xml').async('string')).replaceAll('video/mp4', 'video/webm'));
      bytes = originalPath ? fs.readFileSync(originalPath) : await fixture.generateAsync({ type: 'nodebuffer' });
      const page = await browser.newPage(), errors = [], externalRequests = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', async msg => { if (msg.type() === 'warn' || msg.type() === 'error') console.log('browser:', ...(await Promise.all(msg.args().map(arg => arg.jsonValue())))); });
      await page.setRequestInterception(true);
      page.on('request', req => {
        if (req.url().startsWith(origin) || /^(blob:|data:)/.test(req.url())) return req.continue();
        externalRequests.push(req.url()); return req.abort();
      });
      await page.evaluateOnNewDocument(() => {
        window.messages = []; window.mediaWarnings = []; window.mediaElements = []; window.mediaLabels = [];
        window.acquireVsCodeApi = () => ({ getState: () => null, setState: () => {}, postMessage: msg => {
          window.messages.push(msg);
          if (msg.type === 'webview-ready') setTimeout(() => window.postMessage({ type: 'ooxml-init', url: '/fixture.pptx', useGoogleFonts: false, selectionSession: 1 }, '*'), 0);
        } });
        const warn = console.warn;
        console.warn = (...args) => { if (args[0] === '[EditorLM PPTX media]') window.mediaWarnings.push(args[1]); warn(...args); };
        const create = document.createElement.bind(document);
        document.createElement = (name, ...args) => { const node = create(name, ...args); if (name === 'video') window.mediaElements.push(node); return node; };
        const fill = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function(text, ...args) { if (text === 'Media unavailable') window.mediaLabels.push(text); return fill.call(this, text, ...args); };
      });
      await page.setViewport({ width: 1200, height: 900 });
      await page.goto(origin);
      await page.waitForFunction(() => document.querySelector('#status').style.display === 'none' || document.querySelector('#status').dataset.state === 'error');
      assert.equal(await page.$eval('#status', el => el.dataset.state), undefined, await page.$eval('#status', el => el.textContent));
      if (scenario === 'original') {
        // Visit media-bearing slides with playback enabled before going to 48.
        for (const index of [4, 5, 6, 13, 17, 46]) {
          await page.evaluate(index => { const host = Array.from(document.querySelectorAll('div')).find(el => ['auto', 'scroll'].includes(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight); host.scrollTop = host.scrollHeight * index / 48; }, index);
          await page.waitForFunction(index => window.messages.some(m => m.type === 'viewer-location' && m.location.slideIndex >= index - 1), {}, index);
          await new Promise(resolve => setTimeout(resolve, 600));
          if (index === 4) {
            await page.waitForFunction(() => window.mediaElements.some(v => v.readyState >= 2));
            await page.mouse.click(1100, 850);
            await page.evaluate(() => window.mediaElements.find(v => v.readyState >= 2).play());
            assert(await page.evaluate(() => window.mediaElements.some(v => !v.paused)), 'Original internal MP4 did not play');
          }
          await page.screenshot({ path: path.join(output, 'original-slide-' + (index + 1) + '.png') });
        }
        await page.waitForFunction(() => window.mediaWarnings.some(w => w.slideNumber === 6 && w.failureKind === 'external') && window.mediaWarnings.some(w => w.slideNumber === 7 && w.failureKind === 'external'));
      } else await page.waitForFunction(() => window.mediaWarnings.some(w => w.failureKind === 'external') && window.mediaWarnings.some(w => w.failureKind === 'missing'));
      if (scenario === 'healthy-after-missing') {
        await page.waitForFunction(() => window.mediaElements.some(v => v.readyState >= 2));
        // A trusted click unlocks playback; only the valid embedded media has a src.
        await page.mouse.click(1100, 850);
        await page.evaluate(() => window.mediaElements.find(v => v.readyState >= 2).play());
        assert(await page.evaluate(() => window.mediaElements.some(v => !v.paused)), 'Internal video playback failed');
      } else if (scenario === 'decode-failure') await page.waitForFunction(() => window.mediaWarnings.some(w => w.failureKind === 'decode'));
      assert(await page.evaluate(() => window.mediaLabels.length > 0), 'No local unavailable label painted');
      await page.screenshot({ path: path.join(output, scenario + '.png') });
      const before = await page.$eval('#zoom-label', el => el.textContent);
      await page.click('#zoom-in');
      await page.waitForFunction(value => document.querySelector('#zoom-label').textContent !== value, {}, before);
      await page.mouse.move(600, 400); await page.mouse.wheel({ deltaY: 1500 });
      await page.waitForFunction(() => window.messages.some(m => m.type === 'viewer-location' && m.location.slideIndex > 0));
      await page.evaluate(() => { const host = Array.from(document.querySelectorAll('div')).find(el => ['auto', 'scroll'].includes(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight); if (!host) throw Error('Scroll host missing'); host.scrollTop = host.scrollHeight; });
      await page.waitForFunction(() => window.messages.some(m => m.type === 'viewer-location' && m.location.slideIndex === 47));
      assert.equal(await page.$eval('#status', el => el.dataset.state), undefined);
      assert.deepEqual(errors, []); assert.deepEqual(externalRequests, []);
      await page.screenshot({ path: path.join(output, scenario + '-slide48.png') });
      reports.push({ scenario, slide48: true, zoomAndWheel: true, errors, externalRequests, warnings: await page.evaluate(() => window.mediaWarnings.map(({ cause, ...rest }) => rest)) });
      await page.close();
    }
    fs.writeFileSync(path.join(output, originalPath ? 'original-receipt.json' : 'receipt.json'), JSON.stringify(reports, null, 2));
    console.log(JSON.stringify(reports));
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
