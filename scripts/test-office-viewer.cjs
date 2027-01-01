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

const ordinaryAmounts = [
  ["סכום ₪1,234.50 ישולם מחר.", "₪1,234.50"],
  ["סכום של 1,234.50₪ בחשבון.", "1,234.50₪"],
  ["העסקה ב־$325.20 נרשמה.", "$325.20"],
  ["הסכום 325.20$ נרשם.", "325.20$"],
  ["שער USD -3.5% מהיום.", "USD-3.5%"],
  ["שער USD +3.5% מהיום.", "USD+3.5%"],
  ["ההפרש הוא -42 ש״ח.", "42-"],
  ["חוב בסך −123.45 הוסכם.", "123.45−"],
  ["ההפרש הוא +42 ש״ח.", "42+"],
  ["שיעור הריבית 5%–7% בשנה.", "7%–5%"],
  ["מועד 15/04/2026–28/04/2026 בלבד.", "28/04/2026–15/04/2026"],
  ["השנים 2025–2026 נבדקו.", "2026–2025"],
  ["מספר תיק 12345-06-26 נבדק.", "12345-06-26"],
  ["Office 0.92.1 הוצגה לציבור.", "Office0.92.1"],
  ["החלטת U.S.A. בתיק קודמת.", "U.S.A"],
  ["English test -42, +42, $325.20, 325.20$, ₪1,234.50, 25₪.", "-42,+42,$325.20,325.20$,₪1,234.50,25₪"],
  ["USD -3.5% or +3.5% on 31/12/2026.", "USD-3.5%or+3.5%on31/12/2026."],
  ["Rates 5%–7% in 2025–2026 for €21.75.", "5%–7%in2025–2026for€21.75"]
];
const mixed = [
  'AI משולב במשפט עברי עם מספר 123.',
  'AI מאמר נבדק AI מאמר נבדק.',
  'English only, same text in Word.',
  'מילה כפולה מילה כפולה.',
  'דוגמה בעברית עם תאריך 31/12/2026 וסכום 1,234.50 ₪.',
];

