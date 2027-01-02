const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {prepareAgents,downloadAgent,preparationMessageKey,extractionReporter,planAgents,backgroundAgents}=require('../access/prepare-agents.cjs');
const {format}=require('../access/account-text.js');
const preparationMessage = error => format('he',preparationMessageKey(error));

test('extraction progress counts completed files separately from archive entries and ignores unrelated output', () => {
  const seen=[], read=extractionReporter((...args)=>seen.push(args));
  read('installing extension\nEDITORLM_EXTRACT 1 3 ');
  read('18473\r\nEDITORLM_EXTRACT 11544 11546 18473\nunexpected output\nEDITORLM_');
  read('EXTRACT 30 20 22\nEDITORLM_EXTRACT 3 4 10\nEDITORLM_EXTRACT 18471 18473 18473\n');
  assert.deepEqual(seen, [[1,0],[11544,62],[18471,99]]);
});

for (const platform of ['windows','macos']) test(platform+' explicit choices install only checked tools, never queue unchecked ones, and reuse each installation', async t=>{
  for (const choice of ['001','100','010','110','101','011','111']) {
    const {opts,requests,audio,ids,installs}=await stagedFixture(t,platform);
    const wanted=[...ids,'github.copilot-chat'].filter((_,i)=>choice[i]==='1');
    opts.selected=wanted;
    const expected=ids.filter(id=>wanted.includes(id));
    if (platform==='windows' && wanted.includes(ids[0])) expected.push(audio);
    const plan=await planAgents(opts,'openai.chatgpt',wanted);
    assert.deepEqual(plan,{first:wanted[0],foreground:expected,deferred:[]});
    await prepareAgents({...opts,ids:plan.foreground});
    const installed=await installs().catch(err=>{if(err.code==='ENOENT')return [];throw err;});
    assert.deepEqual(installed.sort(),expected.sort());
    assert.equal(requests.length,expected.length);
    const second=await planAgents(opts,plan.first,wanted);
    assert.deepEqual(second,{first:wanted[0],foreground:[],deferred:[]});
    await prepareAgents({...opts,ids:second.foreground});
    assert.equal(requests.length,expected.length);
  }
});

const extractVerifiedCodex = require('../parallel-extract.cjs');
const {EventEmitter} = require('node:events');

function archiveFixture(entries, {problem, expected=entries.length}={}) {
  const zip = new EventEmitter(), seen = {active:0, peak:0, files:[], folders:[], progress:[], disposed:false};
  let index = 0, cancelled, requested = false, closed = false;
  zip.entryCount = expected;
  zip.readEntry = () => {
    assert.equal(requested,false);
    requested=true;
    setImmediate(() => {
      requested=false;
      if (closed) return;
      if (index === entries.length) zip.close();
      else zip.emit('entry',{fileName:entries[index++]});
    });
  };
  zip.close = () => { if(!closed) { closed=true; zip.emit('close'); } };
  const token={onCancellationRequested(fn) { cancelled=fn; return {dispose() {seen.disposed=true;}}; }};
  const run = () => extractVerifiedCodex(zip, 'root', {sourcePathRegex:/^extension/}, token, {
    open:async(_zip,entry)=>({entry,destroy() {}}), mode:()=>0o644,
    mkdir:async(root,name)=>seen.folders.push([root,name]),
    progress:(...args)=>seen.progress.push(args),
    write:async(stream,name,mode,root,options,current)=>{
      assert.equal(root,'root'); assert.equal(mode,0o644); assert.equal(current,token);
      assert.equal(stream.entry.fileName,name === '.vsixmanifest' ? 'extension.vsixmanifest' : 'extension/'+name);
      seen.active++;seen.peak=Math.max(seen.peak,seen.active);
      try {
        if (problem && name==='file3') {
          if (problem==='cancel') cancelled();
          else if (problem==='zip') zip.emit('error',Error('zip'));
          else throw Error('write');
        }
        await new Promise(resolve=>setTimeout(resolve,3));
        seen.files.push(name);
      } finally {seen.active--;}
    }
  });
  return {run,seen};
}

test('Codex extraction keeps native file modes and the manifest, skips package metadata and reports completed writes',async()=>{
  const files=Array.from({length:133},(_,k)=>'file'+k);
  const {run,seen}=archiveFixture(['extension.vsixmanifest','[Content_Types].xml','extension/doc/',...files.map(s=>'extension/'+s)]);
  await run();
  assert.ok(seen.peak>1 && seen.peak<=4);
  assert.equal(seen.active,0); assert.ok(seen.disposed);
  assert.deepEqual(seen.folders,[['root','doc']]);
  assert.deepEqual(seen.files.sort(),[...files,'.vsixmanifest'].sort());
  assert.deepEqual(seen.progress.at(-1),[134,136,136]);
  assert.ok(seen.progress.some(([,entries])=>entries===128));
});

test('Codex extraction waits for open writers before reporting cancellation, read or write failure',async()=>{
  for (const problem of ['cancel','write','zip']) {
    const {run,seen}=archiveFixture(Array.from({length:18},(_,k)=>'extension/file'+k),{problem});
    await assert.rejects(run(),new RegExp(problem));
    assert.equal(seen.active,0); assert.ok(seen.disposed);
    assert.ok(seen.files.length<18);
  }
  await assert.rejects(archiveFixture(['extension/one'],{expected:3}).run(),/Incomplete/);
});

test('Codex extraction rejects ambiguous paths and repeated Windows file names',async()=>{
  for (const path of ['extensionX','extension//a','extension/../out','extension/f/..','extension/a.','extension/c:/a','extension/a\\b']) {
    const {run,seen}=archiveFixture([path]);
    await assert.rejects(run(),/Invalid extension/); assert.deepEqual(seen.files,[]);
  }
  await assert.rejects(archiveFixture(['extension/A','extension/a']).run(),/Duplicate/);
});

// Inert launch files for the test CLI. No provider code is ever run.
const fixtureWriter = `
  function registerFiles(dir,id,platform='windows',extensionDependencies) {
    const [publisher,name]=id.split('.'),folder=p.join(dir,id),mac=platform==='macos';
    const files=id==='openai.chatgpt'?['out/extension.js',mac?'bin/macos-aarch64/codex':'bin/windows-x86_64/codex.exe']:
      id==='anthropic.claude-code'?['start.js','extension.js',mac?'resources/native-binary/claude':'resources/native-binary/claude.exe']:['out/extension.js'];
    for(const file of files) {
      fs.mkdirSync(p.dirname(p.join(folder,file)),{recursive:true});
      fs.writeFileSync(p.join(folder,file),'test fixture');
    }
    fs.writeFileSync(p.join(folder,'package.json'),JSON.stringify({publisher,name,version:'1.2.3',main:'./'+files[0],extensionDependencies,extensionPack:id === 'openai.chatgpt' ? ['openai.codex-audio'] : []}));
  }`;

