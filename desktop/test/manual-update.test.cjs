'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {checkForUpdate}=require('../access/manual-update.cjs');

test('the panel offers a saved installer only for the exact current release file', async () => {
  const fs=require('node:fs'),path=require('node:path'),{runInNewContext}=require('node:vm');
  const source=fs.readFileSync(path.join(__dirname,'../access/gate.cjs'),'utf8');
  const start=source.indexOf('function currentUpdateStatus('),end=source.indexOf('  async function offerBase(',start);
  const release={version:'2.7.14',file:'EditorLM-Setup-2.7.14.exe',path:'/download?platform=windows',
    bytes:100,sha256:'a'.repeat(64)};
  let size=100,regular=true;
  const status=runInNewContext(`(function(){${source.slice(start,end)};return currentUpdateStatus;})()`,{
    componentState:undefined,componentOffer:()=>undefined,session:{lease:{releases:{windows:release}}},platform:'windows',base:'2.7.13',path,
    app:{getPath:()=>'/downloads'},fs:{lstatSync:()=>({isFile:()=>regular,size})},updateStatus:require('../access/update-status.cjs').updateStatus
  });
  assert.equal(status().installerReady,true);
  size=99;assert.equal(status().installerReady,undefined);
  size=100;regular=false;assert.equal(status().installerReady,undefined);
});
test('Windows update exits normally only after saving and successful installer launch', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const {runInNewContext} = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../access/gate.cjs'), 'utf8');
  const offer = source.slice(source.indexOf('let stagedComponentHash;'), source.indexOf("  let phase = 'initial'"));
  async function attempt({save = true, failure = '', automatic = false} = {}) {
    const events = [];
    const file = 'EditorLM-Setup-2.7.14.exe';
    const release = {version:'2.7.14', file, bytes:10, sha256:'0'.repeat(64), path:'/download?platform=windows'};
    const view = {ready:Promise.resolve(), update:()=>{}, close:()=>events.push('close'), signal:new AbortController().signal};
    const setup = runInNewContext('(function(){' + offer + '; return offerBase;})()', {
      preparingWorkspace:false, workbenchReady:true, proposing:false, closing:false, base:'2.7.10', platform:'windows',
      session:{lease:{releases:{windows:release}}}, config:{origin:'unused'}, path, fs:{existsSync:()=>true},
      updateStatus:()=>({availableVersion:release.version}), updates:{prepareInstaller:async()=>events.push('verify')},
      app:{getPath:()=>'downloads', quit:()=>events.push('quit')}, BrowserWindow:{getAllWindows:()=>[]}, ipcMain:{},
      saveBeforeLock:async()=>{events.push('save');return save;},
      openWindowsUpdate:async(filePath, hash)=>{
        assert.equal(path.basename(filePath), file);
        assert.equal(hash,release.sha256);
        events.push('launch');
        if (failure) throw Error(failure);
      },
      dialog:{showMessageBox:async(...args)=>({response:args.at(-1).type==='question'?0:1})}, record:()=>{}
    });
    await setup(automatic ? {} : {download:true, progress:view});
    return events;
  }
  assert.deepEqual(await attempt(), ['verify','save','launch','close','quit']);
  assert.deepEqual(await attempt({save:false}), ['verify','save','close']);
  assert.deepEqual(await attempt({failure:'blocked'}), ['verify','save','launch','close']);
  assert.deepEqual(await attempt({automatic:true}), []);
});
test('a confirmed Windows update uses the shell, visible progress and no forced restart', async () => {
  const {openWindowsUpdate} = require('../access/windows-update.cjs');
  const file = "C:\\Users\\דוגמה & $special's\\EditorLM Updates\\EditorLM-Setup-2.7.26.exe";
  const sha = 'b'.repeat(64);
  let launched = 0;
  const execute = async (exe, args, opts) => {
    launched++;
    assert.match(exe,/\\System32\\WindowsPowerShell\\v1\.0\\powershell.exe$/i);
    assert.equal(opts.env.EDITORLM_APPROVED_INSTALLER, file);
    assert.equal(opts.env.EDITORLM_APPROVED_DIGEST, sha);
    const code = args.at(-1);
    assert.ok(!code.includes(file));
    assert.match(code,/SHA256\]::Create\(\)/);
    assert.match(code,/ComputeHash\(\$stream\)/);
    assert.doesNotMatch(code,/Get-FileHash|New-Object/);
    assert.match(code,/UseShellExecute = \$true/);
    assert.match(code,/\/SILENT \/NORESTART \/SP- \/EDITORLMUPDATE=1/);
    assert.doesNotMatch(code,/VERYSILENT|SUPPRESSMSGBOXES|FORCECLOSEAPPLICATIONS/);
  };
  await openWindowsUpdate(file,sha,execute);
  await assert.rejects(openWindowsUpdate(file,'short',execute));
  await assert.rejects(openWindowsUpdate('other.exe',sha,execute));
  assert.equal(launched,1);
});
test('Windows hash check works without modules and stops a changed installer before launch',
  {skip:process.platform!=='win32'}, async()=>{
    const {openWindowsUpdate}=require('../access/windows-update.cjs');
    const fs=require('node:fs/promises'), path=require('node:path');
    const dir=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'editorlm-verify-'));
    try {
      const file=path.join(dir,'EditorLM-Setup-9.9.2.exe');
      await fs.writeFile(file,'fixture only, no executable content');
      const run=require('node:util').promisify(require('node:child_process').execFile);
      await assert.rejects(openWindowsUpdate(file,'0'.repeat(64),(exe,args,opts)=>
        run(exe,args,{...opts,env:{...opts.env,PSModulePath:dir}})),
        err=>/Installer changed after confirmation/.test(err.stderr));
    } finally {await fs.rm(dir,{recursive:true,force:true});}
  });
