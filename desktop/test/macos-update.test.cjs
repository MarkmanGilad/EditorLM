'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {EventEmitter} = require('node:events');
const {createHash} = require('node:crypto');
const {runInNewContext} = require('node:vm');
const mac = require('../access/macos-update.cjs');
const {waitForUpdateStep} = require('../access/manual-update.cjs');
const {updateStatus} = require('../access/update-status.cjs');
const read = name => fs.readFileSync(path.join(__dirname,'../access',name),'utf8');
const source = read('gate.cjs');
const body = source.slice(source.indexOf('let stagedComponentHash;'),source.indexOf("  let phase = 'initial'"));

function gate(options = {}) {
  const release = {version:'2.7.45',file:'EditorLM-Setup-2.7.45.pkg',path:'/download?platform=macos',
    bytes:999,sha256:'a'.repeat(64),signatureStatus:'unsigned'};
  const lease = {releases:{macos:release}};
  const savedFile = path.join('profile','updates','macos',release.file);
  const window = () => ({webContents:{getURL:()=> 'vscode-file://vscode-app/out/vs/workbench/workbench.html?test'}});
  const editors = options.empty ? [] : [window(),window()];
  const events = [], states = [], prompts = [];
  const app = new EventEmitter();
  app.getPath = name => { assert.equal(name,'userData'); return 'profile'; };
  app.quit = () => { events.push('quit'); app.emit('quit',{},0); };
  const job = {
    commit:()=>events.push('commit'),cancel:()=>events.push('cancel'),running:()=>!options.stopped
  };
  const mock = {
    language:{current:options.locale || 'he'}, updateText:require('../access/update-text.js').format,
    base:'2.7.29',platform:'macos',path,app,session:{lease},config:{},ipcMain:{},
    preparingWorkspace:false,workbenchReady:true,proposing:false,closing:false,componentState:undefined,
    expiry:()=>options.expired ? 0 : Date.now()+60000,
    fs:{lstatSync:file=>{assert.equal(file,savedFile);return {size:release.bytes,isFile:()=>true};}},
    updates:{prepareInstaller:async (file,request)=>{
      assert.equal(file,savedFile);
      assert.equal(request.blobPath,'2.7.45/macos/'+release.file);
      events.push('download');
    }},
    BrowserWindow:{getAllWindows:()=>[...editors,{webContents:{getURL:()=> 'file:///update.html'}}]},
    macUpdate:{...mac,prepareMacUpdate:async(file,offer,signal)=>{
      assert.equal(file,savedFile);
      assert.equal(offer,release);
      assert.ok(!signal.aborted);
      events.push('preflight');
      if (options.badSignature) throw Error('unsigned');
      if (options.cancelPreflight) controller.abort();
      return job;
    }},
    updateStatus,waitForUpdateStep,record:code=>events.push(code),
    saveBeforeLock:async (_ipc,wins,signal)=>{
      assert.deepEqual(wins,editors);
      assert.equal(signal,controller.signal);
      events.push('save');
      if (options.extra) editors.push(window());
      if (options.changed) lease.releases.macos={...release,sha256:'b'.repeat(64)};
      if (options.cancelSave) controller.abort();
      return !options.unsaved;
    },
    dialog:{showMessageBox:async (_win,q)=>{prompts.push(q);return {response:options.response ?? 0};}},
    shell:{showItemInFolder:file=>{assert.equal(file,savedFile);events.push('reveal');}}
  };
  const api = runInNewContext('(function(){'+body+';return {currentUpdateStatus,offerBase};})()',mock);
  let controller;
  async function offer() {
    controller = new AbortController();
    await api.offerBase({download:true,progress:{
      signal:controller.signal,ready:Promise.resolve(),window:{},update:s=>states.push(s),
      close:()=>{events.push('close');controller.abort();},finish:phase=>events.push(phase)
    }});
  }
  return {offer,events,states,prompts,status:api.currentUpdateStatus};
}