async function stagedFixture(t,platform='windows',dependencies) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-install-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const bytes=Buffer.from('VSIX test content'), hash=createHash('sha256').update(bytes).digest('hex');
  const ids=['openai.chatgpt','anthropic.claude-code'], audio=require('../access/codex-audio.json');
  const savedHash=audio.sha256;
  audio.sha256=hash;
  t.after(()=>{ audio.sha256=savedHash; });
  const events=[], requests=[];
  const opts={appRoot:root,executable:process.execPath,extensions:path.join(root,'extensions'),userData:path.join(root,'profile'),
    catalog:path.join(root,'agents.json'),platform,report:(...args)=>events.push(args)};
  await fs.mkdir(path.join(root,'out')); await fs.mkdir(opts.extensions);
  await fs.writeFile(opts.catalog,JSON.stringify(ids.map(id=>({id,version:'1.2.3',[platform]:hash}))));
  const fail=path.join(root,'interrupt');
  await fs.writeFile(path.join(root,'out','cli.js'), `
    const fs=require('node:fs'),p=require('node:path'),a=process.argv,root=p.dirname(__dirname);
    if(!a.includes('--do-not-include-pack-dependencies')||process.env.EDITORLM_INSTALL_PROGRESS!=='1')process.exit(4);
    const dir=a[a.indexOf('--extensions-dir')+1],file=a[a.indexOf('--install-extension')+1],id=p.basename(file,'.vsix');
    if(process.env.EDITORLM_VERIFIED_CODEX!==(id==='openai.chatgpt'&&'${platform}'==='windows'?'1':'0'))process.exit(6);
    if(fs.readFileSync(file,'utf8')!=='VSIX test content')process.exit(5);
    fs.appendFileSync(p.join(root,'installs'),id+'\\n');
    console.log('EDITORLM_EXTRACT 11544 11546 18473');
    const ticket=process.env.EDITORLM_INSTALL_TICKET;
    if(!/^[a-f0-9]{24}$/.test(ticket))process.exit(7);
    if(fs.existsSync(p.join(root,'interrupt'))){
      const stage=p.join(dir,'.elm-'+ticket+'-'+process.pid);
      fs.mkdirSync(stage);fs.writeFileSync(p.join(stage,'partial'),'interrupted');
      process.exit(6);
    }
    const registry=p.join(dir,'extensions.json'), rows=fs.existsSync(registry)?JSON.parse(fs.readFileSync(registry)):[];
    ${fixtureWriter}
    registerFiles(dir,id,'${platform}',id==='openai.chatgpt'?${JSON.stringify(dependencies)}:undefined);
    rows.push({identifier:{id},relativeLocation:id,version:'1.2.3'});
    fs.writeFileSync(registry,JSON.stringify(rows));
    console.log('EDITORLM_EXTRACT 18471 18473 18473');`);
  t.mock.method(global,'fetch', async url => {
    requests.push(url);
    return new Response(bytes);
  });
  return {opts, requests, events, fail, audio:audio.id, ids, installs:async()=> (await fs.readFile(path.join(root,'installs'),'utf8')).trim().split('\n')};
}

test('only the pinned Windows engine can run the isolated version probe',async t=>{
  const {verifiedEngine,isolatedEnvironment}=require('../access/codex-engine.cjs');
  const {opts}=await stagedFixture(t);
  const env=isolatedEnvironment(opts.appRoot,'C:\\Windows');
  assert.deepEqual(Object.keys(env).sort(),['APPDATA','CODEX_HOME','HOME','LOCALAPPDATA','PATH','SystemRoot','TEMP','TMP','USERPROFILE','WINDIR']);
  for(const field of ['USERPROFILE','APPDATA','LOCALAPPDATA','CODEX_HOME','HOME','TEMP','TMP']) assert.equal(env[field],opts.appRoot);
  const folder='openai.chatgpt-1.2.3-win32-x64', base=path.join(opts.extensions,folder);
  const bin=path.join(base,'bin','windows-x86_64'), file=path.join(bin,'codex.exe');
  const bytes=Buffer.from('regular file only, never execute in this test');
  const hash=createHash('sha256').update(bytes).digest('hex');
  await fs.mkdir(bin,{recursive:true}); await fs.writeFile(file,bytes);
  const verify=(dir=folder,pin=hash)=>verifiedEngine(opts.extensions,dir,'1.2.3',pin);
  assert.equal(await verify(),file);
  for(const unsafe of ['..','../'+folder,folder+'/..',base,'openai.chatgpt-1.2.4',folder+'-other'])
    await assert.rejects(verify(unsafe),/agent_registration/);
  await assert.rejects(verify(folder,'0'.repeat(64)),/agent_registration/);
  await fs.appendFile(file,'modified');
  await assert.rejects(verify(),/agent_registration/);
  const other=path.join(opts.appRoot,'other');
  await fs.rename(bin,other);
  await fs.symlink(other,bin,process.platform==='win32'?'junction':'dir');
  await assert.rejects(verify(),/agent_registration/);
});

async function probeFixture(t) {
  const {probeEngine}=require('../access/codex-engine.cjs');
  const {opts}=await stagedFixture(t);
  const folder='openai.chatgpt-1.2.3';
  const bin=path.join(opts.extensions,folder,'bin','windows-x86_64'), file=path.join(bin,'codex.exe');
  const bytes=Buffer.from('inert fixture, never executed');
  await fs.mkdir(bin,{recursive:true}); await fs.writeFile(file,bytes);
  const args=[opts.extensions,folder,'1.2.3',createHash('sha256').update(bytes).digest('hex')];
  return {file,run:options=>probeEngine(args,options)};
}

test('a cold Codex probe can finish after 10 s, without delaying fast checks or retrying a success',async t=>{
  const {run,file}=await probeFixture(t);
  let time=0,calls=0;
  for(const duration of [20482,75])await run({now:()=>time,launch:(engine,args,options)=>{
    assert.equal(engine,file); assert.deepEqual(args,['--version']);
    assert.equal(options.timeout,30000); assert.equal(options.windowsHide,true);
    assert.equal(options.maxBuffer,16384); assert.deepEqual(options.stdio,['ignore','pipe','ignore']);
    assert.equal(options.env.CODEX_HOME,process.cwd()); assert.equal(options.env.OPENAI_API_KEY,undefined);
    calls++; time+=duration;
    return 'codex-cli 0.180.0-alpha.5.1\r\n';
  }});
  assert.equal(calls,2);
});

test('Codex retries only one confirmed timeout, only after exit and within the total deadline',async t=>{
  const {run}=await probeFixture(t);
  const timeout=Object.assign(Error('private provider output'),{code:'ETIMEDOUT',pid:9876});
  let time=0;
  const limits=[];
  await run({now:()=>time,exited:pid=>pid===9876,launch:(_engine,_args,{timeout:limit})=>{
    limits.push(limit);
    if(!time){ time=37500;throw timeout; }
    return 'codex-cli 1.2.3';
  }});
  assert.deepEqual(limits,[30000,22500]);
  for(const [duration,expected] of [[30000,2],[60001,1]]){
    let calls=0,elapsed=0;
    await assert.rejects(run({now:()=>elapsed,exited:()=>true,launch:()=>{
      calls++;elapsed+=duration;throw timeout;
    }}),/agent_engine_timeout/);
    assert.equal(calls,expected);
  }
  // PID zero would refer to a process group. A live PID is not confirmation of exit.
  for(const pid of [undefined,0,-1,process.pid]){
    let calls=0;
    await assert.rejects(run({launch:()=>{calls++;throw Object.assign(Error(),{code:'ETIMEDOUT',pid});}}),/agent_engine_timeout/);
    assert.equal(calls,1);
  }
});

