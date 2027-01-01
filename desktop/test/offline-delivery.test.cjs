'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {mkdtempSync,writeFileSync,existsSync,readdirSync,rmSync,realpathSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join,dirname,basename} = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {verifyDelivery,validateProjection,replay,allowedControllerChange} = require('./offline-delivery.cjs');

const runId='2027-01-01/000000-qa-test-ABC123';
const commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const bytes=Buffer.alloc(151627,97);
const sha256=createHash('sha256').update(bytes).digest('hex');
const offer={version:'2.7.66',file:'EditorLM-Setup-2.7.66.exe',bytes:bytes.length,sha256,
  path:'/download?platform=windows',signatureStatus:'unsigned'};
const before={version:'2.7.65',source:commit};
const after={version:offer.version,source:commit,bytes:bytes.length,sha256};
const projection={runId,base:before.version,target:after.version,offer,storagePath:'/desktop-installers/2.7.66/windows/'+offer.file,
  readOnly:true,httpsOnly:true,redirectStatus:303};

test('the registration controller accepts only the four exact release documents',()=>{
  for(const path of [
    'Docs/Implementation_Plans/Desktop_Package_Upgrade_Checks_HE.md',
    'Docs/Implementation_Plans/Dependency_Update_Agent_Runbook_HE.md',
    'Docs/Implementation_Plans/System_Update_Management_Plan_HE.md',
    'Docs/Project_Book/11_Current_State_Verification.md',
  ]) {
    assert.equal(allowedControllerChange(path),true,path);
    for(const other of [path+'.bak',path.toLowerCase(),path.replace('.md','_copy.md'),path+'\n']) {
      assert.equal(allowedControllerChange(other),false,other);
    }
  }
  const {allowedChange}=require('./unattended-desktop.cjs');
  assert.equal(allowedChange('Docs/Implementation_Plans/System_Update_Management_Plan_HE.md'),false);
  assert.equal(allowedChange('Docs/Project_Book/11_Current_State_Verification.md'),false);
});

test('an allowed QA diff cannot conceal a product change or unrelated document',()=>{
  const allowed=['scripts/Test-DesktopQaSequence.ps1','desktop/test/offline-delivery.cjs',
    'Docs/Project_Book/11_Current_State_Verification.md'];
  assert.ok(allowed.every(allowedControllerChange));
  for(const other of ['desktop/access/gate.cjs','src/extension.ts','package.json',
    'gateway/account-service/website_routes.py','Docs/Repository_Context.md',
    'Docs/Implementation_Plans/11_Current_State_Verification.md',
    'Docs/Project_Book/System_Update_Management_Plan_HE.md']) {
    assert.equal([...allowed,other].every(allowedControllerChange),false,other);
  }
});

function media(t) {
  const temp=realpathSync.native(tmpdir());
  assert.ok(/^elm-[a-zA-Z0-9]{6}$/.test(basename(temp)) && !/dropbox/i.test(temp));
  const folder=mkdtempSync(join(temp,'delivery-fixture-'));
  t.after(()=>{
    assert.equal(dirname(realpathSync.native(folder)),temp);
    rmSync(folder,{recursive:true,maxRetries:6,retryDelay:200});
  });
  const installer=join(folder,'mock-bytes');
  writeFileSync(installer,bytes,{flag:'wx'});
  return {installer,destination:join(folder,'received'),before,after,projection,runId};
}

test('bind the complete offer to this report and reject extra identity or grant data',async()=>{
  assert.deepEqual(validateProjection(projection,runId,before.version,after),{offer,storagePath:projection.storagePath});
  for(const patch of [{base:'2.7.63'},{target:'2.7.60066'},{runId:'other'},{readOnly:false},{httpsOnly:false},
    {redirectStatus:200},{storagePath:projection.storagePath+'?trace=1'},{extra:'unexpected'}]) {
    assert.throws(()=>validateProjection({...projection,...patch},runId,before.version,after),/inconsistent-projection/);
  }
  for(const patch of [{bytes:1},{sha256:'a'.repeat(64)},{version:'2.7.60066'},{signatureStatus:'verified'},
    {path:'/download?platform=macos'},{file:'other.exe'},{origin:'other'}]) {
    assert.throws(()=>validateProjection({...projection,offer:{...offer,...patch}},runId,before.version,after),/inconsistent-projection/);
  }
  await assert.rejects(verifyDelivery({report:tmpdir(),projection}),/report-path/);
});

test('a premature EOF requires another service response before the exact range can finish',async t=>{
  const options=media(t);
  const grants=[];
  const original=global.fetch;
  const proof=await replay({...options,requestGrant:async order=>{grants.push(order);return projection;}});
  assert.deepEqual(grants,[1,2]);
  assert.equal(proof.grantResponsesFromService,2);
  assert.equal(proof.transferred,bytes.length);
  assert.equal(proof.downloadSha256,sha256);
  assert.equal(proof.rangeStart,Math.floor(bytes.length/3));
  assert.equal(proof.originMarked,process.platform==='win32');
  assert.equal(global.fetch,original);
  assert.deepEqual(readdirSync(dirname(options.installer)).sort(),['mock-bytes','received']);
});

test('a sanitized grant can be replayed separately without claiming a second service check',async t=>{
  const proof=await replay(media(t));
  assert.equal(proof.grantResponsesFromService,0);
  assert.equal(proof.grantsRequested,2);
  assert.equal(proof.downloadSha256,sha256);
});

test('a changed grant on retry must not expose a partial installer',async t=>{
  const options=media(t);
  await assert.rejects(replay({...options,requestGrant:async order=>
    order===1 ? projection : {...projection,storagePath:projection.storagePath+'-changed'}}),/inconsistent-projection/);
  assert.deepEqual(readdirSync(dirname(options.installer)),['mock-bytes']);
});

test('full-length corruption is rejected by the product hash check',async t=>{
  const options=media(t);
  const bad=Buffer.from(bytes);
  bad[bad.length-1]^=1;
  writeFileSync(options.installer,bad);
  await assert.rejects(replay(options),/Package integrity mismatch/);
  assert.ok(!existsSync(options.destination));
  assert.deepEqual(readdirSync(dirname(options.installer)),['mock-bytes']);
});

test('an existing file is never reused as test scratch',async t=>{
  const options=media(t);
  writeFileSync(options.destination,'reserved',{flag:'wx'});
  await assert.rejects(replay(options),/destination-exists/);
});
