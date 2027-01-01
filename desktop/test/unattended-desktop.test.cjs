'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  checkedHost, release, verifySource, summarize, registration, registrationEvidence, gateSteps, installSteps, validatePair
} = require('./unattended-desktop.cjs');
const source = '1'.repeat(40), revision = '2'.repeat(40);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'qa-fixture-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function candidate(dir, version) {
  const name = 'EditorLM-Setup-' + version + '.exe', packageName = 'editorlm-' + version + '.vsix';
  const root = path.join(dir,version + '-' + source.slice(0,8));
  for (const folder of ['receipts','windows','shared']) fs.mkdirSync(path.join(root,folder),{recursive:true});
  const exe = path.join(root,'windows',name), vsix = path.join(root,'shared',packageName);
  fs.writeFileSync(exe,name); fs.writeFileSync(vsix,packageName);
  const record = {version,platform:'windows',sourceCommit:source,
    artifacts:{[name]:{sha256:hash(name), bytes:name.length}}};
  const azure = JSON.stringify({...record, vsixSha256:hash(packageName)});
  const github = JSON.stringify({...record, container:'desktop-internal-builds',prefix:version + '/windows/' + source});
  const proof = {
    source,version,status:'completed',conclusion:'success',localWindowsSha256:hash(name),vsixBytes:packageName.length,
    windows:{...record, vsixSha256:hash(packageName),ghReceiptSha256:hash(github),receipt:{sha256:hash(azure)}},
    macos:{vsixSha256:hash(packageName)},
    cleanWindows:{success:true,locked:true,version,checksum:hash(name).toUpperCase()}
  };
  const evidence = n => path.join(root,'receipts',n+'.json');
  fs.writeFileSync(evidence('windows-azure-candidate-receipt'),azure);
  fs.writeFileSync(evidence('windows-github-storage-receipt'),github);
  fs.writeFileSync(evidence('release-verified-primary'),JSON.stringify(proof));
  return {exe,vsix,evidence,proof};
}

test('bind each native pair to its own VSIX and match both EXEs, including a same-size change', t => {
  const dir = tmp(t), a = candidate(dir,'2.7.65'), b = candidate(dir,'2.7.60065');
  const before = release(dir,'2.7.65'), after = release(dir,'2.7.60065');
  assert.equal(before.source,after.source);
  assert.notEqual(before.vsixSha256,after.vsixSha256);
  fs.copyFileSync(a.vsix,b.vsix);
  assert.throws(() => release(dir,'2.7.60065'),/content-mismatch/);
  fs.writeFileSync(a.exe,Buffer.alloc(fs.statSync(a.exe).size));
  assert.throws(() => release(dir,'2.7.65'),/content-mismatch/);
});

test('reject plausible changes to a sealed report even when a second digest is supplied', t => {
  const {host} = pair();
  host.inputs.agents = '2.7.65-1234abcd';
  const dir = tmp(t), file = path.join(dir,'host.json');
  const original = JSON.stringify(host);
  const approved = hash(original);
  const read = pin => checkedHost(file,pin,revision,(received,mode) => {
    assert.equal(received,revision);
    assert.equal(mode,'offline');
    return structuredClone(host.inputs);
  });
  fs.writeFileSync(file,original);
  assert.deepEqual(read(approved),host);
  for (const change of [
    r => {r.before.vsixSha256 = hash('alternative-base');},
    r => {r.after.vsixSha256 = hash('alternative-target');},
    r => {r.after.sha256 = hash('alternative-installer');}, r => {r.after.bytes++;},
    r => {r.before.source = revision;}, r => {r.agents = '2.7.65-abcdef00';},
    r => {r.after.version = '2.7.60066';}, r => {r.extra = true;}
  ]) {
    const fake = structuredClone(host);
    change(fake.inputs);
    const bytes = JSON.stringify(fake);
    fs.writeFileSync(file,bytes);
    assert.throws(()=>read(approved),/host-record-changed/);
    assert.throws(()=>read(hash(bytes)),/inputs-changed/);
  }
});

test('a second candidate or a second verification report is ambiguous, regardless of timestamps', t => {
  const dir = tmp(t), {evidence} = candidate(dir,'2.7.65');
  fs.copyFileSync(evidence('release-verified-primary'),evidence('release-verified-secondary'));
  assert.throws(() => release(dir,'2.7.65'),/ambiguous-release-proof/);
  fs.mkdirSync(path.join(dir,'2.7.65-abcdef00'));
  assert.throws(() => release(dir,'2.7.65'),/ambiguous-candidate/);
});

test('do not use a receipt with a replaced source, different Mac input or failed clean install', t => {
  const dir = tmp(t), {evidence,proof} = candidate(dir,'2.7.65');
  for (const bad of [{source:revision},{macos:{vsixSha256:hash('other')}},{cleanWindows:{success:false}}]) {
    fs.writeFileSync(evidence('release-verified-primary'),JSON.stringify({...proof,...bad}));
    assert.throws(() => release(dir,'2.7.65'),/mismatch|invalid/);
  }
  fs.writeFileSync(evidence('release-verified-primary'),JSON.stringify(proof));
  fs.appendFileSync(evidence('windows-azure-candidate-receipt'),' ');
  assert.throws(() => release(dir,'2.7.65'),/receipt-changed/);
});

