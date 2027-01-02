'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomBytes, createHash, generateKeyPairSync} = require('node:crypto');
const {startLab,integrityRejected} = require('./windows-update-lab-provider.cjs');
const {leaseExpiry} = require('../access/lease.cjs');

for (const truncated of [false,true]) test(truncated ?
  'a truncated corruption transfer cannot prove package integrity rejection' :
  'isolated provider rejects wrong proofs and replay, and streams only the three lab transfers', async t => {
  const bytes = randomBytes(128 * 1024), media = path.join(require('node:os').tmpdir(), 'fake-transfer-'+truncated+'.bin');
  fs.writeFileSync(media, bytes, {flag:'wx'});
  t.after(() => fs.unlinkSync(media));
  const installedKey = generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'});
  const offer = {bytes:bytes.length,version:'1.2.3',file:'sample',path:'/download?platform=windows'};
  const lab = await startLab({media,offer,leaseExpiry,installedKey});
  t.after(() => lab.close());
  const {origin} = lab.deployment;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const post = (route, body, token) => fetch(origin + '/api/desktop/' + route, {method:'POST',
    headers: token ? {authorization:'Bearer ' + token} : {}, body:JSON.stringify(body)});
  const state = randomBytes(32).toString('hex'), verifier = randomBytes(36).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const start = {state,challenge,callback_uri:'editorlm://account/sign-in'};
  assert.equal((await post('start', {...start, callback_uri:'https://example.invalid'})).status,403);
  const {url} = await (await post('start', start)).json();
  const code = /code=([\w-]{43})/.exec(await (await fetch(url)).text())[1];
  assert.equal((await fetch(url)).status,403);
  const proof = {code,state,verifier};
  assert.equal((await post('redeem', {...proof, verifier:'bad'})).status,403);
  const {accessToken} = await (await post('redeem', proof)).json();
  assert.equal((await post('redeem', proof)).status,403);
  assert.equal((await post('entitlement', {}, 'wrong')).status,403);
  const lease = await (await post('entitlement', {}, accessToken)).json();
  assert.deepEqual(lease.releases.windows, offer);
  assert.equal(lab.stats.fixtureRejectedByInstalledKey, true);
  for (const stage of ['abort','bad','ok']) {
    const redirect = await fetch(origin + offer.path, {redirect:'manual',headers:{authorization:'Bearer ' + accessToken}});
    assert.equal(redirect.status,303);
    const ticket = new URL(redirect.headers.get('location')).searchParams.get('sig');
    const local = origin + '/fixture/' + ticket;
    assert.equal((await fetch(local, {headers:{authorization:'Bearer forbidden'}})).status,403);
    if (stage==='bad' && truncated) fs.truncateSync(media,Math.floor(bytes.length/2));
    const response = await fetch(local);
    if (stage === 'abort') { await response.body.cancel();continue; }
    if (stage==='bad' && truncated) {
      // Deliberate short body. Do not wait for the keep-alive timeout.
      const reader = response.body.getReader();
      const {value} = await reader.read();
      assert(value.length < bytes.length);
      await reader.cancel();
      fs.writeFileSync(media,bytes);
      continue;
    }
    const content = Buffer.from(await response.arrayBuffer());
    assert.equal(content.length, bytes.length);
    assert.equal(content.equals(bytes), stage === 'ok');
  }
  for(let k=0;k<100 && !lab.stats.verifiedStream?.complete;k++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(lab.stats.disconnections,1);
  offer.sha256 = createHash('sha256').update(bytes).digest('hex');
  const events = [{event:'checksum-rejected',bytes:offer.bytes,expectedSha256:offer.sha256}];
  if(truncated) {
    assert.equal(lab.stats.corruption.complete,false);
    assert(lab.stats.corruption.bytes<offer.bytes);
  }
  assert.equal(integrityRejected(lab.stats,events,offer),!truncated);
  assert.equal(integrityRejected(lab.stats,[],offer),false);
  for (const change of [{complete:false},{bytes:offer.bytes-1},{sha256:offer.sha256}]) {
    assert.equal(integrityRejected({...lab.stats,corruption:{...lab.stats.corruption,...change}},events,offer),false);
  }
  assert.equal(lab.stats.redemptions,1);
  assert.equal(lab.stats.downloads,3);
  assert.deepEqual(fs.readFileSync(media), bytes);
});

const {accountTransport,stageAccount,accountEntry,verifiedAccount} = require('./windows-update-lab-provider.cjs');

async function billingFixture(t,synthetic=true,accountOutage=false,expireAfter=false) {
  const installedKey=generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'});
  const lab=await startLab({offer:{version:'2.8.0',file:'inert'},leaseExpiry,installedKey,synthetic,accountOutage,expireAfter});
  t.after(()=>lab.close());
  const {origin}=lab.deployment;
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const post=(route,body,token)=>fetch(origin+'/api/desktop/'+route,{method:'POST',redirect:'error',
    headers:token?{authorization:'Bearer '+token}:{},body:JSON.stringify(body)});
  const state=randomBytes(32).toString('hex'),verifier=randomBytes(36).toString('base64url');
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  const {url}=await (await post('start',{state,challenge,callback_uri:'editorlm://account/sign-in'})).json();
  assert.equal(new URL(url).origin,origin);
  const code=/code=([\w-]{43})/.exec(await (await fetch(url,{redirect:'error'})).text())[1];
  const credentials=await (await post('redeem',{code,state,verifier})).json();
  const {accessToken}=credentials;
  const grant=async()=>{
    const response=await post('entitlement',{},accessToken);
    assert.equal(response.status,200);
    return response.json();
  };
  return {lab,origin,grant,accessToken,credentials,post};
}

test('expiry is separate from the standard token, billing outage and early renewal',async t=>{
  for(const [synthetic,outage] of [[false,false],[true,true]])
    await assert.rejects(billingFixture(t,synthetic,outage,true),/Unexpected expiry scenario/);
  const ordinary=await billingFixture(t);
  assert.equal(ordinary.credentials.expiresIn,3600);
  assert.equal(ordinary.lab.stats.expiry,undefined);
  const {lab,credentials,grant,post}=await billingFixture(t,true,false,true);
  assert.equal(credentials.expiresIn,360);
  lab.account.stage('before');
  await grant();
  const p=lab.stats.expiry;
  assert.ok(p.issuedAt<=p.firstLeaseAt && p.firstLeaseAt+360000<p.leaseEndsAt);
  const body={user_id:credentials.userId,refresh_token:credentials.refreshToken};
  assert.equal((await post('refresh',body)).status,403);
  assert.equal(p.denied,1);
  assert.equal(p.unavailable,0);
  for(const secret of [credentials.userId,credentials.accessToken,credentials.refreshToken])
    assert.equal(JSON.stringify(lab.stats).includes(secret),false);
});

test('expiry service refuses malformed, early, out-of-lease and pre-restart renewals',()=>{
  const {renewalStatus}=require('./windows-update-lab-provider.cjs');
  const valid={user_id:'fixture',refresh_token:'synthetic'};
  for(const [after,body,now,expected] of [[true,valid,360011,503],[false,valid,360011,403],
    [true,valid,360010,403],[true,valid,1800010,403],[true,{},360011,403],
    [true,{...valid,extra:true},360011,403],[true,{...valid,user_id:'other'},360011,403],
    [true,{...valid,refresh_token:'other'},360011,403]]) {
    const record={seconds:360,firstLeaseAt:10,leaseEndsAt:1800010,unavailable:0,denied:0};
    assert.equal(renewalStatus(record,after,body,'fixture','synthetic',now),expected);
    assert.equal(record.unavailable,Number(expected===503));
    assert.equal(record.denied,Number(expected===403));
  }
});

// Evaluate the production lease decision, token return and broker response
// branches in memory. Stop at the lease boundary before any native work.
function gateDecision(config,post) {
  const gate=fs.readFileSync(require.resolve('../access/gate.cjs'),'utf8');
  const broker=fs.readFileSync(require.resolve('../access/session-broker.cjs'),'utf8');
  function between(source,left,right) {
    source=source.replace(/\r\n/g,'\n');
    const start=source.indexOf(left),end=source.indexOf(right,start+left.length);
    assert.ok(start>=0 && end>start);
    return source.slice(start,end);
  }
  const until=between(gate,'  const expiry = () => leaseExpiry','  function persist()');
  const check=between(gate,'  async function check(forceRefresh','    if (closing) {');
  const response=between(gate,"        if (action === '/refresh' ||",'\n      });');
  const reply=between(broker,'    try {\n      const result = await handle(req.url);','\n  });');
  return require('node:vm').runInNewContext(`async session=>{
    let timer,accountOnline,locked=false,brokerStatus;
    const admitted=false,closing=false,startup=null,run=f=>f(),record=()=>{},persist=()=>{},status=()=>{};
    const show=()=>{locked=true;};
    ${until}
    ${check}
      return true;
    }
    if (!await check()) return {locked,retained:!!expiry()};
    async function handle(action) {${response}}
    const req={url:'/session'},res={writeHead(code){brokerStatus=code;return this;},end(){}};
    ${reply}
    return {locked,retained:!!expiry(),brokerStatus};
  }`, {config,leaseExpiry,post,clearTimeout});
}

test('expiry gate keeps a signed lease on 503, denies an expired token and blocks invalid or revoked leases',async t=>{
  const {lab,grant,credentials}=await billingFixture(t);
  const lease=await grant();
  const session={...credentials,tokenEnd:Date.now()-1,lease};
  const pair=generateKeyPairSync('ed25519'),key=pair.publicKey.export({format:'pem',type:'spki'});
  const now=Math.floor(Date.now()/1000);
  const payload=Buffer.from(JSON.stringify({aud:'editorlm-desktop',sub:session.userId,iat:now-60,exp:now-1})).toString('base64url');
  const stale={payload,signature:require('node:crypto').sign(null,Buffer.from(payload),pair.privateKey).toString('base64url')};
  for(const [input,status,issuer,locked] of [[session,503,lab.deployment,false],
    [session,401,lab.deployment,true],[session,403,lab.deployment,true],
    [{...session,lease:undefined},503,lab.deployment,true],[session,503,{publicKey:key},true],
    [{...session,userId:'other'},503,lab.deployment,true],[{...session,lease:stale},503,{publicKey:key},true]]) {
    const calls=[];
    const result=await gateDecision(issuer,async route=>{
      calls.push(route);
      throw Object.assign(Error('synthetic'),{status});
    })({...input});
    assert.equal(result.locked,locked);
    assert.equal(result.retained,!locked);
    assert.equal(result.brokerStatus,locked?undefined:401);
    assert.deepEqual(calls,Array(locked?1:2).fill('/api/desktop/refresh'));
  }
});

// Explicit, slow loopback control. No clock or profile adjustments.
if (process.env.EDITORLM_TEST_EXPIRY_WAIT==='1') test('expiry real-time loopback control',async t=>{
  const {lab,credentials,grant,origin}=await billingFixture(t,true,false,true);
  const before=lab.account.stage('before');
  const lease=await grant(),p=lab.stats.expiry;
  const {target,init}=callFor(before,credentials.accessToken);
  const read=accountTransport(before,origin,async(url,options)=>{
    if(url!==origin+'/fixture/account/before') throw Error('unexpected request');
    return fetch(url,options);
  },()=>{});
  assert.equal((await read(target,init)).status,200);
  const deadline=p.firstLeaseAt+p.seconds*1000;
  while(Date.now()<=deadline) await require('node:timers/promises').setTimeout(500);
  lab.account.stage('after');
  const calls=[];
  const post=async(route,body)=>{
    if(route!=='/api/desktop/refresh') throw Error('unexpected request');
    const res=await fetch(origin+route,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},
      body:JSON.stringify(body)});
    calls.push(res.status);
    throw Object.assign(Error('synthetic'),{status:res.status});
  };
  const result=await gateDecision(lab.deployment,post)({...credentials,lease,tokenEnd:deadline});
  assert.equal(result.locked,false);
  assert.equal(result.retained,true);
  assert.equal(result.brokerStatus,401);
  assert.deepEqual(calls,[503,503]);
  assert.equal(p.denied,0);
  assert.equal(p.unavailable,2);
  assert.deepEqual(lab.stats.syntheticAccount.after,{invalidSessionRejected:0,accepted:0,rejected:0});
});

