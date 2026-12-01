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
    session:{lease:{releases:{windows:release}}},platform:'windows',base:'2.7.13',path,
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
  const offer = source.slice(source.indexOf('let offeredVersion;'), source.indexOf("  let phase = 'initial'"));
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
      saveBeforeLock:async()=>{events.push('save');return save;}, shell:{openPath:async()=>{events.push('launch');return failure;}},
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
test('manual checking refreshes metadata without opening a window, offering or downloading',async()=>{
  let fresh=0,current;
  const opts={base:'2.7.10',platform:'windows',check:async()=>{fresh++;current={version:'2.7.11',file:'EditorLM-Setup-2.7.11.exe',path:'/download?platform=windows',sha256:'a'.repeat(64),bytes:100};return true;},
    release:()=>current,offer:()=>assert.fail('Check must not offer installation'),progress:()=>assert.fail('Check must not open progress'),download:()=>assert.fail('Check must not download')};
  assert.deepEqual(await checkForUpdate(opts),{currentVersion:'2.7.10',availableVersion:'2.7.11',busy:false,state:'available'});
  assert.equal(fresh,1);
  assert.deepEqual(await checkForUpdate({...opts,check:async()=>false}),{currentVersion:'2.7.10',busy:false,state:'unavailable'});
  assert.deepEqual(await checkForUpdate({...opts,check:async()=>{throw Error('offline');}}),{currentVersion:'2.7.10',busy:false,state:'unavailable'});
  assert.deepEqual(await checkForUpdate({...opts,check:async()=>true,release:()=>undefined}),{currentVersion:'2.7.10',busy:false,state:'current'});
  assert.deepEqual(await checkForUpdate({...opts,check:async()=>true,release:()=>({...current,version:'2.7.10'})}),{currentVersion:'2.7.10',busy:false,state:'current'});
});

test('the real broker opens download feedback before network checks; check-only and cancellation cannot download',async()=>{
  const fs=require('node:fs/promises'),path=require('node:path'),{runInNewContext}=require('node:vm');
  const source=await fs.readFile(path.join(__dirname,'../access/gate.cjs'),'utf8');
  const start=source.indexOf("if (action === '/update' || action === '/download-update')"),end=source.indexOf('\n        if (closing)',start);
  assert(start>0&&end>start);
  const make=(installerReady=false)=>{
    const events=[],abort=new AbortController();let finish;
    const pending=new Promise(resolve=>{finish=resolve;});
    const view={ready:Promise.resolve(),signal:abort.signal,close:()=>abort.abort(),update:value=>events.push(value.phase)};
    const context={checkingUpdate:false,proposing:false,preparingWorkspace:false,workbenchReady:true,closing:false,base:'2.7.10',platform:'windows',accountOnline:true,
      session:{lease:{releases:{windows:{version:'2.7.11',file:'EditorLM-Setup-2.7.11.exe',path:'/download?platform=windows',sha256:'a'.repeat(64),bytes:100}}}},
      checkForUpdate,run:fn=>fn(),check:async()=>{events.push('check');await pending;},
      expiry:()=>Date.now()+60000, currentUpdateStatus:()=>({installerReady}),
      showUpdateProgress:options=>{events.push('window:'+options.phase);return view;},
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
  const saved=make(true);await saved.handle('/download-update');await new Promise(setImmediate);
  assert.deepEqual(saved.events,['window:verifying','download'], 'A saved installer is verified without another metadata request');
});
