// Windows, current local build only. Real VSCodium webviews, selections, native picker,
// storage and Explorer. A disposable fixture host registers the production providers
// against one initialized synthetic project. No real account or provider is used.
'use strict';
const fs = require('node:fs');
const p = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const {setTimeout: delay} = require('node:timers/promises');
const {run, until, findFrame, digest, python} = require('./slide-citation-click.cjs');
const repo = p.resolve(__dirname,'../..');
const pdf = 'sources/מקור PDF #1.pdf', word = 'sources/בדיקת חזרה.docx', md = 'work/בדיקת טיוטה.md';
const he = 'ליווי שבועי';
// Repeat the end-to-end test with --hebrew-pdf after the positional arguments.
// Use the exact same RTL sample as the isolated layout and printing test.
const hebrewPdf = process.argv.includes('--hebrew-pdf');
const pdfWords = hebrewPdf ? he : 'evidence';
const reportPath = name => p.join(process.env.EDITORLM_TEST_REPORT,name);

async function fixture(root) {
  const {initializeTestProject} = require('../../out/test/projectFixture.js');
  const {processBasicTextSource} = require('../../out/src/sources/basicProcessing.js');
  const {inspectCanonicalTextReadiness} = require('../../out/src/sources/canonicalTextReadiness.js');
  await initializeTestProject(root,{conversation:'Hebrew',artifact:'Hebrew'});
  python([
    'import runpy,sys',
    'from pathlib import Path',
    'samples=runpy.run_path("scripts/qa-tag-viewer-sources.py")',
    ...(hebrewPdf ? [] : ['samples["pdf"](Path(sys.argv[1]))']),
    'samples["word"](Path(sys.argv[2]))',
  ],p.join(root,pdf),p.join(root,word));
  if (hebrewPdf) {
    const {createHebrewPdf} = require('../../scripts/test-reading-tags.cjs');
    const puppeteer = require(require.resolve('puppeteer-core',{paths:[p.join(repo,'vendor/rtf-markdown-editor')]}));
    await require('../../scripts/qa-browser.cjs').withTestBrowser(puppeteer, browser =>
      createHebrewPdf(browser,p.join(root,pdf)));
  }
  fs.writeFileSync(p.join(root,md),'Original evidence\r\n\r\nעוד משפט ואחריו ציטוט.\r\n');
  const checked = {};
  for (const path of [pdf,word]) {
    await processBasicTextSource(root,path);
    cp.execFileSync(process.env.EDITORLM_TEST_SERVICE_PYTHON || 'python',
      ['-B',p.join(root,'.editorlm/tools/extract-source.py'),'--project-root',root,'--source',path],
      {windowsHide:true,timeout:60000,stdio:'inherit'});
    const source = await inspectCanonicalTextReadiness(root,path);
    const text = source.text.replace(/\r\n?/g,'\n'), quote = path===pdf ? pdfWords : he;
    const start = text.indexOf(quote,text.indexOf(quote)+1);
    assert.ok(start > text.indexOf(quote) && start > 0,'Repeated text in extracted '+path);
    checked[path]={start,quote,hash:digest(p.join(root,path))};
  }
  checked[md]={start:0,quote:'Original evidence',hash:digest(p.join(root,md))};
  return {root,doc:p.join(root,pdf),checked};
}

