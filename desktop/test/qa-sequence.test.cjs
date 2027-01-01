'use strict';
// No service, VM, browser, media, credentials or network is used here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {randomUUID} = require('node:crypto');
const {verifyIntendedPair,batch,machineEvidence,restoreOnly,guestRun,registration,nextStep,checkDistinct,combinedResult}=require('./qa-sequence.cjs');

const id='2027-01-01/000000-desktop-qa-local-abc123', rev='7'.repeat(40), sha='8'.repeat(64);
const setup='1'.repeat(64);
const pair={base:'1.0.1',target:'1.0.2',baseRevision:'2'.repeat(40),productRevision:'3'.repeat(40),
  installerSha256:sha,installerBytes:1024,vsixSha256:'4'.repeat(64)};
const record=(values,digests={})=>({read:key=>values[key],values,digests});
function fixtures() {
  const machine={Name:'EditorLM-UpdateQA-123456789abc',Id:randomUUID(),diskId:randomUUID().toUpperCase(),
    runId:id,setupSha256:setup,parent:'C:\\HyperV\\EditorLM-Clean\\EditorLM-Clean.vhdx'};
  const local=record({
    'machine.json':machine,'ready.json':{...machine,guest:'temporary'},
    'guest-unregistered.json':{schema:'editorlm.qa.windows.unregistered.v1',runId:id,vmId:machine.Id,machineSha256:sha},
    'guest-setup.json':{schema:'editorlm.qa.windows.setup.v1',runId:id,fresh:true,isolated:true,exitCode:0,
      timedOut:false,installerSha256:setup},
    'guest-cleanup.json':{schema:'editorlm.qa.windows.cleanup.v1',runId:id,attempted:true,removedVM:true,
      removedDisk:true,removedTemporaryFiles:true},
  },{'machine.json':sha});
  const panes=[{width:232,height:711,welcome:false,sourceHeight:654,sourceWidth:232,sourceHit:true,sourceText:true},
    {width:232,height:711,welcome:false,previewWidth:232,previewHeight:654,previewText:true,previewHit:true,sourceText:false,sourceHit:false}];
  const geometry=(before)=>{
    const view={source:1,custom:0,displayed:before?1:0,preview:1,groups:[
      {column:1,focused:true,active:before?'source-text':'welcome',tabs:['source-text','welcome']},
      {column:2,focused:false,active:'preview',tabs:['preview']}]};
    return [{event:'tabs-at-measurement',...structuredClone(view)},
      {event:'pane-geometry',panes:before?structuredClone(panes):[
        {width:232,height:711,welcome:false,sourceHit:false,sourceText:false,previewHit:false,previewText:false},panes[1]]},
      {event:before?'dirty-tab-counts':'tabs-before-explicit-open',...view}];
  };
  const row=(phase,version,events)=>{
    const start=phase==='before'?1:100;
    const observations=[{event:'protocol-registration-isolated',exactArguments:true},{event:'/ready',status:200},
      'present-request','editor-visible',{event:'/workspace-ready',status:200},
      {event:'editor-usable',extensionId:'openai.chatgpt',activeFrame:true,unobscured:true,login:true,
        assistant:true,width:255,height:676},'active-core-agent',{event:'reload-sample',samples:1,seen:false},
      {event:'codex-reload-sample',samples:1,seen:false},...events,
      'observed-quit-request','observed-window-closed',...(phase==='before'?['gate-quit']:[])];
    return {phase,version,events:observations.map((data,i)=>({at:start+i,...(typeof data==='string'?{event:data}:data)})),
      closedAt:start+50,elapsedMs:50,startup:{core:2,ready:3},exitCode:0,errors:[],
      panesVisible:phase==='before',windowKind:'no-workspace'};
  };
  const lab={stage:'assert-after',failure:'automatic-restore',passed:false,windowRestore:'unverified',
    previewRestore:'observed',installSource:'independent-local-media',relaunch:'explicit-copy',
    checks:Object.fromEntries(('baseVerified browserCallback editorReady cancel corruptionRejected verifiedDownload '+
      'deferred saved handoffStopped gateQuit fullInstall targetVerified reopened savedContentAfterExplicitOpen agentReused').split(' ').map(k=>[k,true])),
    installation:{exitCode:0,timedOut:false,elapsedMs:20},installStartedAt:55,installMs:23,
    transfer:{zone:3,mediaSha256:sha,downloadSha256:sha,downloadLaunched:false,bytes:1024,acceptedAt:20},
    provider:{corruption:{complete:true,bytes:1024,sha256:setup},verifiedStream:{complete:true,bytes:1024,sha256:sha},
      challenges:1,redemptions:1,grants:3,browserReturns:1,fixtureRejectedByInstalledKey:true,downloads:3,disconnections:1},
    agentBefore:{'openai.chatgpt':'qa'},agentAfter:{'openai.chatgpt':'qa'},
    runs:[row('before',pair.base,['dirty-markdown-with-preview',{event:'dirty-preview-rendered',height:654,width:232},
        ...geometry(true),'verified-cancel',{event:'checksum-rejected',bytes:1024,expectedSha256:sha},
        'verified-bad','fixture-later','verified-later','fixture-save','sample-saved','edit-on-disk','inert-handoff',
        'verified-stopped','request-retry','fixture-retry','lab-transfer-accepted']),
      row('after',pair.target,[{event:'restored-preview-rendered',height:654,width:232},...geometry(false),
        'restored-preview','restored-content','explicit-open','verified-saved-document'])]};
  const s={...pair,mode:'offline',result:'failed',reason:'guest-run-failed',guestCheckpoint:'assert-after'};
  return {local,s,lab};
}

