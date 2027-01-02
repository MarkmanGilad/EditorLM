'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {checkForUpdate, waitForUpdateStep}=require('../access/manual-update.cjs');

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
  async function attempt({save = true, failure = '', automatic = false, cancel = false, cancelSave = false, next = false, skip = false, locale, profile = 'en'} = {}) {
    const events = [];
    const progressStates = [];
    const file = 'EditorLM-Setup-2.7.14.exe';
    const release = {version:'2.7.14', file, bytes:10, sha256:'0'.repeat(64), path:'/download?platform=windows'};
    const abort = new AbortController(), owner = Buffer.alloc(8);
    const view = {ready:Promise.resolve(), update:state=>{
        progressStates.push(state);
        if(state.phase==='waitingWindows') events.push('hint');
      },
      finish:(phase,showFile)=>{
        events.push(phase);
        assert.equal(typeof showFile==='function',failure!=='digest');
        // A shortcut is an explicit action, after the update flags clear.
        if(phase==='windowsTimeout') view.after=showFile;
      },
      window:{getNativeWindowHandle:()=>owner,isDestroyed:()=>abort.signal.aborted},
      close:()=>events.push('close'), signal:abort.signal};
    const setup = runInNewContext('(function(){' + offer + '; return offerBase;})()', {
      language:{current:profile}, updateText:require('../access/update-text.js').format,
      preparingWorkspace:false, workbenchReady:true, proposing:false, closing:false, base:'2.7.10', platform:'windows',
      session:{lease:{releases:{windows:release},components:next?{windows:{signed:true}}:undefined},userId:'account',accessToken:'test'},
      config:{origin:'unused'}, admittedUser:'account', expiry:()=>Date.now()+60000, path, __dirname, fs:{existsSync:()=>true,readFileSync:()=>'{"keys":[]}'},
      updateStatus:()=>({availableVersion:release.version}), updates:{prepareInstaller:async()=>events.push('verify'),
        prefetchForInstaller:args=>{
          events.push('prefetch:'+args.target);
          if(next==='unavailable')throw Error('no envelope');
          return {cancel:async()=>{events.push('abort unfinished');}};
        }},
      waitForUpdateStep, app:{getPath:()=>'downloads', quit:()=>events.push('quit')}, BrowserWindow:{getAllWindows:()=>[]}, ipcMain:{},
      saveBeforeLock:async()=>{
        events.push('save');
        if (cancelSave) abort.abort();
        return save;
      },
      openWindowsUpdate:async(filePath, hash, options)=>{
        assert.equal(path.basename(filePath), file);
        assert.equal(hash,release.sha256);
        assert.equal(options.signal,abort.signal);
        assert.equal(options.owner,owner);
        assert.equal(options.locale,locale ?? profile);
        if (failure === 'digest') throw Error('File changed while awaiting confirmation');
        options.onOpening(135000);
        events.push('launch');
        if (failure === 'declined') return false;
        if (cancel) { options.onWaiting(); abort.abort(); return; } // Late success after cancellation.
        if (failure === 'timeout') { options.onWaiting(); throw new DOMException('Shell timeout','TimeoutError'); }
        if (failure) throw Error(failure);
        return true;
      },
      shell:{showItemInFolder:shown=>{assert.equal(path.basename(shown),file);events.push('reveal');}},
      dialog:{showMessageBox:async(...args)=>{
        const message=args.at(-1);
        assert.equal(message.type,'question','a terminal result cannot block the broker with another modal');
        return {response:skip?1:0};
      }}, record:code=>events.push(code==='update_failed'?'failure':code)
    });
    await setup(automatic ? {} : {download:true, progress:view, locale});
    view.after?.();
    if (!automatic && !skip) {
      assert.equal(progressStates[1].phase, 'saving');
      assert.equal(progressStates[1].windows, true);
      if (cancelSave || !save) assert.equal(progressStates.length,2);
      else {
        assert.equal(progressStates[2].phase,'verifying');
        if (failure !== 'digest') {
          assert.equal(progressStates[3].phase,'opening');
          assert.equal(progressStates[3].waitUntil,135000);
        }
      }
    }
    return events;
  }
  assert.deepEqual(await attempt(), ['verify','save','launch','close','quit']);
  assert.deepEqual(await attempt({profile:'fr'}), ['verify','save','launch','close','quit']);
  assert.deepEqual(await attempt({profile:'he',locale:'ar'}), ['verify','save','launch','close','quit']);
  assert.deepEqual(await attempt({next:true}), ['verify','save','prefetch:2.7.14','launch','abort unfinished','close','quit']);
  assert.deepEqual(await attempt({next:true,skip:true}), ['verify','close']);
  assert.deepEqual(await attempt({next:true,save:false}), ['verify','save','update_save_incomplete','saveIncomplete']);
  assert.deepEqual(await attempt({next:'unavailable'}), ['verify','save','prefetch:2.7.14','launch','close','quit']);
  assert.deepEqual(await attempt({next:true,cancel:true}), ['verify','save','prefetch:2.7.14','launch','hint','abort unfinished','update_wait_cancelled','close']);
  assert.deepEqual(await attempt({save:false}), ['verify','save','update_save_incomplete','saveIncomplete']);
  assert.deepEqual(await attempt({cancelSave:true,save:false}), ['verify','save','close']);
  assert.deepEqual(await attempt({cancelSave:true}), ['verify','save','close']);
  assert.deepEqual(await attempt({failure:'digest'}), ['verify','save','failure','failed']);
  assert.deepEqual(await attempt({failure:'declined'}), ['verify','save','launch','update_windows_stopped','windowsStopped']);
  assert.deepEqual(await attempt({failure:'blocked'}), ['verify','save','launch','failure','installerFailed']);
  assert.deepEqual(await attempt({failure:'timeout'}), ['verify','save','launch','hint','failure','update_windows_timeout','windowsTimeout','reveal']);
  assert.deepEqual(await attempt({cancel:true}), ['verify','save','launch','hint','update_wait_cancelled','close']);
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
    assert.equal(opts.env.EDITORLM_UPDATE_OWNER,'123456');
    assert.equal(opts.signal.aborted,false);
    const code = args.at(-1);
    assert.ok(!code.includes(file));
    assert.match(code,/SHA256\]::Create\(\)/);
    assert.match(code,/ComputeHash\(\$stream\)/);
    assert.match(code,/FileShare\]::Read, 1048576, \[System\.IO\.FileOptions\]::SequentialScan/);
    assert(code.indexOf("WriteLine('verified')") > code.indexOf('if ($actual -ne $expected)'));
    assert(code.indexOf("WriteLine('started')") > code.indexOf('::Start($info)'));
    assert(code.indexOf('$stream.Dispose()') > code.indexOf('::Start($info)'));
    assert.doesNotMatch(code,/Get-FileHash|New-Object/);
    assert.match(code,/UseShellExecute = \$true/);
    assert.match(code,/ErrorDialogParentHandle = \[IntPtr\]::new\(\[long\]\$owner\)/);
    assert.match(code,/ErrorDialog = \$true/);
    assert.match(code,/\/SILENT \/NORESTART \/SP- \/EDITORLMUPDATE=1/);
    assert.doesNotMatch(code,/VERYSILENT|SUPPRESSMSGBOXES|FORCECLOSEAPPLICATIONS/);
  };
  const owner=Buffer.alloc(8);
  owner.writeBigInt64LE(123456n);
  await openWindowsUpdate(file,sha,{owner},execute);
  await assert.rejects(openWindowsUpdate(file,'short',{},execute));
  await assert.rejects(openWindowsUpdate('other.exe',sha,{},execute));
  assert.equal(launched,1);
});
test('only an exact supported update language can add a fixed Inno switch', async () => {
  const {openWindowsUpdate}=require('../access/windows-update.cjs');
  const {locales}=require('../access/languages.js');
  const setup=require('node:fs').readFileSync(require('node:path').join(__dirname,'../installer.iss'),'utf8');
  assert.deepEqual([...setup.matchAll(/^Name: "([a-z]+)"; MessagesFile:/gm)].map(row=>row[1]), locales);
  const base='/SILENT /NORESTART /SP- /EDITORLMUPDATE=1';
  const file='C:\\QA\\EditorLM-Setup-2.7.29.exe';
  const command=async locale=>{
    let script;
    const result=await openWindowsUpdate(file,'a'.repeat(64),{locale},async (_exe,args,options,verified)=>{
      assert.deepEqual(args.slice(0,-1),['-NoProfile','-NonInteractive','-Command']);
      assert.equal(options.windowsHide,true);
      script=args.at(-1);
      verified();
    });
    assert.equal(result,true);
    return script;
  };
  const original=await command(undefined);
  assert.ok(original.includes("$info.Arguments = '"+base+"'"));
  assert.ok(!original.includes('/LANG='));
  for (const locale of locales) {
    assert.equal(await command(locale),original.replace(base,base+' /LANG='+locale));
  }
  for (const invalid of [null,'','es-MX','AR','he\n','fr /VERYSILENT',"en' + $env:USERNAME + '",
    'constructor','__proto__',['fr'],{toString(){throw Error('locale must never be coerced');}}]) {
    assert.equal(await command(invalid),original);
  }
});
test('a zero exit alone cannot close the editor and split confirmation messages are handled',async()=>{
  const fs=require('node:fs'),path=require('node:path'),{runInNewContext}=require('node:vm');
  const {EventEmitter}=require('node:events'), {promisify}=require('node:util');
  const source=fs.readFileSync(path.join(__dirname,'../access/windows-update.cjs'),'utf8');
  for(const output of ['', 'started\n', 'verified\n','verified\r\nstarted\r\n','verified\nstarted\n']) {
    const module={exports:{}}, stream=new EventEmitter();
    const execFile=()=>assert.fail('test stub is promisified');
    execFile[promisify.custom]=()=>{
      const p=Promise.resolve().then(()=>{
        for(const byte of output) stream.emit('data',byte);
        return {stdout:output};
      });
      p.child={stdout:stream};
      return p;
    };
    const deps=key=>key==='./manual-update.cjs'?{waitForUpdateStep}:key==='node:child_process'?{execFile}:require(key);
    runInNewContext(source,{module,require:deps,process,AbortController,AbortSignal,DOMException,setTimeout,clearTimeout});
    let opened=0;
    const attempt=module.exports.openWindowsUpdate('C:\\QA\\EditorLM-Setup-2.7.29.exe','1'.repeat(64),{onOpening:()=>opened++});
    if (output.startsWith('verified') && output.includes('started')) assert.equal(await attempt,true);
    else await assert.rejects(attempt,/did not confirm/);
    assert.equal(opened,Number(output.startsWith('verified')));
  }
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
      await assert.rejects(openWindowsUpdate(file,'0'.repeat(64),{},(exe,args,opts)=>
        run(exe,args,{...opts,env:{...opts.env,PSModulePath:dir}})),
        err=>/Installer changed after confirmation/.test(err.stderr));
    } finally {await fs.rm(dir,{recursive:true,force:true});}
  });
