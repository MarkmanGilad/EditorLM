// Actual Windows editor acceptance. No downloads, account, saved profiles or
// production projects. Only document opening is automated by the fixture host.
// Every citation is followed by a mouse click in its rendered editor.
'use strict';
const fs = require('node:fs');
const p = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { createHash } = require('node:crypto');
const repo = p.resolve(__dirname, '../..');
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function python(lines, ...args) {
  cp.execFileSync(process.env.EDITORLM_TEST_SERVICE_PYTHON || 'python',
    ['-B','-c',lines.join('\n'),...args], { cwd:repo, stdio:'inherit', windowsHide:true, timeout:120000 });
}
const deck = 'sources/מקורות בעברית/מצגת 4.2 (א) #100% + [א].pptx';
const documentFile = 'work/סיכום/בדיקת קישורים.md';
const nativeFile = 'תצוגה מובנית.md';
const wordFile = 'word.docx';
const pdf = 'sources/עמודים לבדיקה.pdf';
const local = file => p.posix.relative(p.posix.dirname(documentFile),file).split('/').map(encodeURIComponent).join('/');

async function fixture(root) {
  const { initializeTestProject } = require('../../out/test/projectFixture.js');
  const { processBasicTextSource } = require('../../out/src/sources/basicProcessing.js');
  const { getSourceLineMetadata, readSourceText } = require('../../out/src/sources/sourceText.js');
  const { checkReferences } = require('../../out/src/sources/referenceChecker.js');
  await initializeTestProject(root, { conversation:'Hebrew', artifact:'Hebrew' });
  const original = p.join(root,deck);
  fs.mkdirSync(p.dirname(original),{recursive:true});
  python([
    'from pptx import Presentation',
    'from pptx.util import Inches, Pt',
    'from pptx.dml.color import RGBColor',
    'import sys',
    'pres=Presentation()',
    'for n in range(1,28):',
    ' slide=pres.slides.add_slide(pres.slide_layouts[6])',
    ' bg=slide.background.fill; bg.solid(); bg.fore_color.rgb=RGBColor(20+n*6,70,115)',
    ' shape=slide.shapes.add_textbox(Inches(0.8), Inches(1), Inches(8), Inches(2))',
    ' shape.text="MARKER-%02d"%n',
    ' font=shape.text_frame.paragraphs[0].runs[0].font',
    ' font.size=Pt(60); font.color.rgb=RGBColor(255,255,255)',
    ' if n==12:slide._element.set("show","0")',
    'pres.save(sys.argv[1])',
  ],original);
  const before = digest(original);
  const extract = async source => {
    await processBasicTextSource(root,source);
    cp.execFileSync(process.env.EDITORLM_TEST_SERVICE_PYTHON || 'python',
      ['-B',p.join(root,'.editorlm/tools/extract-source.py'),'--project-root',root,'--source',source],
      {windowsHide:true,timeout:60000,stdio:'inherit'});
    return readSourceText(root,source,{max_lines:300});
  };
  const metadataFor = async (source,version,line_ranges) => {
    const previous = process.env.EDITORLM_DESKTOP_RUNTIME;
    try {
      process.env.EDITORLM_DESKTOP_RUNTIME = p.dirname(root);
      return await getSourceLineMetadata(root,source,{version,detail:'links',line_ranges});
    } finally {
      if (previous === undefined) delete process.env.EDITORLM_DESKTOP_RUNTIME;
      else process.env.EDITORLM_DESKTOP_RUNTIME = previous;
    }
  };
  const read = await extract(deck);
  const slides = [2,26,27];
  const lines = slides.map(n => read.lines.find(l => l.text.includes('MARKER-'+String(n).padStart(2,'0'))).line);
  const metadata = await metadataFor(deck,read.version,lines);
  assert.equal(metadata.versionStatus,'current');
  const links = slides.map((n,i) => {
    const loc = metadata.locations.find(loc => loc.requestedRanges.some(r => r.start<=lines[i] && r.end>=lines[i]));
    assert.ok(loc.sourceLocation.startsWith('slide['+n+']'));
    const url = new URL(loc.link);
    assert.equal(url.pathname,'/open-slide');
    assert.equal(url.protocol,'editorlm:');
    assert.equal(url.searchParams.get('slide'),String(n));
    assert.equal(url.searchParams.get('line'),String(lines[i]));
    return loc.link;
  });
  const doc = p.join(root,documentFile);
  fs.mkdirSync(p.dirname(doc),{recursive:true});
  python([
    'from pypdf import PdfWriter',
    'from pypdf.annotations import Link',
    'from pypdf.generic import NameObject as Name, DictionaryObject as Dict, DecodedStreamObject',
    'from docx import Document',
    'from docx.opc.constants import RELATIONSHIP_TYPE as RT',
    'from docx.oxml import OxmlElement',
    'from docx.oxml.ns import qn',
    'import sys',
    'pdf=PdfWriter()',
    'font=Dict({Name("/Type"):Name("/Font"),Name("/Subtype"):Name("/Type1"),Name("/BaseFont"):Name("/Helvetica")})',
    'for n in range(1,4):',
    ' page=pdf.add_blank_page(width=612,height=792)',
    ' page[Name("/Resources")]=Dict({Name("/Font"):Dict({Name("/F1"):font})})',
    ' stream=DecodedStreamObject()',
    ' text="PDF page %d"%n + (" - open slide 2" if n==2 else "")',
    ' stream.set_data(("BT /F1 18 Tf 104 634 Td 0 0 0.8 rg ("+text+") Tj ET").encode("ascii"))',
    ' page.replace_contents(stream)',
    'pdf.add_annotation(page_number=1,annotation=Link(rect=(100,600,360,680),url=sys.argv[3]))',
    'pdf.write(sys.argv[1])',
    'doc=Document()',
    'paragraph=doc.add_paragraph()',
    'link=OxmlElement("w:hyperlink")',
    'link.set(qn("r:id"),paragraph.part.relate_to(sys.argv[4],RT.HYPERLINK,is_external=True))',
    'link.append(paragraph.add_run("Slide 26")._r)',
    'paragraph._p.append(link)',
    'doc.save(sys.argv[2])',
  ],p.join(root,pdf),p.join(p.dirname(doc),wordFile),links[0],links[1]);
  const pages = await extract(pdf);
  const pageLine = pages.lines.find(l => l.text.includes('PDF page 2')).line;
  const pageLink = (await metadataFor(pdf,pages.version,[pageLine])).locations[0].link;
  assert.equal(new URL(pageLink).pathname,'/open-pdf');
  assert.equal(new URL(pageLink).searchParams.get('page'),'2');
  const encoded = deck.split('/').map(encodeURIComponent).join('/');
  const body = ['# בדיקת הפניות לשקפים', '<!-- editorlm-source-versions: '+JSON.stringify({schemaVersion:1,sources:{[deck]:read.version}})+' -->'];
  const labels = [];
  for (const [first,last] of [[0,0],[1,1],[1,2],[2,2]]) {
    const label = 'מצגת 4.2, '+(first===last?'שקף '+slides[first]:'שקפים \u2066'+slides[first]+'–'+slides[last]+'\u2069');
    labels.push(label);
    body.push('['+label+']('+links[first]+') <!-- editorlm-source-ref: ['+encoded+'#L'+lines[first]+(first===last?'':'-L'+lines[last])+'] -->');
  }
  fs.writeFileSync(doc,body.join('\n\n'));
  const checked = await checkReferences(root,[documentFile]);
  assert.equal(checked.findings.length,8);
  assert.ok(checked.findings.every(f=>f.status==='valid'),JSON.stringify(checked.findings));
  labels.push('קישור יחסי לשקף 2','קישור יחסי לטווח','פתיחת המצגת','קובץ בדיקה, עמוד 2','שקף שגוי','קובץ וורד','קישור יחסי לעמוד 3');
  body.push('['+labels[4]+']('+local(deck)+'#slide=2)',
    '['+labels[5]+']('+local(deck)+'#slide=26-27)',
    '['+labels[6]+']('+local(deck)+')',
    '['+labels[10]+']('+local(pdf)+'#page=3)',
    '['+labels[7]+']('+pageLink+')',
    '['+labels[9]+']('+wordFile+')',
    '['+labels[8]+']('+links[0].replace('&slide=2&','&slide=28&')+')');
  fs.writeFileSync(doc,body.join('\n\n')+'\n');
  fs.copyFileSync(doc,p.join(p.dirname(doc),nativeFile));
  const all = (await checkReferences(root,[documentFile])).findings;
  assert.equal(all.find(f=>f.reference===pageLink).status,'valid');
  assert.equal(all.at(-1).status,'broken');
  assert.equal(all.find(f=>f.reference===local(deck)).status,'not_checked');
  return { original, before, doc, labels, links, checked:all };
}