// Exercise the packaged text-selection layer and the existing reading-tag
// protocol. The host double marks only the second occurrence in its source.
async function checkMixedText(page, bytes, zoom, jump = false) {
  const wait = (action, after = 0) => page.waitForFunction((name, last) =>
    window.messages.some(m => m.packet?.action === name && (!last || m.packet.request > last)),
  { timeout: 7000 }, action, after);
  const send = (action, fields = {}) => page.evaluate((name, payload) => {
    const { type, selectionSession, packet } = window.messages.find(m => m.packet?.action === 'ready');
    postMessage({ type, selectionSession, packet: { action: name, instance: packet.instance, gen: 1, ...payload } }, '*');
  }, action, fields);
  await wait('ready');
  await send('begin', { language:'he' });
  await wait('bound');
  const digest = await page.evaluate(() => window.messages.find(m => m.packet?.action === 'bound').packet.sha256);
  assert.equal(digest, require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
  await send('render', { hasMarks:true });
  let request = 0;
  for (let step = 0; step <= Number(zoom); step++) {
    if (step) await page.click('#zoom-in');
    await wait('page', request);
    const packet = await page.evaluate(() => window.messages.filter(m => m.packet?.action === 'page').at(-1).packet);
    request = packet.request;
    assert.deepEqual(mixed.map((_, i) => packet.groups.find(g => g.key === 'body:body:' + (4+i))?.text), mixed);
    const name = 'מאמר נבדק';
    const start = mixed[1].lastIndexOf(name);
    assert(start > mixed[1].indexOf(name));
    await send('paint', { page:1, request, groups:[{ key:'body:body:5', marks:[
      { id:'second', color:'#ff9900', start, end:start+name.length, first:true },
    ] }] });
    await page.waitForSelector('.elm-reading-chip', { timeout: 5000 });
    const view = await page.evaluate(() => {
      const spans = i => [...document.querySelectorAll('[data-ooxml-selection-run="docx"][data-source-path="['+i+']"]')];
      const x = t => spans(4).find(e => e.textContent.trim() === t)?.getBoundingClientRect().left;
      const words = spans(5).filter(e => e.textContent.trim() === 'מאמר')
        .sort((a,b) => b.getBoundingClientRect().left-a.getBoundingClientRect().left);
      const chips = [...document.querySelectorAll('.elm-reading-chip')].map(e => e.getBoundingClientRect());
      const marked = words.map(e => {
        const box = e.getBoundingClientRect();
        const cx = box.left + box.width/2, cy = box.top + box.height/2;
        return chips.some(c => c.left <= cx && cx <= c.right && c.top <= cy && cy <= c.bottom);
      });
      // Verify the browser's actual selection without touching the system clipboard.
      const range = document.createRange(), selection = getSelection();
      range.selectNodeContents(words[1]);
      selection.removeAllRanges();
      selection.addRange(range);
      const selected = selection.toString().trim();
      selection.removeAllRanges();
      return { marked, selected, order:['.', '123', 'מספר', 'משולב', 'AI'].map(x) };
    });
    assert.deepEqual(view.marked, [false,true]);
    assert.equal(view.selected, 'מאמר');
    if (jump) {
      await send('go', { id:'second', key:'body:body:5', page:1, serial:1 });
      await wait('arrived');
      assert(await page.evaluate(() => window.messages.find(m => m.packet?.action === 'arrived').packet.shown));
    }
    assert(view.order.every((v, i) => Number.isFinite(v) && (!i || v > view.order[i-1])), JSON.stringify(view));
  }
}

async function checkNarrowPane(page, load) {
  const reload = async () => {
    await page.reload();
    await page.waitForSelector('[data-source-story="body"][data-source-path="[5]"]');
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  const origin = () => page.evaluate(() => {
    const pane = document.querySelector('canvas').parentElement.parentElement;
    const label = document.querySelector('#zoom-label').textContent;
    const words = [...pane.querySelectorAll('[data-source-story="body"][data-source-path="[5]"]')];
    const visible = words.length && words.every(e => {
      const r = e.getBoundingClientRect();
      return r.left >= 0 && r.right <= pane.clientWidth;
    });
    return { left:pane.scrollLeft, top:pane.scrollTop, visible, label };
  });
  await page.setViewport({ width:464, height:838 });
  const source = await load('מילים חוזרות');
  await reload();
  const start = await origin();
  assert(start.visible && start.left > 0 && !start.top && start.label === '100%', JSON.stringify(start));
  await page.screenshot({ path:path.join(output, 'word-narrow.png') });
  // Simulate manual horizontal scrolling to zero inside the isolated browser.
  await page.mouse.move(300,350);
  await page.mouse.wheel({ deltaX:-1000 });
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('pan') || 'null')?.editorlmWordPan?.left === 0);
  await reload();
  assert.equal((await origin()).left, 0, 'a saved zero is a real position');
  await checkMixedText(page, source, false, true);
  const target = await page.evaluate(() => {
    const chip = document.querySelector('.elm-reading-chip.elm-destination').getBoundingClientRect();
    return chip.right > 0 && chip.left < document.querySelector('canvas').parentElement.parentElement.clientWidth &&
      chip.bottom > 0 && chip.top < innerHeight;
  });
  assert(target, 'the second occurrence must be visible after a tag jump');
  await page.screenshot({ path:path.join(output,'word-narrow-tag.png') });
  await reload();
  assert.equal((await origin()).left, 0, 'navigation must not replace the manual position');
  await load('English only', true);
  await reload();
  assert.equal((await origin()).left, 0);
  await load('כותרת חדשה');
  await reload();
  assert((await origin()).visible, 'another document must not inherit a saved pan');
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const packagePath = process.argv[2];
  const packagedAssets = packagePath
    ? await JSZip.loadAsync(fs.readFileSync(packagePath)) : null;
  if (packagedAssets) assert(packagedAssets.file('extension/dist/webview.js'), 'Missing packaged webview');
  const slide = 'editorlm://editorlm.editorlm/open-slide?path=' +
    encodeURIComponent('sources/מצגת 4.2 #1.pptx') + '&slide=26&end=27';
  const version = packagedAssets && JSON.parse(await packagedAssets.file('extension/package.json').async('string')).version;
  const verifyMarked = !packagedAssets || version === '0.92.3' || version === '0.92.4';
  const verifyAmounts = verifyMarked || version === '0.92.2';
  const amounts = verifyMarked ? [...ordinaryAmounts,
    ['הפער הוא \u200e-5.6% לעומת אשתקד.', '-5.6%'],
    ['מבחן AI ושיעור \u200e-5.5%\u200e רצוי.', '-5.5%'],
    ['שער USD \u200e-3.50%\u200e להיום.', 'USD-3.50%'],
  ] : ordinaryAmounts;
  const verifyMixed = verifyAmounts || version === '0.92.1';
  const paragraphSamples = lines => lines.map(line =>
    '<w:p><w:pPr>' + (/[א-ת]/.test(line) ? '<w:bidi/><w:jc w:val="start"/>' : '') +
      '</w:pPr><w:r><w:t>' + line + '</w:t></w:r></w:p>').join('');
  const samples = (verifyMixed ? paragraphSamples(mixed) : '') +
    (verifyAmounts ? paragraphSamples(amounts.map(([line]) => line)) : '');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', `<Relationships xmlns="${rel}"><Relationship Id="main" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="${rel}"><Relationship Id="rule" Type="${r}/hyperlink" TargetMode="External" Target="file:///C:/fixture/rules.html"/><Relationship Id="pdf" Type="${r}/hyperlink" TargetMode="External" Target="vscode://editorlm.editorlm/open-pdf?path=sources%2Ffixture.pdf&amp;page=3"/><Relationship Id="slide" Type="${r}/hyperlink" TargetMode="External" Target="${slide.replaceAll('&', '&amp;')}"/></Relationships>`);
  zip.file('word/document.xml', `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body><w:p><w:r><w:t>EditorLM link verification</w:t></w:r></w:p><w:p><w:hyperlink r:id="rule" w:anchor="Seif9"><w:r><w:rPr><w:color w:val="0000FF"/><w:u w:val="single"/></w:rPr><w:t>Regulation section 9</w:t></w:r></w:hyperlink></w:p><w:p><w:hyperlink r:id="pdf"><w:r><w:rPr><w:color w:val="0000FF"/><w:u w:val="single"/></w:rPr><w:t>Evidence page 3</w:t></w:r></w:hyperlink></w:p><w:p><w:hyperlink r:id="slide"><w:r><w:rPr><w:color w:val="0000FF"/><w:u w:val="single"/></w:rPr><w:t>שקפים 26–27</w:t></w:r></w:hyperlink></w:p>${samples}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`);
  let bytes = await zip.generateAsync({ type: 'nodebuffer' });
  const html = `<!doctype html><html><meta charset="utf-8"><style>body{margin:0;background:#ddd}#viewer-container{height:850px;overflow:auto}#find-popup{display:none}</style><body>
    <button id="zoom-out">-</button><span id="zoom-label"></span><button id="zoom-in">+</button>
    <div id="find-popup"><input id="find-input"><span id="find-status"></span><button id="find-previous"></button><button id="find-next"></button><button id="find-close"></button></div>
    <div id="viewer-container"><div id="status">Loading</div></div>
    <script>window.__OOXML_FILE_TYPE__='docx';window.__OOXML_SELECTION_SESSION__=1;window.messages=[];
    window.acquireVsCodeApi=()=>({getState:()=>JSON.parse(sessionStorage.getItem('pan')||'null'),setState:v=>sessionStorage.setItem('pan',JSON.stringify(v)),postMessage:m=>{messages.push(m);if(m.type==='webview-ready')setTimeout(()=>window.postMessage({type:'ooxml-init',fileType:'docx',url:'/fixture.docx',useGoogleFonts:false,selectionSession:1},'*'),0)}});</script><script src="/dist/webview.js"></script></body></html>`;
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
    if (verifyMixed) await checkMixedText(page, bytes, true);
    // Recreating the iframe runs identical HTML with the same host session.
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#status').style.display === 'none' || document.querySelector('#status').dataset.state === 'error', { timeout: 30000 });
    assert.equal(await page.$eval('#status', el => el.dataset.state), undefined, await page.$eval('#status', el => el.textContent));
    assert.equal(documentRequests, 2);
    fs.writeFileSync(path.join(output, 'rendered.html'), await page.content());
    await page.screenshot({ path: path.join(output, 'viewer.png'), fullPage: true });
    if (verifyMixed) await checkMixedText(page, bytes, false);
    // Painting can finish before the asynchronous text/hyperlink overlay.
    await page.waitForSelector('span[title="file:///C:/fixture/rules.html#Seif9"]', { timeout: 30000 });
    await page.click('span[title="file:///C:/fixture/rules.html#Seif9"]');
    await page.click('span[title^="vscode://editorlm.editorlm/open-pdf"]');
    await page.click('span[title^="editorlm://editorlm.editorlm/open-slide"]');
    await page.waitForFunction(() => window.messages.filter(m => m.type === 'open-document-link').length === 3, { timeout: 5000 });
    const opened = await page.evaluate(() => window.messages.filter(m => m.type === 'open-document-link'));
    assert.deepEqual(opened.map(m => m.url), ['file:///C:/fixture/rules.html#Seif9', 'vscode://editorlm.editorlm/open-pdf?path=sources%2Ffixture.pdf&page=3', slide]);
    if (version === '0.92.0' || verifyMixed) {
      assert.deepEqual(ranges, ['bytes=0-', 'bytes=0-']);
    }
    assert(opened.every(m => m.fileType === 'docx' && m.selectionSession === 1));
    if (verifyAmounts) {
      const display = await page.evaluate(() => {
        const host = document.querySelector('canvas').parentElement.parentElement;
        const groups = window.messages.find(m => m.packet?.action === 'page').packet.groups;
        const rows = groups.filter(g => /^body:body:\d+$/.test(g.key) && Number(g.key.split(':')[2]) >= 9);
        return {
          left:host.scrollLeft,
          lines:rows.map(g => {
            const index = g.key.split(':')[2];
            const spans = [...document.querySelectorAll('[data-source-path="['+index+']"][data-source-story="body"]')];
            spans.sort((a,b) => a.getBoundingClientRect().left-b.getBoundingClientRect().left);
            return [g.text,spans.map(n => n.textContent).join('').replace(/\s/g,'')];
          }),
        };
      });
      assert.equal(display.left, 0);
      assert.equal(display.lines.length, amounts.length);
      for (let i=0; i<amounts.length; i++) {
        assert.equal(display.lines[i][0], amounts[i][0]);
        if (amounts[i][0].includes('\u200e')) {
          const words = amounts[i][0].split(' ');
          assert(display.lines[i][1].startsWith(words.at(-1)) && display.lines[i][1].endsWith(words[0]), JSON.stringify(display.lines[i]));
        }
        assert(display.lines[i][1].replace(/\u200e/g,'').includes(amounts[i][1]), JSON.stringify([display.lines[i],amounts[i]]));
      }
      await checkNarrowPane(page, async (title, english = false) => {
        const line = '<w:p><w:r><w:t>'+title+'</w:t></w:r></w:p>';
        const body = '<w:p/><w:p/><w:p/>' + line + (english ? line.repeat(5) : paragraphSamples(mixed));
        zip.file('word/document.xml','<w:document xmlns:w="'+w+'"><w:body>'+body+'<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>');
        bytes = await zip.generateAsync({ type:'nodebuffer' });
        return bytes;
      });
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ screenshot: path.join(output, 'viewer.png'), messages: await page.evaluate(() => window.messages), links: await page.$$eval('a', nodes => nodes.map(n => ({ href: n.href, text: n.textContent }))) }));
  }, server);
})().catch(error => { console.error(error); process.exitCode = 1; });
