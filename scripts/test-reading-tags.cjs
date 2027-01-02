if (require.main === module) require('./test-report.cjs').superviseEntry('test-reading-tags');
// Headless acceptance with real pinned viewers, a real host mapping session and
// synthetic sources. No real user profile, provider traffic, account or document.
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const { ReadingSession } = require('../out/src/tagging/readingSession.js');
const { viewerChannel } = require('../out/src/tagging/viewerPorts.js');
const { getInterfaceLocale, setInterfaceLocale } = require('../out/src/ui/interfaceLocale.js');
const puppeteer = require(path.join(root, 'vendor/rtf-markdown-editor/node_modules/puppeteer-core'));
const report = process.env.EDITORLM_TEST_REPORT;
const plain = path.join(root, 'resources/pdf-viewer/assets');
const office = path.resolve(process.argv[2] || path.join(root, 'vendor/office-viewer-build/extension'));
const only = process.argv[3];
const actions = only === 'actions';

function html(kind) {
  const mock = '<script>window.acquireVsCodeApi=()=>({getState:()=>null,setState:()=>{},postMessage:m=>{' +
    'if(m.type==="webview-ready")setTimeout(()=>window.postMessage({type:"ooxml-init",fileType:"docx",url:"/source.docx",useGoogleFonts:false,selectionSession:1},"*"),0);' +
    'if(m.type==="editorlm-reading-tags/v1")window.toHost(m)}});</script>';
  if (kind === 'pdf') return fs.readFileSync(path.join(plain, 'pdf.js/web/viewer.html'), 'utf8')
    .replace('<head>', '<head><meta id="pdf-view-config" data-config=\'{"url":"/source.pdf"}\'>' + mock)
    .replace('src="viewer.mjs"', 'src="/main.mjs"');
  return '<!doctype html><html><meta charset="utf-8"><style>body{margin:0;background:#ddd}' +
    'html,body,#viewer-root{height:100%;overflow:hidden}#viewer-root{display:flex;flex-direction:column}' +
    '#viewer-container{position:relative;min-height:0;flex:1 1 auto;overflow:hidden}#find-popup{display:none}</style><body>' +
    '<div id="viewer-root"><div style="flex:0 0 35px"><button id="zoom-out">-</button><span id="zoom-label"></span><button id="zoom-in">+</button></div>' +
    '<div id="find-popup"><input id="find-input"><span id="find-status"></span>' +
    '<button id="find-previous"></button><button id="find-next"></button><button id="find-close"></button></div>' +
    '<div id="viewer-container"><div id="status">Loading</div></div></div>' +
    '<script>window.__OOXML_FILE_TYPE__="docx";window.__OOXML_SELECTION_SESSION__=1;</script>' + mock +
    '<script src="/dist/webview.js"></script></body></html>';
}

function controlledServer(lab) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost').pathname;
    if (url === '/docx' || url === '/pdf.js/web/viewer.html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(html(url === '/docx' ? 'docx' : 'pdf').replace('/source.pdf', req.url.endsWith('?hebrew') ? '/hebrew.pdf' : '/source.pdf'));
    }
    if (url === '/source.docx' || url === '/source.pdf' || url === '/hebrew.pdf') {
      const ext = url.split('.')[1];
      const source = JSON.parse(fs.readFileSync(path.join(lab, (url === '/hebrew.pdf' ? 'hebrew' : ext) + '.json'), 'utf8'));
      res.setHeader('Content-Type', ext === 'docx' ? 'application/octet-stream' : 'application/pdf');
      return res.end(fs.readFileSync(path.join(lab, source.file)));
    }
    const base = url.startsWith('/dist/') ? path.join(office, 'dist') : plain;
    const file = path.resolve(base, '.' + (base === plain ? url : url.slice(5)));
    if (!file.startsWith(base + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      res.statusCode = 404;
      return res.end();
    }
    const mime = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm',
      '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.ftl': 'text/plain' };
    res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
}

async function waitFor(check, message, timeout = 7000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 35));
  }
  throw Error('Timeout: ' + message);
}