test('a restore-only failure remains failed, even with complete removal',()=>{
  const {local,s,lab}=fixtures();
  assert.ok(machineEvidence(local,id,setup));
  restoreOnly(s,lab);
  assert.equal(s.result,'failed');
  assert.equal(lab.passed,false);
});
test('a missing disk, VM removal, machine digest, ownership or setup check blocks the next guest',()=>{
  for(const [name,field,value] of [
    ['guest-cleanup','removedDisk',false],['guest-cleanup','removedVM',false],
    ['guest-cleanup','removedTemporaryFiles',false],['guest-cleanup','runId','stale'],
    ['guest-setup','exitCode','0'],['guest-setup','timedOut',true],['guest-setup','isolated',false],
    ['machine','parent','other.vhdx'],['ready','Id',randomUUID()],['ready','diskId',randomUUID()],['guest-unregistered','machineSha256',setup],
    ['guest-unregistered','vmId',randomUUID()],['machine','Name','EditorLM-Clean']]) {
    const {local}=fixtures();
    local.values[name+'.json'][field]=value;
    assert.throws(()=>machineEvidence(local,id,setup));
  }
});
test('other failures, missing observations or a different active pane cannot count as welcome coverage',()=>{
  const first=(row,name)=>row.events.find(e=>e.event===name);
  for(const change of [
    l=>l.failure='checksum', l=>l.checks.corruptionRejected=false, l=>l.installation.timedOut=true,
    l=>l.checks.extra=true, l=>l.runs[0].exitCode=1, l=>l.runs[0].errors.push('error'),
    l=>first(l.runs[1],'tabs-before-explicit-open').groups[0].active='other',
    l=>first(l.runs[1],'explicit-open').at=3,l=>l.runs[1].events.pop(),
    l=>l.runs[0].events.push({event:'sample-saved',at:7}),
    l=>first(l.runs[1],'editor-usable').unobscured=false,l=>l.transfer.downloadLaunched=true,
    l=>l.runs[1].events.push({event:'error',at:3}),l=>l.agentAfter={},l=>l.runs[0].closedAt=1,
    l=>l.runs[0].panesVisible=false,l=>l.runs[1].events.push({event:'sample-saved',at:125}),
    l=>first(l.runs[0],'pane-geometry').panes[0].sourceHit=false,
    l=>first(l.runs[1],'pane-geometry').panes[1].previewHeight=0,
    l=>first(l.runs[1],'pane-geometry').panes[0].sourceText=true,
    l=>first(l.runs[1],'tabs-at-measurement').groups[0].active='source-text',
    l=>l.installation.elapsedMs=600001,l=>delete l.installation.elapsedMs,l=>l.installMs=19,
    l=>l.installStartedAt=20,l=>l.runs[1].startup.failed=true,l=>first(l.runs[0],'/ready').status=400,
    l=>l.runs[1].events.push({event:'probe-error-unexpected',at:145}),
    l=>l.provider.corruption.complete=false,l=>l.provider.disconnections=2,l=>l.runs[1].elapsedMs=0,
    l=>first(l.runs[1],'restored-preview-rendered').width=0,l=>l.runs[1].events.push({event:'source-open',at:125})]) {
    const {s,lab}=fixtures();change(lab);assert.throws(()=>restoreOnly(s,lab));
  }
});