test('macOS uses the private package cache and one Mac confirmation before saving all workbenches', async()=>{
  const run = gate();
  assert.equal(run.status().installerReady,true);
  await run.offer();
  assert.deepEqual(run.events,['download','preflight','save','close','quit','commit']);
  assert.equal(run.prompts.length,1);
  const prompt = run.prompts[0];
  assert.equal(prompt.buttons[0],'שמירה, יציאה והתקנה');
  assert.match(prompt.detail,/ייפתח מחדש אוטומטית/);
  assert.doesNotMatch(JSON.stringify(prompt),/Windows|Alt\+Tab|וו?ינדוז/i);
  assert.equal(run.states[0].unsigned,false);
  assert.deepEqual(run.states.map(s=>s.phase),['connecting','verifying','saving']);
  assert.ok(run.states.every(s=>!s.windows));
});

test('Later and Reveal never save, quit or start a helper, and retry works', async()=>{
  const options = {response:1};
  const run = gate(options);
  await run.offer();
  assert.deepEqual(run.events,['download','close']);
  options.response=2;
  await run.offer();
  assert.deepEqual(run.events.slice(2),['download','reveal','close']);
  options.response=0;
  await run.offer();
  assert.deepEqual(run.events.slice(5),['download','preflight','save','close','quit','commit']);
});

test('a bad signature, aborted wait, unsaved work, new window or changed lease never permit quitting',async()=>{
  for (const [option,last] of Object.entries({
    badSignature:'failed',cancelPreflight:'close',unsaved:'saveIncomplete',empty:'saveIncomplete',
    extra:'saveIncomplete',cancelSave:'close',changed:'offerChanged',expired:'offerChanged',stopped:'installerFailed'
  })) {
    const {events,offer} = gate({[option]:true});
    await offer();
    assert.ok(events.includes(last),option+': '+events.join(','));
    assert.ok(!events.includes('quit') && !events.includes('commit'),option);
    assert.equal(events.includes('cancel'),option!=='badSignature');
    if (option==='badSignature' || option==='cancelPreflight') assert.ok(!events.includes('save'));
  }
});

test('commit requires a successful final Electron quit, including after a workbench flush',async()=>{
  for (const mode of ['normal','flush','macWorkbench','veto','newQuit','exitError','leaseExpired','exception','crash']) {
    const app = new EventEmitter(), events = [];
    const job = {cancel:()=>events.push('cancel'),commit:()=>events.push('commit')};
    if (mode==='macWorkbench') {
      // The pinned workbench registers these before the update is requested.
      app.once('window-all-closed',()=>app.emit('before-quit'));
      app.once('will-quit',()=>setImmediate(()=>{
        app.emit('before-quit');
        app.emit('will-quit');
        app.emit('quit',{},0);
      }));
    }
    app.quit=()=>{
      app.emit('before-quit');
      if (mode==='macWorkbench') {
        app.emit('window-all-closed');
        app.emit('will-quit');
        return;
      }
      if (mode==='exception') throw Error('quit failed');
      if (mode==='veto' || mode==='crash') return;
      if (mode==='flush') app.emit('will-quit');
      if (mode==='newQuit' || mode==='flush') app.emit('before-quit');
      app.emit('quit',{},mode==='exitError'?1:0);
    };
    const result = mac.quitForUpdate(app,job,()=>mode!=='leaseExpired',mode==='macWorkbench'?1000:20);
    const success = ['normal','flush','macWorkbench'].includes(mode);
    if (success) await result;
    else await assert.rejects(result);
    app.emit('quit',{},0); // a later, unrelated quit must be inert
    assert.deepEqual(events,[success?'commit':'cancel'],mode);
    assert.equal(app.eventNames().length,0);
  }
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'mac-update-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test('the exact staged bytes, the installer identity and a Gatekeeper acceptance are all required',async t=>{
  const file = path.join(fixture(t),'package with spaces.pkg');
  fs.writeFileSync(file,'pkg');
  const release = {bytes:3,sha256:createHash('sha256').update('pkg').digest('hex')};
  const calls=[];
  let team='3N5S2U6L22',blocked=false;
  const exec=async (cmd,args)=>{
    calls.push(cmd);
    assert.equal(args.at(-1),file);
    if(cmd==='/usr/sbin/pkgutil') return {stdout:'  1. Developer ID Installer: Editor ('+team+')\n  2. CA (3N5S2U6L22)'};
    assert.deepEqual(args,['--assess','--type','install',file]);
    if(blocked) throw Error('rejected');
  };
  await mac.checkPackage(file,release,exec);
  assert.deepEqual(calls,['/usr/sbin/pkgutil','/usr/sbin/spctl']);
  blocked=true;
  await assert.rejects(mac.checkPackage(file,release,exec),/rejected/);
  team='OTHER';
  await assert.rejects(mac.checkPackage(file,release,exec),/identity/);
  fs.writeFileSync(file,'bad');
  await assert.rejects(mac.checkPackage(file,release,exec),/changed/);
  fs.writeFileSync(file,'shortened');
  await assert.rejects(mac.checkPackage(file,release,exec),/size/);
  assert.equal(calls.length,5);
});

