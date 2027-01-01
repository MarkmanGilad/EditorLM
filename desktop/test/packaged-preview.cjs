// Load the exact packaged providers with a small VS Code panel double. The
// documents, filesystem events, watcher adapters and viewer scripts are real.
'use strict';
const {execFileSync} = require('node:child_process');
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {pathToFileURL} = require('node:url');
const {setTimeout:delay} = require('node:timers/promises');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const [extensions, runtime] = process.argv.slice(2).map(file => path.resolve(file));
const fileDigest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const providers = new Map(), commands = new Map(), warnings = [], cleanup = [];
class Disposable {
  constructor(fn) { this.dispose = fn || (() => {}); }
}
class EventEmitter {
  listeners = new Set();
  event = fn => {this.listeners.add(fn); return new Disposable(() => this.listeners.delete(fn));};
  fire(value) {for (const fn of this.listeners) fn(value);}
  dispose() {this.listeners.clear();}
}
class Uri {
  constructor(file) {this.fsPath=file; this.path=file.replaceAll('\\','/'); this.scheme='file'; this.fragment='';}
  static file(file) {return new Uri(file);}
  static joinPath(uri,...parts) {return new Uri(path.join(uri.fsPath,...parts));}
  toString() {return pathToFileURL(this.fsPath).href;}
}
const idle = () => new Disposable();
const shallowWatchers = new Set();
class RelativePattern {
  constructor(base, pattern) { this.base = base; this.pattern = pattern; }
}
function createFileSystemWatcher(pattern) {
  const change = new EventEmitter(), create = new EventEmitter(), remove = new EventEmitter();
  const watcher = {
    pattern, change, onDidChange: change.event, onDidCreate: create.event, onDidDelete: remove.event,
    dispose() { change.dispose(); create.dispose(); remove.dispose(); shallowWatchers.delete(watcher); },
  };
  if (pattern instanceof RelativePattern && pattern.pattern === '*') shallowWatchers.add(watcher);
  return watcher;
}
const vscode = {
  Disposable, EventEmitter, Uri, RelativePattern,
  window: {
    registerCustomEditorProvider(id, provider) {providers.set(id,provider); return idle();},
    createTreeView:idle, showWarningMessage:msg=>warnings.push(msg),showErrorMessage:msg=>warnings.push(msg),
  },
  commands:{registerCommand(id,fn) { commands.set(id,fn); return new Disposable(()=>commands.delete(id)); }},
  workspace: {
    isTrusted:true,workspaceFolders:[],getWorkspaceFolder:()=>undefined,
    createFileSystemWatcher,
    onDidGrantWorkspaceTrust:idle,onDidChangeConfiguration:idle,onDidChangeWorkspaceFolders:idle,
    getConfiguration:()=>({get:(name,fallback)=>name === 'enabled'?'never':fallback}),
  },
};
function activate(directory) {
  const folder=path.join(extensions,directory);
  const context={extensionPath:folder,extensionUri:Uri.file(folder),subscriptions:[]};
  const entry = path.join(folder,'dist','extension.js');
  const api=require(entry).activate(context);
  cleanup.push(()=>context.subscriptions.forEach(item=>item?.dispose?.()));
  return api;
}
async function open(file,kind) {
  const row=[...providers].find(([id])=>id.toLowerCase().includes(kind==='md'?'rtf-markdown':kind));
  assert.ok(row,'Missing '+kind+' provider '+[...providers.keys()].join(','));
  const provider=row[1];
  const document=await provider.openCustomDocument(Uri.file(file),{},{});
  const events=[], disposed=new EventEmitter();
  let html='';
  const messages = new EventEmitter(), sent = [];
  const webview={
    get html() {return html;},
    set html(value) {
      html=value;
      if(kind!=='md') events.push({hash:fileDigest(file),html:value});
    },
    cspSource:'https://viewer.test',asWebviewUri:uri=>uri,
    onDidReceiveMessage:messages.event,
    postMessage(message) {
      if (message.type==='externalUpdate') events.push(message);
      if (message.type==='editorlm-show-slide' || message.type==='editorlm-reading-tags/v1') sent.push(message);
      return Promise.resolve(true);
    },
  };
  await provider.resolveCustomEditor(document,{webview,active:true,reveal(){},onDidDispose:disposed.event},{});
  cleanup.push(()=>{ disposed.fire(); document.dispose(); });
  assert.ok(messages.listeners.size && html);
  if(kind!=='md') assert.equal(events.length,1);
  events.length=0;
  return {file,events,document,kind,messages,sent};
}