test('preflight binds the intended receipt revision and target, including both paths across the 2.8 boundary',()=>{
  for(const [current,base,target,forward,previousBase] of [
    ['2.7.66','2.7.65','2.7.66',false],['2.7.66','2.7.66','2.7.60066',true],
    ['2.8.0','2.7.66','2.8.0',false],['2.8.0','2.7.65','2.8.0',false,'2.7.65'],
    ['2.8.0','2.8.0','2.8.60000',true],['2.8.1','2.8.0','2.8.1',false],['2.8.1','2.8.1','2.8.60001',true]]) {
    const expected={expectedTarget:target,productRevision:rev,forward,previousBase};
    const actual={base,target,productRevision:rev};
    verifyIntendedPair(expected,current,actual);
    if(current==='2.8.0'&&!forward){
      const other=previousBase?'2.7.66':'2.7.65';
      assert.throws(()=>verifyIntendedPair(expected,current,{...actual,base:other}));
      assert.throws(()=>verifyIntendedPair({...expected,previousBase:previousBase?undefined:'2.7.65'},current,actual));
    }
    for(const wrong of [{previousBase:''},{previousBase:'2.7.64'},{expectedTarget:'2.7.67'},{expectedTarget:'2.7.70'},{expectedTarget:'2.7.60070'},{productRevision:pair.baseRevision},{expectedTarget:null},
      {forward:!forward},{expectedTarget:undefined},{productRevision:'short'}]){
      assert.throws(()=>verifyIntendedPair({...expected,...wrong},current,actual));
    }
    assert.throws(()=>verifyIntendedPair(expected,current,{...actual,base:'2.7.69'}));
    assert.throws(()=>verifyIntendedPair(expected,current,{...actual,productRevision:pair.baseRevision}));
    assert.throws(()=>verifyIntendedPair(expected,current==='2.8.0'?'2.7.66':'2.8.0',actual));
  }
});

// Exercise real parameter binding and guards on both supported engines. The
// caller and guest are deliberately the same directory and the report
// supervisor is active, so even valid selections must stop before Git or WSL.
for(const [executable,major] of [['powershell.exe',5],['pwsh.exe',7]]) {
  test('direct QA option has no prompt or implicit default in '+executable,{skip:process.platform!=='win32'},t=>{
    const {spawnSync}=require('node:child_process');
    assert.ok(process.env.EDITORLM_TEST_REPORT);
    const shell=String.raw`
      $ErrorActionPreference='Stop'
      $root=(Get-Location).Path
      $script=Join-Path $root 'scripts\Test-DesktopQaSequence.ps1'
      if(!$env:EDITORLM_TEST_REPORT){throw 'test report required'}
      $common=@{GuestCheckout=$root;GuestRevision=('1'*40);ExpectedTarget='2.8.0';ProductRevision=('2'*40)}
      function Confirm-Guard([hashtable]$Flags,[string]$Expected) {
        try { & $script @common @Flags }
        catch { if($_.Exception.Message -clike $Expected){return};throw }
        throw 'test input unexpectedly accepted'
      }
      Confirm-Guard @{} 'Dedicated run required'
      Confirm-Guard @{PreviousBase='2.7.65'} 'Dedicated run required'
      Confirm-Guard @{PreviousBase='2.7.65';PrepareAndRun=$true} 'Dedicated run required'
      Confirm-Guard @{PreviousBase='2.7.65';Forward=$true} 'PreviousBase only*'
      foreach($bad in @('', $null, '2.7.64', '2.7.66', '2.7.65 ')){
        Confirm-Guard @{PreviousBase=$bad} 'PreviousBase only*'
      }
      try { & $script @common -PreviousBase;throw 'missing value accepted' }
      catch {if($_.FullyQualifiedErrorId -notlike 'MissingArgument*'){throw}}
      foreach($target in '2.7.66','2.7.60066','2.7.70','2.8.60000','2.8.1') {
        $common.ExpectedTarget=$target
        Confirm-Guard @{PreviousBase='2.7.65'} 'PreviousBase only*'
        Confirm-Guard @{Forward=($target -in '2.7.60066','2.8.60000')} 'Dedicated run required'
      }
      [Console]::WriteLine($PSVersionTable.PSVersion.Major)
    `;
    const r=spawnSync(executable,['-NoLogo','-NoProfile','-NonInteractive','-Command',shell],
      {cwd:path.resolve(__dirname,'../..'),encoding:'utf8',windowsHide:true,timeout:20000});
    if(r.error?.code==='ENOENT')return t.skip('shell unavailable');
    assert.equal(r.status,0,r.stderr);
    assert.equal(Number(r.stdout.trim()),major);
  });
}

