'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {download, prepareInstaller}=require('../access/updates.cjs');

test('a verified installer survives restart and a cancelled retry; damaged bytes are downloaded again', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'editorlm-install-cache-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'EditorLM-Setup-1.2.3.exe');
  const payload = Buffer.from('tested installer');
  const options = {bytes:payload.length, sha256:createHash('sha256').update(payload).digest('hex'),
    signal:new AbortController().signal, report:() => {}};
  let downloads = 0;
  const fetchPackage = async ({file}) => { downloads++; await fs.writeFile(file, payload); };
  await prepareInstaller(file, options, fetchPackage);
  await prepareInstaller(file, options, fetchPackage);
  assert.equal(downloads, 1);
  if (process.platform === 'win32') assert.match(await fs.readFile(file + ':Zone.Identifier','utf8'), /ZoneId=3/);
  const damaged = Buffer.alloc(payload.length);
  await fs.writeFile(file, damaged);
  const abort = new AbortController();
  await assert.rejects(prepareInstaller(file, {...options, signal:abort.signal}, async ({file}) => {
    await fs.writeFile(file, payload); abort.abort();
  }), {name:'AbortError'});
  assert.deepEqual(await fs.readFile(file), damaged);
  assert.deepEqual(await fs.readdir(dir), [path.basename(file)]);
  await prepareInstaller(file, options, fetchPackage);
  assert.equal(downloads, 2);
  assert.deepEqual(await fs.readFile(file), payload);
});

test('disk exhaustion and a locked installer leave the old file and never announce readiness',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-space-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const leaf='EditorLM-Setup-3.1.1.exe',file=path.join(dir,leaf);
  const previous=Buffer.from('previous file'),payload=Buffer.from('synthetic installer, never executed');
  await fs.writeFile(file,previous);
  const events=[];
  const options={origin:'https://account.example',access:'fixture',route:'/download?platform=windows',
    blobPath:'3.1.1/windows/'+leaf,bytes:payload.length,sha256:createHash('sha256').update(payload).digest('hex'),
    signal:new AbortController().signal,report:e=>events.push(e.phase)};
  const location='https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/'+options.blobPath+'?sp=r&sr=b&spr=https';
  t.mock.method(global,'fetch',async url=>{
    if (String(url)===options.origin+options.route) return new Response(null,{status:303,headers:{location}});
    assert.equal(String(url),location);
    return new Response(payload,{headers:{'content-length':String(payload.length)}});
  });
  // Force a real short write before the disk reports full, without filling the host drive.
  const open=fs.open;
  let partial=0;
  const fault=t.mock.method(fs,'open',async (name,...args)=>{
    const handle=await open(name,...args);
    if (name.startsWith(file+'.') && name.endsWith('.part')) {
      const write=handle.write.bind(handle);
      t.mock.method(handle,'write',async (data,offset,length,position)=>{
        if(partial) throw Object.assign(Error('test disk full'),{code:'ENOSPC'});
        const r=await write(data,offset,Math.min(6,length),position);
        partial=r.bytesWritten;
        return r;
      });
    }
    return handle;
  });
  const checkFailed=async code=>{
    events.length=0;
    await assert.rejects(prepareInstaller(file,options),{code});
    assert(!events.includes('verified'));
    assert.deepEqual(await fs.readdir(dir),[leaf]);
    assert.deepEqual(await fs.readFile(file),previous);
  };
  try { await checkFailed('ENOSPC'); assert.equal(partial,6); }
  finally { fault.mock.restore(); }
  const rename=fs.rename;
  const locked=t.mock.method(fs,'rename',async (from,to)=>{
    if (to===file) throw Object.assign(Error('test destination busy'),{code:'EPERM'});
    return rename(from,to);
  });
  try { await checkFailed('EPERM'); }
  finally { locked.mock.restore(); }
  events.length=0;
  await prepareInstaller(file,options);
  assert.equal(events.at(-1),'verified');
  assert.equal(events.filter(e=>e==='verified').length,1);
  assert.deepEqual(await fs.readFile(file),payload);
  assert.deepEqual(await fs.readdir(dir),[leaf]);
  if(process.platform==='win32') assert.match(await fs.readFile(file+':Zone.Identifier','utf8'),/ZoneId=3/);
});