test('a real timed-out helper supplies the exited PID before the one permitted retry',async t=>{
  const {run,file}=await probeFixture(t);
  const {execFileSync}=require('node:child_process');
  let calls=0;
  await run({launch:()=>{
    if(++calls===2)return 'codex-cli 1.2.3';
    return execFileSync(process.execPath,['-e','setTimeout(()=>{},3000)'],{
      timeout:150,windowsHide:true,cwd:path.dirname(file),stdio:'ignore'});
  }});
  assert.equal(calls,2);
});

test('Codex rechecks the digest before retry and never retries cancellation, launch errors or invalid output',async t=>{
  const {run,file}=await probeFixture(t);
  for(const value of ['','other 1.2.3','codex-cli 1.2.3\nprivate','codex-cli invalid',
    Object.assign(Error('not a timeout'),{code:'ENOENT'}),Object.assign(Error('cancelled'),{code:'ABORT_ERR'})]){
    let calls=0;
    await assert.rejects(run({launch:()=>{calls++;if(value instanceof Error)throw value;return value;}}),/agent_registration/);
    assert.equal(calls,1);
  }
  let calls=0;
  await assert.rejects(run({exited:()=>true,launch:()=>{
    calls++;require('node:fs').appendFileSync(file,'replaced');
    throw Object.assign(Error(),{code:'ETIMEDOUT',pid:123});
  }}),/agent_registration/);
  assert.equal(calls,1);
});

test('an exhausted engine timeout is distinct locally and leaves the installation ready for a verification-only retry',async t=>{
  const {opts,requests,ids,installs}=await stagedFixture(t);
  const root=opts.appRoot,rows=JSON.parse(await fs.readFile(opts.catalog,'utf8'));
  rows[0].windowsEngineSha256='a'.repeat(64);
  await fs.writeFile(opts.catalog,JSON.stringify(rows));
  for(const f of ['prepare-agents.cjs','agent-selection.cjs','codex-audio.json'])
    await fs.copyFile(path.join(__dirname,'../access',f),path.join(root,f));
  const helper=require.resolve('../access/codex-engine.cjs');
  await fs.writeFile(path.join(root,'codex-engine.cjs'),[
    'module.exports=require('+JSON.stringify(helper)+');',
    'if(require.main===module&&!require("node:fs").existsSync(require("node:path").join(__dirname,"resume"))){',
    'console.error("sensitive provider output");process.exitCode=module.exports.ENGINE_TIMEOUT_EXIT;}'
  ].join('\n'));
  const installer=require(path.join(root,'prepare-agents.cjs'));
  const install=()=>installer.prepareAgents({...opts,ids:[ids[0]]});
  await assert.rejects(install(),e=>e.preparation?.reason==='agent_engine_timeout');
  const file=path.join(opts.userData,'agent-preparation-failure.json');
  const evidence=JSON.parse(await fs.readFile(file,'utf8'));
  assert.equal(evidence.reason,'agent_engine_timeout');
  assert.equal(evidence.stage,'registration');
  assert.doesNotMatch(JSON.stringify(evidence),/sensitive|provider|\.exe|\.vsix/);
  assert.match(format('he',installer.preparationMessageKey({preparation:evidence})),/בדיקת ההפעלה של Codex/);
  assert.deepEqual((await installer.planAgents(opts,ids[0])).foreground,[ids[0]]);
  await fs.writeFile(path.join(root,'resume'),'ok');
  await install();
  assert.deepEqual((await installer.planAgents(opts,ids[0])).foreground,[]);
  assert.equal(requests.length,1);
  assert.deepEqual(await installs(),[ids[0]]);
});

test('an interrupted version check is retried without accepting the registration or downloading and extracting again',async t=>{
  const {opts,requests,events,ids,installs}=await stagedFixture(t);
  const rows=JSON.parse(await fs.readFile(opts.catalog,'utf8'));
  rows[0].windowsEngineSha256='invalid';
  await fs.writeFile(opts.catalog,JSON.stringify(rows));
  await assert.rejects(planAgents(opts,ids[0]),/agent_catalog/);
  rows[0].windowsEngineSha256='a'.repeat(64);
  await fs.writeFile(opts.catalog,JSON.stringify(rows));
  const cached=path.join(opts.userData,'agent-cache',ids[0]);
  for(let i=1;i<=2;i++){
    await assert.rejects(prepareAgents({...opts,ids:[ids[0]]}),e=>e.preparation?.stage==='registration'&&e.message==='agent_registration');
    assert.deepEqual((await planAgents(opts,ids[0])).foreground,[ids[0]]);
    assert.equal(requests.length,1);
    assert.deepEqual(await installs(),[ids[0]]);
    assert.equal(events.filter(([name,step])=>name==='Codex'&&step==='verifying').length,i);
    assert.equal(events.some(([name,step])=>name==='Codex'&&step==='ready'),false);
    const files=await fs.readdir(cached);
    assert.ok(files.includes(ids[0]+'.vsix'));
    assert.equal(files.filter(file=>/^stage-[a-f0-9]{24}\.pending$/.test(file)).length,1);
  }
});

test('an existing install without a pending receipt takes the fast path and never starts the helper',async t=>{
  const {opts,requests,events,ids,installs}=await stagedFixture(t);
  await prepareAgents({...opts,ids:[ids[0]]});
  const rows=JSON.parse(await fs.readFile(opts.catalog,'utf8'));
  rows[0].windowsEngineSha256='a'.repeat(64);
  await fs.writeFile(opts.catalog,JSON.stringify(rows));
  const original=events.length;
  assert.deepEqual((await planAgents(opts,ids[0])).foreground,[]);
  await prepareAgents({...opts,ids:[ids[0]]});
  assert.equal(requests.length,1);
  assert.deepEqual(await installs(),[ids[0]]);
  assert.deepEqual(events.slice(original),[['Codex','ready'],['Codex','ready']]);
});