// The entry point is scoped to this disposable directory and cannot run against
// another workspace. Preserve the original command, view and keybinding declarations.
function extension(base, repo, prepared) {
  const source = prepared ? p.join(prepared,'editorlm') : repo;
  const folder = p.join(base,'tag-test-host');
  const pkg = JSON.parse(fs.readFileSync(p.join(source,'package.json'),'utf8'));
  if (prepared) {
    assert.equal(pkg.publisher+'.'+pkg.name, 'editorlm.editorlm');
    assert.equal(pkg.version, JSON.parse(fs.readFileSync(p.join(repo,'package.json'),'utf8')).version);
    console.log('Testing the staged VSIX core with its desktop viewers',pkg.version);
  }
  fs.mkdirSync(folder);
  for (const path of ['resources/tagging','resources/pdf-viewer','resources/project-shell','resources/preview-refresh.cjs','out/src']) {
    fs.cpSync(p.join(source,path),p.join(folder,path),{recursive:true});
  }
  const keep = ['commands','views','keybindings','customEditors','menus'];
  const contributes = Object.fromEntries(keep.filter(k=>pkg.contributes[k]).map(k=>[k,pkg.contributes[k]]));
  contributes.commands = contributes.commands.filter(c=>c.command.startsWith('editorlm.tags.'));
  contributes.keybindings = contributes.keybindings.filter(c=>c.command.startsWith('editorlm.tags.'));
  contributes.views = {explorer:contributes.views.explorer.filter(c=>c.id==='editorlm.tags')};
  contributes.customEditors = contributes.customEditors.filter(c=>c.viewType==='editorlm.pdfView');
  contributes.menus = Object.fromEntries(Object.entries(contributes.menus).map(([id,items])=>[id,
    items.filter(i=>i.command?.startsWith('editorlm.tags.'))]).filter(([,items])=>items.length));
  fs.writeFileSync(p.join(folder,'package.json'),JSON.stringify({
    name:pkg.name, publisher:pkg.publisher, version:pkg.version, engines:pkg.engines, main:'./index.cjs',
    activationEvents:['onStartupFinished'], extensionDependencies:pkg.extensionDependencies, contributes,
  }));
  fs.writeFileSync(p.join(folder,'index.cjs'),[
    'const api = require("vscode");',
    'const {EditorLmPdfViewerProvider} = require("./out/src/integrations/pdfViewer");',
    'const {registerTagging} = require("./out/src/tagging/registration");',
    'const {hasDesktopProjectShell} = require("./out/src/project/setupFolder");',
    'const {readProjectCapabilitiesOptional} = require("./out/src/capabilities/projectState");',
    'const {projectMigrationReady} = require("./out/src/project/projectMigrationGate");',
    'const {setInterfaceLocale} = require("./out/src/ui/interfaceLocale");',
    'const root = api.Uri.file('+JSON.stringify(p.join(base,'project'))+').fsPath;',
    'exports.activate = async context=>{',
    ' if (!api.workspace.isTrusted || api.workspace.workspaceFolders?.length!==1 || api.workspace.workspaceFolders[0].uri.fsPath!==root) throw Error("Wrong fixture");',
    ' const ready = async uri=>{',
    '   const state = await readProjectCapabilitiesOptional(uri.fsPath);',
    '   return uri.fsPath===root && await hasDesktopProjectShell(root) && !!state?.enabled["editorlm.core"] && !state.pendingReload && await projectMigrationReady(root);',
    ' };',
    ' if (!await ready(api.workspace.workspaceFolders[0].uri)) throw Error("Fixture is not initialized");',
    ' setInterfaceLocale("he");',
    ' const provider = new EditorLmPdfViewerProvider(context);',
    ' const watch = api.workspace.createFileSystemWatcher("**/*");',
    ' context.subscriptions.push(provider.register(), watch, registerTagging(context,watch,ready),',
    '  api.commands.registerCommand("editorlm.openPreviewPdfPage",uri=>provider.openPreviewPage(uri)));',
    '};',
  ].join('\n'));
  fs.writeFileSync(p.join(base,'profile/User/keybindings.json'),JSON.stringify([
    {key:'ctrl+f8',command:'editorlm.tags.showHe'},
    {key:'ctrl+f9',command:'test.word'}, {key:'ctrl+f10',command:'test.text'},
  ]));
  return folder;
}