test('a specific clean report, revision, launch time and exit status are mandatory',t=>{
  const tmp=fs.realpathSync.native(os.tmpdir());
  assert.ok(process.env.EDITORLM_TEST_REPORT && /^elm-[a-zA-Z0-9]{6}$/.test(path.basename(tmp)));
  const root=fs.mkdtempSync(path.join(tmp,'sequence-'));
  t.after(()=>fs.rmSync(root,{recursive:true}));
  const label='desktop-qa-local';
  const stamp=new Date(Date.now()-2000).toISOString();
  const ref=stamp.slice(0,10)+'/'+stamp.slice(11,19).replaceAll(':','')+'-'+label+'-abc123';
  const folder=path.join(root,'test-reports',ref);
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,'result.json'),JSON.stringify({test:label,revision:rev,started:stamp,ended:stamp,
    exitCode:0,outcome:'passed',signal:null}),{flag:'wx'});
  assert.ok(batch(root,ref,label,rev,0,0,[]));
  for(const args of [[ref,label,rev,Date.now(),0],[ref,label,rev,0,1],[ref,label,pair.baseRevision,0,0],
    [ref,'desktop-qa-summary',rev,0,0],['../../'+ref,label,rev,0,0]])assert.throws(()=>batch(root,...args,[]));
});