test('new and cached installers report ready once, only after the final file is usable', async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-confirm-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'EditorLM-Setup-1.2.3.exe');
  const bytes=Buffer.from('fixture');
  const events=[];
  const options={bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),
    signal:new AbortController().signal,report:event=>{
      if(event.phase==='verified'){
        assert.deepEqual(require('node:fs').readFileSync(file),bytes);
        if(process.platform==='win32') assert.match(require('node:fs').readFileSync(file+':Zone.Identifier','utf8'),/ZoneId=3/);
      }
      events.push(event.phase);
    }};
  const fetchPackage=async ({file:partial,report})=>{
    await fs.writeFile(partial,bytes);
    report({phase:'verifying'});
    report({phase:'verified'});
  };
  await prepareInstaller(file,options,fetchPackage);
  assert.deepEqual(events.splice(0),['verifying','verified']);
  await prepareInstaller(file,options,async()=>assert.fail('must use cached file'));
  assert.deepEqual(events.splice(0),['verifying','verified']);
  await fs.unlink(file);
  await assert.rejects(prepareInstaller(file,options,async input=>{
    await fetchPackage(input);
    throw Error('staging failed');
  }),/staging failed/);
  assert.deepEqual(events,['verifying']);
  assert.deepEqual(await fs.readdir(dir),[]);
});

test('download reports bytes and verifies integrity before reporting success; corrupt and cancelled transfers never succeed',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-visible-update-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const payload=Buffer.from('verified update fixture'),sha256=createHash('sha256').update(payload).digest('hex');
  const location='https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/2.7.7/windows/EditorLM-Setup-2.7.7.exe?sp=r&sr=b&spr=https';
  t.mock.method(global,'fetch',async(url,options)=>{
    if(String(url).startsWith('https://account.example'))return new Response(null,{status:303,headers:{location}});
    assert.equal(options.headers,undefined);
    return new Response(payload,{headers:{'content-length':String(payload.length)}});
  });
  const run=async(name,extra={})=>{
    const events=[];
    await download({origin:'https://account.example',access:'private-test-token',route:'/download?platform=windows',
      blobPath:'2.7.7/windows/EditorLM-Setup-2.7.7.exe',bytes:payload.length,sha256,file:path.join(dir,name),
      report:event=>events.push(event),...extra});
    return events;
  };
  const events=await run('good.exe');
  assert.equal(events[0].phase,'connecting');assert.equal(events.at(-1).phase,'verified');
  assert.ok(events.some(e=>e.phase==='downloading'&&e.bytes===payload.length));
  assert.equal(events.at(-2).phase,'verifying');
  assert.ok(!JSON.stringify(events).includes('private-test-token'));
  const bad=[];await assert.rejects(run('bad.exe',{sha256:'a'.repeat(64),report:e=>bad.push(e)}),/integrity/);
  assert.ok(!bad.some(e=>e.phase==='verified'));
  const abort=new AbortController(),cancelled=[];
  await assert.rejects(run('cancel.exe',{signal:abort.signal,report:e=>{cancelled.push(e);if(e.phase==='downloading')abort.abort();}}),{name:'AbortError'});
  assert.ok(!cancelled.some(e=>e.phase==='verified'));
});