function callFor(fixture,accessToken) {
  const target='https://'+fixture.deployment.accountDeployment.projectRef+'.supabase.co/rest/v1/rpc/get_current_editorlm_credit_billing';
  return {target,init:{method:'POST',body:'{}',redirect:'error',headers:{'content-type':'application/json',
    authorization:'Bearer '+accessToken,apikey:fixture.deployment.publishableKey}}};
}

test('account fixture is absent from normal offline QA even after the lab lease is valid',async t=>{
  const {lab,origin,grant}=await billingFixture(t,false);
  await grant();
  assert.equal(lab.account,undefined);
  assert.equal(lab.stats.syntheticAccount,undefined);
  assert.equal((await fetch(origin+'/fixture/account/before',{method:'POST',body:'{}',redirect:'error'})).status,403);
});

test('account fixture requires a verified lease and a rejected session before each local read sequence',async t=>{
  for(const missing of ['lease','negative','wrong phase','extra body']) {
    const {lab,origin,grant,accessToken}=await billingFixture(t);
    const fixture=lab.account.stage('before');
    if(missing!=='lease') await grant();
    const {init}=callFor(fixture,accessToken);
    const route=origin+'/fixture/account/'+(missing==='wrong phase'?'after':'before');
    if(missing==='extra body') init.body='{"not":"allowed"}';
    if(missing!=='negative') init.headers.authorization='Bearer '+'0'.repeat(43);
    assert.equal((await fetch(route,init)).status,403);
    assert.equal(lab.stats.syntheticAccount.before.accepted,0);
    assert.equal(lab.stats.syntheticAccount.before.rejected,1);
    assert.equal(lab.stats.syntheticAccount.before.invalidSessionRejected,0);
  }
});