// Both supported bases must bind to the very same target. Also exercise the next ordinary patch.
for(const selected of [pair,...['2.7.65','2.7.66'].map(base=>({...pair,base,target:'2.8.0'})),
  {...pair,base:'2.8.0',target:'2.8.1'}]) {
test('guest evidence pins the selected base and its access sources: '+selected.base,()=>{
  const pair=selected, basePins={'gate.cjs':setup};
  const host={schema:'editorlm.qa.unattended.v1',revision:rev,runId:id,cleanSource:true,mode:'check',
    artifacts:'passed',inputs:{previous:pair.base,baseAccess:basePins,before:{version:pair.base,source:pair.baseRevision,bytes:512,sha256:setup,vsixSha256:setup},
      after:{version:pair.target,source:pair.productRevision,sha256:sha,bytes:1024,vsixSha256:pair.vsixSha256}}};
  const local=record({'unattended-host.json':host},{'unattended-host.json':sha});
  const summary={...host,...pair,targetVsixSha256:pair.vsixSha256,evidence:id,result:'ready',baseInstallerSha256:setup,
    baseVsixSha256:setup,hostRecordSha256:sha,releaseEligible:false,localOnly:true,
    stages:{registrationTools:'ready',guestTools:'ready',freshGuest:'not-run',installerInputs:'passed',
      liveRegistration:'not-run',liveUpdate:'not-run',windowsPrompt:'not-run'}};
  const verified={...pair,basePins,baseInstallerSha256:setup,baseVsixSha256:setup,baseInstallerBytes:512};
  const check=fields=>guestRun('check',local,record({'unattended-desktop.json':{...summary,...fields}}),id,rev,verified,false);
  assert.deepEqual(check({}),{result:'ready'});
  const other=pair.base==='2.7.65'?'2.7.66':'2.7.65';
  const saved=host.inputs;
  for(const wrong of [{previous:other},{previous:undefined},{baseAccess:{}},{baseAccess:{'gate.cjs':sha}},
    {before:{...saved.before,version:other}},{before:{...saved.before,source:pair.productRevision}},
    {after:{...saved.after,version:'2.7.70'}},{after:{...saved.after,source:pair.baseRevision}},
    {after:{...saved.after,sha256:setup}},{after:{...saved.after,vsixSha256:setup}}]) {
    host.inputs={...saved,...wrong};
    assert.throws(()=>check({}));
  }
  host.inputs=saved;
  for(const [field,value] of Object.entries({bytes:256,sha256:sha,vsixSha256:sha})) {
    const before=host.inputs.before;
    host.inputs.before={...before,[field]:value};
    assert.throws(()=>check({baseInstallerSha256:host.inputs.before.sha256,baseVsixSha256:host.inputs.before.vsixSha256}));
    host.inputs.before=before;
  }
  for(const f of [{runId:'wrong'},{evidence:'old'},{hostRecordSha256:setup},{cleanSource:false},{target:'2.0.0'},
    {releaseEligible:true},{installerSha256:setup},{targetVsixSha256:setup}])assert.throws(()=>check(f));
});

test('registration, delivery and both receipts must belong together: '+selected.base,()=>{
  const pair=selected, other=pair.base==='2.7.65'?'2.7.66':'2.7.65';
  const receipts={baseReceipt:{sha256:setup,run:1,certificate:false},targetReceipt:{sha256:sha,run:2,certificate:false}};
  const pins={basePins:{'gate.cjs':setup},targetPins:{'gate.cjs':sha}};
  const baseChecks={...receipts,baseInstallerSha256:setup,baseVsixSha256:setup};
  const preflight={...pair,...baseChecks,...pins};
  const source={...baseChecks,inputs:{...pair,...pins,forward:false}};
  const fields={...pair,revision:rev,runId:id,localOnly:true,releaseEligible:false,liveUpdate:false,
    liveRegistration:false,result:'passed-local'};
  const client={controller:'gate.cjs',ui:'fixture',savedProfile:true,project:'initialized-retained-removed',
    base:pair.base,target:pair.target,offerShownOnce:true,currentAtTarget:true,downloadRedirect:303,
    baseGate:'baseline/desktop/access',targetGate:'desktop/access'};
  const delivery={offer:{version:pair.target,bytes:pair.installerBytes,sha256:pair.installerSha256}};
  const d={
    'registration-journey.json':{source:structuredClone(source),schema:'editorlm.qa.desktop.registration.journey.v1',runId:id,revision:rev,
      localOnly:true,stage:'complete',result:'passed',delivery:'passed-local',externalMail:false,
      productionAccount:false,releaseProof:false,nativeOsDispatch:false,workerSucceeded:true,reset:true,
      browserNetworkResponses:0,renderer:{profileRemoved:true,browserNetworkResponses:0},
      observed:{expiredCode:410,assignments:1,afterRepeat:1,afterReturn:1,client,delivery}},
    'offline-registration.json':{source,...fields,schema:'editorlm.qa.desktop.offline-registration.v1',
      nativeOsDispatch:false,externalMail:false,checks:{reset:true,client,delivery}},
    'offline-delivery.json':{...receipts,...fields,schema:'editorlm.qa.desktop.delivery.v1',installerExecuted:false,
      productionStorageContacted:false,approvalCreated:false,windowsPrompt:false,
      source:'registration-response-replay',transport:'local-file-replay',
      checks:{cleanup:true,rechecked:true,rangeResume:true,fullDownload:true,originMarked:true,digest:true,noSecondTransfer:true},
      transfer:{transferred:pair.installerBytes,downloadSha256:sha,grantsRequested:2,grantResponsesFromService:0,originMarked:true}},
  };
  const run=(values,forward=false,expected=preflight)=>registration({...record(values),folder:id},rev,forward,expected);
  assert.deepEqual(run(d),pair);
  assert.throws(()=>run(d,true));
  for(const mismatch of [{base:other},{baseRevision:rev},{baseReceipt:receipts.targetReceipt},
    {baseInstallerSha256:sha},{basePins:pins.targetPins}]) assert.throws(()=>run(d,false,{...preflight,...mismatch}));
  for(const change of [o=>o['registration-journey.json'].runId='stale',
    o=>o['registration-journey.json'].source.inputs.base=other,
    o=>o['offline-registration.json'].source.inputs.base=other,
    o=>o['offline-registration.json'].source.inputs.forward=true,
    o=>o['offline-registration.json'].source.inputs.baseRevision=rev,
    o=>o['offline-registration.json'].source.baseReceipt=receipts.targetReceipt,
    o=>o['offline-registration.json'].checks.client.base=other,
    o=>o['offline-delivery.json'].baseReceipt=receipts.targetReceipt,
    o=>o['offline-delivery.json'].targetReceipt=receipts.baseReceipt,
    o=>o['offline-delivery.json'].base=other,
    o=>o['offline-registration.json'].checks.reset=false,
    o=>o['offline-delivery.json'].checks.cleanup=false,
    o=>o['offline-delivery.json'].approvalCreated=true,
    o=>o['offline-delivery.json'].source='other',
    o=>o['offline-delivery.json'].transport='other',
    o=>o['offline-delivery.json'].transfer.grantsRequested=1,
    o=>o['offline-delivery.json'].transfer.grantResponsesFromService=2,
    o=>o['offline-delivery.json'].transfer.originMarked=false,
    o=>o['offline-delivery.json'].checks.noSecondTransfer=false,
    o=>o['offline-delivery.json'].transfer.downloadSha256=setup,
    o=>o['offline-registration.json'].checks.delivery.offer.version=pair.base,
    o=>o['offline-registration.json'].checks.client.offerShownOnce=false]) {
    const altered=structuredClone(d); change(altered); assert.throws(()=>run(altered));
  }
});

}