const tip = '.elm-reading-popup:not(.elm-secondary)';
const details = '.elm-reading-popup.elm-secondary';
const toggle = '.elm-reading-actions > button:first-child';
// This is a real document and the packaged viewer. The observer catches the
// trusted event before any OS clipboard write or navigation out of the lab.
async function checkActionRow(page, format, label, button = tip) {
  await page.waitForSelector(button, { visible: true, timeout: 3500 });
  const metrics = await page.evaluate(() => {
    const bar = document.querySelector('.elm-reading-ui');
    const content = document.querySelector('#viewer-root,#outerContainer').getBoundingClientRect();
    const bounds = bar.getBoundingClientRect();
    const items = [...bar.querySelectorAll('button:not([hidden])')].map(item => {
      const r = item.getBoundingClientRect();
      return { x:r.x, y:r.y, right:r.right, bottom:r.bottom, width:r.width,
        hit:document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === item };
    }).sort((a, b) => a.x - b.x);
    return { width:innerWidth, height:innerHeight, rowTop:bounds.top, bottom:content.bottom, items };
  });
  assert.ok(metrics.bottom <= metrics.rowTop + 0.5, 'viewer must end before the tag row ' + JSON.stringify(metrics));
  for (const [i, r] of metrics.items.entries()) {
    assert.ok(r.hit && r.x >= (i ? metrics.items[i - 1].right : 0) && r.width >= 24 &&
      r.right <= metrics.width && r.y >= metrics.rowTop && r.bottom <= metrics.height, JSON.stringify(metrics));
  }
  fs.appendFileSync(path.join(report, format + '-row.jsonl'), JSON.stringify({ label, ...metrics }) + '\n');
}

async function checkNeighbours(page, format, area) {
  const word = format === 'docx';
  const selectors = word ? ['span[title*="open-pdf"]'] :
    ['.annotationLayer .linkAnnotation a', '.annotationLayer .textAnnotation'];
  for (const selector of selectors) {
    await page.waitForSelector(selector, {visible:true, timeout:5000});
    const point = await page.$eval(selector, target => {
      const r = target.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      window.lastReadingHit = false;
      window.addEventListener('click', event => {
        window.lastReadingHit = event.isTrusted && target.contains(event.target);
        if (target.matches('a,span[title]')) event.preventDefault();
      }, {capture:true,once:true});
      return { x,y };
    });
    await page.mouse.click(point.x, point.y);
    assert.equal(await page.evaluate(() => window.lastReadingHit), true, selector + ' gets the actual click');
    await page.keyboard.press('Escape');
    // Clicking an annotation can leave the old native selection active.
    // A drag from inside it would move the selection instead of selecting text.
    await page.mouse.click(area.from.x, area.from.y);
    await drag(page, area.from, area.to);
    await checkActionRow(page,format,'after-' + selector);
  }
}

async function checkCopy(page, expected) {
  await page.evaluate(() => {
    window.readingCopy = null;
    window.addEventListener('copy', event => {
      // PDF.js consumes copy on the text layer. Observe at capture time, then
      // retain only the synthetic plain-text payload in this disposable page.
      window.readingCopy = {trusted:event.isTrusted, text:String(getSelection())};
      event.clipboardData.setData = (type, value) => {
        if (type === 'text/plain') window.readingCopy.text = value;
      };
      event.preventDefault();
    }, {once:true, capture:true});
  });
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(modifier);
  try { await page.keyboard.press('c'); } finally { await page.keyboard.up(modifier); }
  const copy = await page.evaluate(() => window.readingCopy);
  assert.ok(copy?.trusted && copy.text.trim().length);
  if (expected) assert.equal(copy.text.trim(), expected);
}

async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 13 });
  await page.mouse.up();
}
async function act(page) {
  await page.waitForSelector(tip, { visible: true, timeout: 3000 });
  await page.click(tip);
}

async function createHebrewPdf(browser, target) {
  const creator = await browser.newPage();
  try {
    await creator.setContent('<!DOCTYPE html><meta charset="utf-8"><style>@page{size:A4;margin:22mm}body{font:22px Arial;direction:rtl}section{break-before:page}</style>' +
      '<p>קיבלתי ליווי שבועי והמשכתי לקבל ליווי שבועי.</p><p>ההמלצה ניתנה ב־2026 לאחר 52 בקשות.</p>' +
      '<p>אותה מילה עם <b>עיצוב נפרד</b> במסמך.</p><section>הדוגמה השנייה כוללת שורה נוספת</section>');
    await creator.pdf({ path: target, preferCSSPageSize: true });
  } finally { await creator.close(); }
}

async function makeHebrewFixture(browser, lab) {
  await createHebrewPdf(browser, path.join(lab, 'hebrew.pdf'));
  execFileSync(process.env.EDITORLM_TEST_SERVICE_PYTHON || process.env.EDITORLM_TEST_PYTHON || 'python',
    ['-B', path.join(__dirname, 'qa-tag-viewer-sources.py'), lab, 'hebrew'], { stdio: 'inherit' });
}

