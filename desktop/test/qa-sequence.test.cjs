'use strict';
// No service, VM, browser, media, credentials or network is used here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {randomUUID} = require('node:crypto');
const {batch,machineEvidence,restoreOnly,guestRun,registration,nextStep,checkDistinct,combinedResult}=require('./qa-sequence.cjs');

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
  const row=(phase,version,events)=>({phase,version,events:[{event:'editor-usable',extensionId:'openai.chatgpt',
    activeFrame:true,unobscured:true,login:true,at:3},...events,{event:'observed-window-closed',at:9}],closedAt:10,
    exitCode:0,errors:[],panesVisible:phase==='before'});
  const lab={stage:'assert-after',failure:'automatic-restore',passed:false,windowRestore:'unverified',
    previewRestore:'observed',installSource:'independent-local-media',relaunch:'explicit-copy',
    checks:Object.fromEntries(('baseVerified browserCallback editorReady cancel corruptionRejected verifiedDownload '+
      'deferred saved handoffStopped gateQuit fullInstall targetVerified reopened savedContentAfterExplicitOpen agentReused').split(' ').map(k=>[k,true])),
    installation:{exitCode:0,timedOut:false},transfer:{zone:3,mediaSha256:sha,downloadSha256:sha,downloadLaunched:false},
    agentBefore:{'openai.chatgpt':'qa'},agentAfter:{'openai.chatgpt':'qa'},
    runs:[row('before',pair.base,[{event:'sample-saved',at:4},{event:'gate-quit',at:8}]),
      row('after',pair.target,[{event:'restored-preview-rendered',at:4},
        {event:'tabs-before-explicit-open',at:5,source:1,preview:1,displayed:0,groups:[
          {active:'welcome',tabs:['source-text','welcome']},{active:'preview',tabs:['preview']}]},
        {event:'explicit-open',at:6},{event:'verified-saved-document',at:7}])]};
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
test('other failures, missing observations or a different active pane cannot count as Setup',()=>{
  for(const change of [
    l=>l.failure='checksum', l=>l.checks.corruptionRejected=false, l=>l.installation.timedOut=true,
    l=>l.checks.extra=true, l=>l.runs[0].exitCode=1, l=>l.runs[0].errors.push('error'),
    l=>l.runs[1].events[2].groups[0].active='other',l=>l.runs[1].events[3].at=3,
    l=>l.runs[1].events.pop(),l=>l.runs[0].events.push({event:'sample-saved',at:7}),
    l=>l.runs[1].events[0].unobscured=false,l=>l.transfer.downloadLaunched=true,
    l=>l.runs[1].events.push({event:'error',at:3}),l=>l.agentAfter={},l=>l.runs[0].closedAt=1]) {
    const {s,lab}=fixtures();change(lab);assert.throws(()=>restoreOnly(s,lab));
  }
});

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

test('different run id or metadata cannot use another step’s evidence',()=>{
  const host={schema:'editorlm.qa.unattended.v1',revision:rev,runId:id,cleanSource:true,mode:'check',
    artifacts:'passed',inputs:{before:{version:pair.base,source:pair.baseRevision,bytes:512,sha256:setup,vsixSha256:setup},
      after:{version:pair.target,source:pair.productRevision,sha256:sha,bytes:1024,vsixSha256:pair.vsixSha256}}};
  const local=record({'unattended-host.json':host},{'unattended-host.json':sha});
  const summary={...host,...pair,targetVsixSha256:pair.vsixSha256,evidence:id,result:'ready',baseInstallerSha256:setup,
    baseVsixSha256:setup,hostRecordSha256:sha,releaseEligible:false,localOnly:true,
    stages:{registrationTools:'ready',guestTools:'ready',freshGuest:'not-run',installerInputs:'passed',
      liveRegistration:'not-run',liveUpdate:'not-run',windowsPrompt:'not-run'}};
  const verified={...pair,baseInstallerSha256:setup,baseVsixSha256:setup,baseInstallerBytes:512};
  const check=fields=>guestRun('check',local,record({'unattended-desktop.json':{...summary,...fields}}),id,rev,verified,false);
  assert.deepEqual(check({}),{result:'ready'});
  for(const [field,value] of Object.entries({bytes:256,sha256:sha,vsixSha256:sha})) {
    const before=host.inputs.before;
    host.inputs.before={...before,[field]:value};
    assert.throws(()=>check({baseInstallerSha256:host.inputs.before.sha256,baseVsixSha256:host.inputs.before.vsixSha256}));
    host.inputs.before=before;
  }
  for(const f of [{runId:'wrong'},{evidence:'old'},{hostRecordSha256:setup},{cleanSource:false},{target:'2.0.0'},
    {releaseEligible:true},{installerSha256:setup},{targetVsixSha256:setup}])assert.throws(()=>check(f));
});

test('the registration controller, delivery proof and selected version must belong together',()=>{
  const fields={...pair,revision:rev,runId:id,localOnly:true,releaseEligible:false,liveUpdate:false,
    liveRegistration:false,result:'passed-local'};
  const client={controller:'gate.cjs',ui:'fixture',savedProfile:true,project:'initialized-retained-removed',
    base:pair.base,target:pair.target,offerShownOnce:true,currentAtTarget:true,downloadRedirect:303,
    baseGate:'baseline/desktop/access',targetGate:'desktop/access'};
  const delivery={offer:{version:pair.target,bytes:pair.installerBytes,sha256:pair.installerSha256}};
  const d={
    'registration-journey.json':{schema:'editorlm.qa.desktop.registration.journey.v1',runId:id,revision:rev,
      localOnly:true,stage:'complete',result:'passed',delivery:'passed-local',externalMail:false,
      productionAccount:false,releaseProof:false,nativeOsDispatch:false,workerSucceeded:true,reset:true,
      browserNetworkResponses:0,renderer:{profileRemoved:true,browserNetworkResponses:0},
      observed:{expiredCode:410,assignments:1,afterRepeat:1,afterReturn:1,client,delivery}},
    'offline-registration.json':{...fields,schema:'editorlm.qa.desktop.offline-registration.v1',
      nativeOsDispatch:false,externalMail:false,checks:{reset:true,client,delivery}},
    'offline-delivery.json':{...fields,schema:'editorlm.qa.desktop.delivery.v1',installerExecuted:false,
      productionStorageContacted:false,approvalCreated:false,windowsPrompt:false,
      source:'registration-response-replay',transport:'local-file-replay',
      checks:{cleanup:true,rechecked:true,rangeResume:true,fullDownload:true,originMarked:true,digest:true,noSecondTransfer:true},
      transfer:{transferred:pair.installerBytes,downloadSha256:sha,grantsRequested:2,grantResponsesFromService:0,originMarked:true}},
  };
  const run=(values,forward=false)=>registration({...record(values),folder:id},rev,forward);
  assert.deepEqual(run(d),pair);
  assert.throws(()=>run(d,true));
  for(const change of [o=>o['registration-journey.json'].runId='stale',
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