test('account fixture sends only the generated read to loopback after rejecting a wrong session',async t=>{
  const {lab,origin,grant,accessToken}=await billingFixture(t);
  await grant();
  assert.throws(()=>lab.account.stage('after'));
  for (const phase of ['before','after']) {
    const fixture=lab.account.stage(phase);
    assert.throws(()=>lab.account.stage(phase));
    const {target,init}=callFor(fixture,accessToken);
    const script=accountEntry(fixture,origin);
    assert.equal(script.includes(accessToken),false);
    new (require('node:vm').Script)(script);
    assert.throws(()=>stageAccount(__dirname,origin,fixture),/isolated guest copy/);
    const responses=[];
    let isolated=true;
    const local=async (url,options)=>{
      if(url!==origin+'/fixture/account/'+phase) throw Error('blocked non-fixture request');
      assert.equal(options.redirect,'error');
      assert.equal(options.credentials,'omit');
      assert.equal(options.cache,'no-store');
      const response=await fetch(url,options);
      responses.push(response.status);
      return response;
    };
    const adapter=accountTransport(fixture,origin,local,()=>assert.ok(isolated,'disconnected guest'));
    for(const patch of [{method:'GET'},{body:'{"x":1}'},{redirect:'follow'},
        {headers:{...init.headers,authorization:'Bearer '+'a'.repeat(43)}},
        {headers:{...init.headers,apikey:'other'}},{headers:{...init.headers,extra:'unexpected'}}])
      await assert.rejects(adapter(target,{...init,...patch}),/Unexpected lab billing/);
    for(const route of [target+'2',fixture.deployment.skillsOrigin,fixture.deployment.accountDeployment.origin+'/'])
      await assert.rejects(adapter(route,init),/Unexpected lab billing route/);
    await assert.rejects(adapter('http://127.0.0.1:1/session',init),/blocked non-fixture/);
    isolated=false;
    await assert.rejects(adapter(target,init),/disconnected guest/);
    isolated=true;
    assert.deepEqual(responses,[]);
    const reads=await Promise.all([adapter(target,init),adapter(target,init)]);
    assert.deepEqual(responses,[403,200,200]);
    for(const response of reads) {
      const data=await response.json();
      assert.equal(data.account.status,'active');
      assert.equal(data.account.allowance_credit_units,'0');
      assert.equal(data.plan.service_allowed,false);
      assert.equal(data.plan.administrator_access,false);
      assert.equal(data.plan_active,false);
      assert.equal(data.unmetered_access,false);
    }
    const row=lab.stats.syntheticAccount[phase];
    assert.equal(row.invalidSessionRejected,1);
    assert.equal(row.accepted,2);
    assert.equal(row.rejected,0);
    for(const s of [accessToken,fixture.deployment.publishableKey,fixture.authDigest])
      assert.equal(JSON.stringify(lab.stats).includes(s),false);
    for(const host of ['http://localhost:3000','http://127.0.0.1:3000/path','https://test.invalid'])
      assert.throws(()=>accountEntry(fixture,host));
    assert.throws(()=>accountEntry({...fixture,deployment:{...fixture.deployment,publishableKey:'invalid'}},origin));
    assert.throws(()=>accountEntry({...fixture,deployment:{...fixture.deployment,skillsOrigin:'https://test.invalid'}},origin));
    assert.throws(()=>accountEntry({...fixture,unknown:true},origin));
  }
});