// Optional scale run. The normal reader must expose the same 1,000 marks, with no eager
// paint of hidden pages. Time the verified adapter-to-screen path separately from navigation.
// The fixture has an already published location map, so storage and opening the host are excluded.
async function measurePages(page, events, go, size, start, format) {
  const p95 = values => Math.round(values.slice().sort((a, b) => a - b)[Math.ceil(.95 * values.length) - 1]);
  const memory = async () => {
    const { JSHeapUsedSize, Nodes } = await page.metrics();
    return { heapMiB: Math.round(JSHeapUsedSize / 1048576), nodes: Nodes };
  };
  // The cold-open comparison includes polling delay. Repeat navigation uses the exact two-frame acknowledgement.
  await waitFor(() => events.some(e => e.out === 'paint' && e.keys?.length && e.page === 1), 'first mapped page', 15000);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const chips = () => page.evaluate(() => document.querySelectorAll('.elm-reading-chip:not([hidden])').length);
  const initial = await chips();
  assert.equal(initial > 0, size > 0);
  assert.ok(initial <= 60, 'only visible pages should be painted');
  const stats = { format, size, firstMs: Math.round(performance.now() - start), initial, before: await memory() };
  if (size) {
    const transit = [], draw = [], seen = new Set(), targets = new Set();
    let peak = initial;
    // Step by a coprime number to visit every page in each pass, skipping adjacent pages.
    for (let j = 1; j <= 100; j++) {
      const index = (17 * j % 50) * 20 + (j <= 50 ? 2 : 16);
      const quote = 'Number' + String(index).padStart(4, '0');
      const at = performance.now(), first = events.length;
      await go(quote);
      const batch = events.slice(first);
      const last = batch.find(e => e.in === 'arrived');
      assert.ok(last?.shown);
      const begin = batch.find(e => e.in === 'page' && e.page === last.page && e.request === last.request);
      assert.ok(begin, 'the selection layer must be available before a fresh destination is shown');
      transit.push(last.at - at);
      draw.push(last.at - begin.at);
      targets.add(last.page);
      // Acknowledgement must correspond to the exact word under the visible outline.
      const result = await page.evaluate(token => {
        const node = document.querySelector('.elm-reading-chip.elm-destination');
        const box = node?.getBoundingClientRect();
        if (!box || box.top >= innerHeight || box.bottom <= 0) return false;
        for (const el of node.parentElement.parentElement.querySelectorAll('.textLayer span[dir],[data-ooxml-selection-run="docx"]')) {
          const first = el.firstChild;
          const pos = first?.data?.indexOf(token) ?? -1;
          if (pos < 0) continue;
          const r = document.createRange();
          r.setStart(first, pos);
          r.setEnd(first, pos + token.length);
          const expected = r.getBoundingClientRect();
          if (Math.abs(box.left - expected.left) < 4 && Math.abs(box.right - expected.right) < 4 &&
              box.top <= expected.top + expected.height / 2 && box.bottom >= expected.top + expected.height / 2) return true;
        }
        return false;
      }, quote);
      assert.ok(result, 'visible outline did not cover ' + quote);
      peak = Math.max(peak, await chips());
      if (j === 50) stats.midpoint = await memory();
    }
    for (const event of events) if (event.out === 'paint') {
      for (const [, ids] of event.keys) for (const id of ids) seen.add(id);
    }
    assert.equal(seen.size, size);
    assert.equal(targets.size, 50);
    assert.ok(peak <= 80, 'hidden pages cannot retain active overlays');
    Object.assign(stats, { samples: draw.length, uniqueMarks: seen.size, pages: targets.size, peak,
      mappedLayerToVisibleP95: p95(draw), navigateToVisibleP95: p95(transit),
      timingsMs: { mappedLayerToVisible: draw, navigateToVisible: transit } });
  }
  stats.after = await memory();
  fs.writeFileSync(path.join(report, format + '-scale-' + size + '.json'), JSON.stringify(stats, null, 2));
  console.log('scale', JSON.stringify({ ...stats, timingsMs: undefined }));
}

