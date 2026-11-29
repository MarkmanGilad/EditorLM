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


test('progress window is immediate, replays current state on load and accepts cancellation only from its own frame',async()=>{
  const {EventEmitter}=require('node:events');
  const {runInNewContext}=require('node:vm');
  const ipcMain=new EventEmitter(),messages=[];
  class Window extends EventEmitter {
    constructor(options){super();this.options=options;this.webContents=new EventEmitter();this.webContents.mainFrame={};
      this.webContents.send=(_channel,value)=>messages.push(value);
      this.webContents.setWindowOpenHandler=handler=>this.openHandler=handler;
    }
    isDestroyed(){return !!this.destroyed;}
    setProgressBar(value){this.taskbar=value;}
    close(){this.destroyed=true;this.emit('closed');}
    loadFile(){return Promise.resolve();}
  }
  const output={exports:{}};
  const code=await fs.readFile(path.join(__dirname,'../access/update-progress.cjs'),'utf8');
  runInNewContext(code,{module:output,exports:output.exports,__dirname,AbortController,
    require:id=>id==='electron'?{BrowserWindow:Window,ipcMain}:require(id)});
  const progress=output.exports.showUpdateProgress({version:'2.7.7',bytes:20,unsigned:true});
  assert.equal(progress.window.options.show,true);
  assert.equal(progress.window.options.webPreferences.sandbox,true);
  assert.equal(progress.window.options.webPreferences.nodeIntegration,false);
  assert.equal(progress.window.options.webPreferences.partition,'editorlm-update');
  assert.equal(progress.window.options.webPreferences.contextIsolation,true);
  progress.update({phase:'downloading',bytes:10});
  progress.window.webContents.emit('did-finish-load');
  assert.equal(messages.at(-1).bytes,10);assert.equal(progress.window.taskbar,0.5);
  ipcMain.emit('editorlm:update-close',{senderFrame:{}});assert.equal(progress.signal.aborted,false);
  ipcMain.emit('editorlm:update-close',{senderFrame:progress.window.webContents.mainFrame});
  assert.equal(progress.signal.aborted,true);assert.equal(ipcMain.listenerCount('editorlm:update-close'),0);
});