for(const [base,target] of [['2.7.66','2.7.60066'],['2.8.0','2.8.60000'],['2.8.1','2.8.60001']])
test('private forward guest evidence omits both baseline keys instead of using null: '+target,()=>{
  const forward={...pair,base,target,baseRevision:pair.productRevision,
    baseInstallerBytes:512,baseInstallerSha256:setup,baseVsixSha256:setup};
  const host={schema:'editorlm.qa.unattended.v1',revision:rev,runId:id,cleanSource:true,mode:'check',
    artifacts:'passed',inputs:{before:{version:forward.base,source:forward.baseRevision,bytes:512,sha256:setup,vsixSha256:setup},
      after:{version:forward.target,source:forward.productRevision,sha256:sha,bytes:1024,vsixSha256:forward.vsixSha256}}};
  const report=record({'unattended-desktop.json':{...host,...forward,targetVsixSha256:forward.vsixSha256,
    evidence:id,result:'ready',hostRecordSha256:sha,releaseEligible:false,localOnly:true,
    stages:{registrationTools:'ready',guestTools:'ready',freshGuest:'not-run',installerInputs:'passed',
      liveRegistration:'not-run',liveUpdate:'not-run',windowsPrompt:'not-run'}}});
  const check=extra=>guestRun('check',record({'unattended-host.json':{...host,inputs:{...host.inputs,...extra}}},
    {'unattended-host.json':sha}),report,id,rev,forward,false);
  assert.deepEqual(check({}),{result:'ready'});
  for(const invalid of [{previous:null},{baseAccess:null},{previous:forward.base},{baseAccess:{'gate.cjs':setup}}])
    assert.throws(()=>check(invalid),/unexpected-baseline/);
});

test('a later Relaunch never clears a prior failure or reuses an earlier machine',()=>{
  const one={Id:randomUUID(),Name:'first',root:'dir1',disk:'vhd1',runId:'first-run',diskId:randomUUID()};
  const two={Id:randomUUID(),Name:'second',root:'dir2',disk:'vhd2',runId:'second-run',diskId:one.diskId};
  checkDistinct(one,two);
  for(const key of ['Id','Name','root','disk','runId'])assert.throws(()=>checkDistinct(one,{...two,[key]:one[key].toUpperCase()}));
  assert.equal(combinedResult({phase:'relaunch',offline:'failed',relaunch:'passed-local'}),'failed');
  assert.equal(combinedResult({phase:'offline',offline:'passed-local'}),'in-progress');
  assert.equal(combinedResult({phase:'relaunch',offline:'passed-local',relaunch:'passed-local'}),'passed-local');
  const links=[{id,digests:{'result.json':sha}}];
  const prior=require('node:crypto').createHash('sha256').update(JSON.stringify(links)).digest('hex');
  nextStep(prior,links);
  links[0].digests['result.json']=setup;
  assert.throws(()=>nextStep(prior,links));
  assert.throws(()=>nextStep(prior,[]));
});
