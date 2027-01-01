'use strict';
// Valid only for the two pinned builds. A QA grant is never a publication receipt.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { offer, expectedPath } = require('./test-desktop-registration-client-flow.cjs');
const baseRevision = 'e96385aa763d3764c37c7da628b886b6b2e687ee';
const productRevision = 'd244034d8a5cbdb6017174de0dd8bd881b12e803';
const vsixSha256 = 'd094a2c14e349e503381dde104c28dff7081aeb76458c1c867398e1ee94e9715';
const access = ['gate','agent-selection','updates','lease','update-status','manual-update']
  .map(name => 'desktop/access/' + name + '.cjs');
const base = '2.7.65';
const target = offer.version;

function source(git, revision) {
  assert.match(revision,/^[a-f0-9]{40}$/);
  assert.equal(git('diff','--name-only',productRevision,revision,'--',
    'gateway','desktop/access','src','resources','package.json','package-lock.json'), '');
  assert.equal(JSON.parse(git('show',baseRevision + ':package.json')).version,base);
  assert.equal(JSON.parse(git('show',revision + ':package.json')).version,target);
  const tree = (ref, file) => git('rev-parse',ref + ':' + file).trim();
  const info = {
    baseAccess:tree(baseRevision,'desktop/access'), targetAccess:tree(revision,'desktop/access'),
    accountService:tree(revision,'gateway/account-service'),
    baseGate:tree(baseRevision,access[0]), targetGate:tree(revision,access[0]),
    unchangedClientFiles:access.filter(file => tree(baseRevision,file) === tree(revision,file)),
  };
  assert.deepEqual(info,{
    baseAccess:'b1e51d07840d6ac1c505e45ec8262492665494f0',
    targetAccess:'07bf1ae576d170d70ecc2e4afcc995e21ee594c0',
    accountService:'4fff568731394150911aec75d2784a89aef2dac7',
    baseGate:'e02910811b1c640ccda7ede7c8bf44755a541d09',
    targetGate:'3f1a720a4d1d4c0b08dbf1bf6de00fe4deef5ca1',
    unchangedClientFiles:access.slice(2),
  });
  return info;
}

function validate(body) {
  assert.equal(body.baseRevision,baseRevision);
  const {smtp,client,delivery,verifiedLeases,beforeExpiryMs,expiryWaitMs,elapsedSeconds} = body.observed;
  assert.ok([beforeExpiryMs,expiryWaitMs].every(value => Number.isSafeInteger(value) && value >= 0));
  assert.ok(beforeExpiryMs >= 61000 && beforeExpiryMs + expiryWaitMs <= 1000*(elapsedSeconds+1)+1 &&
    beforeExpiryMs + expiryWaitMs >= 1000*elapsedSeconds-2);
  assert.deepEqual(smtp, ['expiry-control','signup','replacement','returning'].map((phase,index) =>
    ({phase,recipient:index ? 'desktop' : 'expiry',newMessages:1,recipients:1,matched:true})));
  assert.deepEqual(client, {
    controller:'gate.cjs',ui:'fixture',base,target,savedProfile:true,project:'initialized-retained-removed',
    available:true,offerShownOnce:true,currentAtTarget:true,downloadRedirect:303,
    baseGate:'baseline/desktop/access',targetGate:'desktop/access',
  });
  assert.deepEqual(delivery,{offer,storagePath:expectedPath,redirectStatus:303,readOnly:true,httpsOnly:true});
  assert.equal(verifiedLeases,7);
  return {smtp,client,delivery,verifiedLeases,beforeExpiryMs,expiryWaitMs};
}

function metadata(report, revision) {
  const runId = [path.basename(path.dirname(report)),path.basename(report)].join('/');
  assert.match(runId,/^\d{4}-\d{2}-\d{2}\/\d{6}-[a-zA-Z0-9-]+$/);
  return {runId, revision, baseRevision, productRevision, base, target,
    installerBytes:offer.bytes, installerSha256:offer.sha256, vsixSha256,
    localOnly:true,releaseEligible:false,liveRegistration:false,liveUpdate:false};
}

function record(report, entry) {
  fs.writeFileSync(path.join(report,'offline-registration.json'),JSON.stringify(entry,null,2)+'\n',
    {flag:'wx',mode:0o600});
}

async function verifyDelivery(report, registration) {
  const {runId,checks,revision} = registration;
  const projection = {runId,base,target,...checks.delivery};
  await require('../desktop/test/offline-delivery.cjs').verifyDelivery({report, previous:base, projection});
  const delivery = JSON.parse(fs.readFileSync(path.join(report,'offline-delivery.json'),'utf8'));
  for (const [key,value] of Object.entries({...metadata(report,revision),
    schema:'editorlm.qa.desktop.delivery.v1', result:'passed-local',source:'registration-response-replay',
    installerExecuted:false, approvalCreated:false, productionStorageContacted:false,
  })) assert.equal(delivery[key], value);
  assert.ok(delivery.checks.rechecked && delivery.checks.cleanup && delivery.checks.rangeResume);
  assert.equal(delivery.transfer.transferred,offer.bytes);
  assert.equal(delivery.transfer.downloadSha256,offer.sha256);
  assert.equal(delivery.transfer.grantsRequested,2);
  assert.equal(delivery.transfer.grantResponsesFromService,0);
}

function evidence(report, entry) {
  const passed = entry.stage === 'registration-verified';
  return {
    schema:'editorlm.qa.desktop.offline-registration.v1',...metadata(report,entry.revision),
    result:passed ? 'passed-local' : 'failed',stage:entry.stage, testStep:entry.testStep || entry.worker,
    source:entry.source,
    catalog:'in-memory candidate from verified build 53115853354',
    authorization:'local Auth and SMTP with synthetic addresses only',
    browserTransport:entry.browserTransport, humanProvider:entry.humanProvider,
    nativeOsDispatch:false, externalMail:false, supplementalRoutes:false,
    ...(passed && {checks:{...entry.observed,renderer:entry.renderer, serviceTests:entry.serviceTests,
      reset:entry.reset, syntheticPlan:entry.syntheticPlan}}),
  };
}

module.exports = {baseRevision, productRevision, access, source, validate, evidence, record, verifyDelivery};
