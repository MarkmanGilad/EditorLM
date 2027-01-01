'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {offer,expectedPath,traceService,receiveCode} = require('./test-desktop-registration-client-flow.cjs');
const {baseRevision,source,validate,evidence} = require('./test-desktop-registration-linked.cjs');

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
    });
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
  const sample={baseRevision,observed:{
    smtp:['expiry-control','signup','replacement','returning'].map((phase,i)=>
      ({phase,recipient:i?'desktop':'expiry',newMessages:1,recipients:1,matched:true})),
    client:{controller:'gate.cjs',ui:'fixture',base:'2.7.65',target:'2.7.66',savedProfile:true,
      project:'initialized-retained-removed',available:true,offerShownOnce:true,currentAtTarget:true,
      downloadRedirect:303,baseGate:'baseline/desktop/access',targetGate:'desktop/access'},
    delivery:{offer,storagePath:expectedPath,redirectStatus:303,readOnly:true,httpsOnly:true},
    verifiedLeases:7,elapsedSeconds:902,beforeExpiryMs:126000,expiryWaitMs:776000,
  }};
  assert.deepEqual(validate(sample).client,sample.observed.client);
  for (const alter of [
    row=>row.smtp.reverse(), row=>row.smtp.pop(), row=>row.smtp[1].matched=false,
    row=>row.smtp[0].extra='unexpected', row=>row.client.savedProfile=false,
    row=>row.client.baseGate=row.client.targetGate, row=>row.client.currentAtTarget=false,
    row=>row.client.offerShownOnce=false, row=>row.client.ui='native', row=>row.verifiedLeases=3,
    row=>row.delivery.readOnly=false,row=>row.delivery.offer.sha256='0'.repeat(64),
    row=>row.delivery.storagePath+='?extra',row=>row.expiryWaitMs=1000,
  ]) {
    const data=structuredClone(sample);
    alter(data.observed);
    assert.throws(()=>validate(data));
  }
  const failed=evidence('2027-01-01/112000-unit-x12345',{stage:'forms',observed:{sensitive:true}});
  assert.equal(failed.result,'failed');
  assert.ok(!('checks'in failed) && !failed.liveRegistration && !failed.releaseEligible);
  assert.throws(()=>source(()=> 'gateway/account-service/extra_route.py\n', 'a'.repeat(40)));
});