// A stale EditorLM VSIX must not pass just because both viewers are current.
function checkPackagedSlideLinks() {
  const root = path.join(extensions,'editorlm');
  const expected = {
    'out/src/extension.js':['editorlm.openSlideEvidenceLink','editorlm.openSlideAt','ooxmlViewer.openSlide'],
    'out/src/sources/sourceText.js':['buildSlideLink'],
    'out/src/sources/referenceChecker.js':['parseSlideQuery','slideAtLine'],
    'resources/pdf-viewer/assets/pdf.js/build/pdf.worker.mjs':['open-(?:pdf|media|slide)'],
  };
  for (const [file,markers] of Object.entries(expected)) {
    const contents = fs.readFileSync(path.join(root,file),'utf8');
    for (const marker of markers) assert.ok(contents.includes(marker),file+' missing '+marker);
  }
  const {buildSlideLink,parseSlideQuery} = require(path.join(root,'out/src/sources/slideEvidenceLink.js'));
  const {splitDesktopEvidenceQuery} = require(path.join(root,'out/src/integrations/pdfPageNavigation.js'));
  const citation = {sourceId:'source-example',versionId:'v1',canonicalRevision:1,slide:26,line:103};
  const projectId = '11111111-2222-4333-8444-555555555555';
  const link = new URL(buildSlideLink(citation,projectId));
  assert.equal(link.protocol+'//'+link.host+link.pathname,'editorlm://editorlm.editorlm/open-slide');
  const target = splitDesktopEvidenceQuery(link.search,parseSlideQuery);
  assert.equal(target.projectId,projectId);
  assert.deepEqual(parseSlideQuery(target.evidence),citation);
}

// Exercise both ends of the same channel that ships in the installer. If the
// bundler drops either half, the package must fail before it can be promoted.
async function checkSlideNavigation({file,messages,sent}) {
  const read = name=>fs.readFileSync(path.join(extensions,name),'utf8');
  const office = 'editorlm.office-open-xml-viewer/';
  const rtf = 'editorlm.rtf-markdown-editor/';
  const native = read('markdown-language-features/dist/extension.js');
  assert.ok(native.includes('open-(?:pdf|media|slide)') && native.includes('editorlm-evidence=') && native.includes('editorlm.openSlideAt'));
  const slideFeedback = fs.readFileSync(path.join(__dirname,'../markdown-slide-feedback.js'),'utf8').trim();
  assert.ok(native.includes('editorlm.openSlideEvidenceLink') && native.includes(slideFeedback),
    'packaged Markdown must handle missing slides without relying on the core compatibility command');
  assert.ok(read(rtf+'media/editor.bundle.js').includes('/open-slide'));
  for (const prefix of [office,rtf]) {
    const host = read(prefix+'dist/extension.js');
    for (const marker of ['/open-slide','editorlm.openSlideEvidenceLink','editorlm.openSlideAt']) {
      assert.ok(host.includes(marker),prefix+' missing '+marker);
    }
  }
  assert.ok(JSON.parse(read(office+'package.json')).activationEvents.includes('onCommand:ooxmlViewer.openSlide'));
  const openSlide = commands.get('ooxmlViewer.openSlide');
  assert.equal(typeof openSlide,'function');
  const script = fs.readFileSync(path.join(__dirname,'../../vendor/office-viewer-source/packages/vscode-extension/src/webview/slideNavigation.js'),'utf8')
    .replace('export function enableSlideNavigation','function enableSlideNavigation');
  const bundle = read(office+'dist/webview.js');
  if (read(office+'dist/extension.js').includes('editorlm-slide-navigation.cjs')) {
    assert.ok(bundle.includes(script),'packaged PowerPoint viewer has no slide navigation');
  } else {
    for (const event of ['editorlm-show-slide','editorlm-slide-result','editorlm-slides-ready']) {
      assert.ok(bundle.includes(event),'rebuilt PowerPoint viewer is missing '+event);
    }
  }
  let receive;
  const scrolls = [];
  const styles = [];
  const document = {getElementById:id=>styles.find(el=>el.id===id),createElement:()=>({}),head:{appendChild:el=>styles.push(el)}};
  const install = require('node:vm').runInNewContext('('+script+')',{document,window:{addEventListener(type,fn){if(type==='message')receive=fn;}}});
  const viewer = {slideCount:27,availableSlideCount:2,waitUntilLayoutComplete:async()=>{viewer.availableSlideCount=27;},
    scrollToSlide:i=>scrolls.push(i)};
  const start = openSlide(Uri.file(file),2);
  const ready = session=>install(viewer,{postMessage:value=>messages.fire(value)},session);
  ready(0);
  assert.equal(sent.length,1,'stale webview generation received a slide');
  ready(1);
  assert.equal(sent.length,2,'ready did not retry the pending navigation');
  const deliver = async promise=>{
    const data=sent.at(-1);
    await receive({data});
    return promise;
  };
  await deliver(start);
  await deliver(openSlide(Uri.file(file),26));
  await deliver(openSlide(Uri.file(file),2));
  await deliver(openSlide(Uri.file(file),26,27));
  await assert.rejects(deliver(openSlide(Uri.file(file),28)),/outside/);
  await assert.rejects(deliver(openSlide(Uri.file(file),26,28)),/outside/);
  const earlier = openSlide(Uri.file(file),2);
  const stale = sent.at(-1);
  await deliver(openSlide(Uri.file(file),26));
  await earlier;
  await receive({data:stale});
  assert.deepEqual(scrolls,[1,25,1,25,25]);
  assert.equal(styles.length,1);
  assert.match(styles[0].textContent,/data-slide-index="25"/);
  await deliver(openSlide(Uri.file(file),27));
  assert.equal(styles.length,1);
  assert.match(styles[0].textContent,/data-slide-index="26"/);
  assert.doesNotMatch(styles[0].textContent,/data-slide-index="25"/);
  console.log('Packaged PowerPoint slide navigation, ready retry, overlapping clicks, range and out-of-bounds checks passed.');
}

