'use strict';
// Receipt cross-checks for the local sequence. This module never starts a VM,
// imports a prior run for a new test or turns a failed restore into a pass.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual: same} = require('node:util');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const guid = /^(?![0-]+$)[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const run = /^\d{4}-\d\d-\d\d\/\d{6}-[A-Za-z0-9-]+-[A-Za-z0-9_-]{6}$/;
const steps = ['journey','check','offline','relaunch'];
const ensure = (ok, code) => { if (!ok) throw new Error(code); };
function expect(value,fields) {
  ensure(value && Object.entries(fields).every(([k,v]) => same(value[k],v)), 'mismatch');
}
function batch(root, id, label, revision, since, exit, links) {
  ensure(run.test(id) && id.slice(18,-7)===label && commit.test(revision),'report-id');
  const folder=path.resolve(root,'test-reports',id);
  for (const dir of [root,path.join(root,'test-reports'),path.dirname(folder),folder])
    ensure(fs.realpathSync.native(dir)===dir && !fs.lstatSync(dir).isSymbolicLink(),'report-directory');
  const digests={};
  function read(name) {
    const file=path.join(folder,name), st=fs.lstatSync(file);
    ensure(st.isFile() && st.nlink===1 && st.size>0 && st.size<4*1024*1024,'file');
    const bytes=fs.readFileSync(file);
    digests[name]=sha(bytes);
    return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
  }
  const result=read('result.json');
  expect(result,{test:label,revision,exitCode:exit,outcome:exit?'failed':'passed',signal:null});
  const start=Date.parse(result.started), end=Date.parse(result.ended);
  ensure(start>=since && end>=start && end<=Date.now() &&
    result.started.replace(/[:T]/g, c=>c==='T'?'/':'').slice(0,17)===id.slice(0,17),'report-order');
  links.push({id,revision,digests});
  return {read,digests,folder,start,end};
}

function registration(stage,revision,forward,preflight) {
  const j=stage.read('registration-journey.json'), r=stage.read('offline-registration.json');
  const d=stage.read('offline-delivery.json');
  const runId=path.basename(path.dirname(stage.folder))+'/'+path.basename(stage.folder);
  expect(j,{schema:'editorlm.qa.desktop.registration.journey.v1',revision,runId,localOnly:true,
    stage:'complete',result:'passed',delivery:'passed-local',externalMail:false,productionAccount:false,
    releaseProof:false,nativeOsDispatch:false,workerSucceeded:true,reset:true,browserNetworkResponses:0});
  expect(j.renderer,{profileRemoved:true,browserNetworkResponses:0});
  expect(j.observed,{expiredCode:410,assignments:1,afterRepeat:1,afterReturn:1});
  const {base,target,baseRevision,productRevision,installerBytes,installerSha256,vsixSha256}=r;
  const pair={base,target,baseRevision,productRevision,installerBytes,installerSha256,vsixSha256};
  ensure([baseRevision,productRevision].every(s=>commit.test(s)) && [installerSha256,vsixSha256].every(s=>hash.test(s)) &&
    [base,target].every(s=>/^\d+\.\d+\.\d+$/.test(s)) && base!==target &&
    Number.isSafeInteger(installerBytes) && installerBytes>0 && forward===(baseRevision===productRevision),'pair');
  // Two paths may end at the same installer. Compare both source trees and
  // receipt identities before any guest is provisioned, not just the target.
  expect(preflight,pair);
  const {baseReceipt,targetReceipt,baseInstallerSha256,baseVsixSha256,basePins,targetPins}=preflight;
  ensure([baseReceipt,targetReceipt].every(row=>Number.isSafeInteger(row?.run) && row.run>0 &&
    hash.test(row.sha256)) && baseReceipt.sha256!==targetReceipt.sha256,'receipts');
  expect(r.source,{baseReceipt,targetReceipt,baseInstallerSha256,baseVsixSha256});
  expect(r.source.inputs,{...pair,forward,basePins,targetPins});
  expect(j,{source:r.source});
  expect(d,{baseReceipt,targetReceipt});
  const fields={runId,revision,localOnly:true,releaseEligible:false,liveRegistration:false,liveUpdate:false,result:'passed-local'};
  expect(r,{...fields,schema:'editorlm.qa.desktop.offline-registration.v1',nativeOsDispatch:false,externalMail:false});
  expect(r.checks,{reset:true,client:j.observed.client,delivery:j.observed.delivery});
  expect(r.checks.delivery.offer,{version:target,bytes:installerBytes,sha256:installerSha256});
  expect(r.checks.client,{base,target,controller:'gate.cjs',ui:'fixture',savedProfile:true,
    project:'initialized-retained-removed',offerShownOnce:true,currentAtTarget:true,downloadRedirect:303,
    baseGate:forward?'desktop/access':'baseline/desktop/access',targetGate:'desktop/access'});
  expect(d,{...fields,...pair,schema:'editorlm.qa.desktop.delivery.v1',installerExecuted:false,
    productionStorageContacted:false,approvalCreated:false,windowsPrompt:false,
    source:'registration-response-replay',transport:'local-file-replay'});
  expect(d.checks,{cleanup:true,rechecked:true,rangeResume:true,fullDownload:true,originMarked:true,digest:true,noSecondTransfer:true});
  expect(d.transfer,{transferred:installerBytes,downloadSha256:installerSha256,
    grantsRequested:2,grantResponsesFromService:0,originMarked:true});
  return pair;
}