test('verification, waiting, cancellation and timeouts are independent and stop only the helper',async()=>{
  const fs=require('node:fs'),path=require('node:path'),{runInNewContext}=require('node:vm');
  const source=fs.readFileSync(path.join(__dirname,'../access/windows-update.cjs'),'utf8');
  const file='C:\\Updates\\EditorLM-Setup-2.7.14.exe',sha='a'.repeat(64);
  for (const action of ['pre-cancel','hash-timeout','hash-cancel','cancel','timeout','declined','success']) {
    const module={exports:{}},view=new AbortController(),timers=new Map();
    let executeCount=0,hints=0,openings=0,stop,signalReady;
    runInNewContext(source,{module,require:key=>key==='./manual-update.cjs'?{waitForUpdateStep}:require(key),process,AbortController,AbortSignal,DOMException,
      setTimeout:(fn,ms)=>{assert(!timers.has(ms));timers.set(ms,fn);return ms;},
      clearTimeout:id=>timers.delete(id)});
    if (action==='pre-cancel') view.abort();
    let waitUntil;
    const call=module.exports.openWindowsUpdate(file,sha,{signal:view.signal,
      onOpening:deadline=>{openings++;waitUntil=deadline;},
      onWaiting:deadline=>{assert.equal(deadline,waitUntil);hints++;}},
      async (_exe,_args,options,verified)=>{
        executeCount++;
        stop=options.signal;
        signalReady=verified;
        assert.deepEqual([...timers.keys()],[180000]);
        if (!action.startsWith('hash-')) {
          const before=Date.now();
          verified();verified();
          assert(waitUntil>=before+180000 && waitUntil<=Date.now()+180000);
          assert.deepEqual([...timers.keys()],[180000,10000]);
        }
        if (action==='success') return;
        if (action==='declined') throw Object.assign(Error('User declined'),{code:1223});
        return new Promise((_,reject)=>stop.addEventListener('abort',()=>reject(new Error('helper stopped')),{once:true}));
      });
    if (action==='pre-cancel') {
      await assert.rejects(call,{name:'AbortError'});
      assert.equal(executeCount,0);
      assert.equal(timers.size,0);
      continue;
    }
    if (action==='success'||action==='declined') {
      assert.equal(await call,action==='success');
      assert.equal(hints,0);
    } else {
      if (action.startsWith('hash-')) assert.equal(openings,0);
      else {timers.get(10000)();assert.equal(hints,1);}
      if (action.endsWith('cancel')) view.abort();
      else timers.get(180000)();
      if (action==='hash-timeout') await assert.rejects(call,/verification timed out/);
      else await assert.rejects(call,{name:action.endsWith('cancel')?'AbortError':'TimeoutError'});
      assert.equal(stop.aborted,true);
      assert.equal(view.signal.aborted,action.endsWith('cancel'));
      signalReady(); // A late marker from a stopped helper must do nothing.
    }
    assert.equal(openings,action.startsWith('hash-')?0:1);
    assert.equal(executeCount,1);
    assert.equal(timers.size,0);
  }
});
test('a slow Windows approval and scan can finish after 90 seconds without losing the editor', async t=>{
  const {openWindowsUpdate}=require('../access/windows-update.cjs');
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const file='C:\\QA\\EditorLM-Setup-2.7.34.exe';
  let hints=0, opening=0;
  const result=await openWindowsUpdate(file,'c'.repeat(64),{
    onOpening:deadline=>{opening=deadline;},
    onWaiting:deadline=>{assert.equal(deadline,opening);hints++;}
  },async(_exe,_args,options,verified)=>{
    t.mock.timers.tick(110000); // The digest has a separate deadline.
    verified();
    assert.equal(opening,Date.now()+180000);
    t.mock.timers.tick(140000); // User decision plus the OS file scan.
    assert.equal(hints,1);
    assert.equal(options.signal.aborted,false);
  });
  assert.equal(result,true);
  t.mock.timers.tick(180000);
  assert.equal(hints,1);
});
test('a missing Windows response cannot hold the editor after cancellation or timeout',async()=>{
  const {openWindowsUpdate}=require('../access/windows-update.cjs');
  for(const cancel of [true,false]){
    const controller=new AbortController();
    const {mock}=require('node:test');
    const timers=new Map();
    const file='C:\\QA\\EditorLM-Setup-2.7.32.exe';
    const clocks=require('node:timers');
    let late,signal;
    const release=new Promise(resolve=>{late=resolve;});
    try {
      mock.method(global,'setTimeout',(fn,ms)=>{timers.set(ms,fn);return ms;});
      mock.method(global,'clearTimeout',id=>timers.delete(id));
      const handoff=openWindowsUpdate(file,'d'.repeat(64),{signal:controller.signal},async(_exe,_args,opts,verified)=>{
        signal=opts.signal;verified();return release;
      });
      if(cancel)controller.abort();else timers.get(180000)();
      const outcome=await Promise.race([handoff.catch(e=>e.name),new Promise(resolve=>clocks.setImmediate(()=>resolve('stuck')))]);
      assert.equal(outcome,cancel?'AbortError':'TimeoutError');
      assert(signal.aborted);
      assert.equal(timers.size,0);
    }finally{late();mock.restoreAll();}
  }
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
    const view={ready:Promise.resolve(),signal:abort.signal,close:()=>abort.abort(),update:value=>events.push(value.phase),finish:phase=>events.push(phase)};
    const context={requestLocale:'es',updateText:require('../access/update-text.js').format,checkingUpdate:false,proposing:false,preparingWorkspace:false,workbenchReady:true,closing:false,base:'2.7.10',platform:'windows',accountOnline:true,
      session:{lease:{releases:{windows:{version:'2.7.11',file:'EditorLM-Setup-2.7.11.exe',path:'/download?platform=windows',sha256:'a'.repeat(64),bytes:100}}}},
      checkForUpdate,waitForUpdateStep,run:fn=>fn(),check:async()=>{events.push('check');await pending;},
      expiry:()=>Date.now()+60000, currentUpdateStatus:()=>({currentVersion:'2.7.10',availableVersion:'2.7.11',busy:false,installerReady,componentUpdate}),
      revealDownload:()=>events.push('reveal'),
      showUpdateProgress:options=>{assert.equal(options.locale,'es');events.push('window:'+options.phase);return view;},
      componentOffer:()=>({version:'2.7.11',sha256:'a'.repeat(64),bytes:100}),app:{getPath:()=>'/profile'},config:{origin:'https://example.test'},
      updates:{prepareComponent:async options=>{assert.equal(options.manifest.version,'2.7.11');events.push('stage');}},
      offerBase:async options=>{assert.equal(options.locale,'es');assert.equal(options.download,true);assert.equal(options.progress,view);events.push('download');},
      record:()=>{},dialog:{showMessageBox:async()=>{events.push('dialog');}}};
    return {context,events,abort,finish,handle:runInNewContext(`(async action=>{${source.slice(start,end)}})`,context)};
  };
  const download=make();await download.handle('/download-update');await new Promise(setImmediate);
  assert.deepEqual(download.events,['window:checking','check']);download.finish();await new Promise(setImmediate);
  assert.deepEqual(download.events,['window:checking','check','download']);
  const check=make(),result=check.handle('/update');assert.deepEqual(check.events,['check']);
  check.finish();assert.equal((await result).state,'available');assert.deepEqual(check.events,['check']);
  const cancelled=make();await cancelled.handle('/download-update');await new Promise(setImmediate);cancelled.abort.abort();cancelled.finish();await new Promise(setImmediate);
  assert.deepEqual(cancelled.events,['window:checking','check']);
  const interrupted=make();
  await interrupted.handle('/download-update');
  await new Promise(setImmediate);
  interrupted.abort.abort();
  await new Promise(setImmediate);
  const second=await interrupted.handle('/download-update');
  interrupted.finish();await new Promise(setImmediate);
  assert.notEqual(second.state,'busy','the cancelled metadata check must not block a retry');
  assert(!interrupted.events.includes('download'));
  const broken=make();
  const create=broken.context.showUpdateProgress;
  broken.context.showUpdateProgress=()=>{throw Error('no progress window');};
  await assert.rejects(broken.handle('/download-update'),/no progress window/);
  broken.context.showUpdateProgress=create;
  broken.finish();
  assert.equal((await broken.handle('/download-update')).state,'downloading');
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