test('account fixture evidence binds both reads to launch and visible terms before explicit opening',()=>{
  const row={invalidSessionRejected:1,accepted:2,rejected:0,refusedAt:2,firstReadAt:3};
  const proof={source:'loopback-fixture',liveBilling:false,grantsServiceAccess:false,
    before:row,after:{...row,refusedAt:7,firstReadAt:8}};
  const snap={terms:'sidebar',home:'present-only',active:'present-only',uninitialized:'sidebar'};
  const event={event:'lab-surfaces',visible:true,snapshots:[snap],at:9};
  const runs=[{phase:'before',startedAt:1,closedAt:5},{phase:'after',startedAt:6,closedAt:12,
    events:[event,{event:'explicit-open',at:10}]}];
  const pass=(p=proof,r=runs)=>verifiedAccount({syntheticAccount:p},r);
  assert.equal(pass(),true);
  for(const bad of [{liveBilling:true},{source:'other'},{grantsServiceAccess:true},{before:undefined}])
    assert.equal(pass({...proof,...bad}),false);
  for(const bad of [{invalidSessionRejected:0},{accepted:0},{accepted:'1'},{rejected:1},{refusedAt:4},{firstReadAt:11}])
    assert.equal(pass({...proof,after:{...proof.after,...bad}}),false);
  for(const bad of [{visible:false},{at:7},{at:11},{snapshots:[{...snap,terms:'editor'}]},
      {snapshots:[{...snap,active:undefined},{active:'sidebar'}]},{snapshots:[{...snap,home:'editor'}]},
      {snapshots:[{...snap,uninitialized:undefined}]}])
    assert.equal(pass(proof,[runs[0],{...runs[1],events:[{...event,...bad},runs[1].events[1]]}]),false);
  assert.equal(pass(proof,[runs[0],{...runs[1],events:[event]}]),false);
  assert.equal(pass(proof,runs.slice().reverse()),false);
  const update=(...events)=>pass(proof,[runs[0],{...runs[1],events:[event,...events,runs[1].events[1]]}]);
  assert.equal(update({...event,visible:false}),false);
  assert.equal(update({...event,snapshots:[snap,snap]}),false);
  assert.equal(update({...event,snapshots:[{...snap,unavailable:'present-only'}]}),false);
  assert.equal(update({event:'lab-surfaces-unavailable'}),false);
});