function machineEvidence(local,runId,baseSha) {
  const machine=local.read('machine.json'), ready=local.read('ready.json');
  ensure(guid.test(machine.Id) && guid.test(machine.diskId) && /^EditorLM-UpdateQA-[a-f0-9]{12}$/.test(machine.Name),'vm-id');
  expect(machine,{runId,setupSha256:baseSha,parent:'C:\\HyperV\\EditorLM-Clean\\EditorLM-Clean.vhdx'});
  expect(ready,machine);
  expect(local.read('guest-unregistered.json'),{schema:'editorlm.qa.windows.unregistered.v1',runId,
    vmId:machine.Id,machineSha256:local.digests['machine.json']});
  expect(local.read('guest-setup.json'),{schema:'editorlm.qa.windows.setup.v1',runId,
    fresh:true,isolated:true,exitCode:0,timedOut:false,installerSha256:baseSha});
  expect(local.read('guest-cleanup.json'),{schema:'editorlm.qa.windows.cleanup.v1',runId,
    attempted:true,removedVM:true,removedDisk:true,removedTemporaryFiles:true});
  return machine;
}

function restoreOnly(s,lab) {
  expect(s,{mode:'offline',result:'failed',reason:'guest-run-failed',guestCheckpoint:'assert-after'});
  expect(lab,{stage:'assert-after',failure:'automatic-restore',passed:false,windowRestore:'unverified',
    previewRestore:'observed',installSource:'independent-local-media',relaunch:'explicit-copy'});
  const keys='baseVerified browserCallback editorReady cancel corruptionRejected verifiedDownload deferred saved '+
    'handoffStopped gateQuit fullInstall targetVerified reopened savedContentAfterExplicitOpen agentReused';
  ensure(same(lab.checks,Object.fromEntries(keys.split(' ').map(k=>[k,true]))),'other-failure');
  const positive=n=>Number.isSafeInteger(n) && n>0;
  expect(lab.installation,{exitCode:0,timedOut:false});
  ensure(positive(lab.installation.elapsedMs) && lab.installation.elapsedMs<=600000 &&
    positive(lab.installMs) && lab.installMs>=lab.installation.elapsedMs && positive(lab.installStartedAt),'install-duration');
  expect(lab.transfer,{zone:3,mediaSha256:s.installerSha256,downloadSha256:s.installerSha256,
    bytes:s.installerBytes,downloadLaunched:false});
  expect(lab.provider,{challenges:1,redemptions:1,grants:3,browserReturns:1,fixtureRejectedByInstalledKey:true,
    downloads:3,disconnections:1});
  ensure(lab.runs.length===2 && lab.agentBefore?.['openai.chatgpt'] && same(lab.agentBefore,lab.agentAfter),'reopen');
  const [a,b]=lab.runs;
  require('./unattended-desktop.cjs').verifyTransfer({sha256:s.installerSha256,bytes:s.installerBytes},lab.provider,a);
  function event(row,name) {
    const matches=row.events.filter(e=>e.event===name);
    ensure(matches.length===1 && positive(matches[0].at) && matches[0].at<=row.closedAt,'event');
    return matches[0];
  }
  function ordered(row,...names) {
    let previous=-1, time=0;
    for (const name of names) {
      const item=event(row,name), index=row.events.indexOf(item);
      ensure(index>previous && item.at>=time,'event-order');
      previous=index; time=item.at;
    }
  }
  for (const row of [a,b]) {
    expect(row,{phase:row===a?'before':'after',version:row===a?s.base:s.target,exitCode:0,errors:[],
      panesVisible:row===a,windowKind:'no-workspace'});
    ensure(positive(row.elapsedMs) && positive(row.closedAt) && positive(row.startup?.core) &&
      positive(row.startup.ready) && !row.startup.failed && !row.events.some(e=>
        /^(?:error$|probe-error-|recovery$|\/workspace-(?:failed|trust|consent|agent-recovery)$)/.test(e.event)),'guest-process');
    for(const name of ['/ready','/workspace-ready'])expect(event(row,name),{status:200});
    event(row,'active-core-agent');
    expect(event(row,'protocol-registration-isolated'),{exactArguments:true});
    ordered(row,'present-request','editor-visible','editor-usable');
    const control=event(row,'editor-usable');
    expect(control,{extensionId:'openai.chatgpt',assistant:true,activeFrame:true,unobscured:true,login:true});
    const rendering=event(row,row===a?'dirty-preview-rendered':'restored-preview-rendered');
    ensure([control,rendering].every(p=>positive(p.width)&&positive(p.height)),'dimensions');
    for(const name of ['reload-sample','codex-reload-sample'])
      ensure(row.events.some(e=>e.event===name && positive(e.samples) && typeof e.seen==='boolean'),'reload');
  }
  ordered(a,'dirty-markdown-with-preview','tabs-at-measurement','pane-geometry','dirty-tab-counts',
    'verified-cancel','verified-bad','fixture-later','verified-later','fixture-save','edit-on-disk','inert-handoff',
    'verified-stopped','request-retry','fixture-retry','lab-transfer-accepted','observed-quit-request','observed-window-closed','gate-quit');
  ordered(a,'fixture-save','sample-saved','verified-stopped');
  ordered(b,'restored-preview-rendered','tabs-at-measurement','pane-geometry','tabs-before-explicit-open',
    'restored-preview','restored-content','explicit-open','verified-saved-document','observed-quit-request','observed-window-closed');
  ensure([lab.transfer.acceptedAt,event(a,'lab-transfer-accepted').at,event(a,'gate-quit').at,a.closedAt,
    lab.installStartedAt,lab.installStartedAt+lab.installation.elapsedMs,event(b,'editor-usable').at,b.closedAt]
    .every((t,i,all)=>positive(t) && (!i || t>=all[i-1])),'handoff-time');
  ensure(!b.events.some(e=>['sample-saved','source-open','preview-open','restored-source'].includes(e.event)) &&
    !b.startup.agentDownload && !b.startup.agentFiles && !b.startup.componentDownload,'second-action');
  const {visiblePair}=require('./windows-update-lab-readiness.cjs');
  const before=event(a,'dirty-tab-counts'), beforePanes=event(a,'pane-geometry').panes;
  ensure(visiblePair(before,beforePanes) && visiblePair(event(a,'tabs-at-measurement'),beforePanes) &&
    same(before.groups,event(a,'tabs-at-measurement').groups),'before-views');
  // The extension reports the active editorlm.welcome tab by view type.
  // Its displayed title is localized and may differ from the DOM title probe.
  const view=event(b,'tabs-before-explicit-open'), panes=event(b,'pane-geometry').panes;
  expect(view,{source:1,custom:0,preview:1,displayed:0});
  expect(event(b,'tabs-at-measurement'),{source:1,custom:0,preview:1,displayed:0,groups:view.groups});
  ensure(view.groups.length===2 && panes.length===2 && panes.every(p=>positive(p.width)&&positive(p.height)),'two-columns');
  const [left,right]=view.groups;
  expect(left,{column:1,focused:true,active:'welcome'});
  expect(right,{column:2,focused:false,active:'preview'});
  ensure(left.tabs.includes('source-text') && left.tabs.includes('welcome') && right.tabs.includes('preview'),'wrong-tabs');
  expect(panes[0],{sourceHit:false,sourceText:false,previewText:false,previewHit:false});
  expect(panes[1],{previewText:true,previewHit:true,welcome:false,sourceText:false,sourceHit:false});
  ensure(positive(panes[1].previewWidth)&&positive(panes[1].previewHeight),'hidden-preview');
}

