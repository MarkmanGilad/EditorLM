'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {resolveOffer,traceService,receiveCode} = require('./test-desktop-registration-client-flow.cjs');
const {source,validate,evidence,assertProduct,access,localizedAccess,pinnedFiles} = require('./test-desktop-registration-linked.cjs');
const {pairVersions} = require('../desktop/test/registration-versions.cjs');
const baseRevision='a'.repeat(40), productRevision='b'.repeat(40);
const hashes = paths => Object.fromEntries(paths.map(file=>[file.split('/').at(-1),'a'.repeat(64)]));
const inputs={baseRevision,productRevision,base:'2.7.65',target:'2.7.66',forward:false,
  basePins:hashes(access),targetPins:hashes(access),
  installerBytes:1234,installerSha256:'c'.repeat(64),vsixSha256:'d'.repeat(64)};
const {offer,expectedPath}=resolveOffer(inputs);

test('SMTP receipt requires exactly one new local envelope, one recipient and one code', () => {
  const target = 'qa-' + randomUUID() + '@example.invalid';
  const row = {target,recipient:target,recipients:1,count:2,previous:1,message:'<p>0000-0000</p>'};
  assert.equal(receiveCode(row).length,9);
  for (const data of [
    {count:1},{count:3},{recipients:0},{recipients:2},{recipient:'another@example.invalid'},
    {target:'unrelated@example.invalid',recipient:'unrelated@example.invalid'},
    {message:''},{message:row.message.repeat(2)},{message:row.message+'<a href="#">'},
  ]) assert.throws(()=>receiveCode({...row,...data}));
});

test('lease and redirect are taken from the same authenticated service, never followed', async () => {
  const route='/api/desktop/entitlement', grant={method:'POST',redirect:'error'};
  const options={method:'GET',redirect:'manual',headers:{Authorization:'Bearer synthetic'}};
  const destination='https://editorlmpilotfilesilc.blob.core.windows.net'+expectedPath+'?sp=r&sr=b&spr=https&sig=local-test';
  for (const changed of ['','offer','origin','read-write','no-auth','extra-path','follow','status','missing-lease']) {
    let grants=0;
    const session=traceService(async (path,params)=>{
      if (path===route) {
        assert.equal(params.redirect,'error');
        return Response.json({releases:{windows:changed==='offer'?{...offer,bytes:10}:offer},components:{}});
      }
      grants++;
      assert.equal(path,offer.path);
      assert.equal(params.redirect,'manual');
      const location=changed==='origin'?destination.replace('blob.core.windows.net','example.invalid'):
        changed==='read-write'?destination.replace('sp=r','sp=rw'):destination;
      return new Response(null,{status:changed==='status'?302:303,headers:{
        'cache-control':'no-store','referrer-policy':'no-referrer',location,
      }});
    },inputs);
    const run=async ()=>{
      await session.post(route,grant);
      if (changed!=='missing-lease') await session.post(route,grant);
      return session.run({},async input=>{
        for (let i=0;i<4;++i) await input.post(route,grant);
        await input.request(changed==='extra-path'?'/other':input.offer.path,
          {...options,...(changed==='no-auth'&&{headers:{}}),...(changed==='follow'&&{redirect:'follow'})});
        await assert.rejects(input.request(input.offer.path,options));
        return {ui:'fixture'};
      });
    };
    if (changed) await assert.rejects(run());
    else {
      const result=await run();
      assert.equal(session.verifiedLeases(),6);
      assert.equal(result.delivery.storagePath,expectedPath);
      assert.ok(!/Bearer|sig=|https:\/\/|local-test/.test(JSON.stringify(result)));
    }
    assert.ok(grants<=1);
  }
});