function open(doc) {
  const root=p.dirname(p.dirname(doc));
  return [
    ' const show = (file,type)=>api.commands.executeCommand("vscode.openWith",api.Uri.file(file),type,{preview:false});',
    ' const notes = '+JSON.stringify(p.join(root,md))+';',
    ' context.subscriptions.push(api.window.onDidChangeTextEditorSelection(event=>{',
    '   const editor=event.textEditor;',
    '   if (editor.document.uri.fsPath!==api.Uri.file(notes).fsPath) return;',
    '   log({markdownRange:[editor.document.offsetAt(editor.selection.start),editor.document.offsetAt(editor.selection.end)]});',
    ' }));',
    ' api.commands.registerCommand("test.word",()=>show('+JSON.stringify(p.join(root,word))+',"ooxmlViewer.docxEditor"));',
    ' api.commands.registerCommand("test.text",async()=>{',
    '   await show(notes,"default");',
    '   const editor = api.window.activeTextEditor;',
    '   if (!editor || editor.document.uri.fsPath!==api.Uri.file(notes).fsPath) throw Error("Missing markdown editor");',
    '   editor.selection = new api.Selection(0,0,0,editor.document.lineAt(0).text.length);',
    ' });',
    ' await show('+JSON.stringify(doc)+',"editorlm.pdfView");',
    ' log({officeAtPdf:api.extensions.getExtension("editorlm.office-open-xml-viewer").isActive});',
  ];
}

async function chord(page,key,alt=false) {
  await page.keyboard.down('Control');
  if (alt) await page.keyboard.down('Alt');
  await page.keyboard.press(key);
  if (alt) await page.keyboard.up('Alt');
  await page.keyboard.up('Control');
}
// VSCodium replaces the inner frame while opening a custom editor. Query the
// current document and its dimensions in one operation without retaining an
// element from the outgoing frame. The caller still drags with the real mouse.
async function frameContaining(page,selector,layer,timeout=18000) {
  return until(selector,()=>findFrame(page,async frame=>{
    const painted = await frame.evaluate((css,required)=>{
      const item=document.querySelector(css);
      if (!item || (required && !document.querySelector(required))) return false;
      const r=item.getBoundingClientRect();
      return r.width>0 && r.height>0 && getComputedStyle(item).visibility!=='hidden';
    },selector,layer);
    if (painted && !frame.detached) return frame;
  }),timeout);
}

async function closeCurrent(page,file) {
  const name=p.basename(file);
  const inspect = async closed=>page.evaluate((label,closed)=>{
    const tab=[...document.querySelectorAll('.tabs-container .tab')].find(el=>
      el.textContent.includes(label) && el.getClientRects().length);
    return closed ? !tab : !!tab?.classList.contains('active');
  },name,closed);
  await until('active previous tab '+name,()=>inspect(false));
  await chord(page,'w');
  await until('tab closed '+name,()=>inspect(true));
}
async function drag(page,doc) {
  const isWord = doc===word;
  const selector = isWord ? '[data-source-path="[1]"][data-source-story=body]' : '.textLayer span[dir]';
  await until('active tab '+doc,()=>page.evaluate(name=>
    [...document.querySelectorAll('.tabs-container .tab.active')].some(tab=>
      tab.textContent.includes(name) && tab.getClientRects().length),p.basename(doc)));
  const frame = await frameContaining(page,selector);
  await frame.waitForSelector('.elm-reading-ui:not([hidden])',{timeout:12000});
  const area = await until('complete reading layer',()=>frame.evaluate((selector,isWord,words)=>{
    const items = [...document.querySelectorAll(selector)];
    if (isWord) {
      const a = items[0].getBoundingClientRect(), b = items[1].getBoundingClientRect();
      return [a.left+.5,a.top+a.height/2,b.right-.5,b.top+b.height/2];
    }
    const el=items.find(n=>n.textContent.includes(words) && n.textContent.indexOf(words)!==n.textContent.lastIndexOf(words));
    if (!el?.firstChild?.data) return;
    const start=el.firstChild.data.lastIndexOf(words);
    const r = document.createRange();
    r.setStart(el.firstChild,start);
    r.setEnd(el.firstChild,start+words.length);
    const box = r.getBoundingClientRect();
    if (box.width>4) return [box.left+.5,box.y+box.height/2,box.right-.5,box.y+box.height/2];
  },selector,isWord,pdfWords));
  const rect = await (await frame.frameElement()).boundingBox();
  await page.mouse.move(rect.x+area[0],rect.y+area[1]);
  await page.mouse.down();
  await page.mouse.move(rect.x+area[2],rect.y+area[3],{steps:17});
  await page.mouse.up();
  const action = await frame.waitForSelector('.elm-reading-popup:not(.elm-secondary):not([hidden])',{visible:true,timeout:5000});
  await action.click();
  return frame;
}

