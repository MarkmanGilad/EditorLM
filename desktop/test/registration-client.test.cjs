'use strict';
// Ordinary negative/adapter tests have no external dependencies. The full
// archive case additionally needs the same compiled project fixture and
// verified baseline tree that the private registration worker provides.
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash, randomBytes, randomUUID, generateKeyPairSync, sign} = require('node:crypto');
const {profile,controller} = require('../../scripts/test-desktop-registration-controller.cjs');
const {clientAdapter,runClient} = require('./registration-client.cjs');
const base = require('../../package-lock.json').version;
const target = base.replace(/\d+$/, n => String(60000 + Number(n)));
const {previousRelease} = require('./registration-versions.cjs');
const previous = previousRelease(base);
const offerFor = version => ({file:'EditorLM-Setup-'+version+'.exe',version,bytes:128,
  sha256:'b'.repeat(64), path:'/download?platform=windows', signatureStatus:'unsigned'});
const random = () => randomBytes(32).toString('base64url');

async function fixture(version=target) {
  const storage = profile();
  const key = generateKeyPairSync('ed25519');
  const publicKey = key.publicKey.export({format:'pem',type:'spki'});
  const account = randomUUID(), accessToken = random(), code = random();
  const offer = offerFor(version), origin = 'https://qa.invalid';
  let state, challenge, exchanges = 0, downloads = 0, blocked = false;
  const reply = body => ({ok:true,status:200,json:async () => body});
  const post = async (route,options) => {
    const data = JSON.parse(options.body);
    if (route === '/api/desktop/start') {
      assert.ok(!state && data.callback_uri === 'editorlm://account/sign-in');
      state = data.state; challenge = data.challenge;
      return reply({url:origin+'/auth/connect?state='+state});
    }
    if (route === '/api/desktop/redeem') {
      assert.ok(++exchanges===1 && state === data.state && code === data.code &&
        createHash('sha256').update(data.verifier).digest('base64url') === challenge);
      return reply({userId:account,accessToken,refreshToken:random(),expiresIn:3600});
    }
    assert.ok(route === '/api/desktop/entitlement' && options.headers.Authorization === 'Bearer '+accessToken);
    if (blocked) return {ok:false,status:403};
    const iat = Math.floor(Date.now()/1000);
    const payload = Buffer.from(JSON.stringify({aud:'editorlm-desktop',sub:account,iat,exp:iat+1800})).toString('base64url');
    return reply({payload,signature:sign(null,Buffer.from(payload),key.privateKey).toString('base64url'),
      releases:{windows:offer}});
  };
  const request = async (route,options) => {
    assert.ok(++downloads===1 && route===offer.path && options.method==='GET' && options.redirect==='manual' &&
      options.headers.Authorization==='Bearer '+accessToken);
    const location = 'https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/' +
      version+'/windows/'+offer.file+'?sp=r&sr=b&spr=https&sig=local-test';
    return {status:303,headers:new Headers({location})};
  };
  const opts = {post,publicKey,origin,storage,account,base:version===base?previous:base,offer,request};
  const selected = process.env.EDITORLM_TEST_JOURNEY_ARCHIVE==='1' ?
    {version:opts.base,baseline:version===base} : {};
  const first=controller(storage,{...opts,...selected});
  try {
    await first.begin();
    const wrong=state.replace(/^./, c => c==='0'?'1':'0');
    first.deliver('editorlm://account/sign-in?state='+wrong+'&code='+code);
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(first.calls,['start']);
    const callback='editorlm://account/sign-in?state='+state+'&code='+code;
    first.deliver(callback); first.deliver(callback);
    await first.verify(account);
    assert.deepEqual(first.calls,['start','redeem','entitlement']);
    assert.equal(exchanges,1);
  } finally {first.close();}
  if (selected.version) {
    const reopened=controller(storage,{...opts,...selected});
    try {
      await reopened.verify(account);
      assert.deepEqual(reopened.calls,['entitlement']);
      assert.equal(reopened.opened.length,0);
    } finally {reopened.close();}
  }
  return {opts,block:()=>{blocked=true;},cleanup:()=>storage.clear()};
}

