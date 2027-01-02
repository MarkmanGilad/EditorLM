'use strict';
// Accept only the lab's two verified builds. A QA grant is never a publication receipt.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {resolveOffer} = require('./test-desktop-registration-client-flow.cjs');
const {pairVersions} = require('../desktop/test/registration-versions.cjs');
const {pair, verifyDelivery} = require('../desktop/test/offline-delivery.cjs');
const access = ['gate','agent-selection','updates','lease','update-status','manual-update']
  .map(name => 'desktop/access/' + name + '.cjs');
const localizedAccess = ['languages.js','entry-locale.cjs','account-text.js','update-text.js','package.json']
  .map(name => 'desktop/access/' + name);

// Bind each revision to the modules its own gate loads. A baseline may
// predate the language selector. Never use a receipt as a list of paths.
function pinnedFiles(pins) {
  const files = Object.hasOwn(pins,'entry-locale.cjs') ? [...access,...localizedAccess] : access;
  assert.deepEqual(Object.keys(pins).sort(),files.map(file=>path.posix.basename(file)).sort());
  for (const pin of Object.values(pins)) assert.match(pin,/^[a-f0-9]{64}$/);
  return files;
}
function sourceCount({basePins,targetPins}) {
  return pinnedFiles(basePins).length + pinnedFiles(targetPins).length;
}

function pins(git,commit) {
  const read = file => git('show',commit+':'+file).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
  const gate = read(access[0]);
  const files = gate.includes('./entry-locale.cjs') ? [...access,...localizedAccess] : access;
  return Object.fromEntries(files.map(file => {
    const text = file === access[0] ? gate : read(file);
    return [path.posix.basename(file),createHash('sha256').update(text).digest('hex')];
  }));
}
function assertProduct(git, productRevision, revision) {
  assert.equal(git('diff','--name-only',productRevision,revision,'--',
    'gateway','desktop/access','src','resources','package.json','package-lock.json'), '');
}
function source(git, revision, forward, previousBase) {
  assert.match(revision,/^[a-f0-9]{40}$/);
  const current = JSON.parse(git('show',revision + ':package.json')).version;
  const {base,target} = pairVersions(current,forward,previousBase);
  // Read back both actual EXEs, both VSIXes, receipts from GitHub and Azure,
  // clean-install checks and Git ancestry, before any test services start.
  const {before,after,revision:checkedRevision} = pair(forward ? undefined : base);
  assert.equal(checkedRevision,revision);
  assert.equal(before.version,base);
  assert.equal(after.version,target);
  const baseRevision = before.source, productRevision = after.source;
  assert.equal(baseRevision===productRevision,forward);
  assertProduct(git, productRevision, revision);
  for (const [commit,version] of [[baseRevision,base],[productRevision,current]]) {
    const manifest=JSON.parse(git('show',commit+':package.json'));
    const lock=JSON.parse(git('show',commit+':package-lock.json'));
    assert.ok(manifest.name==='editorlm' && manifest.version===version &&
      lock.version===version && lock.packages[''].version===version);
  }
  for (const receipt of [before.buildReceipt,after.buildReceipt]) {
    assert.ok(Number.isSafeInteger(receipt.run) && receipt.run>0 && /^[a-f0-9]{64}$/.test(receipt.sha256));
    assert.ok([true,false,null].includes(receipt.certificate));
  }
  // This lab currently exercises the unsigned path. A signed release needs its own native proof.
  assert.equal(after.buildReceipt.certificate,false);
  const inputs = {
    baseRevision,productRevision,base,target,forward,
    installerBytes:after.bytes,installerSha256:after.sha256,vsixSha256:after.vsixSha256,
    basePins:pins(git,baseRevision), targetPins:pins(git,productRevision),
  };
  if (forward) assert.deepEqual(inputs.basePins,inputs.targetPins);
  return {inputs,baseInstallerSha256:before.sha256,baseVsixSha256:before.vsixSha256,
    baseReceipt:before.buildReceipt,targetReceipt:after.buildReceipt,
    accountService:git('rev-parse',revision+':gateway/account-service').trim()};
}

