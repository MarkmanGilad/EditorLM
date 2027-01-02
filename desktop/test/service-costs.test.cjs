'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {createHash} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const gate = path.join(root, 'scripts/desktop-service-costs.cjs');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const sha = text => createHash('sha256').update(text).digest('hex');
const now = Date.now();
const when = min => new Date(now + min * 60000).toISOString();
const version = '8.9.1';
const sourceCommit = sha('synthetic-source').slice(0,40);
const sources = {OpenAI:'developers.openai.com', 'Microsoft Azure':'prices.azure.com', Paddle:'www.paddle.com'};
function rows(min) {
  return [
    ['embedding', 'input', 'OpenAI', '1M_tokens'],
    ['ocr', 'read', 'Microsoft Azure', '1000_pages'],
    ['ocr', 'read-volume', 'Microsoft Azure', '1000_pages'],
    ['transcription-openai', 'audio', 'OpenAI', 'minute'],
    ['transcription-azure', 'fast', 'Microsoft Azure', 'hour'],
  ].map(([service, meter, provider, unit]) => ({
    service, meter, provider, unit, region:'test-region', model:'test-model', currency:'USD',
    route:'test-route', tier:'regular', amount:'0.25', available:true, observedAt:when(min),
    validUntil:null, source:'https://' + sources[provider] + '/pricing', evidenceSha256:sha('synthetic')
  }));
}
function data() {
  return {sourceCommit,versions:[version], baseline:rows(-3000), packaging:rows(-120), release:rows(-5)};
}
const buildId = '123456789.1';
const expected=(artifact=buildId)=>({EDITORLM_SERVICE_COST_EXPECTED_SOURCE:sourceCommit,EDITORLM_SERVICE_COST_EXPECTED_BUILD:artifact});
function pin(packageSha256,extra={}) {
  return JSON.stringify({sourceCommit, version, buildId, artifactBuildId:extra.buildId??buildId, artifactReadyAt:when(-60), packageSha256, artifactSha256:sha('synthetic'), ...extra});
}
function review(e, phase='package', extra={}) {
  const {check, baselineDigest} = require(gate);
  return check(phase, version, {
    ...expected(), EDITORLM_SERVICE_COSTS: JSON.stringify(e), EDITORLM_SERVICE_COST_BUILD_ID:buildId,
    EDITORLM_SERVICE_COST_BASELINE_SHA256:baselineDigest(e.baseline),
    ...extra
  },sha('synthetic'),sourceCommit);
}
function crosscheck(e, extra={}) {
  const packaging = review(e);
  return review(e, 'release', {EDITORLM_SERVICE_COST_RECEIPT:pin(packaging.packageSha256), ...extra});
}