function examples(folder) {
  const win = process.platform === 'win32';
  const python = path.join(runtime,win?'python/python.exe':'python/bin/python3');
  const pandoc = path.join(runtime,win?'pandoc/pandoc.exe':'pandoc/pandoc');
  execFileSync(python,['-I','-B','-c',[
    'from pathlib import Path','import sys,subprocess','from docx import Document','from openpyxl import Workbook',
    'for name in ["start","final"]:',
    '    doc=Document(); doc.add_paragraph(name); doc.save(name+".docx")',
    '    book=Workbook(); book.active["A1"]=name; book.save(name+".xlsx"); book.close()',
    '    subprocess.run([sys.argv[1],"-f","markdown","-o",name+".pptx"],input=("# "+name).encode(),check=True)',
  ].join('\n'),pandoc],{cwd:folder,timeout:45000});
}
async function verify(folder) {
  checkPackagedSlideLinks();
  const native = path.join(extensions, 'markdown-language-features', 'dist');
  const direction = 'editorlm-markdown-direction.cjs';
  assert.equal(typeof require(path.join(native,direction)), 'function');
  assert.equal(fs.readFileSync(path.join(native,'extension.js'),'utf8')
    .split('require("./'+direction+'")(n.tokens)').length, 2, 'missing or duplicate native Markdown table adapter');
  const reading = await activate('editorlm.office-open-xml-viewer');
  assert.equal(reading?.protocol,'editorlm-reading-tags/v1');
  activate('editorlm.rtf-markdown-editor');
  const office=path.join(extensions,'editorlm.office-open-xml-viewer','dist','webview.js');
  assert.ok(fs.readFileSync(office,'utf8').includes('Range:"bytes=0-"'));
  const actual=[];
  examples(folder);
  const stamp=new Date('2024-01-01T00:00:00Z');
  for (const kind of ['docx','xlsx','pptx','md']) {
    const file=path.join(folder,'[פרק 1] 50%.'+kind);
    if(kind==='md') fs.writeFileSync(file,'\ufeff# First');
    else fs.copyFileSync(path.join(folder,'start.'+kind),file);
    fs.utimesSync(file,stamp,stamp);
    actual.push(await open(file,kind));
  }
  // On Windows a previously opened viewer can receive directory events for
  // files created just before a second preview registered its own listener.
  await delay(2450);
  for (const {kind,events} of actual) assert.equal(events.length,0,kind+' refreshed its opening bytes twice');
  await checkSlideNavigation(actual.find(item=>item.kind==='pptx'));
  // Attach after the provider opened its documents, just like a restored Word tab.
  const ports = [];
  const link = reading.connect(port=>ports.push(port));
  assert.equal(ports.length,1,'only Word should expose selection messages');
  const docx = actual.find(item=>item.kind==='docx');
  assert.equal(ports[0].uri.fsPath,docx.file);
  const packets = [];
  const listener = ports[0].onMessage(data=>packets.push(data));
  assert.equal(await ports[0].send({action:'discover'}),true);
  const {selectionSession,type} = docx.sent.at(-1);
  assert.equal(type,reading.protocol);
  assert.ok(Number.isSafeInteger(selectionSession));
  docx.messages.fire({type,selectionSession:selectionSession-1,packet:{action:'stale'}});
  docx.messages.fire({type,selectionSession,packet:{action:'ready'}});
  assert.deepEqual(packets,[{action:'ready'}]);
  listener.dispose();
  link.dispose();
  docx.messages.fire({type,selectionSession,packet:{action:'unexpected'}});
  assert.equal(packets.length,1);
  assert.throws(()=>{const another=reading.connect(()=>{}); try{reading.connect(()=>{});} finally{another.dispose();}},
    /already connected/);
  const md=actual.at(-1);
  const officeDocs=actual.slice(0,-1);
  if (process.platform === 'win32') {
    const watchers = [...shallowWatchers].filter(w => w.pattern.base === folder);
    assert.ok(watchers.length >= 2, 'both Markdown and Office need Windows folder listeners after activation');
    // A filename can contain glob characters. An unchanged sibling must never
    // refresh, even when the editor sends events for every active preview.
    for (const watcher of watchers) watcher.change.fire(Uri.file(path.join(folder,'[פרק 1] 50%.pptx')));
    await delay(2200);
    for (const {kind,events} of actual) assert.equal(events.length,0,kind+' refreshed unchanged bytes');
  }
  for (const {file,kind} of officeDocs) {
    const bytes=fs.readFileSync(path.join(folder,'final.'+kind));
    fs.writeFileSync(file,bytes.subarray(0,-22));
  }
  await delay(2700);
  for (const {events} of officeDocs) assert.equal(events.length,0,'an incomplete Office file must not replace the preview');
  for(let pass=0;pass<6;pass++) {
    for(const {file,kind} of actual) {
      if(kind==='md') fs.writeFileSync(file,'# editing '+pass);
      else fs.copyFileSync(path.join(folder,(pass%2?'start.':'final.')+kind),file);
    }
    await delay(420);
  }
  for(const {file,kind,events} of actual) {
    assert.equal(events.length,0,kind+' refreshed while writing');
    const staging=file+'.tmp';
    if(kind==='md') fs.writeFileSync(staging,'\ufeff# הגרסה הסופית');
    else fs.copyFileSync(path.join(folder,'final.'+kind),staging);
    fs.utimesSync(staging,stamp,stamp);
    fs.renameSync(staging,file);
  }
  for(let i=0;i<90 && actual.some(item=>!item.events.length);i++) await delay(100);
  for(const {file,kind,events} of actual) {
    assert.equal(events.length,1,kind+' did not deliver exactly one final refresh');
    if(kind==='md') assert.match(events[0].html,/הגרסה הסופית/);
    else {
      assert.equal(events[0].hash,fileDigest(path.join(folder,'final.'+kind)));
      assert.ok(events[0].html.includes('window.__OOXML_SELECTION_SESSION__ = 2'));
    }
    fs.writeFileSync(file,fs.readFileSync(file));
  }
  md.document.updateContent('<p>טיוטה שלא נשמרה</p>',{});
  fs.writeFileSync(md.file,'שינוי מתחרה');
  for(let i=0;i<60 && !warnings.length;i++) await delay(100);
  await delay(950);
  assert.match(md.document.getContent(),/טיוטה שלא נשמרה/);
  assert.ok(warnings.some(item=>item.includes('unsaved edits')),'missing conflict notice');
  for(const row of actual) assert.equal(row.events.length,1,row.kind+' issued duplicate refreshes');
  console.log('Native Markdown direction adapter present. Packaged Markdown, Word, Excel and PowerPoint each delivered one final refresh, no partial or duplicate refresh. Editing conflict preserved.');
}
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'elm-preview-'));
// The refresh helper requests vscode when the first editor opens, after
// activation. Keep the panel double available throughout this standalone test.
const load=Module._load;
Module._load=function(name,...args) {return name==='vscode'?vscode:load.call(this,name,...args);};
verify(folder).catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
  Module._load=load;
  for(const dispose of cleanup.reverse()) dispose();
  await fs.promises.rm(folder,{recursive:true,force:true,maxRetries:6,retryDelay:200});
  assert.equal(shallowWatchers.size,0,'leaked Windows preview watcher');
});