async function choose(page,name) {
  const input = '.quick-input-widget .quick-input-box input';
  await page.waitForSelector(input,{visible:true,timeout:8000});
  await page.keyboard.sendCharacter(name);
  const row = await until('Create tag '+name,async()=>{
    const el=await page.evaluateHandle(name=>[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].find(node=>
      node.getClientRects().length && /צור ושייך|Create and assign/.test(node.textContent) && node.textContent.includes(name)),name);
    return el.asElement();
  },4500);
  await row.click();
  await page.waitForSelector(input,{hidden:true,timeout:5000});
}

async function verify(page,test,report) {
  const {readTags} = require('../../out/src/tagging/store.js');
  const {readTagQuery} = require('../../out/src/tagging/query.js');
  const evidence = [];
  const saved = async (path,name)=>{
    const expected = test.checked[path];
    const state = await until('save '+path,()=>{
      const state = readTags(test.root);
      return [...state.tags.values()].some(t=>t.name===name) && state;
    },8000);
    const doc = [...state.documents.values()].find(d=>d.path===path);
    const match = [...state.passages.values()].filter(row=>row.documentId===doc?.id);
    assert.equal(match.length,1);
    const {id,anchor,links} = match[0];
    assert.equal(links.length,1);
    assert.equal(state.tags.get(links[0].tagId).name,name);
    assert.deepEqual([anchor.start,anchor.end,anchor.text],[expected.start,expected.start+expected.quote.length,expected.quote]);
    assert.equal(digest(p.join(test.root,path)),expected.hash);
    evidence.push({name,path,id,start:anchor.start,quote:anchor.text});
    console.log('Saved exact passage',path,anchor.start);
    fs.writeFileSync(p.join(report,'selections.json'),JSON.stringify(evidence,null,2));
  };
  function lastMarkdownRange() {
    const events = fs.readFileSync(reportPath('tabs.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
    return events.findLast(event=>event.markdownRange)?.markdownRange;
  }
  for (const [file,name] of [[pdf,'הוכחה'],[word,'ליווי'],[md,'טיוטה']]) {
    if (file===word) await chord(page,'F9');
    if (file===md) {
      await chord(page,'F10');
      await until('selected markdown',()=>page.evaluate(()=>!!document.querySelector('.monaco-editor.focused .selected-text')));
      await chord(page,'k');
      await chord(page,'t',true);
    }
    const frame=file===md ? undefined : await drag(page,file);
    await choose(page,name);
    await saved(file,name);
    if (frame) {
      await frame.waitForSelector('.elm-reading-chip',{visible:true,timeout:8000});
      await page.screenshot({path:reportPath('tag-'+p.extname(file).slice(1)+'.png')});
    }
    if (file===md) {
      // Closing with the original range would let tab restoration fake a successful jump.
      await chord(page,'End');
      await until('caret moved past the Markdown passage',()=>{
        const range = lastMarkdownRange();
        return range && range[0]===range[1] && range[0]>test.checked[md].quote.length;
      });
    }
    await closeCurrent(page,file);
  }
  const query = await readTagQuery(test.root,'find_tagged',{scope:'passages',all_tagged:true});
  fs.writeFileSync(reportPath('agent-read.json'),JSON.stringify(query,null,2));
  assert.equal(query.count,3);
  assert.equal(query.pendingReview,0);
  for (const {id,path,quote} of evidence) {
    const rows = query.records.filter(result => result.row.id===id);
    assert.equal(rows.length,1);
    assert.equal(rows[0].row.path,path);
    const row = rows[0].row;
    assert.equal(row.role,path===md ? 'working' : 'source');
    if (path===md) {
      assert.equal(row.text,quote);
      assert.equal(row.quote,undefined,'Working text is never source evidence');
    } else assert.equal(row.quote,quote);
  }
  await chord(page,'F8');
  const panel = await frameContaining(page,'button.read');
  async function open(path, suffix='') {
    const {id,quote} = evidence.find(row=>row.path===path);
    const entry = await panel.waitForSelector('button.read[data-row="'+id+'"]',{visible:true,timeout:6500});
    assert.equal(await entry.$eval('.quote', el=>el.textContent),quote);
    const started = performance.now();
    await entry.click();
    if (path===md) {
      await until('Markdown passage opened with the saved range',async()=>{
        const selection = lastMarkdownRange();
        return selection?.[0]===0 && selection[1]===quote.length &&
          await page.evaluate(() => !!document.querySelector('.monaco-editor.focused .selected-text'));
      });
      const checkedMs = Math.round(performance.now()-started);
      assert.deepEqual(lastMarkdownRange(),[0,quote.length]);
      fs.appendFileSync(reportPath('click-verification.jsonl'),JSON.stringify({path,id,reopened:false,range:lastMarkdownRange(),checkedMs})+'\n');
      await page.screenshot({path:reportPath('return-md.png')});
      console.log('Explorer click returned to the saved Markdown selection',checkedMs,'ms');
      await closeCurrent(page,path);
      return;
    }
    await verifyTarget(page,path,id,quote,suffix,false,started);
  }
  await open(pdf);
  await open(word);
  await open(pdf,'-again');
  await open(word,'-again');
  await open(md);
  for (const path of [pdf,word,md]) assert.equal(digest(p.join(test.root,path)),test.checked[path].hash);
  const state = readTags(test.root);
  assert.equal(state.passages.size,3);
  test.commit = state.token;
  test.evidence = evidence;
  if (await sidebarVisible(page)) {
    // The last editor may still be transferring keyboard focus to the Word
    // webview. Click the selected Explorer action instead of toggling by key.
    const explorer=await until('selected Explorer action',async()=>page.evaluate(()=>{
      for (const node of document.querySelectorAll('.activitybar .action-item.checked')) {
        const label=node.querySelector('[aria-label]')?.getAttribute('aria-label') || node.getAttribute('aria-label') || '';
        if (!label.includes('Explorer')) continue;
        const r=node.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;
        if (r.width && r.height && node.contains(document.elementFromPoint(x,y))) return {x,y};
      }
    }));
    await page.mouse.click(explorer.x,explorer.y);
  }
  await until('closed sidebar',async()=>!(await sidebarVisible(page)));
}

const sidebarVisible = page=>page.evaluate(()=>{
  const sidebar = document.querySelector('.part.sidebar');
  return !!sidebar && sidebar.getBoundingClientRect().width > 0 && getComputedStyle(sidebar).visibility !== 'hidden';
});

async function verifyTarget(page,path,id,quote,suffix,reopened,started) {
  await until('active editor for '+path,()=>page.evaluate(name=>
    [...document.querySelectorAll('.tabs-container .tab.active')].some(el=>
      el.textContent.includes(name) && el.getClientRects().length>0),p.basename(path)));
  const isWord = path===word;
  const selector = reopened ? '.elm-reading-chip' : '.elm-reading-chip.elm-destination';
  const layer = isWord ? '[data-source-path="[1]"][data-source-story=body]' : '.textLayer span[dir]';
  const frame=await frameContaining(page,selector,layer,25000);
  const result = await frame.evaluate((isWord,layer,quote,selector)=>{
    const targets = Array.from(document.querySelectorAll(selector))
      .map(el=>el.getBoundingClientRect());
    const spans = Array.from(document.querySelectorAll(layer));
    let left, right, y, text;
    if (isWord) {
      // Body paragraph 2 is RTL. Its first two visual runs contain the second occurrence.
      const a=spans[0].getBoundingClientRect(), b=spans[1].getBoundingClientRect();
      left=a.left; right=b.right; y=a.top+a.height/2;
      text=[spans[1].textContent,spans[0].textContent].map(s=>s.trim()).join(' ');
    } else {
      const node = spans.find(el=>el.textContent.includes(quote) &&
        el.textContent.indexOf(quote)!==el.textContent.lastIndexOf(quote)).firstChild;
      const start=node.data.lastIndexOf(quote), range = document.createRange();
      range.setStart(node,start); range.setEnd(node,start+quote.length);
      const r=range.getBoundingClientRect();
      left=r.left; right=r.right; y=r.y+r.height/2;
      text=range.toString();
    }
    return {text, left, right, highlighted: targets.map(r=>[r.left,r.right]),
      visible: y>0 && y<innerHeight && left>=0 && right<=innerWidth &&
        targets.length>0 && targets.every(r=>r.top<=y && r.bottom>=y && r.left>=left-3 && r.right<=right+3)};
  },isWord,layer,quote,selector);
  assert.equal(result.text,quote);
  if (isWord) assert.equal(result.highlighted.length,1,'the RTL phrase should have one outline');
  assert.ok(result.visible,'incorrect occurrence on screen '+JSON.stringify(result));
  assert.ok(Math.abs(result.left-Math.min(...result.highlighted.map(pair=>pair[0])))<5);
  assert.ok(Math.abs(result.right-Math.max(...result.highlighted.map(pair=>pair[1])))<5);
  const checkedMs = started===undefined ? undefined : Math.round(performance.now()-started);
  fs.appendFileSync(reportPath('click-verification.jsonl'),JSON.stringify({path,id,reopened,checkedMs,...result})+'\n');
  await page.screenshot({path:reportPath('return-'+p.extname(path).slice(1)+suffix+'.png')});
  console.log(reopened?'Restored exact highlight after editor restart':'Explorer click returned to exact highlight',path);
  await delay(350);
}

async function reopen(page,test) {
  // No tag command, selection or panel request should be needed on the next run.
  for (const path of [pdf,word]) {
    if (path === word) await chord(page,'F9');
    const {id,quote} = test.evidence.find(row=>row.path===path);
    await verifyTarget(page,path,id,quote,'-restart',true);
    assert.equal(await sidebarVisible(page),false,'restart should preserve the closed sidebar');
  }
  const state = require('../../out/src/tagging/store.js').readTags(test.root);
  assert.equal(state.token,test.commit);
  assert.deepEqual([...state.passages.keys()].sort(),test.evidence.map(row=>row.id).sort());
  for (const path of [pdf,word,md]) assert.equal(digest(p.join(test.root,path)),test.checked[path].hash);
}

const suite = {fixture,extension,open,verify,reopen};
module.exports = {suite};
if (require.main===module) {
  assert.doesNotMatch(fs.realpathSync.native(os.tmpdir()),/dropbox/i);
  require('../../scripts/test-report.cjs').superviseEntry('tagging-click');
  const [archive,assets,prepared] = process.argv.slice(2).filter(arg=>arg!=='--hebrew-pdf');
  const puppeteer = require(require.resolve('puppeteer-core',{paths:[p.join(repo,'vendor/rtf-markdown-editor')]}));
  run({archive:p.resolve(archive),assets:p.resolve(assets),preparedViewers:prepared && p.resolve(prepared),puppeteer,suite})
    .catch(error=>{ console.error(error); process.exitCode=1; });
}