test('saved synthetic controller checks entitlement and allows only one offer without another sign-in',async () => {
  const f=await fixture();
  const client=clientAdapter(), gate=controller(f.opts.storage,{...f.opts,client,version:base});
  try {
    await gate.verify(f.opts.account);
    assert.equal((await client.session('/update')).state,'preparing');
    await client.session('/ready'); await client.session('/workspace-ready');
    assert.equal((await client.session('/update')).state,'available');
    assert.deepEqual(gate.calls,['entitlement','entitlement']);
    assert.equal((await client.session('/update-offer')).availableVersion,target);
    assert.equal(await client.session('/update-offer'),undefined);
    assert.equal(gate.opened.length,0);
    await assert.rejects(client.session('/download-update'));
    await assert.rejects(client.session('/session'));
  } finally {gate.close(); f.cleanup();}
});

test('a denied entitlement cannot reopen from a cached lease',async () => {
  const f=await fixture();
  f.block();
  const client=clientAdapter(), gate=controller(f.opts.storage,{...f.opts,client,version:base});
  try {
    await assert.rejects(gate.verify(f.opts.account));
    await assert.rejects(client.session('/update'));
  } finally {gate.close(); f.cleanup();}
});

test('linked sign-in requires the selected version and matching controller before opening a profile',()=>{
  const vars=['EDITORLM_TEST_LINKED_CLIENT','EDITORLM_TEST_CLIENT_INPUT'];
  const old=vars.map(key=>process.env[key]);
  const storage=profile();
  try {
    process.env.EDITORLM_TEST_LINKED_CLIENT='1';
    process.env.EDITORLM_TEST_CLIENT_INPUT=JSON.stringify({base:previous,target:base,forward:false});
    for(const wrong of [{},{version:previous},{version:base,baseline:true},{version:target},{version:'0.0.0',baseline:true}])
      assert.throws(()=>controller(storage,wrong),/wrong QA controller or baseline/);
    process.env.EDITORLM_TEST_CLIENT_INPUT=JSON.stringify({base,target,forward:true});
    for(const wrong of [{version:previous,baseline:true},{version:target,baseline:true},{version:base,baseline:true}])
      assert.throws(()=>controller(storage,wrong),/wrong QA controller or baseline/);
  } finally {
    storage.clear();
    vars.forEach((key,i)=>{if(old[i]===undefined)delete process.env[key];else process.env[key]=old[i];});
  }
});

test('reject unrecognized profiles, cross-origin offer routes, wrong pairs and extra data',async () => {
  assert.throws(()=>controller({},{}));
  assert.throws(()=>controller(profile(),{version:base,baseline:true}));
  assert.throws(()=>controller(profile(),{version:previous}));
  assert.throws(()=>controller(profile(),{version:target}));
  assert.throws(()=>controller(profile(),{version:previous,baseline:'true'}));
  for(const offer of [offerFor(base),offerFor('1.0.0'),offerFor('8.1.4'),
      {...offerFor(target),path:'https://qa.invalid/download'},
      {...offerFor(target),sha256:''},{...offerFor(target),extra:'unauthorized'}])
    await assert.rejects(runClient({base,offer,request:()=>{}}),{name:'AssertionError'});
});

if (process.env.EDITORLM_TEST_JOURNEY_ARCHIVE === '1') {
  for(const version of [base,target]) test('isolated project and update through '+version, async () => {
    const f=await fixture(version);
    try {
      const actual = await runClient(f.opts);
      assert.deepEqual(actual,{controller:'gate.cjs',ui:'fixture',base:f.opts.base,target:version,savedProfile:true,
        project:'initialized-retained-removed',available:true,offerShownOnce:true,currentAtTarget:true,
        downloadRedirect:303,baseGate:version===base?'baseline/desktop/access':'desktop/access',targetGate:'desktop/access'});
    } finally {f.cleanup();}
  });
  test('reject a different target on the storage redirect and a mismatched lease', async () => {
    const f=await fixture();
    try {
      await assert.rejects(runClient({...f.opts,request:async()=>({status:303, headers:new Headers({location:'https://qa.invalid/wrong'})})}),
        /unexpected local redirect/);
      await assert.rejects(runClient({...f.opts,offer:{...f.opts.offer,bytes:129}}));
    } finally {f.cleanup();}
  });
}