test('startup and Settings reject incomplete launch files, including a Claude bootstrap without its payload',async t=>{
  const {opts,ids,audio,requests,events,installs}=await stagedFixture(t);
  const [codex,claude]=ids, selected=[codex,claude], all=[...ids,audio];
  await prepareAgents({...opts,ids:all});
  const plan=()=>planAgents(opts,codex,selected);
  for(const [id,name] of [[codex,'out/extension.js'],[codex,'bin/windows-x86_64/codex.exe'],[audio,'out/extension.js'],
    [claude,'start.js'],[claude,'extension.js'],[claude,'resources/native-binary/claude.exe']]) {
    const file=path.join(opts.extensions,id,name);
    await fs.truncate(file);
    assert.deepEqual((await plan()).foreground,[id]);
    await fs.unlink(file);
    assert.deepEqual((await plan()).foreground,[id]);
    await fs.writeFile(file,'fixture');
  }
  const manifest=path.join(opts.extensions,audio,'package.json'), original=JSON.parse(await fs.readFile(manifest));
  const {main,...partial}=original;
  await fs.writeFile(manifest,JSON.stringify(partial));
  assert.deepEqual((await plan()).foreground,[audio]);
  await fs.writeFile(manifest,JSON.stringify(original));
  assert.deepEqual((await plan()).foreground,[]);
  assert.equal(requests.length,3);
  await fs.truncate(path.join(opts.extensions,codex,'bin/windows-x86_64/codex.exe'));
  events.length=0;
  await prepareAgents({...opts,ids:[codex,audio]});
  assert.equal(requests.length,4);
  assert.deepEqual((await installs()).slice(3),[codex]);
  const steps=events.filter(e=>e[0]==='Codex').map(e=>e[1]);
  assert.ok(steps.includes('installing')&&steps.indexOf('ready')>steps.indexOf('installing'));
});

test('temporary locks never trigger a download and do not persist a successful Settings choice',async t=>{
  const {opts,ids,audio,requests}=await stagedFixture(t);
  const [codex]=ids, wanted=[codex,audio], blocked=path.join(opts.extensions,audio,'out/extension.js');
  await prepareAgents({...opts,ids:wanted});
  const open=fs.open;
  let failures=1;
  t.mock.method(fs,'open',async(file,...args)=>{
    if(file===blocked&&failures>0){
      failures--;
      throw Object.assign(Error('private-lock'),{code:'EBUSY'});
    }
    return open(file,...args);
  });
  const plan=()=>planAgents(opts,codex,[codex]);
  assert.deepEqual((await plan()).foreground,[]);
  failures=Infinity;
  await assert.rejects(plan(),error=>/בשימוש/.test(preparationMessage(error)));
  const saved=[], {agentAdditions}=require('../access/agent-selection.cjs');
  const jobs=agentAdditions(()=>true,(ids,signal,report)=>prepareAgents({...opts,ids,signal,report}),
    id=>saved.push(id),()=>{},()=>assert.fail('Codex must not check Copilot'));
  async function add(){
    jobs.request('/agent-add/codex');
    for(let i=0;i<300;i++){
      const {stage}=jobs.request('/agent-check/codex');
      if (stage==='failed'||stage==='ready')return stage;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail('Settings did not finish');
  }
  assert.equal(await add(),'failed');
  assert.deepEqual(saved,[]);
  const evidence=JSON.parse(await fs.readFile(path.join(opts.userData,'agent-preparation-failure.json')));
  assert.equal(evidence.reason,'agent_file_busy');
  assert.doesNotMatch(preparationMessage({preparation:evidence}),/חיבור|private/);
  failures=0;
  assert.equal(await add(),'ready');
  assert.deepEqual(saved,[codex]);
  failures=Infinity;
  assert.equal(jobs.request('/agent-check/codex').stage,'ready','a poll never restarts the completed job');
  assert.equal(await add(),'failed','a new request from another window rechecks the files');
  assert.deepEqual(saved,[codex]);
  assert.equal(requests.length,2);
});

test('a window opened mid-update retries the registry and waits for a pending engine check offline',async t=>{
  const {opts,ids,events,requests}=await stagedFixture(t);
  const [codex]=ids;
  await prepareAgents({...opts,ids:[codex]});
  const catalog=JSON.parse(await fs.readFile(opts.catalog));
  catalog[0].windowsEngineSha256='a'.repeat(64);
  await fs.writeFile(opts.catalog,JSON.stringify(catalog));
  const pending=path.join(opts.userData,'agent-cache',codex,'stage-'+'b'.repeat(24)+'.pending');
  await fs.writeFile(pending,'EditorLM VSIX 1');
  const read=fs.readFile, registry=path.join(opts.extensions,'extensions.json');
  let reads=0;
  t.mock.method(fs,'readFile',async(file,...args)=>{
    if(file===registry&&++reads===1)return '[';
    return read(file,...args);
  });
  events.length=0;
  assert.deepEqual((await planAgents(opts,codex,[codex])).foreground,[codex,'openai.codex-audio']);
  assert.equal(reads,2);
  assert.deepEqual(events,[]);
  await fs.unlink(pending);
  assert.deepEqual((await planAgents(opts,codex,[codex])).foreground,['openai.codex-audio']);
  assert.deepEqual(events,[['Codex','ready']]);
  assert.equal(requests.length,1);
});

test('independent provider checks overlap but cannot report readiness until the last launch file is read',async t=>{
  const {opts,ids,audio,events,requests}=await stagedFixture(t);
  await prepareAgents({...opts,ids:[...ids,audio]});
  events.length=0;
  const open=fs.open, held=new Set();
  let release, reached, timer;
  const pending=new Promise(resolve=>{release=resolve;});
  const waiting=new Promise(resolve=>{reached=resolve;});
  t.mock.method(fs,'open',async(file,...args)=>{
    if (file.startsWith(opts.extensions+path.sep)) {
      held.add(path.relative(opts.extensions,file));
      if(held.size===6)reached();
      await pending;
    }
    return open(file,...args);
  });
  const plan=planAgents(opts,ids[0],ids);
  try {
    await Promise.race([waiting,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Checks did not overlap')),5000);
    })]);
    assert.deepEqual(events,[]);
    assert.equal(requests.length,3);
  } finally { clearTimeout(timer);release();await plan; }
  assert.deepEqual((await plan).foreground,[]);
  assert.deepEqual(events,[['Codex','ready'],['Claude Code','ready'],['Codex Audio','ready']]);
});

test('a missing entry cannot hide a concurrent sharing error or schedule a reinstall',async t=>{
  const {opts,ids,events,requests}=await stagedFixture(t);
  await prepareAgents({...opts,ids:[ids[0]]});
  events.length=0;
  await fs.unlink(path.join(opts.extensions,ids[0],'out/extension.js'));
  const open=fs.open;
  let attempts=0;
  t.mock.method(fs,'open',async(file,...args)=>{
    if(path.basename(file)==='codex.exe'){
      attempts++;
      throw Object.assign(Error('File locked'),{code:'EBUSY'});
    }
    return open(file,...args);
  });
  await assert.rejects(planAgents(opts,ids[0],[ids[0]]),{code:'EBUSY'});
  assert.equal(attempts,2);
  assert.deepEqual(events,[]);
  assert.equal(requests.length,1);
});