test('separate recipient, callback, client, replay and real elapsed time cannot be omitted or mixed', () => {
  const sample={baseRevision,productRevision,checkedSourceFiles:12,observed:{
    smtp:['expiry-control','signup','replacement','returning'].map((phase,i)=>
      ({phase,recipient:i?'desktop':'expiry',newMessages:1,recipients:1,matched:true})),
    client:{controller:'gate.cjs',ui:'fixture',base:'2.7.65',target:'2.7.66',savedProfile:true,
      project:'initialized-retained-removed',available:true,offerShownOnce:true,currentAtTarget:true,
      downloadRedirect:303,baseGate:'baseline/desktop/access',targetGate:'desktop/access'},
    delivery:{offer,storagePath:expectedPath,redirectStatus:303,readOnly:true,httpsOnly:true},
    verifiedLeases:7,elapsedSeconds:902,firstGrantMs:64000,beforeExpiryMs:126000,expiryWaitMs:776000,
  }};
  assert.deepEqual(validate(sample,inputs).client,sample.observed.client);
  const targetPins=hashes([...access,...localizedAccess]);
  const now={...inputs,targetPins};
  assert.equal(pinnedFiles(targetPins).length,11);
  assert.deepEqual(validate({...sample,checkedSourceFiles:17},now).client,sample.observed.client);
  assert.deepEqual(validate({...sample,checkedSourceFiles:22},{...now,basePins:targetPins}).client,sample.observed.client);
  assert.throws(()=>validate(sample,now));
  assert.throws(()=>pinnedFiles({...targetPins,'../other.js':'a'.repeat(64)}));
  assert.throws(()=>pinnedFiles({...targetPins,'gate.cjs':'bad'}));
  for(const file of localizedAccess) {
    const subset={...targetPins};
    delete subset[file.split('/').at(-1)];
    assert.throws(()=>pinnedFiles(subset));
  }
  assert.throws(()=>validate({...sample,checkedSourceFiles:11},inputs));
  assert.throws(()=>validate({...sample,productRevision:baseRevision},inputs));
  for (const alter of [
    row=>row.smtp.reverse(), row=>row.smtp.pop(), row=>row.smtp[1].matched=false,
    row=>row.smtp[0].extra='unexpected', row=>row.client.savedProfile=false,
    row=>row.client.baseGate=row.client.targetGate, row=>row.client.currentAtTarget=false,
    row=>row.client.offerShownOnce=false, row=>row.client.ui='native', row=>row.verifiedLeases=3,
    row=>row.delivery.readOnly=false,row=>row.delivery.offer.sha256='0'.repeat(64),
    row=>row.delivery.storagePath+='?extra',row=>row.expiryWaitMs=1000, row=>row.firstGrantMs=126001,
  ]) {
    const data=structuredClone(sample);
    alter(data.observed);
    assert.throws(()=>validate(data,inputs));
  }
  const failed=evidence('2027-01-01/112000-unit-x12345',{stage:'forms',observed:{sensitive:true}});
  assert.equal(failed.result,'failed');
  assert.ok(!('checks'in failed) && !failed.liveRegistration && !failed.releaseEligible);
  assert.throws(()=>source(()=>'{"version":"2.7.66"}', 'unverified', false));
  for (const changed of ['gateway/account-service/extra_route.py','desktop/access/gate.cjs','src/extension.ts']) {
    assert.throws(()=>assertProduct((...args)=>args.slice(args.indexOf('--')+1).some(
      folder=>changed.startsWith(folder+'/')) ? changed : '',productRevision,'c'.repeat(40)));
  }
});

test('direct Windows QA requires a named base and an exact target, without changing the release order',()=>{
  const {nextRelease,previousRelease,linkedVersions} = require('../desktop/test/registration-versions.cjs');
  const {linkedOptions}=require('./test-desktop-registration-journey.cjs');
  const current='2.8.0', previous='2.7.66', direct='2.7.65', privateTarget='2.8.60000';
  assert.equal(nextRelease(direct),previous);
  assert.equal(previousRelease(current),previous);
  assert.equal(nextRelease(previous),current);
  const args=['--prepare-and-run','--with-client'];
  assert.equal(linkedOptions(args).previousBase,undefined);
  const options=linkedOptions([...args,'--previous-base',direct]);
  assert.equal(options.previousBase,direct);
  assert.equal(options.forward,false);
  assert.deepEqual(pairVersions(current,false,direct),{base:direct,target:current});
  assert.deepEqual(pairVersions(current,false),{base:previous,target:current});
  assert.deepEqual(pairVersions(current,true),{base:current,target:privateTarget});
  for(const values of [[current,true,direct],[current,false,null],[current,false,''],
    [previous,false,direct],[current,false,'2.7.64'],['2.7.70',false,direct],['2.8.1',false,previous],['2.8.1',false,direct],['2.8.70',false,'2.8.65']])
    assert.throws(()=>pairVersions(...values));
  for(const bad of [[...args,'--previous-base'],[...args,'--previous-base',''],[...args,'--previous-base','2.7.64'],
    [...args,'--previous-base',direct,direct],['--prepare-and-run','--with-forward','--previous-base',direct],
    ['--prepare-and-run','--previous-base',direct]]) assert.throws(()=>linkedOptions(bad));
  // Synthetic worker fields only. No package is constructed here.
  for(const [base,target,forward] of [[direct,current,false],[previous,current,false],[current,privateTarget,true]]) {
    const selected={base,target,forward};
    const env={EDITORLM_TEST_LINKED_CLIENT:'1',EDITORLM_TEST_CLIENT_INPUT:JSON.stringify(selected)};
    assert.deepEqual(linkedVersions(current,env),{base,target});
    for(const change of [{forward:!forward},{base:'2.7.64'},{target:'2.8.1'},{target:'2.7.70'},{target:'2.7.60070'},{base:null},{base:undefined}])
      assert.throws(()=>linkedVersions(current,{...env,EDITORLM_TEST_CLIENT_INPUT:JSON.stringify({...selected,...change})}));
  }
});