test('a dropped connection resumes from verified bounds only, with a fresh grant and no credentials at storage',async t=>{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-retry-update-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const payload = Buffer.from('one-two-three'), part = payload.subarray(0,4);
  const opts = {origin:'https://account.example',access:'private',route:'/download?platform=windows',
    blobPath:'2.7.7/windows/EditorLM-Setup-2.7.7.exe',bytes:payload.length,
    sha256:createHash('sha256').update(payload).digest('hex')};
  const base = 'https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/' + opts.blobPath + '?sp=r&sr=b&spr=https';
  let grants = 0, shifted = false;
  t.mock.method(global,'fetch',async (url, options) => {
    if (String(url).startsWith(opts.origin)) {
      assert.equal(options.headers.Authorization,'Bearer private');
      return new Response(null,{status:303,headers:{location:base + '&v=' + ++grants}});
    }
    assert.equal(String(url),base + '&v=' + grants);
    if (options.headers) {
      assert.deepEqual(options.headers,{Range:'bytes=4-'});
      return new Response(payload.subarray(4),{status:206,headers:{
        'content-length':'9','content-range':shifted?'bytes 3-11/13':'bytes 4-12/13'}});
    }
    let sent = false;
    return new Response(new ReadableStream({pull(controller){
      if (sent) return controller.error(Object.assign(Error('network lost'),{cause:{code:'UND_ERR_SOCKET'}}));
      controller.enqueue(part);
      sent = true;
    }}),{headers:{'content-length':'13'}});
  });
  const events = [], file = path.join(dir,'good.exe');
  await prepareInstaller(file,{...opts,signal:new AbortController().signal,report:x=>events.push(x)});
  assert.equal(grants,2);
  assert.deepEqual(events.find(x=>x.phase==='retrying'),{phase:'retrying',bytes:4,total:13});
  assert.equal(events.at(-1).phase,'verified');
  assert.deepEqual(await fs.readFile(file),payload);
  shifted = true;
  await assert.rejects(prepareInstaller(path.join(dir,'shifted.exe'),{...opts,
    signal:new AbortController().signal,report:()=>{}}),/size mismatch/);
  assert.equal(grants,4);
  const cancel = new AbortController();
  await assert.rejects(prepareInstaller(path.join(dir,'cancel.exe'),{...opts,
    signal:cancel.signal,report:x=>{if(x.phase==='retrying')cancel.abort();}}),{name:'AbortError'});
  assert.equal(grants,5);
  assert.deepEqual(await fs.readdir(dir),['good.exe']);
});

test('an early end of stream resumes at the last byte and bounded retries discard partial installers',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-short-update-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const payload=Buffer.from('short stream'), file=path.join(dir,'install.exe');
  const opts={origin:'https://account.example',access:'test',route:'/download?platform=windows',
    blobPath:'2.7.7/windows/EditorLM-Setup-2.7.7.exe',bytes:payload.length,
    sha256:createHash('sha256').update(payload).digest('hex'),signal:new AbortController().signal};
  const location='https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/'+opts.blobPath+'?sp=r&sr=b&spr=https';
  let grants=0, interrupted=false;
  t.mock.method(global,'fetch',async(url,options)=>{
    if(String(url).startsWith(opts.origin)) {
      grants++;
      return new Response(null,{status:303,headers:{location}});
    }
    const start=options.headers ? Number(options.headers.Range.match(/^bytes=(\d+)-$/)[1]) : 0;
    const headers={'content-length':String(payload.length-start)};
    if(start) headers['content-range']='bytes '+start+'-'+(payload.length-1)+'/'+payload.length;
    return new Response(payload.subarray(start,!start || interrupted ? start+2 : payload.length),{status:start?206:200,headers});
  });
  const log=[];
  await prepareInstaller(file,{...opts,report:e=>log.push(e)});
  assert.equal(grants,2);
  assert.equal(log.find(e=>e.phase==='retrying').bytes,2);
  assert.deepEqual(await fs.readFile(file),payload);
  interrupted=true;
  const failed=[];
  await assert.rejects(prepareInstaller(path.join(dir,'incomplete.exe'),{...opts,report:e=>failed.push(e)}),/incomplete/i);
  assert.equal(grants,5);
  assert.ok(!failed.some(e=>e.phase==='verified'));
  assert.deepEqual(await fs.readdir(dir),['install.exe']);
});