function validate(body, inputs) {
  const {baseRevision, productRevision, base, target, forward} = inputs;
  const {offer,expectedPath}=resolveOffer(inputs);
  assert.equal(body.baseRevision,baseRevision);
  assert.equal(body.productRevision,productRevision);
  assert.equal(body.checkedSourceFiles,sourceCount(inputs));
  const {smtp,client,delivery,verifiedLeases,firstGrantMs,beforeExpiryMs,expiryWaitMs,elapsedSeconds} = body.observed;
  assert.ok([firstGrantMs,beforeExpiryMs,expiryWaitMs].every(value => Number.isSafeInteger(value) && value >= 0));
  assert.ok(firstGrantMs > 0 && firstGrantMs <= beforeExpiryMs);
  assert.ok(beforeExpiryMs >= 61000 && beforeExpiryMs + expiryWaitMs <= 1000*(elapsedSeconds+1)+1 &&
    beforeExpiryMs + expiryWaitMs >= 1000*elapsedSeconds-2);
  assert.deepEqual(smtp, ['expiry-control','signup','replacement','returning'].map((phase,index) =>
    ({phase,recipient:index ? 'desktop' : 'expiry',newMessages:1,recipients:1,matched:true})));
  assert.deepEqual(client,{
    controller:'gate.cjs',ui:'fixture',base,target,savedProfile:true,project:'initialized-retained-removed',
    available:true,offerShownOnce:true,currentAtTarget:true,downloadRedirect:303,
    baseGate:forward?'desktop/access':'baseline/desktop/access',targetGate:'desktop/access',
  });
  assert.deepEqual(delivery,{offer,storagePath:expectedPath,redirectStatus:303,readOnly:true,httpsOnly:true});
  assert.equal(verifiedLeases,7);
  return {smtp,client,delivery,verifiedLeases,firstGrantMs,beforeExpiryMs,expiryWaitMs};
}

function runId(report) {
  const id = [path.basename(path.dirname(report)),path.basename(report)].join('/');
  assert.match(id,/^\d{4}-\d{2}-\d{2}\/\d{6}-[a-zA-Z0-9-]+$/);
  return id;
}
function metadata(report, entry) {
  const {baseRevision, productRevision,base,target,installerBytes,installerSha256,vsixSha256}=entry.source?.inputs || {};
  return {runId:runId(report),revision:entry.revision,baseRevision,productRevision,base,target,
    installerBytes,installerSha256,vsixSha256,localOnly:true,releaseEligible:false,liveRegistration:false,liveUpdate:false};
}
function record(report, entry) {
  fs.writeFileSync(path.join(report,'offline-registration.json'),JSON.stringify(entry,null,2)+'\n',
    {flag:'wx',mode:0o600});
}

async function verifyTransfer(report, registration) {
  const {runId,checks,base,target,source:{inputs}} = registration;
  const projection = {runId,base,target,...checks.delivery};
  await verifyDelivery({report, previous:inputs.forward ? undefined : base, projection});
  const delivery = JSON.parse(fs.readFileSync(path.join(report,'offline-delivery.json'),'utf8'));
  for (const [key,value] of Object.entries({...metadata(report,registration),
    schema:'editorlm.qa.desktop.delivery.v1',result:'passed-local',source:'registration-response-replay',
    installerExecuted:false,approvalCreated:false,productionStorageContacted:false,
  })) assert.equal(delivery[key],value);
  for (const key of ['baseReceipt','targetReceipt']) {
    assert.deepEqual(delivery[key],registration.source[key]);
  }
  assert.ok(delivery.checks.rechecked && delivery.checks.cleanup && delivery.checks.rangeResume);
  assert.equal(delivery.transfer.transferred,inputs.installerBytes);
  assert.equal(delivery.transfer.downloadSha256,inputs.installerSha256);
  assert.equal(delivery.transfer.grantsRequested,2);
  assert.equal(delivery.transfer.grantResponsesFromService,0);
}

function evidence(report, entry) {
  const passed = entry.stage === 'registration-verified';
  return {
    schema:'editorlm.qa.desktop.offline-registration.v1',...metadata(report,entry),
    result:passed ? 'passed-local' : 'failed',stage:entry.stage,testStep:entry.testStep || entry.worker,
    source:entry.source, catalog:'in-memory verified lab candidate supplied to the local service',
    authorization:'local Auth and SMTP with synthetic addresses only',
    browserTransport:entry.browserTransport,humanProvider:entry.humanProvider,
    nativeOsDispatch:false,externalMail:false,supplementalRoutes:false,
    ...(passed && {checks:{...entry.observed,renderer:entry.renderer,serviceTests:entry.serviceTests,
      sourceFiles:sourceCount(entry.source.inputs),reset:entry.reset,syntheticPlan:entry.syntheticPlan}}),
  };
}
module.exports = {access,localizedAccess,pinnedFiles,source,validate,evidence,record,verifyTransfer,runId,assertProduct};