test('the launch guard ignores stale PIDs and an installation failure is shown once', t=>{
  const profile=fixture(t),dir=mac.updateDirectory(profile);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'installing'),String(process.pid));
  assert.equal(mac.installing(profile),true);
  fs.writeFileSync(path.join(dir,'installing'),'0');
  assert.equal(mac.installing(profile),false);
  fs.writeFileSync(path.join(dir,'failed'),'2.7.45');
  assert.equal(mac.takeFailure(profile),true);
  assert.equal(mac.takeFailure(profile),false);
});

test('the Mac progress view never displays a Windows warning, prompt or keyboard shortcut',()=>{
  const nodes = new Map();
  const getElementById = id=>{
    if (!nodes.has(id)) nodes.set(id,{removeAttribute(){},setAttribute(){}});
    return nodes.get(id);
  };
  let render;
  runInNewContext(read('update.js'),{
    document:{documentElement:{},body:{dataset:{}},getElementById},
    window:{EditorLmLanguages:require('../access/languages.js'),EditorLmUpdateText:require('../access/update-text.js'),
      editorlmUpdate:{status:fn=>{render=state=>fn({locale:'he',...state});}}}
  });
  for (const phase of ['checking','connecting','downloading','verifying','saving','installer','installerFailed','saveIncomplete']) {
    render({phase,windows:false,unsigned:false});
    assert.equal(getElementById('warning').hidden,true);
    assert.doesNotMatch(getElementById('message').textContent,/Windows|Alt\+Tab|וו?ינדוז/i);
    if (phase==='verifying') assert.match(getElementById('message').textContent,/למק/);
  }
  render({phase:'opening',windows:true,unsigned:true});
  assert.match(getElementById('message').textContent,/Windows/);
  assert.equal(getElementById('warning').hidden,false);
});