test('allow committed QA changes, reject unrelated history, product changes and dirty Offline sources', () => {
  const git = ({history='',untracked='',staged='',working='',ancestor=source} = {}) => args => {
    if (args[0] === 'diff') return args.includes(source) ? history : args.includes('--cached') ? staged : working;
    return {'rev-parse':revision,'merge-base':ancestor,'ls-files':untracked}[args[0]];
  };
  const history = 'desktop/test/windows-update-lab.cjs\0scripts/test-desktop-registration-qa-wsl.py\0' +
    'desktop/test/Windows-UpdateLabGuest.ps1\0scripts/Test-DesktopUnattended.ps1\0';
  verifySource(source,revision,git({history}));
  verifySource(source,revision,git({history:history+'scripts/test-desktop-registration-form.cjs\0scripts/test-desktop-registration-form.py\0'}));
  assert.throws(()=>verifySource(source,revision,git({history:history+'scripts/test-desktop-registration-form.js\0'})),/product-change/);
  for (const kind of ['staged','working','untracked']) {
    assert.throws(() => verifySource(source,revision,git({[kind]:history})),/uncommitted-tests/);
    verifySource(source,revision,git({[kind]:history}),false);
    assert.throws(() => verifySource(source,revision,git({[kind]:'src/main.ts\0'}),false),/product-change/);
  }
  assert.throws(() => verifySource(source,revision,git({history:history+'desktop/access/gate.cjs\0'})),/product-change/);
  assert.throws(() => verifySource(source,revision,git({ancestor:revision})),/source-history/);
});

test('reject imported checkboxes, stale registration runs and a database left behind', t => {
  const dir = tmp(t), file = path.join(dir,'registration-evidence.json');
  const runId = path.basename(path.dirname(dir)) + '/' + path.basename(dir);
  const auth = {runId,revision,cleanSource:true,result:'passed',localAuthChecks:4,serviceTests:12,
    localMail:true,httpForms:true,browserUi:false,nativeCallbackDispatch:false,realWindowsInstaller:false,
    disposableDatabaseRemoved:true,trialMonths:1,trialAssignments:1,initialCredits:200,repeatedLoginCredits:200};
  for (const bad of [{runId:'unrelated'},{revision:source},{cleanSource:false},{serviceTests:0},
    {disposableDatabaseRemoved:false},{repeatedLoginCredits:400}]) {
    fs.writeFileSync(file,JSON.stringify({...auth,...bad}));
    assert.throws(() => registrationEvidence(dir,revision),/incomplete-registration-evidence/);
  }
  fs.writeFileSync(file,JSON.stringify(auth));
  assert.throws(() => registrationEvidence(dir,revision),/incomplete-registration-evidence/);
  fs.writeFileSync(path.join(dir,'registration-contract.json'),JSON.stringify({registration:true}));
  assert.throws(() => registration(dir,revision,'offline'),/no-external-proofs/);
});