test('manual checking refreshes metadata without opening a window, offering or downloading',async()=>{
  let fresh=0,current;
  const opts={base:'2.7.10',platform:'windows',check:async()=>{fresh++;current={version:'2.7.11',file:'EditorLM-Setup-2.7.11.exe',path:'/download?platform=windows',sha256:'a'.repeat(64),bytes:100};return true;},
    status:()=>require('../access/update-status.cjs').updateStatus({base:'2.7.10',platform:'windows',release:current}),offer:()=>assert.fail('Check must not offer installation'),progress:()=>assert.fail('Check must not open progress'),download:()=>assert.fail('Check must not download')};
  assert.deepEqual(await checkForUpdate(opts),{currentVersion:'2.7.10',availableVersion:'2.7.11',busy:false,state:'available'});
  assert.equal(fresh,1);
  assert.deepEqual(await checkForUpdate({...opts,check:async()=>false}),{currentVersion:'2.7.10',busy:false,state:'unavailable'});
  assert.deepEqual(await checkForUpdate({...opts,check:async()=>{throw Error('offline');}}),{currentVersion:'2.7.10',busy:false,state:'unavailable'});
  assert.deepEqual(await checkForUpdate({...opts,check:async()=>true,status:()=>({currentVersion:"2.7.10",busy:false})}),{currentVersion:'2.7.10',busy:false,state:'current'});
  assert.deepEqual(await checkForUpdate({...opts,check:async()=>true,status:()=>require('../access/update-status.cjs').updateStatus({base:'2.7.10',platform:'windows',release:{...current,version:'2.7.10'}})}),{currentVersion:'2.7.10',busy:false,state:'current'});
});