test('synthetic preflight binds both distinct public baselines and the same-source private build',t=>{
  // Keep Git and both release receipts entirely in memory. No guest,
  // installer, machine credential or service can be selected by this mock.
  const key=require.resolve('./test-desktop-registration-linked.cjs');
  const original=require.cache[key];
  t.after(()=>{require.cache[key]=original;});
  const delivery=require('../desktop/test/offline-delivery.cjs');
  let pair,selected;
  t.mock.method(delivery,'pair',previous=>{selected=previous;return pair;});
  delete require.cache[key];
  const preflight=require(key).source;
  const revision='f'.repeat(40);
  for(const [current,forward,previous,base,target] of [
    ['2.7.66',false,undefined,'2.7.65','2.7.66'],
    ['2.7.66',true,undefined,'2.7.66','2.7.60066'],
    ['2.8.0',false,undefined,'2.7.66','2.8.0'],
    ['2.8.0',false,'2.7.65','2.7.65','2.8.0'],
    ['2.8.0',true,undefined,'2.8.0','2.8.60000'],
    ['2.8.1',false,undefined,'2.8.0','2.8.1'],
    ['2.8.1',true,undefined,'2.8.1','2.8.60001'],
  ]) {
    const before=forward?productRevision:baseRevision;
    const git=(op,path)=>{
      if(op==='diff')return '';
      if(op==='rev-parse')return 'e'.repeat(40);
      assert.equal(op,'show');
      const [commit,name]=path.split(':');
      assert.ok([revision,before,productRevision].includes(commit));
      if(name.startsWith('desktop/access/'))return commit+' '+name;
      assert.ok(['package.json','package-lock.json'].includes(name));
      const version=commit===before?base:current;
      return JSON.stringify({name:'editorlm',version,packages:{'':{version}}});
    };
    const mock=(version,source,run,digit)=>({version,source,bytes:123,sha256:digit.repeat(64),vsixSha256:digit.repeat(64),
      buildReceipt:{run,sha256:digit.repeat(64),certificate:false}});
    pair={revision,before:mock(base,before,1,'1'),after:mock(target,productRevision,2,'2')};
    const result=preflight(git,revision,forward,previous);
    assert.equal(selected,forward?undefined:base);
    assert.deepEqual([result.inputs.base,result.inputs.target,result.inputs.forward],[base,target,forward]);
    assert.equal(result.inputs.baseRevision,before);
    assert.deepEqual(result.baseReceipt,pair.before.buildReceipt);
    assert.deepEqual(result.targetReceipt,pair.after.buildReceipt);
    assert.equal(Object.keys(result.inputs.basePins).length,6);
    assert.equal(result.inputs.basePins['gate.cjs']===result.inputs.targetPins['gate.cjs'],forward);
    const localized=(op,path,...args)=>op==='show' && path===productRevision+':desktop/access/gate.cjs'
      ? "require('./entry-locale.cjs')" : git(op,path,...args);
    const mixed=preflight(localized,revision,forward,previous).inputs;
    assert.equal(pinnedFiles(mixed.basePins).length,forward?11:6);
    assert.equal(pinnedFiles(mixed.targetPins).length,11);
    const initial=pair;
    for(const wrong of [{revision:productRevision},{before:{...pair.before,version:base==='2.7.65'?'2.7.66':'2.7.65'}},
      {before:{...pair.before,source:forward?baseRevision:productRevision}},
      {after:{...pair.after,version:base}},{after:{...pair.after,version:'2.7.70'}},
      {after:{...pair.after,buildReceipt:{...pair.after.buildReceipt,certificate:true}}},
      {after:{...pair.after,buildReceipt:{...pair.after.buildReceipt,certificate:null}}},
      {before:{...pair.before,buildReceipt:{run:0}}}]){
      pair={...initial,...wrong};
      assert.throws(()=>preflight(git,revision,forward,previous));
    }
    pair=initial;
    const changed=(op,...args)=>op==='diff'?'gateway/account-service/test_admin_web.py\n':git(op,...args);
    assert.throws(()=>preflight(changed,revision,forward,previous));
  }
});

test('release order and private builds are inferred from the build manifest only',()=>{
  for(const [current,expected] of [['2.7.66','2.7.65'],['2.8.0','2.7.66'],['2.8.1','2.8.0']]) {
    assert.deepEqual(pairVersions(current,false),{base:expected,target:current});
  }
  assert.notEqual(pairVersions('2.8.0',false).base,'2.7.65');
  assert.deepEqual(pairVersions('2.7.66',true),{base:'2.7.66',target:'2.7.60066'});
  for(const stale of ['2.7.67','2.7.70','2.7.71','2.7.60070','2.8.00']) {
    assert.throws(()=>pairVersions(stale,false));
    assert.throws(()=>pairVersions(stale,true));
  }
  assert.throws(()=>pairVersions('2.7.60066',true));
  assert.throws(()=>pairVersions('2.7.66','forward'));
  assert.throws(()=>resolveOffer({...inputs,target:'2.7.66/path'}));
  assert.throws(()=>resolveOffer({...inputs,installerBytes:-1}));
  assert.throws(()=>resolveOffer({...inputs,installerSha256:'x'.repeat(64)}));
});
