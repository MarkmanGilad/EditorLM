// Exercise an actual PDF URI annotation through the bundled viewer and host message.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const puppeteer = require('../vendor/rtf-markdown-editor/node_modules/puppeteer-core');
const [pdf, expected] = process.argv.slice(2);
const root = path.resolve(__dirname, '../resources/pdf-viewer/assets');
const mime = { '.css': 'text/css', '.html': 'text/html', '.mjs': 'text/javascript' };
const server = http.createServer((req, res) => {
  const key = new URL(req.url, 'http://localhost').pathname;
  if (key === '/fixture.pdf') {
    res.setHeader('Content-Type', 'application/pdf');
    return res.end(fs.readFileSync(pdf));
  }
  const file = path.resolve(root, '.' + key);
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, {throwIfNoEntry:false})?.isFile()) {
    res.writeHead(404); return res.end();
  }
  let data = fs.readFileSync(file);
  if (key === '/pdf.js/web/viewer.html') {
    data = data.toString().replace('<head>', `<head><meta id="pdf-view-config" data-config='{"url":"/fixture.pdf"}'>
      <script>window.events=[];window.acquireVsCodeApi=()=>({postMessage:m=>window.events.push(m)})</script>`)
      .replace('src="viewer.mjs"', 'src="/main.mjs"');
  }
  res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
  res.end(data);
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await puppeteer.launch({ executablePath: process.env.EDITORLM_TEST_BROWSER,
    headless: true, args: ['--disable-background-networking', '--no-first-run'] });
  try {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port + '/pdf.js/web/viewer.html');
    const selector = 'a[data-editorlm-evidence]';
    await page.waitForSelector(selector, { visible: true });
    await page.click(selector);
    assert.equal(await page.evaluate(() => window.events.find(m => m.evidenceLink)?.evidenceLink), expected);
    console.log('PDF annotation click preserved the full evidence link.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