function stage(base, archive, assets, doc, preparedViewers, suite) {
  const app = p.join(base,'app');
  python([
    'from pathlib import Path',
    'import sys, zipfile, shutil',
    'sys.path.insert(0,"desktop")',
    'from build_gate import ARCHIVES, checked',
    'from package_pilot import add_viewers',
    'archive, app, assets=map(Path,sys.argv[1:4])',
    'with zipfile.ZipFile(checked(archive,ARCHIVES["win32-x64"])) as zipped: zipped.extractall(app)',
    'extensions=app/"resources/app/extensions"',
    'if len(sys.argv)==4: add_viewers(extensions,assets)',
    'else:',
    ' for name in ("markdown-language-features","editorlm.rtf-markdown-editor","editorlm.office-open-xml-viewer"):',
    '  shutil.copytree(Path(sys.argv[4])/name,extensions/name,dirs_exist_ok=True)',
  ],archive,app,assets,...(preparedViewers?[preparedViewers]:[]));
  const viewers = {};
  for (const name of ['markdown-language-features','editorlm.rtf-markdown-editor','editorlm.office-open-xml-viewer']) {
    const dir = p.join(app,'resources/app/extensions',name);
    const manifest = JSON.parse(fs.readFileSync(p.join(dir,'package.json'),'utf8'));
    const files = ['dist/extension.js'];
    if (name.startsWith('editorlm.')) files.push(name.includes('office')?'dist/webview.js':'media/editor.bundle.js');
    viewers[name] = { version:manifest.version, sha256:Object.fromEntries(files.map(f=>[f,digest(p.join(dir,f))])) };
  }
  fs.writeFileSync(p.join(process.env.EDITORLM_TEST_REPORT,'viewers.json'),
    JSON.stringify({prepared:Boolean(preparedViewers),viewers},null,2));
  const profile = p.join(base,'profile'), extensions = p.join(base,'extensions');
  const opener = p.join(extensions,'test.open-markdown');
  fs.mkdirSync(p.join(profile,'User'),{recursive:true});
  fs.mkdirSync(opener,{recursive:true});
  fs.writeFileSync(p.join(opener,'package.json'),JSON.stringify({
    name:'open-markdown',publisher:'test',version:'0.0.1',main:'./index.js',engines:{vscode:'^1.101.0'},activationEvents:['onStartupFinished'],
  }));
  const development = suite ? suite.extension(base,repo,preparedViewers) : repo;
  fs.writeFileSync(p.join(opener,'index.js'),[
    'const api = require("vscode"), fs = require("node:fs");',
    'const log = row => fs.appendFileSync('+JSON.stringify(p.join(process.env.EDITORLM_TEST_REPORT,'tabs.jsonl'))+',JSON.stringify(row)+"\\n");',
    'exports.activate = async context => { try {',
    ' context.subscriptions.push(api.window.tabGroups.onDidChangeTabs(e=>log({open:e.opened.map(t=>t.label),closed:e.closed.map(t=>t.label)})));',
    ' await api.extensions.getExtension("editorlm.editorlm").activate();',
    ...(suite ? suite.open(doc) : [
    ' await api.commands.executeCommand("vscode.openWith",api.Uri.file('+JSON.stringify(p.join(p.dirname(doc),nativeFile))+'),"vscode.markdown.preview.editor",{preview:false});',
    ' await api.commands.executeCommand("vscode.openWith",api.Uri.file('+JSON.stringify(doc)+'),"editorlm-rtf-markdown-editor.editor",{preview:false});',
    ]),
    ' log({ready:true});',
    '}catch(e){log({error:e.stack});throw e;} };',
  ].join('\n'));
  fs.writeFileSync(p.join(profile,'User/settings.json'),JSON.stringify({
    'telemetry.telemetryLevel':'off','update.mode':'none','extensions.autoUpdate':false,
    'extensions.autoCheckUpdates':false,'workbench.startupEditor':'none','workbench.tips.enabled':false,
    'workbench.editor.enablePreview':false,'workbench.editor.labelFormat':'short',
    'workbench.editorAssociations':{'*.md':'editorlm-rtf-markdown-editor.editor','*.pptx':'ooxmlViewer.pptxEditor','*.pdf':'editorlm.pdfView'},
    'git.enabled':false,'chat.disableAIFeatures':true,'security.workspace.trust.startupPrompt':'never',
    'ooxmlViewer.mcpServer.enabled':'never',
  }));
  const env = {};
  for (const [key,value] of Object.entries(process.env)) {
    if (/^(?:systemroot|windir|comspec|systemdrive|os|path|pathext|temp|tmp|tmpdir|processor_architecture|number_of_processors|programfiles(?:\(x86\))?|commonprogramfiles|programdata)$/i.test(key)) env[key] = value;
  }
  for (const key of ['LOCALAPPDATA','APPDATA','USERPROFILE','CODEX_HOME','CLAUDE_CONFIG_DIR','EDITORLM_DESKTOP_RUNTIME']) {
    env[key]=p.join(base,key);
    fs.mkdirSync(env[key]);
  }
  env.HOME=env.USERPROFILE;
  const launch = () => cp.spawn(p.join(app,'VSCodium.exe'),[
    '--new-window','--no-first-run','--skip-welcome','--skip-release-notes','--disable-gpu',
    '--disable-workspace-trust','--disable-background-networking','--disable-extensions-auto-update',
    '--user-data-dir='+profile,'--extensions-dir='+extensions,'--extensionDevelopmentPath='+development,
    '--remote-debugging-port=0','--remote-debugging-address=127.0.0.1', p.join(base,'project'),
  ],{cwd:base,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  return {launch,profile};
}

async function until(what, test, timeout=25000) {
  const deadline = Date.now()+timeout;
  let error;
  while (Date.now()<deadline) {
    try { const result = await test(); if (result) return result; } catch (err) { error=err; }
    await delay(160);
  }
  throw Error('Timed out waiting for '+what+(error?' ('+error.message+')':''));
}

async function findFrame(page, test) {
  const frames = page.frames().filter(f=>f!==page.mainFrame() && f.parentFrame()!==page.mainFrame());
  return Promise.any(frames.map(async frame=>{
    const hit = await Promise.race([test(frame),delay(850)]);
    if (!hit) throw Error('Not the requested webview');
    return hit;
  })).catch(()=>undefined);
}

async function diagnostics(page,report) {
  await page.screenshot({path:p.join(report,'diagnostic.png')}).catch(()=>{});
  const frames = [];
  for (const frame of page.frames()) {
    try {
      frames.push(await Promise.race([delay(1500),frame.evaluate(()=>({
        url:location.protocol, title:document.title, body:document.body?.innerText.slice(0,1500),
        anchors:[...document.querySelectorAll('a')].slice(0,14).map(a=>[a.textContent,a.getAttribute('href')]),
        structure:document.body?.innerHTML.slice(0,2400),
        reading:{
          visible:document.visibilityState,
          ready:!!document.querySelector('.elm-reading-ui:not([hidden])'),
          pdfText:document.querySelectorAll('.textLayer span[dir]').length,
          wordRuns:document.querySelectorAll('[data-ooxml-selection-run="docx"]').length,
          wordPaths:[...new Set(Array.from(document.querySelectorAll('[data-source-story="body"][data-source-path]'),
            el=>el.dataset.sourcePath))].slice(0,12),
          marks:document.querySelectorAll('.elm-reading-chip').length,
        },
        actions:[...document.querySelectorAll('.activitybar .action-item.checked')].map(el=>el.outerHTML.slice(0,450)),
        rendered:[...document.querySelectorAll('canvas,svg,[data-slide-index]')].slice(0,10).map(n=>n.outerHTML.slice(0,200)),
      }))]));
    } catch {}
  }
  fs.writeFileSync(p.join(report,'frames.json'),JSON.stringify(frames,null,2));
}

async function clickCitation(page,label,report,file=p.basename(documentFile)) {
  const link = await until('active editor link '+label,async()=>{
    if (!await page.evaluate(name=>[...document.querySelectorAll('.tabs-container .tab.active')].some(t=>t.textContent.includes(name)),file)) {
      await tab(page,file);
      return;
    }
    return findFrame(page,async frame=>{
      // VSCodium retains the rich editor iframe with visibilityState=visible
      // even behind a different tab. Keep the two actual click paths distinct.
      const selector = file===nativeFile ? 'a[data-href]' : '.ProseMirror a';
      if (!await frame.evaluate(css=>Boolean(document.querySelector(css)),selector)) return;
      const node = await frame.evaluateHandle((css,value)=>[...document.querySelectorAll(css)].find(
        a=>a.textContent.trim()===value && a.getClientRects().length),selector,label);
      return node.asElement();
    });
  });
  // The native preview replaces its initial, transparent iframe as it becomes
  // visible. Wait for it to paint and verify that the link receives real input.
  assert.ok(await link.evaluate(node=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(node.isConnected))))));
  await delay(450);
  if (label.includes('26–27')) {
    const leftToRight = await link.evaluate(node=>{
      const text = node.firstChild;
      const left = value=>{
        const range = document.createRange(), start = text.textContent.indexOf(value);
        range.setStart(text,start); range.setEnd(text,start+value.length);
        return range.getBoundingClientRect().left;
      };
      return left('26')<left('27');
    });
    assert.ok(leftToRight,'The displayed Hebrew range was reversed');
  }
  if (report && !fs.existsSync(p.join(report,'markdown.png'))) await page.screenshot({path:p.join(report,'markdown.png')});
  if (file===nativeFile) await page.screenshot({path:p.join(process.env.EDITORLM_TEST_REPORT,'native-preview.png')});
  console.log('Clicking',file,label,await link.boundingBox());
  await link.evaluate(node=>node.addEventListener('pointerdown',e=>console.log('Citation event',e.isTrusted,node.textContent),{capture:true,once:true}));
  await link.click();
}
async function tab(page,name) {
  const hit = await until('tab '+name, async ()=>{
    const handle=await page.evaluateHandle(value=>[...document.querySelectorAll('.tabs-container .tab')].find(
      node=>node.textContent.includes(value) && node.getClientRects().length),name);
    return handle.asElement();
  });
  await hit.click();
}
async function visibleSlide(page,number) {
  if (!await page.evaluate(()=>document.querySelector('.tabs-container .tab.active')?.textContent.includes('.pptx'))) return;
  return findFrame(page,frame=>frame.evaluate(expected=>{
    if (document.visibilityState!=='visible') return;
    const marker='MARKER-'+String(expected).padStart(2,'0');
    for (const node of document.querySelectorAll('text,tspan,div,span')) {
      if (node.childElementCount || !node.textContent.includes(marker)) continue;
      const box = node.getBoundingClientRect();
      const slot = node.closest('[data-slide-index]:has(> canvas)');
      if (!slot || Number(slot.dataset.slideIndex) !== expected - 1) continue;
      const marked = Array.from(document.querySelectorAll('[data-slide-index]')).filter(el=>
        getComputedStyle(el).outlineStyle === 'solid' && getComputedStyle(el).outlineWidth === '3px');
      if (marked.length !== 1 || marked[0] !== slot) continue;
      if (box.width && box.height && box.top>=0 && box.bottom<=innerHeight && box.left<innerWidth) {
        return {marker,top:box.top,viewport:innerHeight,highlighted:expected};
      }
    }
  },number));
}

