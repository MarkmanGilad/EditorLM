if (require.main === module) require('./test-report.cjs').superviseEntry('test-rtf-editor');
const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert/strict');
const vm = require('vm');
const root = path.resolve(process.argv[2] || 'vendor/rtf-markdown-editor');
const dependencyRoot = process.env.EDITORLM_RTF_NODE_MODULES ? path.dirname(process.env.EDITORLM_RTF_NODE_MODULES) : root;
const sourceRequire = require('module').createRequire(path.join(dependencyRoot, 'package.json'));
const esbuild = sourceRequire('esbuild');
const puppeteer = sourceRequire('puppeteer-core');
const output = fs.mkdtempSync(path.join(require('os').tmpdir(), 'rtf-editor-regression-'));
const work = process.argv[3] ? path.resolve(process.argv[3]) : undefined;
fs.mkdirSync(output, { recursive: true });
for (const name of ['markdownProcessor', 'htmlProcessor', 'openLink']) {
  esbuild.buildSync({ absWorkingDir: root, tsconfigRaw: {},entryPoints:[path.join(root,'src/utils',name+'.ts')],nodePaths:[path.join(dependencyRoot,'node_modules')],outfile:path.join(output,name+'.cjs'),bundle:true,platform:'node',external:['vscode'],logLevel:'silent'});
}
const testMedia = process.env.EDITORLM_RTF_MEDIA || path.join(output, 'media');
if (!process.env.EDITORLM_RTF_MEDIA) {
  fs.cpSync(path.join(root, 'media'), testMedia, {recursive: true});
  esbuild.buildSync({absWorkingDir:root,tsconfigRaw:{},entryPoints:[path.join(root,'media/editor.ts')],nodePaths:[path.join(dependencyRoot,'node_modules')],outfile:path.join(testMedia,'editor.bundle.js'),bundle:true,platform:'browser',logLevel:'silent'});
}
const {markdownToHtml} = require(path.join(output, 'markdownProcessor.cjs'));
const processor = require(path.join(output, 'htmlProcessor.cjs'));
function htmlToMarkdown(...args) {
  const log=console.log; console.log=()=>{};
  try {return processor.htmlToMarkdown(...args);} finally {console.log=log;}
}

const listComment = '<!-- editorlm-source-ref: preserved -->';
const listMetadata = htmlToMarkdown('<ol><li><p>Item <a id="list-anchor"></a><span data-editorlm-comment="'+encodeURIComponent(listComment)+'"></span></p></li></ol>', {});
assert.ok(listMetadata.includes(listComment), 'metadata inside list survives');
assert.ok(listMetadata.includes('<a id="list-anchor"></a>'), 'anchor inside list survives');