test('progress window is immediate, replays current state on load and accepts cancellation only from its own frame',async()=>{
  const {EventEmitter}=require('node:events');
  const {runInNewContext}=require('node:vm');
  const ipcMain=new EventEmitter(),messages=[],focus=[];
  class Window extends EventEmitter {
    constructor(options){super();this.options=options;this.webContents=new EventEmitter();this.webContents.mainFrame={};
      this.webContents.send=(_channel,value)=>messages.push(value);
      this.webContents.setWindowOpenHandler=handler=>this.openHandler=handler;
    }
    isDestroyed(){return !!this.destroyed;}
    isMinimized(){return Boolean(this.minimized);}
    isAlwaysOnTop(){return Boolean(this.pinned);}
    setAlwaysOnTop(value){this.pinned=value;}
    restore(){this.minimized=false;focus.push('restore');}
    show(){focus.push('show');}
    focus(){focus.push('focus');}
    setProgressBar(value){this.taskbar=value;}
    close(){this.destroyed=true;this.emit('closed');}
    loadFile(){return Promise.resolve();}
  }
  const output={exports:{}};
  const code=await fs.readFile(path.join(__dirname,'../access/update-progress.cjs'),'utf8');
  const proc={platform:'win32'};
  runInNewContext(code,{module:output,exports:output.exports,__dirname,AbortController,process:proc,
    require:id=>id==='electron'?{BrowserWindow:Window,ipcMain}:id==='./update-text.js'?require('../access/update-text.js'):require(id)});
  const progress=output.exports.showUpdateProgress({version:'2.7.7',bytes:20,unsigned:true});
  assert.equal(progress.window.options.show,true);
  assert.equal(progress.window.options.webPreferences.sandbox,true);
  assert.equal(progress.window.options.webPreferences.nodeIntegration,false);
  assert.equal(progress.window.options.webPreferences.partition,'editorlm-update');
  assert.equal(progress.window.options.webPreferences.contextIsolation,true);
  assert.equal(progress.window.pinned,true);
  progress.window.minimized=true;
  progress.window.emit('minimize');
  assert.equal(progress.window.pinned,false);
  progress.update({phase:'downloading',bytes:4});
  assert.equal(progress.window.pinned,false);
  assert.deepEqual(focus,[]);
  progress.window.minimized=false;
  progress.window.emit('restore');
  assert.equal(progress.window.pinned,true);
  progress.update({phase:'downloading',bytes:10});
  progress.window.webContents.emit('did-finish-load');
  assert.equal(messages.at(-1).bytes,10);assert.equal(progress.window.taskbar,0.5);
  progress.update({phase:'verified',bytes:20});
  assert.equal(progress.window.pinned,true);
  focus.length=0;
  progress.window.minimized=true;
  progress.update({phase:'saving',windows:true});
  assert.equal(output.exports.downloadProgress().phase,'saving');
  assert.equal(progress.window.pinned,false);
  assert.equal(progress.window.taskbar,2);
  assert.deepEqual(focus,['restore','show','focus']);
  progress.update({phase:'verifying'});
  progress.update({phase:'opening',waitUntil:90000});
  progress.update({phase:'waitingWindows',waitUntil:90000});
  progress.window.emit('restore');
  assert.equal(progress.window.pinned,false,'stay below native confirmation, even after restore');
  assert.deepEqual(focus,['restore','show','focus'],'never cover a Windows prompt by refocusing later');
  ipcMain.emit('editorlm:update-close',{senderFrame:{}});assert.equal(progress.signal.aborted,false);
  const sender=progress.window.webContents;
  ipcMain.emit('editorlm:update-close',{sender:{},senderFrame:sender.mainFrame});
  assert.equal(progress.signal.aborted,false);
  ipcMain.emit('editorlm:update-close',{sender,senderFrame:sender.mainFrame});
  assert.equal(progress.signal.aborted,true);assert.equal(ipcMain.listenerCount('editorlm:update-close'),0);
  assert.equal(ipcMain.listenerCount('editorlm:update-show-file'),0);
  const next=()=>output.exports.showUpdateProgress({version:'2.7.7',bytes:20,unsigned:true});
  const stalled=next();
  const owner=stalled.window.webContents;
  let revealed=0;
  const reveal=(sender,frame)=>ipcMain.emit('editorlm:update-show-file',{sender,senderFrame:frame},'ignored.exe');
  reveal(owner,owner.mainFrame);
  stalled.update({phase:'waitingWindows'});
  stalled.finish('windowsTimeout',()=>revealed++);
  assert.equal(stalled.window.pinned,false,'a Windows prompt may arrive late');
  stalled.update({phase:'opening'});
  assert.equal(messages.at(-1).phase,'windowsTimeout');
  assert.equal(messages.at(-1).canReveal,true);
  assert.equal(output.exports.downloadProgress(),undefined);
  assert.equal(stalled.window.taskbar,-1);
  assert.equal(stalled.window.isDestroyed(),false);
  reveal(sender,owner.mainFrame);
  reveal(owner,sender.mainFrame);
  assert.equal(revealed,0);
  // Electron may still report the result as focused after close(), until
  // the native closed event. Destroying it must not take the retry with it.
  const editor={isDestroyed:()=>false,webContents:{getURL:()=>'vscode-file://vscode-app/workbench.html'}};
  Window.getFocusedWindow=()=>stalled.window;
  Window.getAllWindows=()=>[stalled.window,editor];
  stalled.window.webContents.getURL=()=>'file:///editorlm-access/update.html';
  const closed=stalled.window.close.bind(stalled.window);
  let closing=false;
  stalled.window.close=()=>{closing=true;};
  const retry=next();
  assert.equal(closing,true);
  assert.equal(retry.window.options.parent,editor);
  closed();
  assert.equal(stalled.signal.aborted,true);
  assert.equal(retry.signal.aborted,false);
  assert.equal(output.exports.downloadProgress().phase,'connecting');
  assert.equal(ipcMain.listenerCount('editorlm:update-show-file'),1);
  reveal(owner,owner.mainFrame);
  const retryOwner=retry.window.webContents;
  retry.finish('failed');
  assert.equal(messages.at(-1).canReveal,false);
  reveal(retryOwner,retryOwner.mainFrame);
  assert.equal(revealed,0);
  const final=next();
  final.finish('windowsStopped',(...args)=>{assert.deepEqual(args,[]);revealed++;});
  const valid=final.window.webContents;
  reveal(valid,valid.mainFrame);
  assert.equal(revealed,1);
  assert.equal(final.window.isDestroyed(),true);
  proc.platform='darwin';
  const apple=next();
  apple.update({phase:'verified'});
  assert.equal(apple.window.pinned,undefined);
  apple.close();
  proc.platform='win32';
  assert.equal(ipcMain.listenerCount('editorlm:update-restart'),0);
  const manual=next(), current=manual.window.webContents;
  const request=(sender,frame)=>ipcMain.emit('editorlm:update-restart',{sender,senderFrame:frame});
  const authorized=()=>request(current,current.mainFrame);
  let attempts=0;
  authorized();
  manual.finish('componentReady',undefined,async()=>++attempts===1?'saveIncomplete':'requested');
  assert.equal(messages.at(-1).canRestart,true);
  request(sender,current.mainFrame);
  request(current,{});
  assert.equal(attempts,0);
  authorized(); authorized();
  assert.equal(attempts,1);
  await new Promise(setImmediate);
  assert.equal(messages.at(-1).phase,'saveIncomplete');
  assert.equal(messages.at(-1).canRestart,true);
  assert.equal(manual.window.isDestroyed(),false);
  authorized();
  await new Promise(setImmediate);
  assert.equal(attempts,2);
  assert.equal(manual.window.isDestroyed(),true);
  assert.equal(ipcMain.listenerCount('editorlm:update-restart'),0);
  const later=next();
  later.finish('componentReady',undefined,async()=>{throw Error('unsolicited');});
  later.close();
  assert.equal(ipcMain.listenerCount('editorlm:update-restart'),0);
  assert.equal(ipcMain.listenerCount('editorlm:update-show-file'),0);
  assert.equal(ipcMain.listenerCount('editorlm:update-close'),0);
});

