// Local, isolated browser acceptance. Uses bundled PDF.js and a bundled sample;
// never opens a user profile, remote workspace, or user document.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const puppeteer = require('../vendor/rtf-markdown-editor/node_modules/puppeteer-core');
const root = path.resolve(__dirname, '..');
const assets = path.join(root, 'resources/pdf-viewer/assets');
const previewScript = fs.readFileSync(path.join(root, 'resources/markdown-preview/pdf-page-links.js'));
const bootstrap = `
import { PDFViewerApplication as app, PDFViewerApplicationOptions as options } from '/pdf.js/web/viewer.mjs';
// Match the embedded production viewer, which does not use browser history.
options.set('disableHistory', true);
window.messages = [];
window.acquireVsCodeApi = () => ({postMessage: message => window.messages.push(message)});
const load = app.load;
app.load = function(pdf) {
  localStorage.setItem('pdfjs.history', JSON.stringify({files:[{fingerprint:pdf.fingerprints[0],page:3,zoom:'auto',scrollLeft:'0',scrollTop:'792'}]}));
  const layout = pdf.getPageLayout.bind(pdf);
  pdf.getPageLayout = async () => { await new Promise(resolve => setTimeout(resolve, 700)); return layout(); };
  return load.call(this, pdf);
};
await import('/main.mjs');
await app.initializedPromise;
app.eventBus.on('documentinit', () => window.documentInits = (window.documentInits || 0) + 1);
`;
function viewerHtml(page) {
  const config = {url:'/pdf.js/web/compressed.tracemonkey-pldi-09.pdf',defaultZoomValue:'auto',sidebarViewOnLoad:0,...(page ? {initialPage:page} : {})};
  return fs.readFileSync(path.join(assets,'pdf.js/web/viewer.html'),'utf8')
    .replace('<script src="../build/pdf.mjs" type="module"></script>', '<script src="/pdf.js/build/pdf.mjs" type="module"></script>')
    .replace('<script src="viewer.mjs" type="module"></script>', '<script src="/viewer-bootstrap.mjs" type="module"></script>')
    .replace('href="viewer.css"', 'href="/pdf.js/web/viewer.css"')
    .replace('href="locale/locale.json"', 'href="/pdf.js/web/locale/locale.json"')
    .replace('<title>PDF.js viewer</title>', `<title>PDF navigation test</title><meta id="pdf-view-config" data-config="${JSON.stringify(config).replace(/"/g,'&quot;')}">`);
}
const previewHtml = `<!doctype html><meta id="vscode-markdown-preview-data" data-settings='{"source":"vscode-remote://workspace/srv/project/work/guide.md"}'>
<a id="p20" href="../sources/Intro%2BFourierI_slides.pdf#page=20"><span>Page 20</span></a>
<a id="p7" href="../sources/Intro%2BFourierI_slides.pdf#page=7">Page 7</a>
<script>
window.opened=[]; window.relativeResolverCalls=0;
// Native Markdown uses document capture; the webview forwards the absolute
// anchor from window bubbling. Keep both phases in the real DOM regression.
document.addEventListener('click', event => {
  const link=event.target.closest('a'); if(!link) return;
  const href=link.getAttribute('data-href')||link.getAttribute('href');
  if(!/^[a-z-]+:/i.test(href)) { window.relativeResolverCalls++; event.preventDefault(); event.stopPropagation(); }
},true);
window.addEventListener('click',event=>{const link=event.target.closest('a');if(link){window.opened.push(link.href);event.preventDefault();}});
</script><script src="/preview-links.js"></script>`;
(async () => {
  const server = http.createServer((req,res) => {
    const url = new URL(req.url,'http://localhost');
    if(url.pathname === '/preview') {res.setHeader('Content-Type','text/html'); return res.end(previewHtml);}
    if(url.pathname === '/preview-links.js') {res.setHeader('Content-Type','text/javascript'); return res.end(previewScript);}
    if(url.pathname === '/viewer') {res.setHeader('Content-Type','text/html'); return res.end(viewerHtml(Number(url.searchParams.get('page'))));}
    if(url.pathname === '/viewer-bootstrap.mjs') {res.setHeader('Content-Type','text/javascript'); return res.end(bootstrap);}
    const file = path.resolve(assets,'.'+decodeURIComponent(url.pathname));
    if(!file.startsWith(assets+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()) {res.statusCode=404;return res.end();}
    const types={'.mjs':'text/javascript','.css':'text/css','.json':'application/json','.pdf':'application/pdf'};
    res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser = await puppeteer.launch({executablePath:process.env.EDITORLM_TEST_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true,args:['--disable-gpu']});
    const page = await browser.newPage();
    const origin = `http://127.0.0.1:${server.address().port}`;
    await page.setRequestInterception(true);
    page.on('request',request=>request.url().startsWith(origin+'/')||/^(data|blob):/.test(request.url())?request.continue():request.abort());
    await page.goto(origin+'/preview');
    for(const selector of ['#p20 span','#p7','#p20 span']) await page.click(selector);
    await page.waitForFunction(()=>document.querySelector('#p20').getAttribute('href').endsWith('#page=20'));
    const preview = await page.evaluate(()=>({opened:window.opened,relative:window.relativeResolverCalls,href:document.querySelector('#p20').getAttribute('href')}));
    assert.equal(preview.relative,0);
    assert.deepEqual(preview.opened.map(url=>new URL(url).searchParams.get('page')),['20','7','20']);
    assert.equal(new Set(preview.opened.map(url=>new URL(url).searchParams.get('editorlmPdfView'))).size,3);
    assert.equal(preview.href,'../sources/Intro%2BFourierI_slides.pdf#page=20');
    console.log('Native preview real DOM: 20 -> 7 -> 20, distinct targets, unchanged source link.');
    await page.close();
    for(const target of [7,4,7,0]) {
      const page = await browser.newPage();
      await page.setRequestInterception(true);
      page.on('request',request=>request.url().startsWith(origin+'/')||/^(data|blob):/.test(request.url())?request.continue():request.abort());
      await page.goto(origin+'/viewer?page='+target);
      await page.waitForFunction(()=>window.documentInits && window.PDFViewerApplication?.pdfViewer?.pageViewsReady,{timeout:15000});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const actual = await page.evaluate(()=>window.PDFViewerApplication.pdfViewer.currentPageNumber);
      assert.equal(actual,target||3,`Requested ${target||'ordinary open'} must survive late saved-view restoration`);
      console.log(`Real PDF.js: requested=${target||'ordinary open'}, final=${actual}, saved=3.`);
      await page.close();
    }
  } finally {
    if(browser) await browser.close();
    await new Promise(resolve=>server.close(resolve));
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