async function run(browser, lab, origin, format, size) {
  const snap = JSON.parse(fs.readFileSync(path.join(lab, format + '.json'), 'utf8'));
  const input = path.join(lab, snap.file);
  snap.root = lab;
  snap.uri = { scheme: 'file', path: '/' + snap.source };
  snap.highlights = [];
  const canonical = snap.canonical.text;
  const add = (id, quote, start = canonical.indexOf(quote)) => {
    assert.ok(start >= 0 && canonical.slice(start, start + quote.length) === quote, 'invalid fixture quote');
    snap.highlights.push({ id, quote, start, end: start + quote.length, label: 'בדיקה', color: '#efbd19' });
  };
  const isWord = format === 'docx', he = format === 'hebrew';
  const quote = isWord || he ? 'ליווי שבועי' : 'evidence';
  const pos = canonical.indexOf(quote, canonical.indexOf(quote) + 1);
  const last = isWord ? 'Last paragraph' : he ? 'הדוגמה השנייה' : 'Last page';
  if (size === undefined) {
    add('second', quote, pos);
    add('last', last);
    if (isWord) {
      add('table', 'ליווי שבועי', canonical.lastIndexOf('ליווי שבועי'));
      add('header', 'עליונה');
    }
  } else if (size) {
    for (const hit of canonical.matchAll(/Number\d{4}/g)) add(hit[0], hit[0], hit.index);
    assert.equal(snap.highlights.length, size);
  }
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 830 });
  await page.setRequestInterception(true);
  page.on('request', r => /^(blob:|data:)/.test(r.url()) || r.url().startsWith(origin + '/') ? r.continue() : r.abort());
  const errors = [], events = [], selected = [], opened = [], viewed = [];
  let listener, destination, serial = 0;
  page.on('pageerror', e => errors.push(String(e)));
  const dummy = () => ({ dispose() {} });
  const port = {
    uri: snap.uri, active: true, visible: true, onClose: dummy, onVisible: dummy,
    onMessage(fn) { listener = fn; return dummy(); },
    async send(packet) {
      events.push({ out: packet.action, page: packet.page, request: packet.request,
        keys: packet.groups?.map(g => [g.key, g.marks.map(m => m.id)]), count: packet.scan?.length });
      if (page.url() === 'about:blank') return false;
      await page.evaluate(msg => window.postMessage(msg, '*'), {
        type: viewerChannel, ...(isWord ? { selectionSession: 1 } : {}), packet
      });
      return true;
    }
  };
  const hooks = {
    snapshot: async () => snap,
    tag: async s => { selected.push(s); },
    details: async id => { viewed.push(id); },
    openText: async (uri, page) => { opened.push({ uri, page }); },
  };
  const previousLocale = getInterfaceLocale();
  setInterfaceLocale('he');
  const reader = new ReadingSession(port, hooks, getInterfaceLocale, () => true,
    () => destination, dummy, () => errors.push('host dispatch failed'));
  const go = async id => {
    const ack = new Promise(resolve => {
      destination = { id, serial: ++serial, finish(ok) { resolve(ok); destination = undefined; } };
      reader.navigate();
    });
    const value = await Promise.race([ack, new Promise(resolve => setTimeout(() => resolve(false), 13000).unref())]);
    assert.equal(value, true, 'target verified only after actual visible paint ' + id);
  };
  await page.exposeFunction('toHost', m => {
    assert.equal(m.selectionSession, isWord ? 1 : undefined);
    const packet = m.packet;
    events.push({ at: performance.now(), in: packet.action, request: packet.request, page: packet.page, parts: packet.parts, shown: packet.shown,
      groups: packet.groups?.map(g => [g.key, g.text]), positions: packet.positions });
    listener(packet);
  });
  const screenshot = name => page.screenshot({ path: path.join(report, format + '-' + name + '.png') });
  const ready = () => page.waitForSelector('.elm-reading-chip', { visible: true, timeout: 10000 });
  const count = () => page.$$eval('.elm-reading-chip', list => list.filter(n => !n.hidden).length);
  try {
    const start = performance.now();
    await page.goto(origin + (isWord ? '/docx' : '/pdf.js/web/viewer.html' + (he ? '?hebrew' : '')));
    if (size !== undefined) {
      await measurePages(page, events, go, size, start, format);
      assert.deepEqual(errors, []);
      assert.equal(snap.canonical.version.sourceSha256, createHash('sha256').update(fs.readFileSync(input)).digest('hex'));
      return;
    }
    await ready();
    await screenshot('first');
    assert.equal(selected.length, 0);
    assert.equal(opened.length, 0);
    const textArea = () => page.evaluate((word, he) => {
      if (!word) {
        const el = Array.from(document.querySelectorAll('.textLayer span[dir]')).find(s => s.textContent.includes(he ? 'והמשכתי' : 'another'));
        const n = el.firstChild, range = document.createRange();
        const start = n.data.lastIndexOf(he ? 'ליווי שבועי' : 'evidence');
        range.setStart(n, start); range.setEnd(n, start + (he ? 'ליווי שבועי' : 'evidence').length);
        const r = range.getBoundingClientRect();
        return { from: { x: r.left + 0.5, y: r.y + r.height / 2 }, to: { x: r.right - 0.5, y: r.y + r.height / 2 }, left: r.left, right: r.right };
      }
      const [a,b] = Array.from(document.querySelectorAll('[data-source-path="[1]"][data-source-story=body]'));
      const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
      return { from: { x: x.left + 0.5, y: x.top + x.height / 2 }, to: { x: y.right - 0.5, y: y.top + y.height / 2 }, left: x.left, right: y.right };
    }, isWord, he);
    const area = await textArea();
    const placement = await page.evaluate(bounds => Array.from(document.querySelectorAll('.elm-reading-chip')).map(el => el.getBoundingClientRect())
      .filter(r => r.top <= bounds.from.y && r.bottom >= bounds.from.y).map(r => [r.left, r.right]), area);
    if (isWord) assert.equal(placement.length, 1, 'adjacent RTL runs form one highlight');
    assert.ok(placement.length && placement.every(([a,b]) => a >= area.left - 2 && b <= area.right + 2), 'only the intended repeated phrase is painted');
    assert.ok(Math.abs(Math.min(...placement.map(p => p[0])) - area.left) < 5 &&
      Math.abs(Math.max(...placement.map(p => p[1])) - area.right) < 5, 'complete extent');
    await drag(page, area.from, area.to);
    if (format === 'pdf' && !actions) {
      await page.waitForSelector(tip, { visible: true, timeout: 3000 });
      const checkpoint = events.length;
      const marks = await count();
      const labels = { ar: 'إضافة وسم إلى المقطع…', es: 'Etiquetar pasaje…', he: 'תייג קטע…',
        fr: 'Étiqueter le passage…', en: 'Tag passage…' };
      for (const [locale, label] of Object.entries(labels)) {
        setInterfaceLocale(locale);
        await page.evaluate(locale => window.postMessage({ action: 'setLocale', locale }, '*'), locale);
        await page.waitForFunction((locale, label, selector) => {
          const row = document.querySelector('.elm-reading-ui');
          const button = document.querySelector(selector);
          return document.documentElement.lang === locale && row.lang === locale &&
            row.dir === (['ar', 'he'].includes(locale) ? 'rtl' : 'ltr') &&
            !button.hidden && button.textContent === label;
        }, { timeout: 3000 }, locale, label, tip);
        assert.equal(await page.evaluate(() => String(getSelection()).trim()), quote);
        assert.equal(await count(), marks, 'language switch retained the existing marks');
        if (locale === 'ar' || locale === 'fr') await screenshot('selection-' + locale);
      }
      await page.keyboard.press('Escape');
      await page.waitForSelector(tip, { hidden: true, timeout: 2000 });
      assert.deepEqual(selected, [], 'cancelling the selection must not write a tag');
      assert.ok(!events.slice(checkpoint).some(e => e.out === 'clear' || e.in === 'unload' || e.in === 'tag'));
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      await drag(page, area.from, area.to);
      console.log('PDF reading controls retained selection and highlights across five languages. Escape cancelled without a tag.');
    }
    if (actions) {
      await checkActionRow(page, format, 'selection');
      await screenshot('actions');
      await checkCopy(page);
      await checkNeighbours(page, format, area);
    }
    await act(page);
    await waitFor(() => selected.length, 'real drag selection');
    assert.deepEqual([selected[0].start, selected[0].quote], [pos, quote]);
    for (const key of ['sourceId','versionId','canonicalRevision','canonicalTextSha256','sourceSha256']) {
      assert.notEqual(snap.canonical.version[key], undefined);
      assert.equal(selected[0][key], snap.canonical.version[key]);
    }
    assert.equal(selected[0].locationMapSha256, snap.canonical.record.lastProcessed.locationMapSha256);
    const [part] = selected[0].fragments;
    assert.equal(part.start, pos);
    assert.equal(part.end, pos + quote.length);
    if (isWord) {
      assert.equal(part.kind, 'docx');
      assert.equal(part.sourcePart, 'word/document.xml');
      assert.equal(part.structuralPath, 'document[1]/body[1]/p[2]');
      assert.equal(part.to - part.from, quote.length);
    } else {
      assert.equal(part.kind, 'pdf');
      assert.equal(part.page, 1);
      assert.equal(part.basis, 'pdf-user-space');
      assert.ok(part.quads.length && part.quads.every(row => row.length === 8 && row.every(Number.isFinite)));
    }
    await page.keyboard.press('Escape');
    await page.mouse.move((area.left + area.right) / 2, area.from.y);
    await page.waitForSelector(details, { visible: true, timeout: 2000 });
    if (actions) await checkActionRow(page, format, 'hover', details);
    await page.click(details);
    await waitFor(() => viewed.length, 'passage details');
    assert.equal(viewed[0], 'second');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    // Force a text-only redraw in the same task as the click. Neither the
    // mutation observer nor a new animation frame can protect that first click.
    await drag(page, area.from, area.to);
    await page.waitForSelector(tip, {visible: true, timeout: 3000});
    const checkpoint = events.length;
    assert.equal(events.filter(e => e.page === 1 && e.in === 'unload').length, 0,
      'no page remappings during ordinary text selection');
    const replaced = await page.evaluate(button => {
      const range = getSelection().getRangeAt(0);
      const node = range.startContainer;
      if (node.nodeType !== Node.TEXT_NODE || range.startOffset >= node.length) throw Error('No selection run');
      const value = node.data, at = range.startOffset;
      window.restoreSyntheticRun = () => { node.data = value; };
      node.data = value.slice(0,at) + 'Z' + value.slice(at + 1);
      document.querySelector(button).click();
      return node.data !== value && node.length === value.length;
    }, tip);
    assert.equal(replaced, true);
    const changed = () => events.slice(checkpoint);
    await waitFor(() => changed().some(e => e.in === 'unload' && e.page === 1), 'discarded changed text');
    await waitFor(() => changed().some(e => e.out === 'paint' && e.page === 1), 'read changed text');
    assert.equal(changed().some(e => e.in === 'tag'), false, 'never submit offsets from replaced text');
    assert.equal(selected.length, 1);
    const repainted = events.length;
    await page.evaluate(() => { window.restoreSyntheticRun(); delete window.restoreSyntheticRun; });
    await waitFor(() => events.slice(repainted).some(e => e.out === 'paint' &&
      e.keys?.some(pair => pair[1].includes('second'))), 'restored text is verified and repainted');
    await ready();
    await page.keyboard.press('Escape');
    console.log(format + ' stale selection rejected before observer and marks restored after text-only change');
    await page.click(toggle);
    assert.equal(await count(), 0, 'toggle hides only this view');
    await go('last');
    await screenshot('jump-hidden');
    assert.equal(await count(), await page.$$eval('.elm-destination', a => a.length));
    await page.click(toggle);
    await go('second');
    if (isWord) await go('table');
    if (isWord) await page.click('#zoom-in');
    else await page.evaluate(() => { window.PDFViewerApplication.pdfViewer.currentScaleValue = '1.35'; });
    await waitFor(() => events.filter(e => e.out === 'paint' && e.page === 1).length >= 2, 'zoom redraw');
    await ready();
    await go('second');
    await screenshot('zoom');
    // Chromium applies the media emulation on the next style recalc. Assert
    // the first print layout itself, without racing the previous screen layout.
    for (let turn = 0; turn < 3; turn++) {
      await page.emulateMediaType('print');
      await page.waitForFunction(() => matchMedia('print').matches, { timeout: 3000 });
      if (turn === 1) {
        // A file watcher or a late viewer redraw may publish a new mapping
        // while print CSS deliberately gives the screen overlay zero area.
        const previous = events.filter(e => e.out === 'render').length;
        reader.refresh();
        await waitFor(() => events.filter(e => e.out === 'render').length > previous, 'bind while printing');
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
      }
      // Read live elements and layout in a single renderer task. Puppeteer
      // handles captured before a Word redraw can refer to detached layers.
      const printed = await page.evaluate(() => {
        const nodes = Array.from(document.querySelectorAll('.elm-reading-layer,.elm-reading-overlay,.elm-reading-ui,.elm-scan-layer'));
          const root = document.querySelector('#viewer-root,#outerContainer');
          const ui = document.querySelector('.elm-reading-ui');
          const printedHeight = root.getBoundingClientRect().height;
          const saved = ui.hidden;
          ui.hidden = true;
          const sameHeight = root.getBoundingClientRect().height === printedHeight;
          ui.hidden = saved;
        return {
          media: matchMedia('print').matches,
            sameHeight,
          ui: nodes.some(n => n.classList.contains('elm-reading-ui')),
          visible: nodes.filter(n => getComputedStyle(n).display !== 'none' || n.getClientRects().length)
            .map(n => [n.className, getComputedStyle(n).display]),
          chips: Array.from(document.querySelectorAll('.elm-reading-chip')).filter(n => n.getClientRects().length).length,
        };
      });
      assert.deepEqual(printed, { media: true, sameHeight: true, ui: true, visible: [], chips: 0 }, 'print never contains tags or reserves a row');
      await page.emulateMediaType('screen');
      await page.waitForFunction(() => matchMedia('screen').matches, { timeout: 3000 });
      await ready();
      await page.waitForSelector(toggle, { visible: true, timeout: 3000 });
      if (turn === 1) await go('second');
    }
    if (format === 'pdf') {
      await page.evaluate(() => { window.PDFViewerApplication.pdfViewer.currentPageNumber = 2; });
      await page.waitForSelector('.elm-scan-layer>span', { visible: true, timeout: 4500 });
      const words = await page.$$eval('.elm-scan-layer>span', spans => spans.map(s => {
        const r = s.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }));
      assert.equal(words.length, 2);
      await drag(page, words[0], words[1]);
      if (actions) {
        await checkActionRow(page, format, 'scan');
        await checkCopy(page, 'First second');
      }
      await screenshot('scan');
      await act(page);
      await waitFor(() => selected.length === 2, 'retained OCR selection');
      assert.equal(selected[1].quote, 'First second');
      const [scan] = selected[1].fragments;
      assert.equal(scan.page, 2);
      assert.deepEqual(scan.quads.map(points => points.map(Math.round)),
        [[68, 670, 136, 670, 136, 650, 68, 650], [143, 670, 225, 670, 225, 650, 143, 650]]);
      add('scan', selected[1].quote);
      reader.refresh();
      await waitFor(() => events.some(e => e.out === 'paint' && e.keys?.some(k => k[1].includes('scan'))), 'scan redrawn');
      await go('scan');
      await page.evaluate(() => { window.PDFViewerApplication.pdfViewer.pagesRotation = 90; });
      await waitFor(() => events.filter(e => e.out === 'paint' && e.keys?.some(k => k[1].includes('scan'))).length >= 2, 'scan rotation');
      await go('scan');
      await screenshot('rotated');
      await page.evaluate(() => { window.PDFViewerApplication.pdfViewer.pagesRotation = 0; });
      await go('second');
    }
    const handshake = events.filter(e => e.out === 'render').length;
    await page.reload();
    await waitFor(() => events.filter(e => e.out === 'render').length > handshake, 'new webview session');
    await ready();
    await go('second');
    if (actions) {
      await page.setViewport({width:320, height:465});
      if (!isWord) await page.evaluate(() => { window.PDFViewerApplication.pdfViewer.currentScaleValue = 'page-fit'; });
      await go('second');
      const renders = events.filter(e => e.out === 'render').length;
      snap.highlights = [];
      reader.refresh();
      await waitFor(() => events.filter(e => e.out === 'render').length > renders, 'no existing marks');
      await page.waitForSelector('.elm-reading-layer', { visible:true });
      // Avoid dragging against the native horizontal auto-scroll edge when
      // the right-aligned Hebrew run is first revealed in a narrow Word pane.
      if (isWord) await page.evaluate(() => {
        const spans = document.querySelectorAll('[data-source-path="[1]"][data-source-story=body]');
        spans[1].scrollIntoView({block:'nearest',inline:'center',behavior:'instant'});
      });
      const stable = async () => {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const bounds = await textArea();
        return page.evaluate(({from, to}) => {
          const pdf = window.PDFViewerApplication?.pdfViewer;
          return { from, to, zoom: pdf?.currentScale ?? document.getElementById('zoom-label').textContent,
            page: pdf?.currentPageNumber ?? 1, mode: pdf?.currentScaleValue };
        }, bounds);
      };
      const before = await stable();
      assert.ok(before.from.x >= 0 && before.to.x <= 320 && before.to.y < 420, JSON.stringify(before));
      const bottom = () => page.$eval('#viewer-root,#outerContainer', n => n.getBoundingClientRect().bottom);
      const initialBottom = await bottom();
      await page.waitForSelector('.elm-reading-hint', {visible:true,timeout:2000});
      await drag(page, before.from, before.to);
      await checkActionRow(page, format, 'narrow-first');
      assert.equal(await bottom(), initialBottom, 'first selection may not obscure the last visible line');
      await screenshot('narrow-first');
      assert.deepEqual(await stable(), before, 'selection must not move the reading position, page or zoom');
      await checkCopy(page, isWord ? undefined : quote);
      await page.keyboard.press('Escape');
      await page.waitForSelector(tip, {hidden:true, timeout:2000});
      assert.deepEqual(await stable(), before, 'dismissing the action must not shift the page');
      await page.emulateMediaFeatures([{name:'prefers-color-scheme',value:'dark'}]);
      await page.evaluate(() => {
        const style = document.documentElement.style;
        style.setProperty('--vscode-editorWidget-background','#202124');
        style.setProperty('--vscode-descriptionForeground','#d6d6d6');
        style.setProperty('--vscode-button-background','#1c5898');
        style.setProperty('--vscode-button-foreground','#ffffff');
        document.getSelection().removeAllRanges();
      });
      await screenshot('narrow-dark-idle');
      const hint = await page.$eval('.elm-reading-hint', n => [getComputedStyle(n).color, getComputedStyle(n.parentNode).backgroundColor]);
      assert.deepEqual(hint,['rgb(214, 214, 214)','rgb(32, 33, 36)']);
      // Put the repeated phrase on the bottom line of the actual viewport.
      // Use a fixed zoom here. The page-fit case was measured separately.
      if (!isWord) {
        await page.evaluate(() => { window.PDFViewerApplication.pdfViewer.currentScaleValue = '1'; });
        await page.waitForFunction(() => Array.from(document.querySelectorAll('.textLayer span[dir]')).some(s => s.textContent.includes('another')));
      }
      await page.setViewport({width:980,height:520});
      const atZoom = await stable();
      // Stay outside Chromium's native drag autoscroll zone (last 32 px).
      await page.setViewport({width:980,height:Math.ceil(atZoom.to.y + 465 - initialBottom + 36)});
      const low = await stable();
      const gap = (await bottom()) - low.to.y;
      assert.ok(gap > 0 && gap < 42, 'exercise a selection on the last visible line ' + gap);
      await drag(page, low.from, low.to);
      await checkActionRow(page,format,'bottom-line-dark');
      assert.deepEqual(await stable(),low,'the bottom line remains in the same place');
      assert.ok((await bottom()) - low.to.y >= gap);
      await screenshot('bottom-dark');
      await checkCopy(page, isWord ? undefined : quote);
      const prev = selected.length;
      await page.focus(tip);
      await page.keyboard.press('Enter');
      await waitFor(() => selected.length > prev, 'keyboard activation of the selected text');
      assert.deepEqual([selected.at(-1).start,selected.at(-1).quote], [pos,quote]);
      await page.keyboard.press('Escape');
      // In Chromium's drag-autoscroll zone the page may move during the
      // gesture. Distinguish that from any shift when the tag row updates.
      await page.evaluate(() => document.getSelection().removeAllRanges());
      await page.setViewport({width:980,height:Math.ceil(atZoom.to.y + 465 - initialBottom + 19)});
      const edge = await stable();
      await page.evaluate(() => {
        window.addEventListener('pointerup', event => {
          const root = document.querySelector('#viewer-root,#outerContainer');
          const page = document.querySelector('.elm-reading-layer');
          window.dragReleased = { trusted:event.isTrusted, y:page.getBoundingClientRect().y,
            bottom:root.getBoundingClientRect().bottom };
        }, { once:true, capture:true });
      });
      await drag(page,edge.from,edge.to);
      const atRest = await stable();
      const scroll = await page.evaluate(() => {
        const y = document.querySelector('.elm-reading-layer').getBoundingClientRect().y;
        return { ...window.dragReleased, after:y };
      });
      assert.ok(scroll.trusted && scroll.y === scroll.after && scroll.bottom === await bottom(),
        'the tagging action must not move the surface after an edge drag');
      await page.keyboard.press('Escape');
      await page.mouse.move(low.to.x, low.to.y);
      await page.mouse.wheel({deltaY:185});
      await waitFor(async () => (await textArea()).from.y !== atRest.from.y, 'real scroll');
      assert.equal(await page.$eval(tip, b => b.hidden), true);
      const metrics = {before,low,gap,initialBottom,edge,atRest,scroll};
      fs.writeFileSync(path.join(report,format + '-stability.json'), JSON.stringify(metrics, null, 2));
    }
    const old = snap.canonical.version.sourceSha256;
    snap.canonical.version.sourceSha256 = '0'.repeat(64);
    reader.refresh();
    await waitFor(() => events.some(e => e.out === 'inactive'), 'stale document rejected');
    assert.equal(await count(), 0);
    if (actions) await page.waitForSelector('.elm-reading-ui', {hidden:true,timeout:2000});
    assert.equal(old, createHash('sha256').update(fs.readFileSync(input)).digest('hex'));
    assert.deepEqual(errors, []);
    console.log(format + ' exact repeated text, selection, hover details, visibility, zoom, navigation, print, reopen and stale rejection passed');
  } catch (error) {
    await screenshot('failed').catch(() => {});
    const selection = await page.evaluate(() => window.getSelection()?.toString()).catch(() => '');
    console.error(format, String(error), 'errors', errors.slice(0,2), 'selection', selection);
    throw error;
  } finally {
    reader.dispose();
    setInterfaceLocale(previousLocale);
    fs.writeFileSync(path.join(report, format + (size === undefined ? '' : '-' + size) + '-events.json'), JSON.stringify({ events, errors, selected, opened, viewed }, null, 2));
    await page.close();
  }
}