test('missing evidence or an unapproved reference fails closed before packaging', () => {
  const r = spawnSync(process.execPath,[gate,'package',version],{encoding:'utf8',env:{},timeout:5000});
  assert.equal(r.status, 1);
  assert.match(r.stderr,/service_costs_missing/);
  assert.throws(() => review(data(),'package',{EDITORLM_SERVICE_COST_BASELINE_SHA256:sha('wrong')}),/baseline/);
  assert.throws(() => review(data(),'package',{EDITORLM_SERVICE_COST_BASELINE_SHA256:''}),/baseline/);
});
test('equivalent amounts, reordered rows and new evidence need no decision', () => {
  const e = data();
  e.packaging[0].amount = '0.250000';
  e.packaging.reverse();
  e.release[1].evidenceSha256 = sha('another capture');
  const report = crosscheck(e);
  assert.deepEqual(report.changes, []);
  assert.equal(report.phase,'release');
  assert.match(report.reviewSha256,/^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(report), /https|test-region|0\.25/);
});
test('both increases and decreases block release, including a change since reverted', () => {
  for (const phase of ['packaging','release']) for (const [amount,direction] of [['0.3','increase'],['0.2','decrease']]) {
    const e = data();
    e[phase][0].amount = amount;
    const summary = review(e,phase === 'packaging'?'package':'review',{EDITORLM_SERVICE_COST_RECEIPT:pin(review(e).packageSha256)});
    assert.ok(summary.changes.some(c=>c.direction===direction && c.service==='embedding'));
    assert.throws(() => crosscheck(e),/owner_decision/);
    assert.throws(() => crosscheck(e,{EDITORLM_SERVICE_COST_APPROVAL:'true'}),/owner_decision/);
    assert.throws(() => crosscheck(e,{EDITORLM_SERVICE_COST_APPROVAL:JSON.stringify({approved:true})}),/owner_decision/);
  }
});
test('preparation and recheck must name every known meter exactly once', () => {
  for(const step of ['baseline','packaging','release']) {
    for(const mutate of [a=>a.pop(),a=>a.push(a[0]),a=>a[2].meter='read-legacy',a=>a[0].service='internal-credit']) {
      const e=data(); mutate(e[step]); assert.throws(()=>crosscheck(e),/service_costs_/);
    }
  }
});
test('unavailable or incomparable evidence, stale records and wrong sources fail closed', () => {
  for(const bad of [
    {unit:'hour'}, {currency:'EUR'}, {model:'another'}, {provider:'Microsoft Azure'}, {route:'discount'},
    {region:'other'}, {tier:'promotion'}, {available:false}, {available:'true'}, {amount:0.25},
    {amount:'-0.1'}, {amount:'1e-4'}, {amount:'NaN'}, {evidenceSha256:'abc'}, {observedAt:when(-1441)},
    {observedAt:when(1)}, {observedAt:'2026-02-30T00:00:00Z'}, {validUntil:when(-1)}, {source:'http://developers.openai.com/'},
    {source:'https://developers.openai.com.test.invalid/'}, {source:'https://test@developers.openai.com/'},
    {source:'https://developers.openai.com/?secret=example'}, {other:'untrusted'}
  ]) {
    const e=data();Object.assign(e.packaging[0],bad);
    assert.throws(()=>review(e),/service_costs_/,Object.keys(bad).join());
  }
});
test('a newly inventoried meter is a change and may not disappear on recheck', () => {
  const e=data();
  const payment = {...e.packaging[0],service:'paddle',meter:'checkout-flat',provider:'Paddle',source:'https://www.paddle.com/pricing',unit:'transaction'};
  e.packaging.push(payment);
  assert.ok(review(e).changes.some(c=>c.direction==='added' && c.service==='paddle'));
  assert.throws(()=>crosscheck(e), /missing/);
  e.release.push({...payment,observedAt:when(-2)});
  assert.throws(()=>crosscheck(e), /owner_decision/);
});
test('a release observation must follow creation of the actual artifact, even if its first reading was earlier',()=>{
  const e=data();
  const proof=review(e);
  const observe=(artifactReadyAt)=>review(e,'review',{
    EDITORLM_SERVICE_COST_RECEIPT:pin(proof.packageSha256,{artifactReadyAt})});
  assert.throws(()=>observe(when(-3)),/recheck_required/);
  assert.throws(()=>observe(when(-125)),/artifact_time/);
  assert.throws(()=>observe(when(5)),/artifact_time/);
  assert.notEqual(observe(when(-15)).reviewSha256,observe(when(-20)).reviewSha256);
});
test('second observation is independent and bound to the actual package and version', () => {
  const e=data();
  assert.throws(()=>review(e,'release'),/package_pin/);
  const old=review(e).packageSha256;
  e.packaging[0].evidenceSha256=sha('other');
  assert.throws(()=>review(e,'release',{EDITORLM_SERVICE_COST_RECEIPT:pin(old)}),/package_pin/);
  e.release[0].observedAt=e.packaging[0].observedAt;
  assert.throws(()=>crosscheck(e),/recheck/);
  delete e.release;
  assert.throws(()=>crosscheck(e),/missing/);
  e.versions=['8.9.60001'];
  assert.throws(()=>review(e),/version/);
});
test('capture receipts verify bytes separately and never constitute approval', t => {
  const {inspect,baselineDigest}=require(gate);
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'cost-proof-'));
  t.after(()=>fs.rmSync(folder,{force:true,recursive:true}));
  const raw=path.join(folder,sha('synthetic')+'.bin');
  const captured=rows(-10);
  fs.writeFileSync(path.join(folder,'rows.json'),JSON.stringify(captured));
  fs.writeFileSync(raw,'synthetic');
  assert.deepEqual(inspect(folder),{phase:'inspect',rows:5,captures:1,rowsSha256:baselineDigest(captured)});
  fs.writeFileSync(raw,'synthetic.');
  assert.throws(()=>inspect(folder),/evidence_mismatch/);
});
test('same protected VSIX price receipt on both native builders, distinct pin for private next version', () => {
  const {check,baselineDigest}=require(gate);
  const e=data();
  e.versions.push('8.9.60001');
  const vars={EDITORLM_SERVICE_COST_BUILD_ID:buildId,EDITORLM_SERVICE_COSTS:JSON.stringify(e),EDITORLM_SERVICE_COST_BASELINE_SHA256:baselineDigest(e.baseline)};
  const prepare=(v,extra={})=>check('package',v,{...vars,...extra},undefined,sourceCommit);
  const pin=prepare(version).packageSha256;
  assert.equal(prepare(version,{EDITORLM_SERVICE_COST_SHARED_SHA256:pin}).packageSha256,pin);
  for (const v of ['','8.9.60001']) {
    assert.throws(()=>prepare(v||version,{EDITORLM_SERVICE_COST_SHARED_SHA256:v?pin:''}),/shared_pin/);
  }
  assert.notEqual(prepare('8.9.60001').packageSha256,pin);
});
test('no embedded approval, wrong decision, stale version or unrelated evidence authorizes a change', () => {
  const e=data();
  e.release[3].amount='0.250000000001';
  const pack=review(e);
  const quote=review(e,'review',{EDITORLM_SERVICE_COST_RECEIPT:pin(pack.packageSha256)});
  assert.equal(quote.changes[0].direction,'increase');
  assert.throws(()=>review({...e,approval:'yes'}),/schema/);
  for(const mismatch of [{decision:'deny'}, {version:'9.0.0'}, {reviewSha256:sha('wrong')},
    {ownerDecisionSha256:''},{expiresAt:when(-1)},{approvedAt:when(-240)}, {approvedAt:when(1)}]) {
    // Every sample is invalid. Never manufacture a positive owner receipt in a test.
    const invalid={decision:'approve-service-cost-change', version, reviewSha256:quote.reviewSha256,
      ownerDecisionSha256:sha('invalid'), approvedAt:when(-2), expiresAt:when(10), ...mismatch};
    assert.throws(()=>crosscheck(e,{EDITORLM_SERVICE_COST_APPROVAL:JSON.stringify(invalid)}),/owner_decision/);
  }
});
test('price inspection accepts bounded Azure filters and rejects unverifiable promotions', () => {
  const e=data();
  for(const rows of [e.baseline,e.packaging,e.release]) {
    rows[1].tier='S0 Read Pages 0-1M';
    rows[1].route='/models/read:analyze?api-version=2024-11-30';
    rows[1].source='https://prices.azure.com/api/retail/prices?api-version=2023-01-01-preview&$filter=region%20eq%20%27test%27';
  }
  assert.deepEqual(crosscheck(e).changes,[]);
  e.release[1].source+='&key=synthetic';
  assert.throws(()=>crosscheck(e),/source/);
  const promo=data();promo.packaging[4].tier='promo';
  assert.throws(()=>review(promo),/expiry_required/);
});
test('manual review and release require independently verified native source and attempt for each target',()=>{
  const e=data();
  const windows=pin(review(e).packageSha256);
  const macRetry='123456789.2';
  const mac=pin(review(e).packageSha256,{artifactBuildId:macRetry});
  for (const phase of ['review','release']) {
    const verify=(receipt,b,source)=>review(e,phase,{EDITORLM_SERVICE_COST_RECEIPT:receipt,
      EDITORLM_SERVICE_COST_EXPECTED_SOURCE:source,EDITORLM_SERVICE_COST_EXPECTED_BUILD:b});
    assert.throws(()=>verify(windows),/build_run/);
    assert.throws(()=>verify(windows,buildId),/build_run/);
    assert.throws(()=>verify(windows,undefined,sourceCommit),/build_run/);
    assert.throws(()=>verify(windows,buildId,sha('other').slice(0,40)),/build_run/);
    assert.throws(()=>verify(windows,macRetry,sourceCommit),/build_run/);
    assert.throws(()=>verify(mac,buildId,sourceCommit),/build_run/);
    assert.equal(verify(windows,buildId,sourceCommit).artifactBuildId,buildId);
    assert.equal(verify(mac,macRetry,sourceCommit).artifactBuildId,macRetry);
  }
});
test('legacy signed-windows upload blocks ambiguous retries and native Desktop verifies platform receipts separately',()=>{
  const old=read('.github/workflows/desktop-private-upload.yml');
  const native=read('.github/workflows/public-trial-native-checks.yml');
  assert.match(old,/name: signed-windows-/);
  assert.match(old,/\$run\.run_attempt -cne '1'\) \{ throw 'Cannot attribute/);
  assert.doesNotMatch(old,/build_id=.+\$run\.run_attempt/);
  for (const part of ['pilot-${{ matrix.platform }}-candidate-receipt','shared-extension',
    'private-storage-receipt.json','candidate-receipt.json','desktop-internal-builds']) assert.ok(native.includes(part),part);
  assert.doesNotMatch(native,/signed-windows-/);
  const guide=read('Docs/Implementation_Plans/System_Update_Management_Plan_HE.md');
  assert.doesNotMatch(guide,/installer\/macos\/build-native-macos-installer|--upload-only/);
  for (const part of ['EDITORLM_SERVICE_COST_EXPECTED_SOURCE','EDITORLM_SERVICE_COST_EXPECTED_BUILD',
    'pilot-windows-candidate-receipt','pilot-macos-candidate-receipt','desktop-windows-preview.json',
    'EDITORLM_DESKTOP_RELEASE_CATALOG','EDITORLM_DESKTOP_COMPONENT_CATALOG','cost-release.json']) {
    assert.ok(guide.includes(part),part);
  }
});
test('manual offer proof checks the actual final Windows EXE or stapled Mac PKG and cannot authorize an intermediate artifact',t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cost-offer-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  for(const [platform,extension,attempt] of [['windows','exe',buildId],['macos','pkg','123456789.2']]){
    const folder=path.join(temp,platform);
    fs.mkdirSync(folder);
    const final=path.join(folder,'EditorLM-Setup-'+version+'.'+extension);
    const output=path.join(folder,'cost-release.json');
    const e=data();
    const content=platform+'-final';
    const env={...isolatedEnv(),EDITORLM_SERVICE_COSTS:JSON.stringify(e),
      EDITORLM_SERVICE_COST_BASELINE_SHA256:require(gate).baselineDigest(e.baseline),
      EDITORLM_SERVICE_COST_RECEIPT:pin(review(e).packageSha256,{artifactBuildId:attempt,artifactSha256:sha(content)}),
      EDITORLM_SERVICE_COST_EXPECTED_BUILD:attempt,EDITORLM_SERVICE_COST_EXPECTED_SOURCE:sourceCommit};
    const run=extra=>spawnSync(process.execPath,[gate,'release',version,final,folder],
      {encoding:'utf8',cwd:temp,env:{...env,...extra},timeout:5000});
    fs.writeFileSync(final,platform+'-intermediate');
    assert.match(run().stderr,/package_pin/);
    fs.writeFileSync(final,content);
    assert.match(run({EDITORLM_SERVICE_COST_EXPECTED_BUILD:''}).stderr,/build_run/);
    const lower=data();
    lower.release[0].amount='0.24';
    assert.match(run({EDITORLM_SERVICE_COSTS:JSON.stringify(lower)}).stderr,/owner_decision_required/);
    assert.equal(fs.existsSync(output),false);
    const child=run();
    assert.equal(child.status,0,child.stderr);
    const result=JSON.parse(fs.readFileSync(output,'utf8'));
    assert.equal(result.phase,'release');
    assert.equal(result.artifactReadyAt,when(-60));
    assert.equal(result.artifactSha256,sha(content));
    assert.equal(result.artifactBuildId,attempt);
    assert.equal(result.sourceCommit,sourceCommit);
    assert.ok(Date.parse(result.checkedAt)>=now);
    assert.equal(result.changeCount,0);
    assert.match(result.reviewSha256,/^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(result),/https|0\.25|test-region|synthetic|approval|ownerDecision|authorized/);
    assert.notEqual(run().status,0);
    assert.deepEqual(JSON.parse(fs.readFileSync(output,'utf8')),result);
  }
});
test('verified build metadata binds release to the actual attempt even for identical bytes from the same commit', () => {
  const e=data();
  const original=review(e);
  const only=pin(original.packageSha256);
  const reattempt='123456789.2';
  const repeated=pin(original.packageSha256,{artifactBuildId:reattempt});
  const gh={GITHUB_ACTIONS:'true',EDITORLM_SERVICE_COST_EXPECTED_BUILD:reattempt,
    EDITORLM_SERVICE_COST_EXPECTED_SOURCE:sourceCommit};
  const checked=crosscheck(e,{...gh,EDITORLM_SERVICE_COST_RECEIPT:repeated});
  assert.notEqual(checked.reviewSha256,crosscheck(e).reviewSha256);
  assert.throws(()=>crosscheck(e,{...gh,EDITORLM_SERVICE_COST_RECEIPT:only}),/build_run/);
  assert.throws(()=>crosscheck(e,{GITHUB_ACTIONS:'true',EDITORLM_SERVICE_COST_EXPECTED_BUILD:undefined}),/build_run/);
  assert.throws(()=>crosscheck(e,{EDITORLM_SERVICE_COST_BUILD_ID:'123456799.1'}),/build_run/);
  assert.throws(()=>crosscheck(e,{...gh,EDITORLM_SERVICE_COST_RECEIPT:repeated,
    EDITORLM_SERVICE_COST_EXPECTED_SOURCE:'1'.repeat(40)}),/build_run/);
  assert.throws(()=>crosscheck(e,{EDITORLM_SERVICE_COST_RECEIPT:pin(original.packageSha256,
    {artifactBuildId:'123456799.3'})}),/artifact_build/);
});
test('private inputs do not reach child processes or an immutable VSIX job', () => {
  const builds=read('.github/workflows/public-trial-native-checks.yml').replaceAll('\r','');
  const job=builds.split('\n  shared-extension:\n')[1].split('\n  public-pilot-approval:')[0];
  assert.doesNotMatch(job,/secrets\.|environment:|OWNER|EDITORLM_SERVICE_COSTS/);
  const child=spawnSync(process.execPath,['-e',[
    "const gate=require(process.argv[1]).isolatedGate()",
    "if (Object.keys(process.env).some(k=>k.startsWith('EDITORLM_SERVICE_COST'))) process.exit(2)",
    "try { gate('package','8.9.1') } catch(err) { console.log(err.message) }"
  ].join(';'),gate],{env:{...isolatedEnv(),EDITORLM_SERVICE_COSTS:'private-sentinel',EDITORLM_SERVICE_COST_APPROVAL:'private-decision'},
    timeout:5000,encoding:'utf8'});
  assert.equal(child.status,0);
  assert.equal(child.stdout.trim(),'service_costs_missing_evidence');
  assert.equal(child.stderr,'');
});
function isolatedEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TMP|TEMP|TMPDIR)$/i.test(key)));
}
test('candidate and release workflows use independent evidence, release approval never reaches a build', () => {
  const builds=read('.github/workflows/public-trial-native-checks.yml');
  const upload=read('.github/workflows/desktop-private-upload.yml');
  assert.ok(builds.includes('gate.enforce(\'package\'') && builds.indexOf('gate.enforce')<builds.indexOf('vsce package'));
  assert.match(builds,/EDITORLM_SERVICE_COST_SHARED_SHA256: .*needs.shared-extension.outputs.service_cost_pin/);
  assert.equal((builds.match(/secrets\.EDITORLM_SERVICE_COSTS /g)||[]).length,2);
  assert.doesNotMatch(builds,/EDITORLM_SERVICE_COST_APPROVAL/);
  assert.match(upload,/environment: desktop-pilot[\s\S]+EDITORLM_SERVICE_COST_APPROVAL:[^\n]+secrets\.EDITORLM_SERVICE_COST_APPROVAL/);
  assert.match(upload,/EDITORLM_SERVICE_COST_RECEIPT:[^\n]+secrets\.EDITORLM_SERVICE_COST_RECEIPT/);
  assert.match(upload,/secrets\.EDITORLM_SERVICE_COST_RELEASE/);
  assert.match(upload,/EDITORLM_SERVICE_COST_EXPECTED_BUILD: .*steps\.verified_build\.outputs\.build_id/);
  assert.match(upload,/EDITORLM_SERVICE_COST_EXPECTED_SOURCE: .*steps\.verified_build\.outputs\.source/);
  assert.match(builds,/artifactBuildId=os\.environ\['GITHUB_RUN_ID'\].+GITHUB_RUN_ATTEMPT/);
  assert.match(JSON.parse(read('package.json')).scripts['package:vsix'],/^node scripts\/desktop-service-costs\.cjs package && set "EDITORLM_SERVICE_COSTS=".*npm test/);
});
test('desktop, components, standalone builders and signing commands check before side effects', () => {
  const before=(file,test,action)=>{
    const text=read(file);
    assert.ok(text.indexOf(test)>=0 && text.indexOf(test)<text.indexOf(action),file);
  };
  before('desktop/package_pilot.py','"package", version','root.mkdir(parents=True, exist_ok=False)');
  before('desktop/package_components.cjs',"enforce('package', version)",'gzipSync(raw)');
  before('desktop/stage_school_controls.py','"package"], check=True)','stage(**vars(inputs))');
  before('scripts/build-capability-packages.cjs',"enforce('package', target)",'buildPackages(path.resolve');
  before('scripts/build-ocr-language-package.cjs',"enforce('package', version)",'buildOcrLanguagePackage(input, output, language, keyId, version, undefined');
  before('scripts/sign-capability-release.cjs',"enforce('release', release.version,",'fs.readFileSync(privateKeyPath)');
  before('scripts/sign-school-mcp.cjs',"enforce('package',version)","execFileSync('python'");
  before('gateway/account-service/school_package.py','"package", VERSION','target = Path(sys.argv[1])');
  before('scripts/sign-school-mcp.cjs',"enforce('release',version,m.sha256)",'const key=loadProtectedKey');
  for(const file of ['office-viewer','rtf-editor','email-reader','copilot-rtl']) {
    before('scripts/build-'+file+'.cjs',"enforce('package'",'execFileSync(');
  }
});
test('real command entry points stop on missing evidence without outputs or keys', t=>{
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'cost-commands-'));
  t.after(()=>fs.rmSync(scratch,{recursive:true,force:true}));
  const agents=path.join(scratch,'agents.json');
  fs.writeFileSync(agents,JSON.stringify(['openai.chatgpt','anthropic.claude-code'].map(id=>
    ({id,version:'1.0.0',windows:sha('fake-win'),macos:sha('fake-mac')}))));
  fs.writeFileSync(path.join(scratch,'gate-public.json'),JSON.stringify({origin:'https://example.invalid'}));
  const key=path.join(scratch,'no-such-key');
  const target=path.join(scratch,'blocked');
  const python=process.platform==='win32'?'python':'python3';
  function run(command,...args) {
    const result=spawnSync(command,args,{cwd:scratch,env:isolatedEnv(),encoding:'utf8',timeout:10000});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/service_costs_missing_evidence/);
    assert.equal(fs.existsSync(target),false);
  }
  for(const platform of ['windows','macos']) {
    run(process.execPath,path.join(root,'desktop/package_components.cjs'),
      platform,'8.9.1','8.9.0',target,key,agents,'--from-base');
  }
  run(process.execPath,path.join(root,'scripts/sign-school-mcp.cjs'),key);
  run(python,'-B',path.join(root,'gateway/account-service/school_package.py'),target);
  run(python,'-B',path.join(root,'desktop/stage_school_controls.py'),'test.vsix',sha('test'),scratch,target);
  // Existing stage fails on mkdir if the check is removed, well before any external operations.
  run(python,'-B',path.join(root,'desktop/package_pilot.py'),'--stage',scratch,
    '--cache',scratch,'--config',scratch,'--assets',scratch,'--archive','absent.zip','--output',target);
});
test('native workflow generates a separate proof without changing Mac or Windows receipt formats', t=>{
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'cost-native-'));
  t.after(()=>fs.rmSync(scratch,{recursive:true,force:true}));
  const workflow=read('.github/workflows/public-trial-native-checks.yml').replaceAll('\r','');
  const snippet=(start,end)=>{
    const content=workflow.split(start)[1].split(end)[0];
    return content.split('\n').map(line=>line.slice(10)).join('\n');
  };
  // Execute only the offline receipt writers, never any build, upload or shell code.
  const primary=snippet("          version=json.loads(pathlib.Path('package.json').read_text(encoding='utf-8'))['version']\n",'          PY');
  const stored=snippet("            readback.unlink()\n",'          PY');
  assert.match(primary,/^result=/);
  assert.match(stored,/^\(root\/'private-storage-receipt\.json'\)/);
  for (const platform of ['windows','macos']) {
    const temp=path.join(scratch,platform), rootDir=path.join(temp,'installer');
    fs.mkdirSync(rootDir,{recursive:true});
    const candidates=platform==='windows'?['first.exe']:['second.pkg','third-macOS.zip'];
    for(const name of candidates) fs.writeFileSync(path.join(rootDir,name),'synthetic-'+name);
    const summary=path.join(temp,'summary');
    const receipt=path.join(rootDir,'candidate-receipt.json');
    const proof=review(data());
    const env={...isolatedEnv(),TRIAL_PLATFORM:platform,GITHUB_SHA:sourceCommit,
      GITHUB_STEP_SUMMARY:summary,EDITORLM_SERVICE_COST_BUILD_ID:buildId,
      GITHUB_RUN_ID:'123456789',GITHUB_RUN_ATTEMPT:'2',EDITORLM_SERVICE_COST_SHARED_SHA256:proof.packageSha256};
    const body=[
      'import hashlib,json,os,pathlib',
      'temp=pathlib.Path.cwd()',
      "root=temp/'installer'",
      "version='8.9.1';sha='test-vsix';container='demo';prefix='tmp'",
      "platform=os.environ['TRIAL_PLATFORM'];commit=os.environ['GITHUB_SHA']",
      primary,"receipt=json.loads((root/'candidate-receipt.json').read_text())",stored
    ].join('\n');
    assert.doesNotMatch(body,/subprocess|os\.system|socket|requests|azure/);
    const child=spawnSync(process.platform==='win32'?'python':'python3',['-I','-B','-c',body],
      {env,cwd:temp,encoding:'utf8',timeout:5000});
    assert.equal(child.status,0,child.stderr);
    const captured=p=>JSON.parse(fs.readFileSync(p,'utf8'));
    const output=captured(receipt),storage=captured(path.join(rootDir,'private-storage-receipt.json'));
    const records=fs.readFileSync(summary,'utf8').trim().split('\n').map(line=>JSON.parse(line));
    assert.deepEqual(Object.keys(output).sort(),['artifacts','platform','sourceCommit','version','vsixSha256']);
    assert.deepEqual(Object.keys(storage).sort(),['artifacts','container','platform','prefix','sourceCommit','version']);
    assert.deepEqual(output.artifacts,storage.artifacts);
    assert.equal(records.length,candidates.length);
    for (const name of candidates) {
      assert.deepEqual(output.artifacts[name],{bytes:('synthetic-'+name).length,sha256:sha('synthetic-'+name)});
      const receipt=records.find(item=>item.artifactSha256===output.artifacts[name].sha256);
      assert.ok(Date.parse(receipt.artifactReadyAt)>=now && Date.parse(receipt.artifactReadyAt)<=Date.now());
      assert.deepEqual(receipt,JSON.parse(pin(proof.packageSha256,
        {artifactBuildId:'123456789.2',artifactReadyAt:receipt.artifactReadyAt,artifactSha256:output.artifacts[name].sha256})));
    }
  }
});
test('CLI release requires actual file bytes and rejects supplied digests and replaced artifacts', t=>{
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'cost-file-'));
  t.after(()=>fs.rmSync(scratch,{recursive:true,force:true}));
  const file=path.join(scratch,'candidate.pkg');
  fs.writeFileSync(file,'synthetic');
  const e=data();
  const env={...isolatedEnv(),EDITORLM_SERVICE_COSTS:JSON.stringify(e),
    EDITORLM_SERVICE_COST_BASELINE_SHA256:require(gate).baselineDigest(e.baseline),
    EDITORLM_SERVICE_COST_RECEIPT:pin(review(e).packageSha256),...expected()};
  function attempt(candidate) {
    return spawnSync(process.execPath,[gate,'release',version,candidate],
      {env,cwd:scratch,encoding:'utf8',timeout:5000});
  }
  assert.equal(attempt(file).stdout.trim(),sha('synthetic'));
  assert.match(attempt(sha('synthetic')).stderr,/artifact_file/);
  fs.writeFileSync(file,'different');
  const denied=attempt(file);
  assert.equal(denied.status,1);
  assert.match(denied.stderr,/package_pin/);
  assert.doesNotMatch(denied.stderr,/https|0\.25|different|synthetic|test-region/);
});
test('unchanged rates retain exact unsigned EXE verification and imported signing and storage isolate cost inputs',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'cost-unsigned-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const e=data();
  const env={...isolatedEnv(),EDITORLM_SERVICE_COSTS:JSON.stringify(e),
    EDITORLM_SERVICE_COST_BASELINE_SHA256:require(gate).baselineDigest(e.baseline),
    EDITORLM_SERVICE_COST_RECEIPT:pin(review(e).packageSha256),EDITORLM_SERVICE_COST_APPROVAL:'no-decision',
    EDITORLM_SERVICE_COST_EXPECTED_SOURCE:sourceCommit,EDITORLM_SERVICE_COST_EXPECTED_BUILD:buildId};
  const script=String.raw`
import hashlib,importlib.util,json,os,pathlib,subprocess,sys,types
from unittest.mock import patch
sys.modules["requests"]=types.SimpleNamespace(Session=lambda:types.SimpleNamespace())
spec=importlib.util.spec_from_file_location("publisher",sys.argv[1])
pub=importlib.util.module_from_spec(spec)
spec.loader.exec_module(pub)
root=pathlib.Path.cwd()
file=root/"EditorLM-Setup-8.9.1.exe"
file.write_bytes(b"synthetic")
digest=hashlib.sha256(file.read_bytes()).hexdigest()
out=root/"receipts"
calls=[]
marker=object()
def policy(platform,row,reference):
    calls.append("policy")
    assert platform=="windows" and reference is marker
    assert row==dict(version="8.9.1",file=file.name,bytes=9,sha256=digest,signatureVerified=False,signatureStatus="unsigned")
    return allowed
def store(provided,url,size,sha):
    calls.append("mock-storage")
    assert provided==file and url.endswith("/8.9.1/windows/"+file.name) and size==9 and sha==digest
sys.modules["desktop_release_policy"]=types.SimpleNamespace(unsigned_windows_approved=policy)
pub.upload_and_verify=store
allowed=False
try:
    pub.publish(file,out,marker)
    raise AssertionError("rejected exception passed")
except ValueError as err:
    assert "approval required" in str(err)
assert calls==["policy"] and not out.exists()
allowed=True
row=pub.publish(file,out,marker)
assert calls==["policy","policy","mock-storage"]
assert row["state"]=="verified" and not row["signatureVerified"] and not row["notarized"]
assert json.loads((out/"8.9.1-windows.json").read_bytes())=={"windows":row}
assert os.environ["EDITORLM_SERVICE_COST_APPROVAL"]=="no-decision"
# Stop every external tool at its call boundary, without signing, a real account or a token.
class Stopped(Exception): pass
seen=[]
def child(argv,**kwargs):
    values=kwargs.get("env")
    assert values is not None and not any(k.upper().startswith("EDITORLM_SERVICE_COST") for k in values)
    if "get-access-token" in argv:
        seen.append("storage")
        raise Stopped()
    seen.append(argv[0])
    if argv[0]=="powershell.exe":
        assert values["EDITORLM_VERIFY_FILE"]==str(file)
        raise Stopped()
    if argv[0]=="pkgutil":
        return "1. "+pub.MAC_INSTALLER_IDENTITY
    if argv[0] in ("xcrun","spctl"):
        return
    if argv[0]=="node":
        raise Stopped()
    raise AssertionError("unexpected child")
with patch.object(subprocess,"check_output",child),patch.object(subprocess,"run",child):
    with patch.object(pub.platform,"system",return_value="Windows"):
        try: pub.signing_receipt(file,"windows")
        except Stopped: pass
    with patch.object(pub.platform,"system",return_value="Darwin"):
        assert pub.signing_receipt(file,"macos")
    try: pub.Publisher().request("HEAD","https://example.invalid",allowed=(200,))
    except Stopped: pass
    try: pub.publish_components(file,file,"windows",out)
    except Stopped: pass
assert seen==["powershell.exe","pkgutil","xcrun","spctl","storage","node"]
`;
  const child=spawnSync(process.platform==='win32'?'python':'python3',
    ['-I','-B','-c',script,path.join(root,'desktop/publish_installer.py')],
    {cwd:folder,env,timeout:12000,encoding:'utf8'});
  assert.equal(child.status,0,child.stderr||String(child.error));
  assert.doesNotMatch(child.stderr+child.stdout,/no-decision|0\.25|test-region|https:/);
});
test('actual publisher refuses a changed price before signing, storage or receipts on both OSes', t => {
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'cost-publish-'));
  t.after(()=>fs.rmSync(folder,{force:true,recursive:true}));
  const e=data();e.release[0].amount='0.22';
  const testProgram = String.raw`
import hashlib, importlib.util, json, os, pathlib, subprocess, sys, types
from unittest.mock import patch
sys.modules["requests"] = types.ModuleType("no_network")
spec = importlib.util.spec_from_file_location("publisher",sys.argv[1])
pub = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pub)
root=pathlib.Path.cwd()
def never(*args, **kwargs):
    raise AssertionError("unexpected access beyond the cost check")
pub.signing_receipt=pub.upload_and_verify=never
for target,ext in (("windows","exe"),("macos","pkg")):
    for component in (False,True):
        name="EditorLM-Components-8.9.1.json.gz" if component else "EditorLM-Setup-8.9.1."+ext
        source=root/name
        source.write_bytes(b"synthetic")
        envelope=root/"input.json"
        envelope.write_bytes(b"{}")
        manifest={"version":"8.9.1","bytes":source.stat().st_size,"sha256":hashlib.sha256(source.read_bytes()).hexdigest()}
        # Isolate envelope validation from the cost decision. No signing material exists here.
        with patch.object(subprocess,"check_output",return_value=json.dumps(manifest)):
            try:
                if component:
                    pub.publish_components(source,envelope,target,root/"receipts")
                else:
                    pub.publish(source,root/"receipts")
            except subprocess.CalledProcessError as failure:
                assert failure.cmd[-3:]==["release","8.9.1",source]
                assert not (root/"receipts").exists()
            else:
                raise AssertionError("release should be blocked")
`;
  const env={...isolatedEnv(),EDITORLM_SERVICE_COSTS:JSON.stringify(e),
    EDITORLM_SERVICE_COST_BASELINE_SHA256:require(gate).baselineDigest(e.baseline),
    EDITORLM_SERVICE_COST_RECEIPT:pin(review(e).packageSha256),...expected()};
  const child=spawnSync(process.platform==='win32'?'python':'python3',
    ['-I','-B','-c',testProgram,path.join(root,'desktop/publish_installer.py')],
    {cwd:folder,env,timeout:12000,encoding:'utf8'});
  assert.equal(child.status,0,child.stderr||String(child.error));
  assert.equal((child.stderr.match(/service_costs_owner_decision_required/g)||[]).length,4);
});
test('real forward-version logic with one protected input never transfers a decision across builds or files', () => {
  const {forwardVersion}=require('./forward-version.cjs');
  const {check,baselineDigest}=require(gate);
  const manifest={name:'editorlm',version};
  const lock={...manifest,packages:{'':{...manifest}}};
  const next=forwardVersion(manifest,lock);
  assert.equal(next,'8.9.60001');
  const e=data();e.versions.push(next);e.release[0].amount='0.20';
  const vars={EDITORLM_SERVICE_COSTS:JSON.stringify(e),EDITORLM_SERVICE_COST_BASELINE_SHA256:baselineDigest(e.baseline)};
  const run=(v,id)=>check('package',v,{...vars,EDITORLM_SERVICE_COST_BUILD_ID:id},undefined,sourceCommit);
  const first=run(version,buildId), second=run(version,'123456790.1'), future=run(next,'123456791.1');
  assert.equal(new Set([first,second,future].map(x=>x.packageSha256)).size,3);
  assert.throws(()=>check('package',version,{...vars,EDITORLM_SERVICE_COST_BUILD_ID:buildId},undefined,'a'.repeat(40)),/source_commit/);
  const receipt=(r,a)=>pin(r.packageSha256,{version:r.version,buildId:r.buildId,artifactSha256:a});
  const a=sha('win'), b=sha('mac');
  const quote=(r,a)=>check('review',r.version,{...vars,...expected(r.buildId),EDITORLM_SERVICE_COST_RECEIPT:receipt(r,a)},a);
  const reviewed=quote(first,a);
  assert.throws(()=>check('release',version,{...vars,...expected(),EDITORLM_SERVICE_COST_RECEIPT:receipt(first,a)},b),/package_pin/);
  assert.throws(()=>check('release',version,{...vars,...expected(second.buildId),EDITORLM_SERVICE_COST_RECEIPT:pin(first.packageSha256,
    {buildId:second.buildId,artifactSha256:a})},a),/package_pin/);
  for (const [target,file] of [[second,a],[future,a],[first,b]]) {
    assert.notEqual(quote(target,file).reviewSha256,reviewed.reviewSha256);
    const mismatched={decision:'approve-service-cost-change',version:target.version,
      ownerDecisionSha256:sha('invalid'),reviewSha256:reviewed.reviewSha256,approvedAt:when(-1),expiresAt:when(15)};
    assert.throws(()=>check('release',target.version,{...vars,...expected(target.buildId),EDITORLM_SERVICE_COST_RECEIPT:receipt(target,file),
      EDITORLM_SERVICE_COST_APPROVAL:JSON.stringify(mismatched)},file),/owner_decision_mismatch/);
  }
});
test('school add-on preparation measures canonical bundle bytes used for signing, independently of the archive',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'cost-school-'));
  t.after(()=>fs.rmSync(folder,{force:true,recursive:true}));
  const e=data();
  const id=JSON.parse(read('gateway/account-service/school-mcp/package.json')).version;
  e.sourceCommit=require('node:child_process').execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  e.versions=[id];
  const env={...isolatedEnv(),EDITORLM_SERVICE_COSTS:JSON.stringify(e),
    EDITORLM_SERVICE_COST_BASELINE_SHA256:require(gate).baselineDigest(e.baseline),
    EDITORLM_SERVICE_COST_BUILD_ID:buildId};
  const body=String.raw`
import hashlib,json,pathlib,runpy,sys
from unittest.mock import patch
entry=sys.argv[1]
target=pathlib.Path.cwd()/"trial"
sys.argv=[entry,"--bundle-for-review",str(target)]
# The production file list and serializer operate only on inert mock bytes.
with patch.object(pathlib.Path,"read_bytes",return_value=b"synthetic"):
    state=runpy.run_path(entry,run_name="__main__")
    result=target/(state["FILENAME"][:-4]+".bundle.json")
    assert result.is_file() and len(list(target.iterdir()))==1
    with result.open("rb") as output:
        data=output.read()
    assert set(json.loads(data).values())=={"c3ludGhldGlj"}
    assert hashlib.sha256(data).hexdigest()==state["manifest"]()["sha256"]
    assert hashlib.sha256(state["archive"]()).hexdigest()!=state["manifest"]()["sha256"]
    try:
        runpy.run_path(entry,run_name="__main__")
        raise AssertionError("review overwrote a previous receipt")
    except FileExistsError:
        pass
`;
  const child=spawnSync(process.platform==='win32'?'python':'python3',
    ['-I','-B','-c',body,path.join(root,'gateway/account-service/school_package.py')],
    {cwd:folder,env,timeout:10000,encoding:'utf8'});
  assert.equal(child.status,0,child.stderr||String(child.error));
  assert.doesNotMatch(child.stderr+child.stdout,/0\.25|test-region|https:|c3ludGhldGlj/);
});
test('fresh capture verification rejects stale and expired rates but accepts historical baseline evidence',t=>{
  const {inspect}=require(gate);
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'cost-period-'));
  t.after(()=>fs.rmSync(folder,{force:true,recursive:true}));
  const file=path.join(folder,'rows.json');
  const earlier=rows(-15);
  Object.assign(earlier[4],{tier:'fast-promo',validUntil:when(-1)});
  fs.writeFileSync(file,JSON.stringify(earlier));
  fs.writeFileSync(path.join(folder,sha('synthetic')+'.bin'),'synthetic');
  assert.throws(()=>inspect(folder),/expired/);
  assert.equal(inspect(folder,true).phase,'inspect-baseline');
  fs.writeFileSync(file,JSON.stringify(rows(-1450)));
  assert.throws(()=>inspect(folder),/stale/);
});
test('new validity, rate tier, model, region or an unapproved replacement baseline never silently pass',()=>{
  const {baselineDigest}=require(gate);
  const e=data();
  e.baseline[4].validUntil=when(-2000);
  for(const r of [e.baseline,e.packaging,e.release]) r[4].tier='fast-promo';
  e.packaging[4].validUntil=e.release[4].validUntil=when(120);
  assert.equal(review(e).changes[0].direction,'validity');
  assert.throws(()=>crosscheck(e),/owner_decision/);
  e.release[4].validUntil=when(-1);
  assert.throws(()=>crosscheck(e),/expired/);
  for(const dimension of ['tier','model','region']) {
    const records=data();
    const pin=baselineDigest(records.baseline);
    records.packaging[4][dimension]='changed';
    assert.throws(()=>review(records),/incomparable/);
    records.baseline[4][dimension]='changed';
    assert.throws(()=>review(records,'package',{EDITORLM_SERVICE_COST_BASELINE_SHA256:pin}),/baseline_pin/);
  }
});
test('preparation reconciles the exact rows and bytes of every source with the protected input',t=>{
  const {privateReport,baselineDigest}=require(gate);
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'cost-captures-'));
  t.after(()=>fs.rmSync(base,{force:true,recursive:true}));
  const e=data();
  const env={EDITORLM_SERVICE_COSTS:JSON.stringify(e),
    EDITORLM_SERVICE_COST_BASELINE_SHA256:baselineDigest(e.baseline),
    EDITORLM_SERVICE_COST_RECEIPT:pin(review(e).packageSha256),...expected()};
  for(const scenario of ['valid','changed-source','changed-price','missing-capture']) {
    const report=path.join(base,scenario);
    for (const step of ['baseline','packaging','release']) {
      const folder=path.join(report,step);
      fs.mkdirSync(folder,{recursive:true});
      const staged=structuredClone(e[step]);
      if (step==='packaging' && scenario==='changed-price') staged[2].amount='0.26';
      fs.writeFileSync(path.join(folder,'rows.json'),JSON.stringify(staged));
      if (step!=='baseline'||scenario!=='missing-capture') {
        fs.writeFileSync(path.join(folder,sha('synthetic')+'.bin'),
          step==='release'&&scenario==='changed-source'?'synthetic altered':'synthetic');
      }
    }
    const result=privateReport(version,report,sha('synthetic'),env);
    const receipt=JSON.parse(fs.readFileSync(path.join(report,'cost-comparison.json'),'utf8'));
    assert.equal(receipt.purpose,'comparison-only');
    assert.match(receipt.instructions.join(' '), /Get-FileHash/);
    assert.match(receipt.instructions.join(' '), /shasum/);
    assert.equal(result.issues===0,scenario==='valid');
    if(scenario==='valid') {
      for(const name of ['baseline','packaging','release']) {
        assert.equal(receipt.captures[name].rowsSha256,baselineDigest(e[name]));
      }
    } else {
      const code={'changed-source':'release:service_costs_evidence_mismatch',
        'changed-price':'packaging:service_costs_rows_mismatch','missing-capture':'baseline:service_costs_missing_capture'};
      assert.ok(receipt.problems.includes(code[scenario]),receipt.problems.join(','));
    }
    assert.doesNotMatch(JSON.stringify(result),/synthetic|https|test-route|0\.25/);
  }
});
test('private report explains gaps without authority, copying a source, or replacing a prior report', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cost-report-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const e=data();
  e.packaging[0].amount='0.22';e.packaging[1].region='different';e.packaging.pop();
  const {privateReport}=require(gate);
  const env={EDITORLM_SERVICE_COSTS:JSON.stringify(e)};
  const summary=privateReport(version,dir,undefined,env);
  assert.ok(summary.issues>0);
  const file=path.join(dir,'cost-comparison.json');
  const contents=fs.readFileSync(file,'utf8');
  assert.equal(sha(contents),summary.reportSha256);
  const report=JSON.parse(contents);
  assert.equal(report.purpose,'comparison-only');
  assert.ok(report.problems.some(x=>x.includes('missing:transcription-azure/fast')));
  assert.equal(report.meters[0].packaging.amount,'0.22');
  assert.equal(report.meters[0].differences[0].direction,'decrease');
  assert.deepEqual(report.meters[1].differences[0].mismatches,['region']);
  assert.doesNotMatch(JSON.stringify(summary),/https|0\.22|0\.25|region/);
  assert.throws(()=>privateReport(version,dir,undefined,env),{code:'EEXIST'});
  assert.throws(()=>privateReport(version,root,undefined,env),/private_folder_required/);
});
test('real CLI reads the current revision, only prints hashes and counts and never needs an approval to package', () => {
  const e=data();
  e.sourceCommit=require('node:child_process').execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  e.packaging[2].amount='0.1867';
  const env={...isolatedEnv(),EDITORLM_SERVICE_COSTS:JSON.stringify(e),
    EDITORLM_SERVICE_COST_BASELINE_SHA256:require(gate).baselineDigest(e.baseline),
    EDITORLM_SERVICE_COST_BUILD_ID:buildId};
  const child=spawnSync(process.execPath,[gate,'package',version],{env,encoding:'utf8',timeout:5000});
  assert.equal(child.status,0,child.stderr);
  assert.equal(JSON.parse(child.stderr).changeCount,1);
  assert.doesNotMatch(child.stderr+child.stdout,/https|0\.1867|0\.25|temperature|test-region|read-volume/);
});