test('account outage never recovers from scheduled reads and exposes no service recovery route',async t=>{
  for (const accountOutage of [true,1,'true']) {
    await assert.rejects(startLab({offer:{file:'inert',version:'2.8.1'},synthetic:false,accountOutage}).then(async lab=>{
      await lab.close();throw Error('Unexpected account provider');
    }),/Outage requires/);
  }
  const {lab,origin,grant,accessToken}=await billingFixture(t,true,true);
  await grant();
  assert.throws(()=>lab.account.restore(),/Unexpected account recovery/);
  const statuses=[];
  const query=phase=>{
    const stage=lab.account.stage(phase);
    const {target,init}=callFor(stage,accessToken);
    const adapter=accountTransport(stage,origin,async(url,options)=>{
      if (url!==origin+'/fixture/account/'+phase) throw Error('blocked non-fixture request');
      const res=await fetch(url,options);
      statuses.push(res.status);
      return res;
    },()=>{});
    return ()=>adapter(target,init);
  };
  const before=query('before');
  assert.equal((await before()).status,200);
  assert.throws(()=>lab.account.restore(),/Unexpected account recovery/);
  const after=query('after'),proof=lab.stats.syntheticAccount;
  assert.equal(proof.outage,true);
  assert.throws(()=>lab.account.restore(),/Unexpected account recovery/);
  for(const response of await Promise.all([after(),after(),after()])) {
    assert.equal(response.status,503);
    assert.deepEqual(await response.json(),{});
  }
  assert.equal((await fetch(origin+'/fixture/restore',{method:'POST',body:'{}',redirect:'error'})).status,403);
  assert.equal((await after()).status,503);
  assert.deepEqual(statuses,[403,200,403,503,503,503,503]);
  assert.equal(proof.after.accepted,0);
  assert.equal(proof.after.unavailableCount,4);
  assert.equal(proof.after.firstReadAt,undefined);
  assert.equal(proof.after.restoredAt,undefined);
  const restoredAt=lab.account.restore();
  assert.equal(proof.after.restoredAt,restoredAt);
  assert.equal(proof.after.accepted,0);
  assert.equal(proof.after.firstReadAt,undefined);
  assert.throws(()=>lab.account.restore(),/Unexpected account recovery/);
  assert.equal((await after()).status,200);
  assert.equal(proof.before.unavailableCount,undefined);
  const {refusedAt,unavailableAt,lastUnavailableAt,firstReadAt}=proof.after;
  assert.ok(refusedAt<=unavailableAt && unavailableAt<=lastUnavailableAt &&
    lastUnavailableAt<=restoredAt && restoredAt<=firstReadAt);
  assert.equal(proof.after.rejected,0);
  assert.equal(proof.after.accepted,1);
});