function guestRun(mode,local,report,id,revision,pair,failed) {
  const {base,target,baseRevision,productRevision,installerSha256,installerBytes,vsixSha256}=pair;
  const h=local.read('unattended-host.json'), s=report.read('unattended-desktop.json');
  const common={schema:'editorlm.qa.unattended.v1',revision,mode,runId:id,cleanSource:true};
  expect(h,{...common,artifacts:'passed'});
  if (baseRevision!==productRevision) {
    expect(h.inputs,{previous:base});
    ensure(hash.test(pair.basePins?.['gate.cjs']),'base-pins');
    expect(h.inputs.baseAccess,pair.basePins);
  } else {
    ensure(!('previous' in h.inputs) && !('baseAccess' in h.inputs),'unexpected-baseline');
  }
  expect(h.inputs.before,{version:base,source:baseRevision,bytes:pair.baseInstallerBytes,
    sha256:pair.baseInstallerSha256,vsixSha256:pair.baseVsixSha256});
  expect(h.inputs.after,{version:target,source:productRevision,bytes:installerBytes,sha256:installerSha256,vsixSha256});
  const {sha256:baseInstallerSha256,vsixSha256:baseVsixSha256}=h.inputs.before;
  ensure(hash.test(baseInstallerSha256) && hash.test(baseVsixSha256) &&
    Number.isSafeInteger(pair.baseInstallerBytes) && pair.baseInstallerBytes>0,'base-hash');
  expect(s,{...common,base,target,productRevision,baseRevision,baseInstallerSha256,baseVsixSha256,
    targetVsixSha256:vsixSha256,installerSha256,evidence:id,localOnly:true,releaseEligible:false,
    result:failed?'failed':mode==='check'?'ready':'passed-local',hostRecordSha256:local.digests['unattended-host.json']});
  expect(s.stages,{installerInputs:'passed',liveRegistration:'not-run',liveUpdate:'not-run',windowsPrompt:'not-run'});
  if (mode==='check') {
    expect(s.stages,{registrationTools:'ready',guestTools:'ready',freshGuest:'not-run'});
    return {result:s.result};
  }
  const machine=machineEvidence(local,id,baseInstallerSha256);
  expect(s.stages,{freshGuest:'passed',guestCleanup:'passed'});
  const lab=local.read('lab-result.json'), record=local.read('windows-isolated-update.json');
  expect(record,{runId:id,revision,base,target,installerSha256,localOnly:true,liveRegistration:false,
    liveUpdate:false,windowsPromptTested:false,result:failed?'failed':'passed',details:lab});
  expect(lab,{runId:id,revision,installerSha256,passed:!failed});
  if (mode==='offline') {
    expect(s.stages,{localRegistration:'passed'});
    expect(record,{registrationEvidence:'verified-independent'});
    const proof=local.read('registration-contract.json'), evidence=local.read('registration-evidence.json');
    expect(proof,{revision,result:'passed',localOnly:true,registration:true,pkce:true,
      oneTimeRedeem:true,entitlement:true,emailVerified:true});
    expect(evidence,{runId:id,revision,cleanSource:true,result:'passed',disposableDatabaseRemoved:true,
      localMail:true,localAuthChecks:4,initialCredits:200,repeatedLoginCredits:200});
    expect(h.registration,{state:'passed',sha256:local.digests['registration-contract.json'],
      evidenceSha256:local.digests['registration-evidence.json']});
    expect(s,{registrationSha256:h.registration.sha256});
    if (failed) restoreOnly({...s,installerBytes},lab);
    else {
      expect(s.stages,{isolatedGate:'passed',separateInstaller:'passed',windowRestore:'observed',previewRestore:'observed'});
      const {requiresReview,stableReview}=require('./windows-update-lab-readiness.cjs');
      if (requiresReview(target)) {
        const after=lab.runs?.[1];
        ensure(after?.version===target && after.phase==='after' && stableReview(after),'sidebar-restore-unverified');
      }
    }
  } else {
    expect(record,{orderlyShutdown:true});
    expect(s.stages,{installerRelaunch:'observed',accountWindow:'detected-by-installer',separateInstaller:'passed'});
  }
  return {result:s.result,machine};
}