test('a directory, a substituted junction or an escaping main path cannot attest to a working extension',async t=>{
  const {opts,ids,requests}=await stagedFixture(t);
  const [codex]=ids, folder=path.join(opts.extensions,codex);
  await prepareAgents({...opts,ids:[codex]});
  const plan=()=>planAgents(opts,codex,[codex]);
  const file=path.join(folder,'out/extension.js'), renamed=path.join(folder,'out/other.js');
  await fs.rename(file,renamed);await fs.mkdir(file);
  await assert.rejects(plan(),/agent_registration/);
  await fs.rmdir(file);await fs.rename(renamed,file);
  const manifest=path.join(folder,'package.json'), previous=JSON.parse(await fs.readFile(manifest));
  await fs.writeFile(manifest,JSON.stringify({...previous,main:'../'+codex+'/out/extension.js'}));
  await assert.rejects(plan(),/agent_registration/);
  await fs.writeFile(manifest,JSON.stringify(previous));
  const bin=path.join(folder,'bin'), other=path.join(opts.appRoot,'unrelated');
  await fs.rename(bin,other);
  await fs.symlink(other,bin,process.platform==='win32'?'junction':'dir');
  await assert.rejects(plan(),/agent_registration/);
  await assert.rejects(prepareAgents({...opts,ids:[codex]}),/agent_registration/);
  assert.equal(requests.length,1);
  assert.equal(await fs.readFile(path.join(other,'windows-x86_64/codex.exe'),'utf8'),'test fixture');
});

test('a selected Mac installs and repairs only the audio dependency declared by the registered Codex manifest', async t=>{
  const {opts,ids,audio,requests,installs,events}=await stagedFixture(t,'macos',['OpenAI.codex-audio']);
  const [codex,claude]=ids;
  opts.selected=[codex];
  const plan=()=>planAgents(opts,claude,opts.selected);
  assert.deepEqual(await plan(),{first:codex,foreground:[codex],deferred:[]});
  await prepareAgents({...opts,ids:[codex]});
  assert.deepEqual(await installs(),[codex,audio]);
  assert.deepEqual(events.filter(([,step])=>step==='required'),[['Codex Audio','required']]);
  assert.deepEqual((await plan()).foreground,[]);
  await fs.unlink(path.join(opts.extensions,audio,'out','extension.js'));
  assert.deepEqual((await plan()).foreground,[audio]);
  await prepareAgents({...opts,ids:[audio]});
  assert.deepEqual(await installs(),[codex,audio,audio]);
  assert.equal(requests.length,3);
});