test('recalculate the registration contract from the named cases and measured responses', t => {
  const {authNames,required,proof} = require('../../scripts/test-desktop-registration-qa.cjs');
  const dir = tmp(t), file = path.join(dir,'registration-evidence.json');
  const serviceCases = Object.keys(required).flatMap(module => {
    const file = path.resolve(__dirname,'../../gateway/account-service',module+'.py');
    return [...fs.readFileSync(file,'utf8').matchAll(/^    def (test_\w+)\(/gm)].map(m => module+'.Fixture.'+m[1]);
  });
  const trial = {entries:1,units:200000000,allowance:200000000,assignments:1,months:1};
  const observed = {newAccount:true,emailAccepted:303,callback:'editorlm://account/sign-in',stateMatched:true,
    wrongVerifier:410,redeemed:200,replayed:410,initial:trial,repeatedConsent:trial,registrationEmails:1,
    signedLeaseValid:true,download:{resumed:1000,grants:2,storageRequests:2,verifiedTransfers:2},
    returningUser:trial,returnEmails:1};
  const runId = path.basename(path.dirname(dir)) + '/' + path.basename(dir);
  const auth = {runId,revision,cleanSource:true,result:'passed',localAuthChecks:4,serviceTests:serviceCases.length,
    authCases:authNames,serviceCases,observed,creditSource:'synthetic-desktop-policy',liveOfferVerified:false,
    syntheticRangeResume:true,dependencyPreparation:false,localMail:true,httpForms:true,browserUi:false,
    nativeCallbackDispatch:false,realWindowsInstaller:false,disposableDatabaseRemoved:true,
    trialMonths:1,trialAssignments:1,initialCredits:200,repeatedLoginCredits:200};
  const contract = proof(revision,{revision,stage:'complete',reset:true,auth:authNames,service:serviceCases,observed});
  const issued = path.join(dir,'registration-contract.json');
  fs.writeFileSync(file,JSON.stringify(auth));fs.writeFileSync(issued,JSON.stringify(contract));
  assert.equal(registrationEvidence(dir,revision),file);
  fs.writeFileSync(issued,JSON.stringify({...contract,entitlement:false}));
  assert.throws(()=>registrationEvidence(dir,revision),/registration-proof-mismatch/);
  fs.writeFileSync(issued,JSON.stringify(contract));
  for (const invalid of [{observed:{...observed,replayed:200}},{serviceCases:serviceCases.slice(1)},
    {disposableDatabaseRemoved:false},{dependencyPreparation:true},{cleanSource:false},{runId:'other'}]) {
    fs.writeFileSync(file,JSON.stringify({...auth,...invalid}));
    assert.throws(()=>registrationEvidence(dir,revision),/incomplete-registration-evidence/);
  }
});

// Synthetic data only. Exercise the public validator with all three receipts,
// including the real checked-out gate file digests and both readiness events.
function pair() {
  const runId = '2026-12-31/180000-desktop-qa-local-abc123';
  const before = {version:'2.7.65',source,sha256:hash('first'),vsixSha256:hash('first-vsix')};
  const after = {version:'2.7.60065',source,sha256:hash('second'),bytes:1200,vsixSha256:hash('second-vsix')};
  const host = {schema:'editorlm.qa.unattended.v1',mode:'offline',revision,runId,cleanSource:true,
    artifacts:'passed',registration:{state:'passed'},inputs:{before,after}};
  const access = path.resolve(__dirname,'../access'), sourceDigests = {};
  for (const name of fs.readdirSync(access).filter(n => /\.(?:js|cjs|html|css|json)$/.test(n))) {
    sourceDigests[name] = hash(fs.readFileSync(path.join(access,name),'utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n'));
  }
  const tabs=event=>({event,source:1,preview:1,displayed:1,custom:0,groups:[
    {column:1,focused:true,active:'source-text',tabs:['welcome','source-text']},
    {column:2,focused:false,active:'preview',tabs:['preview']}]});
  const geometry=()=>({event:'pane-geometry',panes:[
    {width:140,height:120,welcome:false,sourceText:true,sourceHit:true,sourceWidth:140,sourceHeight:100},
    {width:140,height:120,welcome:false,previewText:true,previewHit:true,previewWidth:140,previewHeight:100}]});
  const runs = ['before','after'].map((phase,i) => ({
    panesVisible:true,windowKind:'no-workspace',
    phase, version:host.inputs[phase].version, exitCode:0, startup:{ready:502,core:480},closedAt:i?1900:300,
    events:[{event:'protocol-registration-isolated',exactArguments:true},
      {event:'present-request'},{event:'editor-visible'},{event:'editor-usable',login:true,
        assistant:true,extensionId:'openai.chatgpt',activeFrame:true,unobscured:true,width:410,height:320},
      {event:'/ready',status:200},{event:'/workspace-ready',status:200},{event:'active-core-agent'},
      {event:'profile-settings'},{event:'reload-sample',samples:10,seen:false},{event:'codex-reload-sample',samples:5,seen:false},
      {event:i?'restored-preview-rendered':'dirty-preview-rendered',width:140,height:120},
      ...(i ? [tabs('tabs-at-measurement'),geometry(),tabs('tabs-before-explicit-open'),
        ...['restored-source','restored-preview','restored-content','explicit-open','verified-saved-document',
          'observed-quit-request','observed-window-closed'].map(event=>({event}))] : [
        {event:'checksum-rejected',bytes:after.bytes,expectedSha256:after.sha256},
        {event:'callback-child-exit',ok:true},{event:'progress',number:1,phase:'downloading'},
        {event:'progress',number:2,phase:'failed'},{event:'progress',number:4,phase:'windowsStopped'},
        {event:'qa-browser-return'},{event:'dirty-markdown-with-preview'},
        tabs('tabs-at-measurement'),geometry(),tabs('dirty-tab-counts'),
        ...['verified-cancel','verified-bad','fixture-later','verified-later','fixture-save','sample-saved','edit-on-disk',
          'inert-handoff','verified-stopped','request-retry','fixture-retry'].map(event=>({event})),
        {event:'lab-transfer-accepted',at:110},{event:'observed-quit-request'},
        {event:'observed-window-closed'},{event:'gate-quit',at:120}
      ])]
  }));
  const ids = [require('../access/agents.json').find(a=>a.id === 'openai.chatgpt'),require('../access/codex-audio.json')];
  const agentBefore = Object.fromEntries(ids.map((a,index)=>[a.id,{version:a.version,created:'12345',inode:String(index),manifest:hash(a.id)}]));
  const lab = {revision,runId,agentBefore,agentAfter:structuredClone(agentBefore),stage:'complete',
    installMs:600,installation:{exitCode:0,timedOut:false,elapsedMs:579},installerSha256:after.sha256,
    protocolRegistration:'validated-inert-copy',relaunch:'explicit-copy',urlDelivery:'second-instance',protocol:'quoted-exe --open-url -- quoted-uri',
    protocolChecks:['before-base','before-install','after-install','after-reopen'],sourceDigests,runs,
    passed:true,registration:'loopback-test-double',confirmation:'application-test-double',
    handoff:'isolated-supervisor',installSource:'independent-local-media',privateValue:'do-not-emit',
    windowRestore:'observed',previewRestore:'observed',baseSourceDigests:sourceDigests,installStartedAt:400,
    transfer:{mediaSha256:after.sha256,downloadSha256:after.sha256,bytes:after.bytes,zone:3,
      acceptedAt:100,downloadLaunched:false},
    checks:Object.fromEntries([...gateSteps,...installSteps].map(k => [k,true])),
    provider:{fixtureRejectedByInstalledKey:true,browserReturns:1,redemptions:1,challenges:1,
      grants:3,downloads:3,disconnections:1,corruption:{complete:true,bytes:after.bytes,sha256:hash('bad')},
      verifiedStream:{complete:true,bytes:after.bytes,sha256:after.sha256}}};
  const guest = {schema:'editorlm.qa.windows.update.v1',result:'passed',base:before.version,target:after.version,
    revision,runId,localOnly:true,installerSha256:after.sha256,registrationEvidence:'verified-independent',
    liveRegistration:false,liveUpdate:false,windowsPromptTested:false,details:lab};
  const evidence = {lab,lifecycle:'cleaned',
    setup:{runId,schema:'editorlm.qa.windows.setup.v1',base:before.version,installerSha256:before.sha256,exitCode:0,timedOut:false,elapsedMs:473,isolated:true,fresh:true},
    cleanup:{runId,schema:'editorlm.qa.windows.cleanup.v1',attempted:true,removedVM:true,removedDisk:true,removedTemporaryFiles:true}};
  return {host,guest,evidence,lab,result:() => summarize(host,'returned',guest,revision,evidence)};
}

test('new-series restore needs late, unobstructed review and both panes before any explicit open',()=>{
  const sample=()=>{
    const p=pair(),last=p.lab.runs[1];
    p.host.inputs.before.version=p.guest.base=p.evidence.setup.base=p.lab.runs[0].version='2.8.0';
    p.host.inputs.after.version=p.guest.target=last.version='2.8.60000';
    const idx=last.events.findIndex(e=>e.event==='tabs-at-measurement');
    last.events.splice(idx,0,{...structuredClone(last.events[idx]),event:'restore-watch-start'});
    last.events.forEach((e,i)=>{e.at=1200+i+(i>idx?5000:0);});
    last.closedAt=6800;
    const event=name=>last.events.find(e=>e.event===name);
    event('pane-geometry').review=true;
    return {...p,last,event};
  };
  assert.equal(sample().result().result,'passed-local');
  // Only the explicitly selected fixture may supply a synthetic account.
  const fixture=()=>{
    const p=sample();
    p.host.accountScenario=p.guest.accountScenario=p.lab.accountScenario='loopback-fixture';
    p.lab.runs[0].startedAt=5;
    p.last.startedAt=1001;
    const row={accepted:1,rejected:0,invalidSessionRejected:1};
    p.lab.provider.syntheticAccount={source:'loopback-fixture',liveBilling:false,grantsServiceAccess:false,
      before:{...row,refusedAt:10,firstReadAt:11},after:{...row,refusedAt:1111,firstReadAt:1112}};
    p.last.events.unshift({event:'lab-surfaces',at:1199,visible:true,snapshots:[{home:'sidebar',terms:'sidebar',
      uninitialized:'present-only',active:'present-only'}]});
    return p;
  };
  const synthetic=fixture().result();
  assert.equal(synthetic.result,'passed-local');
  assert.equal(synthetic.stages.syntheticAccount,'verified-local-only');
  assert.equal(synthetic.liveBilling,false);
  assert.equal(synthetic.accountStatusMarker,'present-only');
  const visible=fixture();
  visible.event('lab-surfaces').snapshots[0].active='sidebar';
  assert.equal(visible.result().accountStatusMarker,'sidebar');
  assert.equal(synthetic.releaseEligible,false);
  for (const change of [
    p=>{delete p.host.accountScenario;},
    p=>{delete p.guest.accountScenario;},
    p=>{delete p.lab.accountScenario;},
    p=>{delete p.lab.provider.syntheticAccount;},
    p=>{p.lab.provider.syntheticAccount.before.invalidSessionRejected=0;},
    p=>{p.event('lab-surfaces').snapshots[0].active='editor';},
    p=>{p.event('pane-geometry').review=false;},
    p=>{p.lab.supplementalStartup=true;},
  ]) {
    const p=fixture();change(p);assert.equal(p.result().result,'failed',String(change));
  }
  for(const mutate of [
    ({event})=>{event('pane-geometry').review=false;},
    ({event})=>{delete event('pane-geometry').review;},
    ({event})=>{event('tabs-at-measurement').at-=2;},
    ({event})=>{event('restore-watch-start').displayed=0;},
    ({event})=>{event('restore-watch-start').groups[0].active='welcome';},
    ({event})=>{event('editor-usable').at=5000;},
    ({event})=>{event('/workspace-ready').at=5000;},
    ({last})=>{last.events.push({event:'restore-interrupted'});},
    ({last})=>{last.events=last.events.filter(e=>e.event!=='restore-watch-start');},
    ({last,event})=>{last.events.push(event('restore-watch-start'));}
  ]) {
    const p=sample();mutate(p);assert.equal(p.result().result,'failed',String(mutate));
  }
});

test('automatic restore is verified separately from explicit open and OS permission', () => {
  const {lab,result} = pair(), report = result();
  assert.equal(report.result,'passed-local');
  assert.equal(report.releaseEligible,false);
  assert.equal(report.stages.visibleEditor,'observed');
  assert.equal(report.stages.codexSignInView,'observed');
  assert.equal(report.stages.codexSignIn,'not-run');
  assert.equal(report.stages.installedProtocol,'verified');
  assert.deepEqual(report.labTimingMs,{beforeReady:502,afterReady:502,freshInstaller:473,
    separateInstaller:579,separateInstallerWithChecks:600});
  assert.equal(report.stages.savedContentAfterExplicitOpen,'passed');
  for (const key of ['markedInstallerLaunch','installerRelaunch','liveRegistration','liveUpdate','onlineDownload','windowsPrompt']) {
    assert.equal(report.stages[key],'not-run');
  }
  assert(!JSON.stringify(report).includes('do-not-emit'));
  assert.equal(result().stages.windowRestore,'observed');
  assert.equal(result().stages.previewRestore,'observed');
  assert.equal(result().stages.workbenchReloadNotice,'not-observed');
  lab.runs[0].events.push({event:'reload-visible'});
  assert.equal(result().stages.workbenchReloadNotice,'observed');
});

test('only an ordered build pair, with both VSIX and installers distinct, may proceed', () => {
  const {before,after}=pair().host.inputs;
  const next={...after,source:revision,version:'2.7.66'};
  const run=([op,arg])=>{
    if(op==='merge-base') return source;
    if(op==='diff') return '';
    const version=arg.startsWith(source)?before.version:next.version;
    return JSON.stringify({name:'editorlm',version,packages:{'':{version}}});
  };
  validatePair(before,after);
  validatePair(before,next,before.version,run);
  for(const [a,b,prior,read] of [
    [after,before],[before,{...after,sha256:before.sha256}],[before,{...after,vsixSha256:undefined}],
    [before,{...after,version:'2.7.60066'}],[before,{...after,source:revision}],
    [before,next],[before,next,'2.7.64'],[before,next,before.version,() => revision],
    [before,next,before.version,args=>args[0]==='diff'?'agents.json':run(args)],
    [before,next,before.version,args=>args[1]?.endsWith('package-lock.json')?'{}':run(args)]
  ]) assert.throws(()=>validatePair(a,b,prior,read||run));
});

test('the approved Windows QA jump preserves release identity checks and the separate forward build', () => {
  const {before,after} = pair().host.inputs;
  assert.throws(()=>validatePair({...before,version:'2.7.70'},{...after,version:'2.7.60070'}));
  const check = (base, target, change = {}) => {
    const from = {...before, version:base};
    const to = {...after, source:revision, version:target, ...change.target};
    const read = ([op,arg]) => {
      if (op === 'merge-base') return change.ancestor ?? from.source;
      if (op === 'diff') return change.catalog ?? '';
      const version = arg.startsWith(from.source) ? base : target;
      const value = change.lock && arg.endsWith('package-lock.json') ? change.lock : version;
      return JSON.stringify({name:'editorlm',version:value,packages:{'':{version:value}}});
    };
    validatePair(from,to,base,read);
  };
  check('2.7.65','2.7.66');
  check('2.7.66','2.8.0');
  check('2.7.65','2.8.0');
  check('2.8.0','2.8.1');
  for (const [from,to] of [['2.7.64','2.8.0'],['2.7.65','2.7.70'],['2.7.66','2.7.70'],['2.7.65','2.7.69'],['2.7.65','2.8.1'],['2.7.66','2.7.67'],['2.7.66','2.7.69'],
    ['2.7.66','2.8.1'],['2.8.66','2.8.70'],['2.8.0','2.7.66'],['2.8.0','2.8.2'],['2.8.0','2.9.0']])
    assert.throws(() => check(from,to), /wrong-release-pair/);
  for (const changes of [{ancestor:revision},{lock:'2.7.69'},{catalog:'desktop/access/agents.json'},
    {target:{source:before.source}},{target:{sha256:before.sha256}},{target:{vsixSha256:before.vsixSha256}}])
    for (const base of ['2.7.65','2.7.66']) assert.throws(() => check(base,'2.8.0',changes));
  for(const [base,target] of [['2.7.66','2.7.60066'],['2.8.0','2.8.60000'],['2.8.1','2.8.60001']]) {
    const current={...before,version:base}, forward={...after,version:target};
    validatePair(current,forward);
    for(const version of ['2.7.60070','2.8.60002','2.7.60066','2.8.60000'].filter(v=>v!==target))
      assert.throws(() => validatePair(current,{...forward,version}), /wrong-forward-pair/);
    assert.throws(() => validatePair(current,{...forward,source:revision}), /wrong-forward-pair/);
    assert.throws(() => validatePair(current,forward,current.version), /wrong-release-pair/);
  }
});

test('rejects substituted media, repeated saves, synthetic reopen, duplicate tabs and missing observations', () => {
  for (const change of [
    l=>delete l.transfer,l=>l.transfer.mediaSha256=hash('bad'),l=>l.transfer.downloadSha256=hash('bad'),
    l=>l.transfer.zone=0,l=>l.transfer.bytes--,l=>l.transfer.downloadLaunched=true,
    l=>l.transfer.acceptedAt=200,l=>l.installStartedAt=240,l=>l.baseSourceDigests={},
    l=>l.runs[0].events.push({event:'sample-saved'}),l=>l.runs[1].events.push({event:'sample-saved'}),
    l=>l.runs[1].events.find(e=>e.event==='tabs-before-explicit-open').preview++,
    l=>l.runs[1].events.find(e=>e.event==='tabs-before-explicit-open').displayed=0,
    l=>l.runs[1].events.find(e=>e.event==='tabs-at-measurement').groups[0].active='welcome',
    l=>l.runs[1].events.find(e=>e.event==='tabs-before-explicit-open').custom++,
    l=>l.runs[1].events.find(e=>e.event==='pane-geometry').panes[0].sourceHit=false,
    l=>l.runs[1].events.find(e=>e.event==='pane-geometry').panes[1].previewWidth=0,
    l=>l.runs[0].events.find(e=>e.event==='pane-geometry').panes[0].sourceText=false,
    l=>l.runs[0].events.find(e=>e.event==='pane-geometry').panes[0].welcome=true,
    l=>l.runs[1].events.find(e=>e.event==='restored-preview-rendered').width=0,
    l=>l.runs[1].events.unshift(...l.runs[1].events.splice(-4,1)),
    l=>l.runs[0].events.unshift({event:'error',reason:'early-window-loss'}),
    l=>l.runs[1].events.unshift({event:'source-open'}),
    l=>l.runs[0].events.unshift(...l.runs[0].events.splice(-3,1)),
    l=>l.windowRestore='not-run', l=>l.previewRestore='not-run',
    ...['gate-quit','observed-quit-request','observed-window-closed','restored-source','restored-preview','edit-on-disk','sample-saved','pane-geometry',
      'restored-content','reload-sample','codex-reload-sample','profile-settings']
      .map(name=>l=>l.runs.forEach(r=>r.events=r.events.filter(e=>e.event!==name)))
  ]) {
    const {lab,result}=pair();
    change(lab);
    assert.equal(result().result,'failed',String(change));
  }
});

test('one save notice may lag the disk check but the file must be persisted before handoff',()=>{
  const {lab,result}=pair(), events=lab.runs[0].events;
  const save=events.splice(events.findIndex(e=>e.event==='sample-saved'),1)[0];
  events.splice(events.findIndex(e=>e.event==='inert-handoff')+1,0,save);
  assert.equal(result().result,'passed-local');
  const bytes=events.splice(events.findIndex(e=>e.event==='edit-on-disk'),1)[0];
  events.splice(events.findIndex(e=>e.event==='inert-handoff')+1,0,bytes);
  assert.equal(result().result,'failed');
});

test('no success with aggregate booleans alone or missing setup / teardown proof', () => {
  const {host,guest} = pair();
  assert.equal(summarize(host,'returned',guest,revision).result,'failed');
  for (const remove of [
    e => {e.setup.runId='wrong';}, e => {e.cleanup.runId='wrong';}, e => {delete e.lab;}, e => {delete e.setup;}, e => {delete e.cleanup;},
    e => {e.setup.installerSha256 = hash('other');}, e => {e.lifecycle = 'cleanup-failed';},
    ...['removedVM','removedDisk','removedTemporaryFiles'].map(k => e => {e.cleanup[k] = false;})
  ]) {
    const {result,evidence} = pair();
    remove(evidence);assert.equal(result().result,'failed');
  }
  for (const key of [...gateSteps,...installSteps]) {
    const {result,lab} = pair(); delete lab.checks[key];
    assert.equal(result().result,'failed');
  }
});

test('the installer title witness is unique, locally timed and hash-bound to the fresh setup log',t=>{
  const {windowWitness}=require('./windows-update-lab-native.cjs');
  const dir=tmp(t), name=path.join(dir,'Setup Log 2027-01-01 #001.txt');
  const log='EditorLM-Setup-2.7.60065.exe /EDITORLMUPDATE=1\r\nPrograms\\EditorLM Desktop\\EditorLM.exe\r\n'+
    '2027-01-01 09:14:48.864   EditorLM startup window detected.\r\n';
  const title='<title>חשבון EditorLM Desktop</title>';
  const capture=()=>windowWitness(dir,'2.7.60065',title);
  assert.equal(capture(),null);
  for (const bad of [log.replace('detected','delayed'),log+log,log.replace('60065','60066'),
    log.replace('Programs','copy'),log.replace('09:14:48','invalid'),log.replace('UPDATE=1','UPDATE=0'),
    log+'EditorLM startup display unavailable.',log+'EditorLM startup display ended without a window signal.']) {
    fs.writeFileSync(name,bad);
    assert.equal(capture(),null);
  }
  for(const encoding of ['utf8','utf16le']) {
    const bytes=Buffer.from('\uFEFF'+log,encoding);
    fs.writeFileSync(name,bytes);
    const w=capture();
    assert.equal(w.logSha256,hash(bytes));
    assert.equal(w.logBytes,bytes.length);
    assert.equal(w.detectedAt,new Date(2027,0,1,9,14,48,864).getTime());
    assert.equal(windowWitness(dir,'2.7.60065','<title>Other</title>'),null);
  }
  fs.writeFileSync(path.join(dir,'Setup Log old.txt'),log);
  assert.equal(capture(),null);
});

test('the original launcher trial requires both process and window, never registration, app update or OS consent',()=>{
  function trial(){
    const fixture=pair(), {host,guest,lab}=fixture;
    host.mode='relaunch';
    host.registration={state:'not-run'};
    guest.registrationEvidence='missing';
    guest.orderlyShutdown=true;
    Object.assign(lab,{handoff:'installed-openWindowsUpdate',registration:'not-run',relaunch:'installer',
      checks:{baseVerified:true,nativeLauncher:true,targetVerified:true,installerTitleSignal:true,installerRelaunch:true},
      native:{profileClean:true,protocolVerified:true,processObserved:true,accountWindow:true,
        launcherStarted:true,launcherVerified:true,exactSetupCommand:true,exitCode:0,timedOut:false,
        priorFiles:0,priorEditors:0,armedAt:10000,setupAt:10072,editorAt:11050,exitedAt:11095,finishedAt:11156,
        titleWitness:{version:guest.target,marker:'EditorLM startup window detected.',logSha256:hash('setup'),logBytes:5000,
          logCreatedAt:10251,detectedAt:11075,lastWriteAt:11089,uniqueSignal:true,titleMatches:true,updateFlag:true},
        setupMs:101,processMs:1098,exitMs:1100,windowMs:1120,totalMs:1156}});
    return fixture;
  }
  const {result}=trial(), row=result();
  assert.equal(row.result,'passed-local');
  assert.equal(row.releaseEligible,false);
  for (const name of ['liveUpdate','localRegistration','isolatedGate','codexSignInView','windowsPrompt','windowRestore'])
    assert.equal(row.stages[name],'not-run');
  for (const name of ['mainWindowTitle','installerRelaunch']) assert.equal(row.stages[name],'observed');
  assert.equal(row.stages.accountWindow,'detected-by-installer');
  assert.equal(row.stages.accountWindowForeground,'not-run');
  const session0=trial();
  Object.assign(session0.lab.native,{accountWindow:false,windowMs:null});
  const summary=session0.result();
  assert.equal(summary.result,'passed-local');
  assert.equal(summary.stages.mainWindowTitle,'not-observed');
  assert.equal(summary.stages.accountWindow,'detected-by-installer');
  assert.equal(summary.stages.accountWindowForeground,'not-run');
  assert.equal(summary.labTimingMs.afterEditorStart,25);
  delete session0.lab.native.titleWitness;
  assert.equal(session0.result().result,'failed');
  for(const edit of [{logCreatedAt:9980},{detectedAt:10998},{lastWriteAt:11096},{lastWriteAt:11072},
    {logSha256:'x'},{logBytes:0},{version:'2.7.65'},{titleMatches:false},{updateFlag:false},{uniqueSignal:false},
    {marker:'EditorLM startup display ended without a window signal.'}]) {
    const {lab,result}=trial();
    Object.assign(lab.native.titleWitness,edit);
    assert.equal(result().result,'failed');
  }
  for (const item of [{accountWindow:false},{processObserved:false},{windowMs:0},{windowMs:100},
      {priorEditors:1},{priorFiles:1},{priorEditors:undefined},{priorFiles:undefined},{titleWitness:null},
      {editorAt:11076},{finishedAt:11091},{setupAt:9999},{exitedAt:11085},{finishedAt:610001},
      {exitCode:1},{exactSetupCommand:false},{launcherVerified:false},{launcherStarted:false},
      {timedOut:true},{totalMs:600001},{exitMs:0},{exitMs:1234},{profileClean:false},{protocolVerified:false}]) {
    const {lab,result}=trial();
    Object.assign(lab.native,item);
    assert.equal(result().result,'failed');
  }
  for (const change of [
    t=>t.host.registration.state='passed', t=>t.lab.handoff='isolated-supervisor',
    t=>t.lab.relaunch='explicit-copy',t=>t.guest.registrationEvidence='verified-independent',
    t=>t.evidence.cleanup.removedTemporaryFiles=false,t=>t.lab.runId='other',t=>t.guest.liveUpdate=true,
    t=>t.lab.sourceDigests={},t=>t.lab.baseSourceDigests={},t=>t.guest.orderlyShutdown=false,
    t=>delete t.lab.checks.installerTitleSignal
  ]) {
    const t=trial();
    change(t);
    assert.equal(t.result().result,'failed');
  }
  const {lab,host,guest,evidence}=trial();
  lab.passed=false;
  lab.native.accountWindow=false;
  const partial=summarize(host,'failed',guest,revision,evidence);
  assert.equal(partial.result,'failed');
  assert.equal(partial.stages.installerRelaunch,'process-only');
  assert.notEqual(partial.stages.accountWindow,'detected-by-installer');
});

test('both installer processes must exit successfully within ten minutes', () => {
  for (const stage of ['setup','installation']) {
    for (const item of [{exitCode:2},{timedOut:true},{timedOut:undefined},{elapsedMs:0},{elapsedMs:600001},{elapsedMs:1.2}]) {
      const {evidence,lab,result} = pair();
      lab.installMs = 601000;
      Object.assign(stage === 'setup' ? evidence.setup : lab.installation,item);
      assert.equal(result().result,'failed');
    }
  }
  const {lab,host,guest,evidence} = pair();
  lab.stage='independent-local-install';lab.passed=false;lab.installation.timedOut=true;
  const failure = summarize(host,'failed',guest,revision,evidence);
  assert.equal(failure.result,'failed');
  assert.equal(failure.reason,'guest-setup-timeout');
  assert.equal(failure.guestCheckpoint,'independent-local-install');
  assert.equal(failure.stages.guestCleanup,'passed');
  delete lab.installation;lab.platformFailure='Protocol';
  assert.equal(summarize(host,'failed',guest,revision,evidence).reason,'guest-protocol-mismatch');
  assert.equal(failure.stages.separateInstaller,'unverified');
  assert(!JSON.stringify(failure).includes('do-not-emit'));
});

test('the login must belong to the visible Codex frame and the installed URI handler remains verified', () => {
  for (const n of [0,1]) {
    for (const detail of [{extensionId:'other.extension'},{activeFrame:false},{unobscured:false},{assistant:false},
      {login:false,editable:true},{width:0},{height:-1},{height:'123'}]) {
      const {lab,result} = pair();
      Object.assign(lab.runs[n].events.find(e=>e.event==='editor-usable'),detail);
      assert.equal(result().reason,'chat-not-observed');
    }
    const {lab,result} = pair();
    lab.runs[n].events.unshift({event:'protocol-registration-isolated',exactArguments:true});
    assert.equal(result().reason,'unverified-protocol-isolation');
    lab.runs[n].events.shift();
    lab.runs[n].events.find(e=>e.event==='protocol-registration-isolated').exactArguments=false;
    assert.equal(result().reason,'unverified-protocol-isolation');
  }
  for(const i of [0,1,2,3]) {
    const {lab,result} = pair();lab.protocolChecks.splice(i,1);
    assert.equal(result().result,'failed');
  }
});

test('network faults and generic failures are never checksum proof', () => {
  for (const change of [
    l => {l.provider.corruption.complete=false;}, l => {l.provider.corruption.bytes--;},
    l => {l.provider.corruption.sha256=l.installerSha256;},l => {l.provider.verifiedStream.sha256=hash('bad');},
    l => {l.runs[0].events.find(e => e.event==='checksum-rejected').event='error-download';}
  ]) {
    const {lab,result} = pair();change(lab);
    assert.equal(result().reason,'checksum-not-demonstrated');
  }
});

test('bind both guest runs to revision, source hashes, versions, expected UI sequence and readiness', () => {
  for (const change of [
    l => {l.runId = 'another';}, l => {l.stage = 'starting';},l => {l.passed=false;},
    l => {l.agentAfter['openai.chatgpt'].created='98765';},l => {delete l.agentAfter;},
    l => {l.runs[0].events.find(e=>e.event==='callback-child-exit').ok=false;},
    l => {l.runs[0].events.find(e=>e.event==='progress').phase='failed';},
    l => {l.revision=source;},l => {l.sourceDigests['gate.cjs']=hash('other');},
    l => {l.runs[0].version='2.6.5';},l => {l.runs.pop();},l => {l.runs[0].events.reverse();},
    l => {l.runs[1].events.find(e=>e.event==='editor-usable').login=false;},
    ...['/workspace-trust','/workspace-agent-recovery','/workspace-consent','/workspace-failed','probe-error-bad','recovery']
      .map(event=>l=>l.runs[1].events.push({event}))
  ]) {
    const {lab,result} = pair();change(lab);assert.equal(result().result,'failed');
  }
  const {guest,result} = pair();
  guest.details = structuredClone(guest.details); guest.details.provider.downloads = 0;
  assert.equal(result().result,'failed');
});

test('check-only, aborted preparation, guest failure and denied live claims stay separate', () => {
  for (const replacement of [{base:'2.7.56'},{target:'2.7.66'},{installerSha256:hash('bad')},
    {liveRegistration:true},{liveUpdate:true},{windowsPromptTested:true},{localOnly:false},
    {revision:source},{registrationEvidence:'missing'}]) {
    const {guest,result} = pair();Object.assign(guest,replacement);assert.equal(result().result,'failed');
  }
  const {host} = pair();
  assert.equal(summarize(host,'failed',null,revision).result,'failed');
  host.registration = {state:'blocked',missing:['runtime-dependency']};
  assert.equal(summarize(host,'not-run',null,revision).result,'blocked');
  host.mode='check';host.registration={state:'ready'};
  const pre = summarize(host,'not-run',null,revision);
  assert.equal(pre.result,'ready');
  for (const k of ['guestIdentity','guestPrerequisites','freshGuest','localRegistration','separateInstaller']) {
    assert.equal(pre.stages[k],'not-run');
  }
  assert.equal(summarize(host,'blocked',null,revision).result,'blocked');
  assert.equal(summarize(host,'returned',null,revision).result,'failed');
});

for (const shell of ['powershell.exe','pwsh.exe']) {
  test(shell+' restricts a synthetic account to a separate fresh offline guest', {skip:process.platform!=='win32'},t=>{
    // Parse both real scripts and exercise the selector blocks alone. No
    // operator script, guest commands or host account services are executed.
    const check=String.raw`
      $ErrorActionPreference='Stop'
      function Get-SelectionGuard($source,$key) {
        $tokens=$null; $errors=$null
        $ast=[Management.Automation.Language.Parser]::ParseFile((Resolve-Path -LiteralPath $source).Path,[ref]$tokens,[ref]$errors)
        if ($errors -or !($ast.ParamBlock.Parameters | Where-Object {$_.Name.VariablePath.UserPath -ceq 'SyntheticAccount' -and $_.StaticType -eq [switch]})) {
          throw 'Invalid account switch'
        }
        $guards=@($ast.FindAll({param($node) $node -is [Management.Automation.Language.IfStatementAst] -and
          $node.Clauses[0].Item1.Extent.Text -like '$SyntheticAccount*' -and $node.Extent.Text -like ('*'+$key+'*')},$true))
        if ($guards.Count -ne 1) {throw 'Expected one mode guard'}
        [scriptblock]::Create($guards[0].Extent.Text)
      }
      $operator=Get-SelectionGuard 'scripts/Test-DesktopUnattended.ps1' 'Synthetic account observations require'
      $guest=Get-SelectionGuard 'desktop/test/windows-isolated-update.ps1' 'Synthetic billing status requires'
      $SyntheticAccount=$true
      foreach ($Mode in 'offline','check','relaunch') {
        foreach ($NewGuest in $true,$false) { foreach ($MeasureStartup in $true,$false) {
          $allowed=$true
          try {& $operator} catch {if ($_.Exception.Message -notlike 'Synthetic account observations require*'){throw};$allowed=$false}
          if ($allowed -ne ($Mode -ceq 'offline' -and $NewGuest -and !$MeasureStartup)){throw 'Operator selection'}
        }}
      }
      foreach ($NativeRelaunch in $true,$false) { foreach ($StageOnly in $true,$false) {
        foreach ($MeasureStartup in $true,$false) { foreach ($registration in 'verified-independent','missing') {
          $summary=@{registrationEvidence=$registration}
          $allowed=$true
          try {& $guest} catch {if ($_.Exception.Message -notlike 'Synthetic billing status requires*'){throw};$allowed=$false}
          if ($allowed -ne (!$NativeRelaunch -and !$StageOnly -and !$MeasureStartup -and $registration -ceq 'verified-independent')){throw 'Guest selection'}
          if ($allowed -ne ($summary.accountScenario -ceq 'loopback-fixture')){throw 'Fixture label'}
        }}
      }}
      [Console]::WriteLine('verified')
    `;
    const proc=require('node:child_process').spawnSync(shell,['-NoProfile','-NonInteractive','-Command',check],
      {cwd:path.resolve(__dirname,'../..'),windowsHide:true,encoding:'utf8',timeout:15000});
    if (shell==='pwsh.exe' && proc.error?.code==='ENOENT') return t.skip('PowerShell 7 is not installed');
    assert.ifError(proc.error);
    assert.equal(proc.status,0,proc.stderr);
    assert.equal(proc.stdout.trim(),'verified');
  });

  test(shell + ' propagates a recorded failure through the operator try/finally',
    {skip:process.platform !== 'win32'}, t => {
      const {spawnSync} = require('node:child_process');
      const repo = path.resolve(__dirname,'../..');
      const env = {...process.env};
      for (const name of Object.keys(env)) if (/^EDITORLM_TEST_/i.test(name)) delete env[name];
      // An invalid placeholder in Check cannot open a guest, start a local
      // account server, use WSL or present a credential dialog.
      const command = 'try { & .\\scripts\\Test-DesktopUnattended.ps1 -Mode Check -Credential 0 } finally { $credential = $null }';
      const proc = spawnSync(shell,['-NoProfile','-NonInteractive','-Command',command],
        {cwd:repo,env,encoding:'utf8',windowsHide:true,timeout:90000});
      if (shell === 'pwsh.exe' && proc.error?.code === 'ENOENT') return t.skip('PowerShell 7 is not installed');
      assert.ifError(proc.error);
      assert.equal(proc.status,1);
      assert.match(proc.stderr,/Desktop QA failed/);
      const paths = [...proc.stdout.matchAll(/^Test report: ([^\r\n]+)/gm)].map(m=>m[1]);
      assert.equal(paths.length,2);
      const summary = JSON.parse(fs.readFileSync(path.join(paths[1],'unattended-desktop.json'),'utf8'));
      assert.equal(summary.result,'failed');
      assert.equal(summary.stages.guestTools,'failed');
      assert.equal(summary.stages.freshGuest,'not-run');
      assert.equal(summary.stages.localRegistration,'not-run');
    });
}
