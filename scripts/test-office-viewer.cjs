if (require.main === module) require('./test-report.cjs').superviseEntry('test-office-viewer');
// Browser acceptance of the built renderer (or a supplied VSIX) with a synthetic DOCX. No Office
// installation, project source, external website or active profile is used.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const JSZip = require(path.join(root, 'vendor/office-viewer-build/node_modules/jszip'));
const puppeteer = require(path.join(root, 'vendor/rtf-markdown-editor/node_modules/puppeteer-core'));
const output = path.join(process.env.EDITORLM_TEST_REPORT || root, 'office-navigation');
const dist = path.join(root, 'vendor/office-viewer-build/extension/dist');
const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const packagePath = process.argv[2];
  const packagedAssets = packagePath
    ? await JSZip.loadAsync(fs.readFileSync(packagePath)) : null;
  if (packagedAssets) assert(packagedAssets.file('extension/dist/webview.js'), 'Missing packaged webview');
  const slide = 'editorlm://editorlm.editorlm/open-slide?path=' +
    encodeURIComponent('sources/מצגת 4.2 #1.pptx') + '&slide=26&end=27';
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', `<Relationships xmlns="${rel}"><Relationship Id="main" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="${rel}"><Relationship Id="rule" Type="${r}/hyperlink" TargetMode="External" Target="file:///C:/fixture/rules.html"/><Relationship Id="pdf" Type="${r}/hyperlink" TargetMode="External" Target="vscode://editorlm.editorlm/open-pdf?path=sources%2Ffixture.pdf&amp;page=3"/><Relationship Id="slide" Type="${r}/hyperlink" TargetMode="External" Target="${slide.replaceAll('&', '&amp;')}"/></Relationships>`);
  zip.file('word/document.xml', `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body><w:p><w:r><w:t>EditorLM link verification</w:t></w:r></w:p><w:p><w:hyperlink r:id="rule" w:anchor="Seif9"><w:r><w:rPr><w:color w:val="0000FF"/><w:u w:val="single"/></w:rPr><w:t>Regulation section 9</w:t></w:r></w:hyperlink></w:p><w:p><w:hyperlink r:id="pdf"><w:r><w:rPr><w:color w:val="0000FF"/><w:u w:val="single"/></w:rPr><w:t>Evidence page 3</w:t></w:r></w:hyperlink></w:p><w:p><w:hyperlink r:id="slide"><w:r><w:rPr><w:color w:val="0000FF"/><w:u w:val="single"/></w:rPr><w:t>שקפים 26–27</w:t></w:r></w:hyperlink></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`);
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  const html = `<!doctype html><html><meta charset="utf-8"><style>body{margin:0;background:#ddd}#viewer-container{height:850px;overflow:auto}#find-popup{display:none}</style><body>
    <button id="zoom-out">-</button><span id="zoom-label"></span><button id="zoom-in">+</button>
    <div id="find-popup"><input id="find-input"><span id="find-status"></span><button id="find-previous"></button><button id="find-next"></button><button id="find-close"></button></div>
    <div id="viewer-container"><div id="status">Loading</div></div>
    <script>window.__OOXML_FILE_TYPE__='docx';window.__OOXML_SELECTION_SESSION__=1;window.messages=[];
    window.acquireVsCodeApi=()=>({getState:()=>null,setState:()=>{},postMessage:m=>{messages.push(m);if(m.type==='webview-ready')setTimeout(()=>window.postMessage({type:'ooxml-init',fileType:'docx',url:'/fixture.docx',useGoogleFonts:false,selectionSession:1},'*'),0)}});</script><script src="/dist/webview.js"></script></body></html>`;
  let documentRequests = 0;
  const ranges = [];
  const server = http.createServer(async (req, res) => {
    if (req.url === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(html); }
    if (req.url === '/fixture.docx') { ranges.push(req.headers.range); documentRequests++; return res.end(bytes); }
    if (req.url?.startsWith('/dist/')) {
      if (packagedAssets) {
        const asset = packagedAssets.file(`extension${req.url}`);
        if (!asset) { res.statusCode = 404; return res.end(); }
        try {
          res.setHeader('Content-Type', req.url.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8');
          return res.end(await asset.async('nodebuffer'));
        } catch { res.statusCode = 500; return res.end(); }
      }
      const name = path.resolve(dist, req.url.slice(6));
      if (name.startsWith(dist + path.sep) && fs.existsSync(name)) {
        res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8');
        return fs.createReadStream(name).pipe(res);
      }
    }
    res.statusCode = 404; res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await require('./qa-browser.cjs').withTestBrowser(puppeteer, async browser => {
    const page = await browser.newPage();
    // Model VS Code's webview-only asset routing: parser workers cannot fetch
    // extension resources themselves. The page must pass self-contained WASM.
    await page.evaluateOnNewDocument(() => {
      const createObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = blob => {
        if (blob.type.includes('javascript')) {
          const denyWorkerWasm = `const originalFetch = self.fetch.bind(self);
            self.fetch = (input, init) => /_parser_bg\\.wasm(?:$|[?#])/.test(String(input))
              ? Promise.resolve(new Response('', {status: 404})) : originalFetch(input, init);`;
          return createObjectURL(new Blob([denyWorkerWasm, blob], { type: blob.type }));
        }
        return createObjectURL(blob);
      };
    });
    await page.setViewport({ width: 1200, height: 950 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', req => req.url().startsWith('http://127.0.0.1:') || req.url().startsWith('data:') || req.url().startsWith('blob:') ? req.continue() : req.abort());
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    try {
      await page.waitForFunction(() => document.querySelector('#status').style.display === 'none' || document.querySelector('#status').dataset.state === 'error', { timeout: 30000 });
    } catch (error) {
      await page.screenshot({ path: path.join(output, 'failure.png') });
      throw new Error(JSON.stringify({ errors, messages: await page.evaluate(() => window.messages), cause: String(error) }));
    }
    assert.equal(await page.$eval('#status', el => el.dataset.state), undefined, await page.$eval('#status', el => el.textContent));
    assert.equal(documentRequests, 1);
    // Duplicate init must not create a second viewer in the same runtime.
    await page.evaluate(() => window.postMessage({ type: 'ooxml-init', selectionSession: 1, url: '/fixture.docx' }, '*'));
    // Flush the message task before inspecting network requests.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
    assert.equal(documentRequests, 1);
    // Recreating the iframe runs identical HTML with the same host session.
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#status').style.display === 'none' || document.querySelector('#status').dataset.state === 'error', { timeout: 30000 });
    assert.equal(await page.$eval('#status', el => el.dataset.state), undefined, await page.$eval('#status', el => el.textContent));
    assert.equal(documentRequests, 2);
    fs.writeFileSync(path.join(output, 'rendered.html'), await page.content());
    await page.screenshot({ path: path.join(output, 'viewer.png'), fullPage: true });
    // Painting can finish before the asynchronous text/hyperlink overlay.
    await page.waitForSelector('span[title="file:///C:/fixture/rules.html#Seif9"]', { timeout: 30000 });
    await page.click('span[title="file:///C:/fixture/rules.html#Seif9"]');
    await page.click('span[title^="vscode://editorlm.editorlm/open-pdf"]');
    await page.click('span[title^="editorlm://editorlm.editorlm/open-slide"]');
    await page.waitForFunction(() => window.messages.filter(m => m.type === 'open-document-link').length === 3, { timeout: 5000 });
    const opened = await page.evaluate(() => window.messages.filter(m => m.type === 'open-document-link'));
    assert.deepEqual(opened.map(m => m.url), ['file:///C:/fixture/rules.html#Seif9', 'vscode://editorlm.editorlm/open-pdf?path=sources%2Ffixture.pdf&page=3', slide]);
    if (packagedAssets && JSON.parse(await packagedAssets.file('extension/package.json').async('string')).version === '0.92.0') {
      assert.deepEqual(ranges, ['bytes=0-', 'bytes=0-']);
    }
    assert(opened.every(m => m.fileType === 'docx' && m.selectionSession === 1));
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ screenshot: path.join(output, 'viewer.png'), messages: await page.evaluate(() => window.messages), links: await page.$$eval('a', nodes => nodes.map(n => ({ href: n.href, text: n.textContent }))) }));
  }, server);
})().catch(error => { console.error(error); process.exitCode = 1; });