async function verify(page,fixture,report) {
  const results = [];
  const save = () => fs.writeFileSync(p.join(report,'clicks.json'),JSON.stringify(results,null,2));
  const check = async (label,expected,from) => {
    const seen = await until('visible slide '+expected,()=>visibleSlide(page,expected),18000);
    await delay(550);
    assert.ok(await visibleSlide(page,expected),'The viewer moved away from the requested slide');
    const name = String(results.length+1)+'-slide-'+expected+'.png';
    await page.screenshot({path:p.join(report,name)});
    results.push({label,from,expected,seen,screenshot:name});
    console.log('Visible',JSON.stringify(results.at(-1)));
    save();
  };
  for (const [i,expected] of [[0,2],[1,26],[0,2],[2,26],[3,27],[4,2],[5,26]]) {
    await tab(page,p.basename(documentFile));
    await clickCitation(page,fixture.labels[i],report);
    await check(fixture.labels[i],expected,'rich Markdown');
  }
  for (const [i,expected] of [[0,2],[1,26],[0,2],[2,26],[4,2],[5,26]]) {
    await tab(page,nativeFile);
    await clickCitation(page,fixture.labels[i],undefined,nativeFile);
    await check(fixture.labels[i],expected,'native Markdown');
  }
  await tab(page,p.basename(documentFile));
  await clickCitation(page,fixture.labels[6]);
  await until('legacy presentation link',()=>page.evaluate(()=>document.querySelector('.tabs-container .tab.active')?.textContent.includes('.pptx')));
  results.push({label:fixture.labels[6],target:'whole presentation'});
  for (const [file,i,number] of [[p.basename(documentFile),10,3],[nativeFile,7,2]]) {
    await tab(page,file);
    await clickCitation(page,fixture.labels[i],undefined,file);
    await until('PDF page '+number,async()=>{
      if (!await page.evaluate(()=>document.querySelector('.tabs-container .tab.active')?.textContent.includes('.pdf'))) return;
      return findFrame(page,frame=>frame.evaluate(n=>{
        if (document.visibilityState !== 'visible' || document.querySelector('#pageNumber')?.value !== String(n)) return false;
        const page=document.querySelector('.pdfViewer .page[data-page-number="'+n+'"]');
        const canvas=page?.querySelector('canvas'), viewer=document.querySelector('#viewerContainer');
        const marker='PDF page '+n;
        const text=page?.querySelector('.textLayer')?.textContent || '';
        if (!canvas?.width || !canvas.height || !viewer || !text.includes(marker)) return false;
        const a=canvas.getBoundingClientRect(), b=viewer.getBoundingClientRect();
        const visible=Math.min(a.bottom,b.bottom,innerHeight)-Math.max(a.top,b.top,0);
        return visible>Math.min(a.height,b.height)*0.45 && a.right>Math.max(0,b.left) && a.left<Math.min(innerWidth,b.right);
      },number));
    });
    await delay(400);
    await page.screenshot({path:p.join(report,'pdf-page-'+number+'.png')});
    results.push({label:fixture.labels[i],page:number});
    save();
  }
  const follow = async (selector,label,expected) => {
    const annotation = await until(label+' link',()=>findFrame(page,async frame=>{
      if (!await frame.evaluate(()=>document.visibilityState==='visible')) return;
      const target = await frame.$(selector);
      if (target && await target.isVisible()) return target;
    }));
    // A tab hover can obscure the PDF annotation in a narrow workbench.
    // Move the pointer off the tabs and verify the editor can receive the click.
    await page.mouse.move(5,5);
    await until(label+' annotation unobscured',async()=>{
      const box=await annotation.boundingBox();
      return box && page.evaluate(({x,y,width,height})=>document.elementFromPoint(x+width/2,y+height/2)?.localName==='iframe',box);
    });
    await annotation.click();
    await check(label,expected,label);
  };
  await follow('a[data-editorlm-evidence*="/open-slide"]','PDF',2);
  await tab(page,p.basename(documentFile));
  await clickCitation(page,fixture.labels[9]);
  await follow('span[title^="editorlm://editorlm.editorlm/open-slide"]','Word',26);
  await tab(page,p.basename(documentFile));
  await clickCitation(page,fixture.labels[8]);
  await until('invalid slide rejected',()=>page.evaluate(()=>/No slide 28|שקף 28 לא קיים/.test(document.body.innerText)));
  await delay(350);
  await page.screenshot({path:p.join(report,'invalid-slide.png')});
  results.push({label:fixture.labels[8],slide:28,rejected:true});
  const tabs = fs.readFileSync(p.join(report,'tabs.jsonl'),'utf8').trim().split('\n').map(row=>JSON.parse(row));
  assert.equal(tabs.flatMap(t=>t.open || []).filter(title=>title.endsWith('.pptx')).length,1);
  assert.equal(tabs.flatMap(t=>t.closed || []).filter(title=>title.endsWith('.pptx')).length,0);
  assert.equal(digest(fixture.original),fixture.before);
  save();
}
async function run({archive,assets,puppeteer,preparedViewers,suite}) {
  const temp = fs.realpathSync.native(os.tmpdir());
  assert.doesNotMatch(temp,/dropbox/i);
  assert.match(p.basename(temp),/^elm-[A-Za-z0-9]{6}$/);
  assert.equal(process.platform,'win32');
  const base = fs.mkdtempSync(p.join(temp,'click-'));
  const report = process.env.EDITORLM_TEST_REPORT;
  const root = p.join(base,'project');
  fs.mkdirSync(root);
  const test = await (suite?.fixture ?? fixture)(root);
  fs.writeFileSync(p.join(report,'references.json'),JSON.stringify(test.checked,null,2));
  console.log('Staging',preparedViewers?'prepared':'pinned','desktop viewers in disposable VSCodium.');
  const {launch,profile} = stage(base,archive,assets,test.doc,preparedViewers,suite);
  await visit(launch(),profile,puppeteer,test,report,suite?.verify ?? verify,'');
  if (suite?.reopen) {
    fs.renameSync(p.join(report,'tabs.jsonl'),p.join(report,'tabs-before-restart.jsonl'));
    const file = p.join(profile,'DevToolsActivePort');
    const prior = fs.existsSync(file) ? fs.readFileSync(file,'utf8') : '';
    await visit(launch(),profile,puppeteer,test,report,suite.reopen,'-reopened',prior);
  }
}