module.exports = {createHebrewPdf};
if (require.main === module) (async () => {
  assert.ok(report, 'Run with scripts/test-report.cjs');
  const lab = fs.mkdtempSync(path.join(os.tmpdir(), 'read-fixtures-'));
  try {
    const fixtures = path.join(lab, 'sources');
    execFileSync(process.env.EDITORLM_TEST_SERVICE_PYTHON || process.env.EDITORLM_TEST_PYTHON || 'python',
      ['-B', path.join(__dirname, 'qa-tag-viewer-sources.py'), fixtures, ...(only === 'scale' || actions ? [only] : [])], { stdio: 'inherit' });
    const server = controlledServer(fixtures);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    await require('./qa-browser.cjs').withTestBrowser(puppeteer, async browser => {
      const origin = 'http://127.0.0.1:' + server.address().port;
      const failures = [];
      if (only === 'scale') {
        for (const kind of ['pdf', 'docx']) for (const size of [0, 1000]) {
          try { await run(browser, fixtures, origin, kind, size); } catch (error) { failures.push(error); }
        }
        if (failures.length) throw new AggregateError(failures, 'Large viewer checks failed');
        return;
      }
      if (!only || only === 'hebrew') await makeHebrewFixture(browser, fixtures);
      for (const kind of actions ? ['pdf', 'docx'] : only ? [only] : ['pdf', 'docx', 'hebrew']) {
        try { await run(browser, fixtures, origin, kind); }
        catch (error) { failures.push(error); }
      }
      if (failures.length) throw new AggregateError(failures, 'Viewer tagging check failed');
    }, server);
  } finally {
    fs.rmSync(lab, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