async function hostTests() {
  const calls = [], errors = [];
  class Uri {
    constructor(url) { this.url = new URL(url); }
    static parse(url) { return new Uri(url); }
    static file(file) { return new Uri('file:///' + file.replace(/\\/g,'/').split('/').map(encodeURIComponent).join('/').replace(/^([A-Z])%3A/i,'$1:')); }
    static joinPath(uri,...parts) { const u = new Uri(uri.toString()); u.url.pathname = path.posix.join(decodeURIComponent(u.url.pathname),...parts).replaceAll('%','%25'); return u; }
    get path() { return decodeURIComponent(this.url.pathname); }
    get fsPath() { return this.path.replace(/^\/([A-Z]:)/i,'$1').replace(/\//g,'\\'); }
    get fragment() { return decodeURIComponent(this.url.hash.slice(1)); }
    with(change) { const u = new Uri(this.toString()); if ('fragment' in change) u.url.hash = change.fragment; if ('query' in change) u.url.search = change.query; return u; }
    toString() { return this.url.href; }
  }
  const api = {Uri,commands:{executeCommand:async(...args)=>calls.push(args)},env:{openExternal:async(u)=>{calls.push(['external',u]);return true;}},window:{showErrorMessage:async(e)=>errors.push(e)},workspace:{fs:{stat:async(u)=>{if(u.path.includes('missing'))throw Error('File not found');}},getWorkspaceFolder:()=>({uri:Uri.file('C:\\Project')})},extensions:{getExtension:()=>true}};
  const module = {exports:{}};
  vm.runInNewContext(fs.readFileSync(path.join(output,'openLink.cjs'),'utf8'),{module,exports:module.exports,URL,Number,Error,require:n=>n==='vscode'?api:require(n)});
  const open = module.exports.openDocumentLink;
  const base = Uri.file('C:\\Project\\work\\draft.md');
  await open('notes.md',base); assert.equal(calls.at(-1)[0],'vscode.open'); assert.equal(calls.at(-1)[1].fsPath,'C:\\Project\\work\\notes.md');
  await open('../sources/%D7%90%20b.pdf#page=7',base); assert.deepEqual(calls.at(-1),['editorlm.openPdfAtPage','sources/א b.pdf',7]);
  await open('notes.md#impairment-01',base); assert.equal(calls.at(-1)[0],'editorlm-rtf-markdown-editor.openAnchor'); assert.equal(calls.at(-1)[1].fragment,'impairment-01');
  for (const href of ['../sources/rules.html#Seif88', '../sources/%D7%90%20b.HTM#Seif88', 'file:///C:/Project/sources/%D7%90%20b.html#Seif88']) {
    await open(href,base);
    assert.equal(calls.at(-1)[0],'vscode.openWith');
    assert.equal(calls.at(-1)[2],'workbench.editor.browser');
    assert.equal(calls.at(-1)[1].fragment,'Seif88');
    assert.equal(calls.at(-1)[1].fsPath,href.includes('rules') ? 'C:\\Project\\sources\\rules.html' : 'C:\\Project\\sources\\א b.' + (href.includes('.HTM') ? 'HTM' : 'html'));
  }
  assert.equal(calls.some(call => call[0] === 'external'), false);
  await open('https://example.com/a?x=1&y=2',base); assert.equal(calls.at(-1)[1].toString(),'https://example.com/a?x=1&y=2');
  const evidenceLink = 'vscode://editorlm.editorlm/open-pdf?sourceId=source-1&versionId=v1&canonicalRevision=2&page=7';
  await open(evidenceLink,base); assert.deepEqual(calls.at(-1),['editorlm.openPdfEvidenceLink',evidenceLink]);
  const slideLink = 'editorlm://editorlm.editorlm/open-slide?sourceId=source-1&versionId=v1&canonicalRevision=2&slide=26&line=103&projectId=11111111-1111-4111-8111-111111111111';
  await open(slideLink,base); assert.deepEqual(calls.at(-1),['editorlm.openSlideEvidenceLink',slideLink]);
  await open('../sources/%D7%90%20%23100%25.pptx#slide=26-27',base);
  assert.equal(calls.at(-1)[0],'editorlm.openSlideAt');
  assert.equal(calls.at(-1)[1].fsPath,'C:\\Project\\sources\\א #100%.pptx');
  assert.equal(calls.at(-1)[2],'slide=26-27');
  const count = calls.length;
  for(const bad of ['javascript:alert(1)','command:workbench.action.closeWindow','vscode://other/run','missing.md','missing.html#Seif88']) await open(bad,base);
  assert.equal(calls.length,count); assert.equal(errors.length,5);
  return {cases:15,errorsHandled:errors.length};
}

(async()=>{
  const host = await hostTests();
  const pdf = 'vscode://editorlm.editorlm/open-pdf?path=sources%2F%D7%90%20b.pdf&page=7';
  const fixture = '# בדיקת קישורים\n\nטקסט בעברית לעריכה.\n\n[עמוד PDF]('+pdf+')\n\n[מסמך](notes.md#impairment-01)\n\n[תקנות](../sources/rules.html#Seif88)\n\n[אתר](https://example.com/a?x=1&y=2)\n\n[עמוד מקומי](../sources/file.pdf#page=7)\n\n[ייחוס][ref]\n\n[ref]: '+pdf+'\n';
  const metadata = '<!-- editorlm-source-versions: {"schemaVersion":1,"sources":{}} -->';
  const hiddenRef = '<!-- editorlm-source-ref: [sources/report.pdf#L1-L3] -->';
  const tableFixture = metadata + '\n\n' + fixture + hiddenRef + '\n\n<a id="editorlm-arrhythmia-001"></a>\n\n## Arrhythmia\n\n' + '\n| סוג | מקור |\n| --- | --- |\n| עברית MRI 123 | [קישור בטבלה]('+pdf+') |\n';
  let currentHtml = markdownToHtml(tableFixture).html;
  const server = http.createServer((req,res)=>{
    if(req.url==='/fixture') {res.setHeader('Content-Type','application/json');res.end(JSON.stringify({html:currentHtml}));return;}
    const media = testMedia;
    const file = path.join(media,req.url==='/'?'editor.html':req.url.split('?')[0]);
    if(!file.startsWith(media)||!fs.existsSync(file)){res.statusCode=404;res.end();return;}
    res.setHeader('Content-Type',file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(file));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  await require('./qa-browser.cjs').withTestBrowser(puppeteer, async browser => {
    const page = await browser.newPage();
    await page.setViewport({width:1200,height:950});
    const browserErrors=[];page.on('pageerror',e=>browserErrors.push(e.message));
    await page.evaluateOnNewDocument(()=>{
      window.sent=[];
      window.acquireVsCodeApi=()=>({getState:()=>({}),setState:()=>{},postMessage:msg=>{window.sent.push(msg);if(msg.type==='ready')fetch('/fixture').then(r=>r.json()).then(data=>window.postMessage({type:'setContent',html:data.html,mermaidSources:{},config:{rtl:new URLSearchParams(location.search).get('rtl') !== 'false',autoDetectRtl:true}},'*'));}});
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForSelector('.ProseMirror a');
    await new Promise(r=>setTimeout(r,400));
    assert.equal(await page.evaluate(()=>window.sent.filter(m=>['contentEdited','contentChanged'].includes(m.type)).length),0,'initial RTL layout must not dirty the document');
    const links=await page.$$eval('.ProseMirror a[href]',els=>els.map(e=>e.getAttribute('href')));
    assert.equal(links.length,7);assert.equal(links[0],pdf);assert.equal(links[5],pdf);
    await page.click('.ProseMirror td a');
    assert.deepEqual(await page.evaluate(()=>window.sent.filter(m=>m.type==='openLink').at(-1)),{type:'openLink',href:pdf});
    await new Promise(r=>setTimeout(r,150));
    await page.$eval('.ProseMirror',el=>el.blur());
    await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
    assert.equal(await page.evaluate(()=>window.sent.filter(m=>['contentEdited','contentChanged'].includes(m.type)).length),0,'link navigation and blur must not save an unedited document');
    await page.click('.ProseMirror h1');await page.keyboard.press('End');await page.keyboard.type(' נוסף');
    await page.waitForFunction(()=>window.sent.some(m=>m.type==='contentEdited' && m.html.includes('נוסף')));
    assert.equal(await page.evaluate(()=>window.sent.filter(m=>m.type==='openLink').length),1);
    await page.$eval('.ProseMirror',el=>el.blur());
    await page.waitForFunction(()=>window.sent.some(m=>m.type==='contentChanged'));
    const saved=await page.evaluate(()=>window.sent.filter(m=>m.type==='contentChanged').at(-1).html);
    const savesAfterEdit=await page.evaluate(()=>window.sent.filter(m=>m.type==='contentChanged').length);
    await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
    assert.equal(await page.evaluate(()=>window.sent.filter(m=>m.type==='contentChanged').length),savesAfterEdit,'repeated blur must not resave');
    const roundtrip=htmlToMarkdown(saved,{});
    assert.ok(roundtrip.includes(metadata), 'version metadata survives editing');
    assert.ok(roundtrip.includes(hiddenRef), 'hidden source range survives editing');
    assert.ok(roundtrip.includes('<a id="editorlm-arrhythmia-001"></a>'), 'stable anchor survives editing');
    assert.ok(!roundtrip.includes('amp;page'), 'Markdown must retain the page parameter');
    await page.evaluate(() => {
      window.scrolledAnchor = false;
      Element.prototype.scrollIntoView = function() { window.scrolledAnchor = this.textContent.includes('Arrhythmia'); };
      window.postMessage({type:'navigateAnchor', anchor:'editorlm-arrhythmia-001'}, '*');
    });
    await page.waitForFunction(() => window.scrolledAnchor);
    currentHtml=markdownToHtml(roundtrip).html;
    await page.evaluate(html=>window.postMessage({type:'externalUpdate',html,mermaidSources:{}},'*'),currentHtml);
    await page.waitForFunction(()=>document.querySelector('.ProseMirror h1').textContent.includes('נוסף'));
    const reloaded=await page.$$eval('.ProseMirror a[href]',els=>els.map(e=>e.getAttribute('href')));
    assert.deepEqual(reloaded,links);
    await new Promise(r=>setTimeout(r,200));
    await page.click('.ProseMirror h1');await page.keyboard.press('End');await page.keyboard.type(' saved');
    await page.evaluate(()=>document.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyS',key:'ד',ctrlKey:true,bubbles:true,cancelable:true})));
    await page.waitForFunction(()=>window.sent.some(m=>m.type==='requestSaveNow' && m.html?.includes('saved')));
    await page.keyboard.type(' button');
    await page.click('#save-document-btn');
    await page.waitForFunction(()=>window.sent.some(m=>m.type==='requestSaveNow' && m.html?.includes('button')));
    await page.screenshot({path:path.join(output,'link-fix.png'),fullPage:true});
    const direction = await require('./test-rtf-direction.cjs')(page, output);
    await page.evaluate(() => window.postMessage({type:'externalUpdate',revision:100,html:'',mermaidSources:{}},'*'));
    await page.waitForFunction(() => document.querySelector('.ProseMirror').textContent === '');
    await page.evaluate(() => window.postMessage({type:'externalUpdate',revision:99,html:'<p>stale</p>',mermaidSources:{}},'*'));
    await new Promise(resolve => setTimeout(resolve,150));
    assert.equal(await page.$eval('.ProseMirror', node => node.textContent), '', 'A late revision must not bring back cleared text.');
    console.log('RTF empty external update and stale revision suppression passed.');
    const listFixture = '7. ראשון\n8. שני\n   - תבליט\n     1. פנימי\n     2. נוסף\n9. שלישי\n';
    await page.evaluate(html=>window.postMessage({type:'externalUpdate',html,mermaidSources:{}},'*'),markdownToHtml(listFixture).html);
    await page.waitForFunction(()=>document.querySelector('.ProseMirror ol[start="7"]'));
    await new Promise(r=>setTimeout(r,200));
    const listShape = () => page.$eval('.ProseMirror', root => Array.from(root.querySelectorAll('ol,ul,li')).map(el=>({tag:el.tagName,start:el.getAttribute('start'),parent:el.parentElement.tagName,text:el.tagName==='LI'?el.textContent:null})));
    for(let cycle=0;cycle<3;cycle++) {
      await page.click('.ProseMirror li p');
      await page.keyboard.press('End');
      await page.keyboard.type('x');
      const expectedLists = await listShape();
      await page.evaluate(()=>{window.sent=[];});
      await page.click('#save-document-btn');
      await page.waitForFunction(()=>window.sent.some(m=>m.type==='requestSaveNow' && m.html));
      const html = await page.evaluate(()=>window.sent.filter(m=>m.type==='requestSaveNow').at(-1).html);
      const markdown = htmlToMarkdown(html,{});
      assert.match(markdown, /^7\. /m);
      await page.evaluate(html=>window.postMessage({type:'externalUpdate',html,mermaidSources:{}},'*'),markdownToHtml(markdown).html);
      await new Promise(r=>setTimeout(r,150));
      assert.deepEqual(await listShape(),expectedLists,'list structure after browser save/reload '+cycle);
    }
    const variants = [
      ['ID | שם | סכום', 'A-1 | א\\|ב | 120', ['ID','שם','סכום'], ['A-1','א|ב','120'], true],
      ['Name | Type | Count', 'A | B | 3', ['Name','Type','Count'], ['A','B','3'], false],
    ];
    for (const [heading, row, titles, values, rtl] of variants) {
      let source = 'MRI מוצג בתחילת משפט בעברית.\n\n| '+heading+' |\n| --- | --- | --- |\n| '+row+' |\n';
      for (let cycle=0; cycle<3; cycle++) {
        const html = markdownToHtml(source).html;
        assert.ok(html.includes('<table dir="' + (rtl ? 'rtl' : 'ltr') + '">'),html);
        await page.evaluate(({html,dir})=>{
          document.documentElement.dir = dir;
          window.postMessage({type:'externalUpdate',html,mermaidSources:{}},'*');
        }, {html,dir:cycle === 1 ? 'rtl':'ltr'});
        await new Promise(resolve => setTimeout(resolve,220));
        const actual = await page.$eval('.ProseMirror',root=>{
          const table = root.querySelector('table');
          const rows = Array.from(table.rows,row=>Array.from(row.cells,cell=>({
            value:cell.textContent.trim(),x:Math.round(cell.getBoundingClientRect().x)
          })));
          const mixed = getComputedStyle(root.querySelector('p'));
          return {rows,dir:getComputedStyle(table).direction,mixed:mixed.direction,align:mixed.textAlign};
        });
        assert.equal(actual.dir,rtl?'rtl':'ltr');
        assert.equal(actual.mixed,'rtl');assert.equal(actual.align,'right');
        assert.deepEqual(actual.rows[0].map(c=>c.value),titles);
        assert.deepEqual(actual.rows[1].map(c=>c.value),values);
        assert.equal(actual.rows[0][0].x>actual.rows[0][2].x,rtl);
        assert.deepEqual(actual.rows[0].map(c=>c.x),actual.rows[1].map(c=>c.x));
        if (cycle===1) await page.screenshot({path:path.join(output,rtl?'hebrew-table.png':'english-table.png')});
        await page.click('.ProseMirror p');await page.keyboard.press('End');await page.keyboard.type('!');
        await page.evaluate(()=>{window.sent=[];});
        await page.click('#save-document-btn');
        await page.waitForFunction(()=>window.sent.some(m=>m.type==='requestSaveNow' && m.html));
        const savedHtml=await page.evaluate(()=>window.sent.filter(m=>m.type==='requestSaveNow').at(-1).html);
        source=htmlToMarkdown(savedHtml,{});
      }
    }
    console.log('Mixed Hebrew and English tables: column positions, cell association, escaped pipe and mixed heading passed through three save cycles.');
    const documents=[];
    for(const name of (work ? fs.readdirSync(work).filter(n=>n.endsWith('.md')) : [])) {
      let source=fs.readFileSync(path.join(work,name),'utf8');
      const first=markdownToHtml(source).html;
      await page.evaluate(html=>window.postMessage({type:'externalUpdate',html,mermaidSources:{}},'*'),first);
      await new Promise(r=>setTimeout(r,200));
      const before=await page.$$eval('.ProseMirror a[href]',els=>els.map(e=>e.getAttribute('href')));
      const tableLinks=await page.$$eval('.ProseMirror td a[href], .ProseMirror th a[href]',els=>els.length);
      const originalAnchors=await page.$$eval('.ProseMirror a[id]',els=>els.map(e=>e.id));
      const expected=(first.match(/<a\s[^>]*href=/g)||[]).length;
      assert.equal(before.length,expected,name+': links lost on initial load');
      for(let cycle=0;cycle<3;cycle++) {
        const dom=await page.$eval('.ProseMirror',el=>el.innerHTML);
        source=htmlToMarkdown(dom,{});
        const html=markdownToHtml(source).html;
        await page.evaluate(html=>window.postMessage({type:'externalUpdate',html,mermaidSources:{}},'*'),html);
        await new Promise(r=>setTimeout(r,150));
        const after=await page.$$eval('.ProseMirror a[href]',els=>els.map(e=>e.getAttribute('href')));
        assert.deepEqual(after,before,name+': links changed on round trip '+cycle);
        assert.deepEqual(await page.$$eval('.ProseMirror a[id]',els=>els.map(e=>e.id)),originalAnchors,name+': anchors lost');
      }
      documents.push({name,links:before.length,tableLinks,pdfLinks:before.filter(h=>h.startsWith('vscode:')).length,cycles:3});
    }
    const result={host,fixtureLinks:7,hebrewSaveShortcut:true,saveToolbarButton:true,navigationDoesNotSave:true,initialLayoutDoesNotDirty:true,repeatedBlurDoesNotSave:true,tableClickDispatchOnce:true,editSyncBeforeBlur:true,editSaveReload:true,documents,browserErrors};
    result.direction = direction;
    result.listSaveReloadCycles = 3;
    assert.deepEqual(browserErrors, [], 'Editor browser errors');
    fs.writeFileSync(path.join(output,'results.json'),JSON.stringify(result,null,2));
    if (process.env.EDITORLM_TEST_REPORT && !work) {
      for (const file of fs.readdirSync(output).filter(file => /\.(json|png)$/.test(file))) {
        fs.copyFileSync(path.join(output, file), path.join(process.env.EDITORLM_TEST_REPORT, file));
      }
    }
    console.log('RTL_RESULTS '+JSON.stringify({direction, output}));
    console.log('LINK_FIX_RESULTS '+JSON.stringify(result));
  }, server);
})().catch(e=>{console.error(e);process.exitCode=1;});