async function visit(child,profile,puppeteer,test,report,check,suffix,prior='') {
  let browser,page,log='',early;
  child.on('error',err=>{early=err;});
  const collect = data=>{ log=(log+data.toString()).slice(-32000); };
  child.stdout.on('data',collect); child.stderr.on('data',collect);
  try {
    const ws = await until('isolated editor',async()=>{
      if (early || child.exitCode!==null) throw early || Error('Exit '+child.exitCode);
      const url = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/.exec(log);
      if (url) return url[1];
      const active = fs.readFileSync(p.join(profile,'DevToolsActivePort'),'utf8');
      if (active === prior) return;
      const [port,endpoint] = active.split(/\r?\n/);
      if (/^\d+$/.test(port) && endpoint.startsWith('/devtools/browser/')) return 'ws://127.0.0.1:'+port+endpoint;
    });
    browser = await puppeteer.connect({browserWSEndpoint:ws,defaultViewport:null,protocolTimeout:15000});
    page = await until('workbench',async()=>(await browser.pages()).find(item=>item.url().includes('workbench')));
    page.on('console',event=>{ if (event.text().startsWith('Citation event')) console.log(event.text()); });
    // A fresh, signed-out profile can show the Setup tab after the opener.
    // Select the existing document tab without accepting any terms.
    await until('initial editor tabs',()=>fs.existsSync(p.join(report,'tabs.jsonl')) && fs.readFileSync(p.join(report,'tabs.jsonl'),'utf8').includes('"ready":true'),30000);
    await delay(950);
    await check(page,test,report);
    console.log('Live editor clicks and unchanged source verified.');
  } catch (error) {
    if (page) await diagnostics(page,report);
    throw error;
  } finally {
    if (browser) await Promise.race([browser.close().catch(()=>{}),delay(3000)]);
    if (child.exitCode===null && child.pid) {
      await Promise.race([new Promise(done=>child.once('exit',done)), delay(3000)]);
      if (child.exitCode===null) cp.spawnSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true});
    }
    fs.writeFileSync(p.join(report,'editor'+suffix+'.log'),log);
    if (fs.existsSync(p.join(profile,'logs'))) fs.cpSync(p.join(profile,'logs'),p.join(report,'logs'+suffix),{recursive:true});
  }
}
module.exports = {run,until,findFrame,tab,python,digest};
if (require.main===module) {
  assert.doesNotMatch(fs.realpathSync.native(os.tmpdir()),/dropbox/i);
  require('../../scripts/test-report.cjs').superviseEntry('slide-citation-click');
  const [archive,assets,prepared] = process.argv.slice(2);
  const puppeteer = require(require.resolve('puppeteer-core',{paths:[p.join(repo,'vendor/rtf-markdown-editor')]}));
  run({archive:p.resolve(archive),assets:p.resolve(assets),preparedViewers:prepared && p.resolve(prepared),puppeteer})
    .catch(error=>{ console.error(error); process.exitCode=1; });
}