function verifyIntendedPair(state,current,actual) {
  const {base,target}=require('./registration-versions.cjs').pairVersions(current,state.forward,state.previousBase);
  ensure(commit.test(state.productRevision) && target===state.expectedTarget,'unexpected-target');
  expect(actual,{base,target,productRevision:state.productRevision});
}

function sourcePreflight(state,root) {
  const {guestRoot,guestRevision,revision,forward}=state;
  ensure(commit.test(guestRevision) && commit.test(revision) && path.isAbsolute(guestRoot),'scope');
  const {execFileSync}=require('node:child_process');
  const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  const current=JSON.parse(git('show',revision+':package.json')).version;
  const source=require('../../scripts/test-desktop-registration-linked.cjs').source(git,revision,forward,state.previousBase);
  const {base,target,baseRevision,productRevision,installerSha256,installerBytes,vsixSha256}=source.inputs;
  verifyIntendedPair(state,current,source.inputs);
  verifyGuestSource(guestRoot,guestRevision,productRevision);
  return {revision,guestRevision,base,target,baseRevision,productRevision,installerSha256,installerBytes,vsixSha256,
    basePins:source.inputs.basePins,targetPins:source.inputs.targetPins,
    baseInstallerSha256:source.baseInstallerSha256,baseVsixSha256:source.baseVsixSha256,
    baseReceipt:source.baseReceipt,targetReceipt:source.targetReceipt};
}