test('Mac Settings adds Codex once without optional audio and ignores previous nonselected installations',async t=>{
  const {opts,ids,audio,requests,installs}=await stagedFixture(t,'macos');
  const [codex,claude]=ids;
  const legacy=await planAgents(opts,claude,undefined);
  assert.deepEqual(legacy,{first:claude,foreground:[claude],deferred:[codex,audio]});
  await prepareAgents({...opts,ids:[claude]});
  opts.selected=[claude];
  const remembered=[];
  const {agentAdditions}=require('../access/agent-selection.cjs');
  const jobs=agentAdditions(()=>true,(ids,signal,report)=>prepareAgents({...opts,ids,signal,report}),
    id=>remembered.push(id),()=>assert.fail('unexpected failure'),()=>assert.fail('unexpected Copilot check'));
  assert.equal(jobs.request('/agent-add/codex').stage,'waiting');
  for(let i=0;i<500 && !remembered.length;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual(remembered,[codex]);
  assert.deepEqual(await installs(),[claude,codex]);
  assert.equal(requests.length,2);
  // Simulate an optional package left by a previous installation.
  await prepareAgents({...opts,ids:[audio]});
  // Neither a missing launch file nor a broken optional manifest can block open.
  await fs.unlink(path.join(opts.extensions,claude,'start.js'));
  await fs.writeFile(path.join(opts.extensions,audio,'package.json'),'invalid');
  assert.deepEqual(await planAgents(opts,claude,[codex]),{first:codex,foreground:[],deferred:[]});
  assert.equal(requests.length,3);
});

test('the macOS catalog checks the Apple Silicon binaries instead of accepting Windows launch files',async t=>{
  const {opts,ids,audio,requests}=await stagedFixture(t);
  await prepareAgents({...opts,ids:[...ids,audio]});
  const catalog=JSON.parse(await fs.readFile(opts.catalog));
  await fs.writeFile(opts.catalog,JSON.stringify(catalog.map(row=>({...row,macos:row.windows}))));
  const plan=()=>planAgents({...opts,platform:'macos'},ids[0],ids);
  assert.deepEqual((await plan()).foreground,ids);
  const codex=path.join(opts.extensions,ids[0],'bin/macos-aarch64/codex');
  await fs.mkdir(path.dirname(codex));
  await fs.writeFile(codex,'fixture');
  await fs.writeFile(path.join(opts.extensions,ids[1],'resources/native-binary/claude'),'fixture');
  assert.deepEqual((await plan()).foreground,[]);
  assert.equal(requests.length,3);
});

test('Copilot alone ignores an unrelated broken registry and still authenticates the catalog',async t=>{
  const {opts,requests,ids}=await stagedFixture(t);
  const copilot='github.copilot-chat', registry=path.join(opts.extensions,'extensions.json');
  const plan=()=>planAgents(opts,copilot,[copilot]), prepare=()=>prepareAgents({...opts,ids:[]});
  await fs.writeFile(registry,'[{');
  assert.deepEqual(await plan(),{first:copilot,foreground:[],deferred:[]});
  await prepare();
  const read=fs.readFile;
  t.mock.method(fs,'readFile',async(file,...args)=>{
    if(file===registry)throw Object.assign(Error('locked'),{code:'EBUSY'});
    return read(file,...args);
  });
  await plan();await prepare();
  await assert.rejects(planAgents(opts,copilot,[copilot,ids[0]]),{code:'EBUSY'});
  await fs.writeFile(opts.catalog,'[]');
  await assert.rejects(plan(),/agent_catalog/);
  await assert.rejects(prepare(),/agent_catalog/);
  assert.deepEqual(requests,[]);
});

test('only an intact, pinned built-in is available, and its failure cannot block a different explicit choice',async t=>{
  const {opts,requests}=await stagedFixture(t);
  const {bundledCopilotVersion}=require('../access/prepare-agents.cjs');
  const base=path.join(opts.extensions,'copilot'), entry=path.join(base,'dist','extension.js');
  const metadata=path.join(base,'package.json'), pin=path.join(opts.appRoot,'bundled-copilot.json');
  const version='0.71.0', manifest={publisher:'GitHub',name:'copilot-chat',version,main:'./dist/extension.js'};
  const check=(required=true,snapshot)=>bundledCopilotVersion(opts.appRoot,opts.appRoot,snapshot,required);
  const rejected=async(reason='bundled_copilot_missing')=>{
    await assert.rejects(check(),{message:reason});
    assert.equal(await check(false),undefined);
  };
  await fs.mkdir(path.dirname(entry),{recursive:true});
  await fs.writeFile(pin,JSON.stringify({version}));
  await fs.writeFile(metadata,JSON.stringify(manifest));
  await rejected();
  await fs.mkdir(entry);await rejected();await fs.rmdir(entry);
  await fs.writeFile(entry,'');await rejected();
  await fs.writeFile(entry,'fixture');
  assert.equal(await check(),version);
  for(const main of [undefined,'./other.js','../extension.js']){
    await fs.writeFile(metadata,JSON.stringify({...manifest,main}));await rejected();
  }
  await fs.writeFile(metadata,JSON.stringify({...manifest,main:'./dist/extension'}));
  assert.equal(await check(),version);
  const shadow=path.join(base,'dist','extension');
  await fs.writeFile(shadow,'other');await rejected();await fs.unlink(shadow);
  const open=fs.open;
  const busy=t.mock.method(fs,'open',async(file,...args)=>{
    if(file===entry)throw Object.assign(Error('locked'),{code:'EBUSY'});
    return open(file,...args);
  });
  await rejected('locked');busy.mock.restore();
  await fs.writeFile(pin,JSON.stringify({version:'0.71.1'}));await rejected();
  await fs.writeFile(pin,JSON.stringify({version}));
  await fs.writeFile(metadata,JSON.stringify({...manifest,publisher:'other'}));await rejected();
  await fs.writeFile(metadata,JSON.stringify(manifest));
  const snapshot=path.join(opts.appRoot,'snapshot'),other=path.join(opts.appRoot,'other');
  for(const [folder,source] of [[snapshot,base],[other,path.dirname(entry)]]){
    await fs.mkdir(folder);
    await fs.symlink(source,path.join(folder,'copilot'),process.platform==='win32'?'junction':'dir');
  }
  assert.equal(await check(true,snapshot),version);
  await assert.rejects(check(true,other),/bundled_copilot_missing/);
  assert.deepEqual(requests,[]);
});

test('persistent malformed registration metadata explains the local problem without disclosing it',async t=>{
  const {opts,requests,ids}=await stagedFixture(t);
  const [codex,claude]=ids;
  await prepareAgents({...opts,ids});
  await fs.writeFile(path.join(opts.extensions,codex,'package.json'),'{private-name');
  await assert.rejects(planAgents(opts,codex,[codex]),error=>{
    assert.match(preparationMessage(error),/קובץ התיאור/);
    assert.doesNotMatch(preparationMessage(error),/private-name|אינטרנט/);
    return true;
  });
  await assert.rejects(prepareAgents({...opts,ids:[codex]}),/agent_manifest_invalid/);
  assert.deepEqual((await planAgents(opts,claude,[claude])).foreground,[]);
  await fs.writeFile(path.join(opts.extensions,'extensions.json'),'[');
  await assert.rejects(planAgents(opts,claude,[claude]),error=>/רשימת הסוכנים/.test(preparationMessage(error)));
  assert.equal(requests.length,2);
});

test('a chosen assistant opens alone, then one writer registers other packages without a second API request',async t=>{
  const {opts,requests,audio,ids,installs}=await stagedFixture(t);
  for(const first of [...ids,'github.copilot-chat']) {
    const p=await planAgents(opts,first);
    assert.deepEqual(p.foreground,ids.filter(id=>id===first));
    assert.deepEqual(p.deferred,[...ids.filter(id=>id!==first),audio]);
  }
  assert.equal(requests.length,0);
  const p=await planAgents(opts,ids[1]);
  await prepareAgents({...opts,ids:p.foreground});
  assert.deepEqual(await installs(),[ids[1]]);
  const queue=backgroundAgents(opts,p.deferred,()=>assert.fail('background failure'));
  assert.ok(queue.status().every(row=>row.phase==='queued'));
  const a=queue.start(); assert.equal(a,queue.start()); await a;
  assert.deepEqual(await installs(),[ids[1],ids[0],audio]);
  assert.ok(queue.status().every(row=>row.phase==='ready'));
  const next=await planAgents(opts,ids[1]);
  assert.deepEqual(next,{first:ids[1],foreground:[],deferred:[]});
  await queue.start(); assert.equal(requests.length,3);
});

test('renewal waits for the cancelled background writer before continuing a partially prepared installation',async t=>{
  const {opts,ids,installs}=await stagedFixture(t);
  let aborting=false;
  const {promise:started,resolve}=Promise.withResolvers();
  global.fetch.mock.mockImplementationOnce(async (_url,{signal}) => {
    resolve();
    await new Promise(done=>signal.addEventListener('abort',done,{once:true}));
    aborting=true;
    throw signal.reason;
  });
  const queue=backgroundAgents(opts,ids,()=>assert.fail('lease pause is not a preparation failure'));
  const first=queue.start();
  await started;
  queue.pause();
  assert.ok(queue.status().every(row=>row.phase==='queued'));
  await Promise.all([first,queue.start(),queue.start()]);
  assert.ok(aborting);
  assert.deepEqual(await installs(),ids);
  assert.ok(queue.status().every(row=>row.phase==='ready'));
});

test('interrupted extraction keeps the verified package, rehashes it, and removes it only after registration',async t=>{
  const {opts,requests,events,fail,ids}=await stagedFixture(t);
  const run=()=>prepareAgents({...opts,ids:[ids[0]]});
  const file=path.join(opts.userData,'agent-cache',ids[0],ids[0]+'.vsix');
  await fs.writeFile(fail,'1');
  await assert.rejects(run(),/agent_install_exit/);
  assert.ok(events.some(e=>e[1]==='extracting' && e[2]===11544));
  assert.equal(await fs.readFile(file,'utf8'),'VSIX test content');
  assert.deepEqual(await fs.readdir(opts.extensions),[]);
  assert.deepEqual(await fs.readdir(path.dirname(file)),[path.basename(file)]);
  await assert.rejects(run(),/agent_install_exit/);
  assert.equal(requests.length,1);
  await fs.writeFile(file,'VSIX test contenX');
  await fs.unlink(fail);
  await run();
  assert.equal(requests.length,2);
  assert.ok(events.some(e=>e[1]==='verifying'));
  assert.equal(events.at(-1)[1],'ready');
  await assert.rejects(fs.access(file),{code:'ENOENT'});
});

test('after shutdown, recover only a stopped CLI with a matching private extraction ticket',async t=>{
  const {opts,ids,requests}=await stagedFixture(t);
  const folder=path.join(opts.userData,'agent-cache',ids[0]);
  await fs.mkdir(folder,{recursive:true});
  const token='a'.repeat(24);
  const pid=await new Promise((resolve,reject)=>{
    const child=require('node:child_process').execFile(process.execPath,['-e',''],{windowsHide:true},error=>error?reject(error):resolve(child.pid));
  });
  const receipt=path.join(folder,'stage-'+token+'.pending');
  await fs.writeFile(receipt,'EditorLM VSIX 1');
  const own=path.join(opts.extensions,'.elm-'+token+'-'+pid);
  const unrelated=path.join(opts.extensions,'.elm-'+'b'.repeat(24)+'-'+pid);
  const foreign=path.join(opts.extensions,'.temporary');
  for(const dir of [own,unrelated,foreign]) {
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir,'keep'),'fixture');
  }
  await prepareAgents({...opts,ids:[ids[0]]});
  await assert.rejects(fs.access(own),{code:'ENOENT'});
  await assert.rejects(fs.access(receipt),{code:'ENOENT'});
  for(const dir of [unrelated,foreign]) assert.equal(await fs.readFile(path.join(dir,'keep'),'utf8'),'fixture');
  assert.equal(requests.length,1);
});