test('account outage evidence rejects an automatic success before the single observed retry',()=>{
  const accepted={invalidSessionRejected:1,accepted:1,rejected:0};
  const proof={source:'loopback-fixture',liveBilling:false,grantsServiceAccess:false,outage:true,
    before:{...accepted,refusedAt:2,firstReadAt:3},after:{...accepted,refusedAt:7,
      unavailableAt:8,lastUnavailableAt:10,unavailableCount:3,restoredAt:11,firstReadAt:15}};
  const snap={terms:'sidebar',home:'present-only',active:'present-only',uninitialized:'sidebar'};
  const runs=[{phase:'before',startedAt:1,closedAt:5,events:[]},{phase:'after',startedAt:6,closedAt:20,
    events:[{event:'retry-authorized',at:12},{event:'retry-pressed',at:13},
      {event:'lab-surfaces',visible:true,snapshots:[snap],at:16},{event:'explicit-open',at:18}]}];
  const pass=(p=proof,r=runs)=>verifiedAccount({syntheticAccount:p},r);
  assert.equal(pass(),true);
  for (const bad of [{unavailableCount:0},{unavailableCount:'3'},{unavailableAt:6},{lastUnavailableAt:13},
      {restoredAt:undefined},{restoredAt:8},{restoredAt:13},{firstReadAt:12},{firstReadAt:13}])
    assert.equal(pass({...proof,after:{...proof.after,...bad}}),false);
  assert.equal(pass({...proof,outage:undefined}),false);
  assert.equal(pass({...proof,outage:'true'}),false);
  assert.equal(pass({...proof,before:{...proof.before,unavailableCount:1}}),false);
  const [authorized,pressed,surface,open]=runs[1].events;
  for (const events of [[surface,open],[pressed,surface,open],[authorized,surface,open],
      [pressed,authorized,surface,open],[authorized,pressed,pressed,surface,open],
      [authorized,authorized,pressed,surface,open],[authorized,surface,open,pressed],
      [authorized,{...pressed,at:11},surface,open],[authorized,{...pressed,at:15},surface,open]]) {
    assert.equal(pass(proof,[runs[0],{...runs[1],events}]),false);
  }
  assert.equal(pass(proof,[{...runs[0],events:[pressed]},runs[1]]),false);
});