function verifyGuestSource(folder,revision,productRevision) {
  const {execFileSync}=require('node:child_process');
  const git=args=>execFileSync('git',args,{cwd:folder,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  require('./unattended-desktop.cjs').verifySource(productRevision,revision,git);
}

function verifiedSource(folder,revision,pair) {
  const qa=require('./unattended-desktop.cjs');
  verifyGuestSource(folder,revision,pair.productRevision);
  // Before using any guest credential, recheck current input bytes and the
  // independent Windows and same-version macOS VSIX receipts from disk.
  const dir=path.resolve(process.env.LOCALAPPDATA,'EditorLM','Development','Candidates');
  ensure(fs.realpathSync.native(dir)===dir,'input-root');
  const before=qa.release(dir,pair.base,true), after=qa.release(dir,pair.target,true);
  qa.validatePair(before,after,pair.productRevision===pair.baseRevision?undefined:pair.base);
  expect(before,{source:pair.baseRevision});
  expect(after,{source:pair.productRevision,sha256:pair.installerSha256,bytes:pair.installerBytes,vsixSha256:pair.vsixSha256});
  return {...pair,baseReceipt:before.buildReceipt,targetReceipt:after.buildReceipt,baseInstallerBytes:before.bytes,baseInstallerSha256:before.sha256,baseVsixSha256:before.vsixSha256};
}
function nextStep(previous,links) {
  ensure(hash.test(previous) && previous===sha(JSON.stringify(links)),'previous-evidence');
}
function checkDistinct(one,two) {
  // Hyper-V differencing disks can inherit the same parent identifier. Each
  // identifier is verified in its own machine, ready and retirement records.
  ensure(['Id','Name','root','disk','runId'].every(k=>one[k].toLowerCase()!==two[k].toLowerCase()),'reused-guest');
}
function combinedResult(output) {
  return output.restore || output.offline==='failed'?'failed':output.phase==='relaunch'?'passed-local':'in-progress';
}

function attest(state, output, root) {
  const {phase,revision,guestRevision,guestRoot,started,forward}=state;
  const index=steps.indexOf(phase);
  ensure(index>=0 && typeof forward==='boolean' && Number.isSafeInteger(started) && started>0 &&
    path.isAbsolute(guestRoot) && commit.test(guestRevision) && commit.test(revision),'scope');
  const links=output.links;
  const proof=[];
  const pre=batch(root,state.preflight,'desktop-qa-preflight',revision,started,0,proof);
  const record=pre.read('sequence.json');
  expect(record,{schema:'editorlm.qa.desktop.sequence.v1',phase:'preflight',runId:state.preflight,
    result:'ready',revision,guestRevision,target:state.expectedTarget,productRevision:state.productRevision});
  ensure(pre.digests['sequence.json']===state.preflightSha256,'preflight-changed');
  verifyIntendedPair(state,forward?record.base:record.target,record);
  output.preflight=proof[0];
  const first=batch(root,state.journey,'desktop-qa-linked',revision,pre.end,0,links);
  const pair=verifiedSource(guestRoot,guestRevision,registration(first,revision,forward,record));
  const {baseInstallerBytes,...pinned}=pair;
  expect(record,pinned);
  Object.assign(output,{revision,guestRevision,...pair,journey:'passed-local'});
  let since=first.end, previousGuest;
  const prior=state.confirmed||[];
  for (let i=1; i<=index; ++i) {
    // Append-only hashes tie every new decision to what was already checked
    // in this invocation. A disappearing or rewritten report stops the chain.
    nextStep(prior[i-1],links);
    const mode=steps[i], info=state[mode];
    ensure(info && (info.status==='ok'||(mode==='offline' && info.status==='restore-candidate')),'guest-command');
    const failed=info.status!=='ok';
    const local=batch(guestRoot,info.local,'desktop-qa-local',guestRevision,since,0,links);
    const report=batch(guestRoot,info.summary,'desktop-qa-summary',guestRevision,local.end,failed?1:0,links);
    const {result,machine}=guestRun(mode,local,report,info.local,guestRevision,{...pair,basePins:record.basePins},failed);
    if (i===2) {
      const holder=batch(guestRoot,state.cache,'desktop-qa-cache',guestRevision,first.end,0,links);
      ensure(holder.start<=local.start && holder.end<=report.start,'cache-order');
      expect(holder.read('registration-tools.json'),{cacheReady:true,consumed:true,removed:true});
      previousGuest=machine;
      if (failed) output.restore='failed-welcome-over-source';
    }
    if (i===3) checkDistinct(previousGuest,machine);
    since=report.end;
    output[mode]=result;
  }
  output.digest=sha(JSON.stringify(links));
  output.phase=phase;
  output.result=combinedResult(output);
}

if (require.main===module) {
  const folder=process.env.EDITORLM_TEST_REPORT;
  const runId=path.basename(path.dirname(folder))+'/'+path.basename(folder);
  const out={runId,schema:'editorlm.qa.desktop.sequence.v1',localOnly:true,releaseEligible:false,liveRegistration:false,
    liveUpdate:false,sharedProfile:false,links:[],result:'failed'};
  try {
    const state=JSON.parse(process.env.EDITORLM_QA_SEQUENCE);
    if (steps.includes(state.phase) || state.phase==='preflight') out.phase=state.phase;
    out.runs=[state.journey,state.cache,...steps.slice(1).flatMap(k=>[state[k]?.local,state[k]?.summary])]
      .filter(s=>typeof s==='string' && run.test(s));
    if (state.interrupted===true) {
      out.reason='interrupted-or-blocked';
      process.exitCode=1;
    } else if (state.phase==='preflight') {
      Object.assign(out,sourcePreflight(state,path.resolve(__dirname,'../..')),{result:'ready'});
    } else {
      attest(state,out,path.resolve(__dirname,'../..'));
      // Failure of restoration always fails the final result. The intermediate
      // command only checks whether a separate Relaunch measurement is safe.
      if (out.result==='failed') process.exitCode=1;
    }
  } catch {
    out.reason='incomplete-or-mismatched-evidence';
    process.exitCode=1;
  }
  fs.writeFileSync(path.join(folder,'sequence.json'),JSON.stringify(out,null,2)+'\n',{flag:'wx',mode:0o600});
}
module.exports={verifyIntendedPair,batch,registration,machineEvidence,restoreOnly,guestRun,nextStep,checkDistinct,combinedResult};