test('never follow a staged directory link or collect a running process, even with a ticket',async t=>{
  const {opts,ids,requests}=await stagedFixture(t);
  const folder=path.join(opts.userData,'agent-cache',ids[0]);
  await fs.mkdir(folder,{recursive:true});
  const token='c'.repeat(24), receipt=path.join(folder,'stage-'+token+'.pending');
  await fs.writeFile(receipt,'EditorLM VSIX 1');
  const own=path.join(opts.extensions,'.elm-'+token+'-'+process.pid);
  const other=path.join(opts.appRoot,'external');
  await fs.mkdir(other);
  await fs.writeFile(path.join(other,'keep'),'fixture');
  await fs.symlink(other,own,process.platform==='win32'?'junction':'dir');
  const run=()=>prepareAgents({...opts,ids:[ids[0]]});
  await assert.rejects(run(),/agent_write_denied/);
  assert.equal(await fs.readFile(path.join(other,'keep'),'utf8'),'fixture');
  await fs.unlink(own);
  await fs.mkdir(own);
  await fs.writeFile(path.join(own,'in-flight'),'fixture');
  await assert.rejects(run(),/agent_install_exit/);
  assert.equal(await fs.readFile(path.join(own,'in-flight'),'utf8'),'fixture');
  assert.equal(requests.length,1);
  assert.equal(await fs.readFile(receipt,'utf8'),'EditorLM VSIX 1');
});

test('a failed voice install is independently retryable and does not reinstall Codex or Claude',async t=>{
  const {opts,requests,fail,ids,audio,installs}=await stagedFixture(t);
  await prepareAgents(opts);
  const {foreground,deferred}=await planAgents(opts,ids[0]);
  assert.deepEqual(foreground,[]); assert.deepEqual(deferred,[audio]);
  let failures=0;
  const queue=backgroundAgents(opts,deferred,()=>failures++);
  await fs.writeFile(fail,'1'); await queue.start();
  assert.equal(queue.status()[0].phase,'failed');assert.equal(failures,1);
  await fs.unlink(fail);await queue.start();
  assert.equal(queue.status()[0].phase,'ready');
  assert.equal(requests.length,3);
  assert.match(requests.at(-1),/\/openai\/codex-audio\/[\d.]+\/file\/openai\.codex-audio-[\d.]+\.vsix$/);
  assert.deepEqual((await installs()).slice(2),[audio,audio]);
  await fs.unlink(path.join(opts.extensions,ids[1],'extension.js'));
  assert.deepEqual((await planAgents(opts,ids[0])).foreground,[ids[1]],'a broken existing provider requires repair before opening');
});

test('local storage failures are actionable even before download and diagnostics cannot mask them', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-storage-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const catalog=path.join(root,'agents.json'), userData=path.join(root,'profile');
  await fs.writeFile(catalog,JSON.stringify(['openai.chatgpt','anthropic.claude-code'].map(id=>({id,version:'1.0.0',windows:'a'.repeat(64)}))));
  const opts={catalog,platform:'windows',extensions:path.join(root,'extensions'),userData,report(){}};
  const network=t.mock.method(global,'fetch',async()=>{throw Error('unexpected request');});
  for (const [code,reason,message] of [['ENOSPC','agent_disk_full',/מקום/], ['EDQUOT','agent_disk_full',/מקום/],
    ['EPERM','agent_write_denied',/הרשא/],['EACCES','agent_write_denied',/הרשא/],['EROFS','agent_write_denied',/הרשא/]]) {
    const method=code==='ENOSPC'?'mkdtemp':'open';
    const fail=async()=>{throw Object.assign(Error('private-path-and-personal-info'),{code});};
    const local=t.mock.method(fs,method,fail);
    const diagnostics=t.mock.method(fs,'mkdir',fail);
    try {
      await assert.rejects(prepareAgents(opts),error=>{
        assert.equal(error.preparation?.reason,reason);
        assert.equal(error.preparation.stage,'download');
        assert.match(preparationMessage(error),message);
        assert.doesNotMatch(preparationMessage(error),/חיבור|private|personal/);
        assert.doesNotMatch(JSON.stringify(error.preparation),/private|personal/);
        return true;
      });
    } finally { diagnostics.mock.restore(); local.mock.restore(); }
  }
  assert.equal(network.mock.callCount(),0);
});

test('preparation guidance separates store, connection, integrity and installation failures', () => {
  for (const [reason,pattern] of [['agent_checksum',/אימות/],['agent_size',/אימות/],['agent_store',/חנות/],
    ['agent_registration',/התקנ/],['agent_install_exit',/התקנ/],['agent_install_timeout',/זמן/],
    ['agent_download_network',/חיבור/],['agent_download_timeout',/חיבור/]]) {
    assert.match(preparationMessage({preparation:{reason}}),pattern);
  }
  assert.doesNotMatch(preparationMessage(Error('private-output')),/private-output/);
});

test('agent download resumes only the exact remaining bytes, accepts a fresh 200 and verifies the combined digest', async t => {
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-provider-retry-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const original = Buffer.from('abcdefgh');
  const id='openai.chatgpt';
  const agent={id,version:'1.2.3',windows:createHash('sha256').update(original).digest('hex')};
  const requests=new Map();
  // Parallel transfers must retain independent files and digests.
  t.mock.method(global,'fetch',async (url,{headers})=>{
    const mode=url.split('/')[6];
    const visits=(requests.get(mode)||0)+1;
    requests.set(mode,visits);
    if (visits===1) {
      assert.equal(headers.Range,undefined);
      return new Response(original.subarray(0,3),{headers:{'Content-Length':'8'}});
    }
    assert.equal(headers.Range,'bytes=3-');
    if (mode==='full') return new Response(original,{headers:{'Content-Length':'8'}});
    return new Response(mode==='corrupt'?'12345':'defgh',{status:206,headers:{
      'Content-Length':'5','Content-Range':mode==='wrong'?'bytes 2-6/8':'bytes 3-7/8'}});
  });
  const run=async (target,error)=>{
    const file=path.join(folder,target+'.vsix'),events=[];
    const result = downloadAgent({id,agent,target,file,platform:'windows',report:(_,step,n)=>events.push([step,n])});
    if (error) await assert.rejects(result,error);
    else {
      await result;
      assert.deepEqual(await fs.readFile(file),original);
    }
    assert.equal(requests.get(target),2);
    assert.deepEqual(events.filter(e=>e[0]==='retrying'),[['retrying',3]]);
  };
  await Promise.all([run('resume'),run('full'),run('wrong',/agent_size/),run('corrupt',/agent_checksum/)]);
});

test('desktop retry paste can only target a focused Codex webview', () => {
  const anchor = 'e8e(XW,s=>s.paste());';
  const source = require('node:child_process').execFileSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-B', '-c', 'from build_gate import configure_codex_draft_paste as patch; import sys; print(patch(sys.argv[1]))', anchor],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  let handler;
  require('node:vm').runInNewContext(source.slice(anchor.length), { gh: Symbol(), Ke: {
    registerCommand(id, callback) { assert.equal(id, '_editorlm.pasteCodexDraft'); handler = callback; },
  } });
  let calls = 0;
  const view = { extension: { id: { value: 'openai.chatgpt' } }, isFocused: true, paste() { calls++; } };
  const run = activeWebview => handler({ get: () => ({ activeWebview }) });
  assert.equal(run(undefined), false);
  assert.equal(run({ ...view, isFocused: false }), false);
  assert.equal(run({ ...view, extension: { id: { value: 'another.extension' } } }), false);
  assert.equal(run(view), true);
  assert.equal(calls, 1);
});