// Use a disposable profile, real staged copies and the production worker. The
// fake OS reports process exit and records native commands on all CI platforms.
async function runWorker(t,mode) {
  const home = fs.realpathSync(fixture(t));
  const profile = path.join(home,'Library/Application Support/EditorLM');
  const bundle = path.join(home,'Applications/EditorLM.app');
  const directory = mac.updateDirectory(profile);
  fs.mkdirSync(directory,{recursive:true});
  const stage = fs.mkdtempSync(path.join(directory,'apply-'));
  const file = path.join(directory,'EditorLM-Setup-2.7.45.pkg');
  const target = path.join(stage,path.basename(file));
  const release = {file,stage,version:'2.7.45',parent:41,bytes:3,sha256:createHash('sha256').update('pkg').digest('hex')};
  fs.writeFileSync(file,'pkg');
  const setVersion=(base,extension=base)=>{
    for (const [name,version] of [['out/editorlm-access/product-version.json',base],['extensions/editorlm/package.json',extension]]) {
      const file=path.join(bundle,'Contents/Resources/app',name);
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(file,JSON.stringify({version}));
    }
  };
  setVersion('2.7.29');
  const calls=[];
  let parentAlive=true;
  const proc={platform:'darwin',pid:42,ppid:41,kill(pid,signal){
    assert.equal(signal,0);
    if(pid!==42 && !(pid===41 && parentAlive)) throw Object.assign(Error(),{code:'ESRCH'});
  }};
  const execFile=()=>assert.fail('unexpected subprocess');
  execFile[require('node:util').promisify.custom]=async (cmd,args)=>{
    calls.push([cmd,Array.from(args)]);
    if(cmd==='/usr/sbin/pkgutil')return {stdout:'    1. Developer ID Installer: Editor (3N5S2U6L22)\n'};
    if(cmd==='/usr/sbin/installer'){
      if(mode==='failed')throw Error('install failed');
      setVersion('2.7.45',mode==='incomplete'?'2.7.29':'2.7.45');
    }
    if(cmd==='/usr/sbin/spctl' && args.includes('execute') && mode==='untrusted')throw Error('rejected');
  };
  const deps = {
    'node:os':{homedir:()=>home},'node:child_process':{execFile},
    'node:timers/promises':{setTimeout:async()=>{
      calls.push(['parent-exited']);
      parentAlive=false;
    }}
  };
  const {worker,commitUpdate} = runInNewContext(read('macos-update.cjs')+'\n;({worker,commitUpdate})',{
    module:{exports:{}},require:name=>deps[name]||require(name),process:proc
  });
  if (mode==='success')fs.writeFileSync(path.join(directory,'installing'),'43'); // stale
  await worker(release,()=>{
    calls.push(['ready']);
    if (mode==='crash')return;
    commitUpdate(stage,42);
    if(mode==='cancel')fs.writeFileSync(path.join(stage,'cancel'),'');
    if(mode==='corrupt')fs.writeFileSync(target,'bad');
    if(mode==='success')fs.writeFileSync(file,'new'); // original download no longer used
  });
  assert.equal(fs.existsSync(stage),false);
  assert.equal(fs.existsSync(path.join(directory,'installing')),false);
  return {calls,commands:calls.map(([cmd])=>cmd),target,bundle,failed:mac.takeFailure(profile)};
}
test('the helper waits for the parent, uses a per-user staged package and verifies the new app before open',async t=>{
  const {calls,commands,target,bundle,failed}=await runWorker(t,'success');
  assert.deepEqual(commands,['/usr/sbin/pkgutil','/usr/sbin/spctl','ready','parent-exited','/usr/sbin/installer',
    '/usr/bin/codesign','/usr/sbin/spctl','/usr/bin/open']);
  assert.deepEqual(calls[4][1],['-pkg',target,'-target','CurrentUserHomeDirectory']);
  assert.match(calls[5][1].join(' '),/com\.editorlm\.desktop.*3N5S2U6L22/);
  assert.deepEqual(calls[7][1],[bundle]);
  assert.equal(failed,false);
});
test('the helper never installs after crash, cancel, or tampering and never launches an invalid app',async t=>{
  for(const mode of ['crash','cancel','corrupt','failed','incomplete','untrusted']){
    const {commands,failed}=await runWorker(t,mode);
    assert.equal(commands.includes('/usr/sbin/installer'),['failed','incomplete','untrusted'].includes(mode),mode);
    assert.equal(commands.includes('/usr/bin/open'),['corrupt','failed'].includes(mode),mode);
    assert.equal(failed,!['crash','cancel'].includes(mode),mode);
  }
});

test('the project language captions the native Mac confirmation and Later leaves every window open',async()=>{
  const {messages}=require('../access/update-text.js');
  for (const locale of require('../access/languages.js').locales) {
    const run=gate({response:1,locale});
    await run.offer();
    assert.deepEqual(run.events,['download','close']);
    const [prompt]=run.prompts;
    assert.equal(prompt.buttons[0],messages.saveInstall[locale]);
    assert.equal(prompt.buttons[1],messages.later[locale]);
    assert.equal(prompt.detail,messages.installMac[locale]);
    assert.doesNotMatch(JSON.stringify(prompt),/Windows|Alt\+Tab/);
    assert.equal(prompt.cancelId,1);
  }
});