test('the real broker opens download feedback before network checks; check-only and cancellation cannot download',async()=>{
  const fs=require('node:fs/promises'),path=require('node:path'),{runInNewContext}=require('node:vm');
  const source=await fs.readFile(path.join(__dirname,'../access/gate.cjs'),'utf8');
  const start=source.indexOf("if (action === '/update' || action === '/download-update')"),end=source.indexOf('\n        if (closing)',start);
  assert(start>0&&end>start);
  const make=(installerReady=false,componentUpdate=false)=>{
    const events=[],abort=new AbortController();let finish;
    const pending=new Promise(resolve=>{finish=resolve;});
    const view={ready:Promise.resolve(),signal:abort.signal,close:()=>abort.abort(),update:value=>events.push(value.phase)};
    const context={checkingUpdate:false,proposing:false,preparingWorkspace:false,workbenchReady:true,closing:false,base:'2.7.10',platform:'windows',accountOnline:true,
      session:{lease:{releases:{windows:{version:'2.7.11',file:'EditorLM-Setup-2.7.11.exe',path:'/download?platform=windows',sha256:'a'.repeat(64),bytes:100}}}},
      checkForUpdate,run:fn=>fn(),check:async()=>{events.push('check');await pending;},
      expiry:()=>Date.now()+60000, currentUpdateStatus:()=>({currentVersion:'2.7.10',availableVersion:'2.7.11',busy:false,installerReady,componentUpdate}),
      showUpdateProgress:options=>{events.push('window:'+options.phase);return view;},
      componentOffer:()=>({version:'2.7.11',sha256:'a'.repeat(64),bytes:100}),app:{getPath:()=>'/profile'},config:{origin:'https://example.test'},
      updates:{prepareComponent:async options=>{assert.equal(options.manifest.version,'2.7.11');events.push('stage');}},
      offerBase:async options=>{assert.equal(options.download,true);assert.equal(options.progress,view);events.push('download');},
      record:()=>{},dialog:{showMessageBox:async()=>{events.push('dialog');}}};
    return {events,abort,finish,handle:runInNewContext(`(async action=>{${source.slice(start,end)}})`,context)};
  };
  const download=make();await download.handle('/download-update');
  assert.deepEqual(download.events,['window:checking','check']);download.finish();await new Promise(setImmediate);
  assert.deepEqual(download.events,['window:checking','check','download']);
  const check=make(),result=check.handle('/update');assert.deepEqual(check.events,['check']);
  check.finish();assert.equal((await result).state,'available');assert.deepEqual(check.events,['check']);
  const cancelled=make();await cancelled.handle('/download-update');cancelled.abort.abort();cancelled.finish();await new Promise(setImmediate);
  assert.deepEqual(cancelled.events,['window:checking','check']);
  const partial=make(false,true);
  await partial.handle('/download-update');partial.finish();await new Promise(setImmediate);
  assert.deepEqual(partial.events,['window:checking','check','connecting','stage','componentReady']);
  const saved=make(true);await saved.handle('/download-update');await new Promise(setImmediate);
  assert.deepEqual(saved.events,['window:verifying','download'], 'A saved installer is verified without another metadata request');
});

test('a signed compatible component appears above the active version without fetching its archive', () => {
  const fs = require('node:fs'), path = require('node:path'), {runInNewContext} = require('node:vm');
  const {generateKeyPairSync, sign} = require('node:crypto');
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const keys = [{id:'fixture', publicKey:publicKey.export({format:'pem', type:'spki'})}];
  const source = fs.readFileSync(path.join(__dirname,'../access/gate.cjs'),'utf8');
  const start = source.indexOf('function componentOffer('), end = source.indexOf('  async function offerBase(',start);
  const lease = {components:{}}, componentState = {version:'2.7.23'};
  const status = runInNewContext('(function(){' + source.slice(start,end) + ';return currentUpdateStatus})()', {
    base:'2.7.21', platform:'windows', componentState, stagedComponentHash:undefined, session:{lease},
    fs:{readFileSync:()=>JSON.stringify({keys})}, path, __dirname:'/test',
    updates:require('../access/updates.cjs'), updateStatus:require('../access/update-status.cjs').updateStatus
  });
  function envelope(minBase) {
    const bytes = Buffer.from(JSON.stringify({kind:'editorlm.desktop-components.v1',platform:'windows',
      version:'2.7.24',minBase,sha256:'a'.repeat(64),bytes:128}));
    return {payload:bytes.toString('base64url'),keyId:'fixture',signature:sign(null,bytes,privateKey).toString('base64url')};
  }
  lease.components.windows = envelope('2.7.21');
  assert.equal(status().currentVersion, '2.7.23'); assert.equal(status().baseVersion, '2.7.21');
  assert.equal(status().componentUpdate, true); assert.equal(status().availableVersion, '2.7.24');
  componentState.version = '2.7.24'; assert.equal(status().availableVersion, undefined);
  componentState.version = '2.7.23'; lease.components.windows = envelope('2.7.25');
  assert.equal(status().availableVersion, undefined);
  lease.components.windows.signature = 'x'.repeat(86); assert.throws(status, /signature/);
});