test('Copilot account prompt respects the chosen model, account, session and pending dialog', async () => {
  const source = await fs.readFile(path.join(__dirname, '../workbench-copilot-signin.js'), 'utf8');
  const prompt = require('node:vm').runInNewContext('(' + source + ')');
  let signedOut = true, canSignUp = false, vendor, resolveDialog;
  const commands = [];
  const widget = {
    viewModel:{sessionResource:{scheme:'vscode-chat-session'}}, viewOptions:{},
    input:{selectedLanguageModel:{get:()=>vendor && {metadata:{vendor}}}},
    chatEntitlementService:{sentiment:{}},
    contextKeyService:{getContextKeyValue:key=>({chatEntitlementSignedOut:signedOut,chatPlanCanSignUp:canSignUp})[key]},
    commandService:{executeCommand:id=>{commands.push(id);return new Promise(resolve=>{resolveDialog=resolve;});}}
  };
  const first = prompt(widget), repeated = prompt(widget);
  assert.deepEqual(commands, ['workbench.action.chat.triggerSetupForceSignIn']);
  resolveDialog(false);
  assert.equal(await first, true);
  assert.equal(await repeated, true);
  vendor = 'ollama';
  assert.equal(await prompt(widget), false);
  vendor = 'copilot';
  signedOut = false;
  assert.equal(await prompt(widget), false);
  canSignUp = true;
  const registration = prompt(widget);
  assert.equal(commands.at(-1), 'workbench.action.chat.triggerSetup');
  resolveDialog(true);
  assert.equal(await registration, true);
  widget.chatEntitlementService.sentiment.disabledInWorkspace = true;
  assert.equal(await prompt(widget), false);
  widget.chatEntitlementService.sentiment = {};
  widget.viewModel.sessionResource.scheme = 'another-agent';
  assert.equal(await prompt(widget), false);
  assert.equal(commands.length, 2);
});

test('only a usable, bundled, globally disabled Copilot is offered for first-use sign-in', async () => {
  const source = await fs.readFile(path.join(__dirname, '../workbench-copilot-availability.js'), 'utf8');
  const available = require('node:vm').runInNewContext('(' + source + ')');
  let state = 10, changeable = true, signedOut = true;
  const local = {isValid:true, isBuiltin:true, manifest:{version:'0.71.0'}};
  const workbench = {
    environmentService:{}, configurationService:{getValue:()=>false}, contextKeyService:{getContextKeyValue:()=>signedOut},
    extensionsWorkbenchService:{queryLocal:async()=>{}, local:[{identifier:{id:'GitHub.copilot-chat'},local}]},
    extensionEnablementService:{getEnablementState:()=>state, canChangeEnablement:()=>changeable}
  };
  assert.equal(await available(workbench), '0.71.0');
  for (const disabled of [0, 2, 4, 6, 7, 11]) {
    state = disabled;
    assert.equal(await available(workbench), undefined);
  }
  state = 10;
  changeable = false;
  assert.equal(await available(workbench), undefined);
  changeable = true;
  signedOut = false;
  assert.equal(await available(workbench), undefined);
  signedOut = true;
  local.isBuiltin = false;
  assert.equal(await available(workbench), undefined);
});

test('a failed provider blocks completion, retry keeps the completed provider and repeat launch needs no download', async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-preparation-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const bytes=Buffer.from('private test fixture'), hash=createHash('sha256').update(bytes).digest('hex');
  const opts={appRoot:root,executable:process.execPath,extensions:path.join(root,'extensions'),userData:path.join(root,'profile'),catalog:path.join(root,'agents.json'),platform:'windows',report(){}};
  await fs.mkdir(path.join(root,'out')); await fs.mkdir(opts.extensions);
  const ids=['openai.chatgpt','anthropic.claude-code'];
  await fs.writeFile(opts.catalog,JSON.stringify(ids.map(id=>({id,version:'1.2.3',windows:hash}))));
  await fs.writeFile(path.join(root,'out','cli.js'), `
    const fs=require('node:fs'),p=require('node:path'),a=process.argv;
    const dir=a[a.indexOf('--extensions-dir')+1],id=p.basename(a[a.indexOf('--install-extension')+1],'.vsix');
    const recordsFile=p.join(dir,'extensions.json'); const rows=fs.existsSync(recordsFile)?JSON.parse(fs.readFileSync(recordsFile)):[];
    ${fixtureWriter}
    for (const name of id==='openai.chatgpt'?[id,'openai.codex-audio']:[id]) {
      registerFiles(dir,name);
      rows.push({identifier:{id:name},relativeLocation:name,version:'1.2.3'});
    }fs.writeFileSync(recordsFile,JSON.stringify(rows));`);
  let fail=true,requests=[],interrupted=false;
  t.mock.method(global,'fetch',async url=>{
    const id=ids.find(id=>url.includes('/'+id+'-'));requests.push(id);
    if(id===ids[0] && !interrupted) {interrupted=true;throw Error('Synthetic connection reset');}
    return new Response(fail && id===ids[1]?Buffer.from('corrupt'):bytes);
  });
  await assert.rejects(prepareAgents(opts),/agent_checksum/);
  assert.equal(requests.filter(id=>id===ids[0]).length,2);
  assert.equal(requests.filter(id=>id===ids[1]).length,1);
  fail=false; await prepareAgents(opts); await prepareAgents(opts);
  assert.deepEqual(requests.slice(3),[ids[1]]);
});


test('CLI failures retain safe stage evidence without provider output or local secrets', async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-failed-agent-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const bytes=Buffer.from('verified fixture'), hash=createHash('sha256').update(bytes).digest('hex');
  const opts={appRoot:root,executable:process.execPath,extensions:path.join(root,'extensions'),userData:path.join(root,'profile'),catalog:path.join(root,'agents.json'),platform:'windows',report(){}};
  await fs.mkdir(path.join(root,'out'));
  await fs.writeFile(opts.catalog,JSON.stringify(['openai.chatgpt','anthropic.claude-code'].map(id=>({id,version:'1.2.3',windows:hash}))));
  await fs.writeFile(path.join(root,'out','cli.js'), 'console.error("private-token-and-provider-output");process.exit(1);');
  t.mock.method(global,'fetch',async()=>new Response(bytes));
  await assert.rejects(prepareAgents(opts),error=>error.preparation?.reason==='agent_install_exit');
  const saved=await fs.readFile(path.join(opts.userData,'agent-preparation-failure.json'),'utf8');
  const failure=JSON.parse(saved);
  assert.equal(failure.agent,'openai.chatgpt');assert.equal(failure.stage,'install');
  assert.equal(failure.reason,'agent_install_exit');assert.ok(failure.elapsedMs>=0);
  assert.ok(!saved.includes(root));assert.ok(!saved.includes('private-token'));
});