test('the Windows hand-off shows guidance and cancels waiting without showing a fake percentage',async()=>{
  const {runInNewContext}=require('node:vm');
  const elements=new Map();
  for (const id of ['title','progress','amount','version','message','warning','close','showFile','restart'])
    elements.set(id,{setAttribute(){},removeAttribute(name){delete this[name];}});
  let publish,closed=0,shown=0,restarted=0,tick,delay,now=10000;
  const window={EditorLmLanguages:require('../access/languages.js'),EditorLmUpdateText:require('../access/update-text.js'),
    editorlmUpdate:{status:fn=>{publish=state=>fn({locale:'he',...state});},close:()=>closed++,showFile:()=>shown++,restart:()=>restarted++}};
  const document={documentElement:{},body:{dataset:{}},getElementById:id=>elements.get(id)};
  runInNewContext(await fs.readFile(path.join(__dirname,'../access/update.js'),'utf8'),{window,document,
    Date:{now:()=>now},setTimeout:(fn,ms)=>{delay=ms;tick=()=>{tick=undefined;fn();};return 7;},
    clearTimeout:id=>{assert.equal(id,7);tick=undefined;}});
  publish({phase:'componentReady',finished:true,canRestart:true});
  assert.equal(elements.get('restart').hidden,false);
  assert.equal(elements.get('progress').hidden,true);
  assert.equal(elements.get('close').textContent,'מאוחר יותר');
  assert.equal(restarted,0);
  elements.get('restart').onclick();
  assert.equal(restarted,1);
  publish({phase:'downloading',bytes:100,total:100});
  assert.equal(elements.get('restart').hidden,true);
  assert.equal(elements.get('progress').value,100);
  publish({phase:'saving',windows:true,bytes:100,total:100});
  assert.match(elements.get('message').textContent,/שומר/);
  assert.equal(elements.get('progress').value,undefined);
  assert.equal(elements.get('amount').textContent,'');
  assert.equal(elements.get('close').textContent,'ביטול ההמתנה');
  publish({phase:'verifying',windows:true,bytes:100,total:100});
  assert.match(elements.get('message').textContent,/לפני פתיחת המתקין/);
  assert.equal(elements.get('progress').value,undefined);
  assert.equal(elements.get('close').textContent,'ביטול ההמתנה');
  now=0;
  publish({phase:'opening',windows:true,waitUntil:90000,bytes:100,total:100});
  assert.match(elements.get('message').textContent,/Windows/);
  assert.match(elements.get('amount').textContent,/90 שניות/);
  assert.equal(delay,1000);
  now=999;tick();
  assert.equal(delay,16,'retry an early tick without waiting an extra second');
  now=1015;tick();
  assert.match(elements.get('amount').textContent,/89 שניות/);
  assert.equal(delay,985);
  assert.equal(elements.get('amount').dir,'rtl');
  assert.equal(elements.get('progress').value,undefined);
  now=4000;tick();
  assert.match(elements.get('amount').textContent,/86 שניות/);
  assert.equal(elements.get('close').textContent,'ביטול ההמתנה');
  now=10000;
  publish({phase:'waitingWindows',windows:true,unsigned:true});
  assert.equal(tick,undefined);
  assert.match(elements.get('message').textContent,/אם כבר אישרתם, המתינו.*Alt\+Tab/);
  assert.equal(elements.get('warning').hidden,false);
  assert.equal(elements.get('progress').value,undefined);
  assert.equal(elements.get('amount').textContent,'');
  publish({phase:'waitingWindows',windows:true,waitUntil:90000});
  assert.equal(elements.get('amount').dir,'rtl');
  assert.match(elements.get('amount').textContent,/80 שניות/);
  now=15400;tick();
  assert.match(elements.get('amount').textContent,/75 שניות/);
  assert.equal(delay,600);
  now=92000;tick();
  assert.doesNotMatch(elements.get('amount').textContent,/-/);
  assert.equal(tick,undefined);
  elements.get('close').onclick();
  assert.equal(closed,1);
  publish({phase:'opening',windows:false});
  assert.equal(tick,undefined);
  assert.doesNotMatch(elements.get('message').textContent,/Windows/);
  assert.equal(elements.get('amount').dir,'ltr');
  assert.equal(elements.get('close').textContent,'סגור');
  now=93000;
  publish({phase:'waitingWindows',windows:true,waitUntil:180000});
  assert.match(elements.get('amount').textContent,/87 שניות/);
  assert.ok(tick);
  assert.equal(elements.get('showFile').hidden,true);
  publish({phase:'windowsTimeout',windows:true,finished:true,canReveal:true,unsigned:true});
  assert.equal(tick,undefined);
  for(const id of ['amount','progress','warning'])assert.equal(elements.get(id).hidden,true);
  assert.match(elements.get('message').textContent,/סגרו אותו לפני ניסיון נוסף/);
  assert.equal(elements.get('showFile').hidden,false);
  elements.get('showFile').onclick();
  assert.equal(shown,1);
  publish({phase:'failed',finished:true});
  assert.equal(elements.get('showFile').hidden,true);
  assert.match(elements.get('message').textContent,/אימות/);
  publish({phase:'windowsStopped',finished:true,canReveal:true});
  assert.match(elements.get('message').textContent,/המתקין לא נפתח/);
  assert.equal(elements.get('close').textContent,'סגור');
});
