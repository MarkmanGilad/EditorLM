'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { authorize, claimsGuard, signProof, SUBJECT, WORKFLOW } = require('../infrastructure/azure/cloud-release-ci-sign.cjs');
const payload = fs.readFileSync(path.join(__dirname, '../infrastructure/azure/cloud-release-signing-proof.json'));
const hash = crypto.createHash('sha256').update(payload).digest('hex');
const base = { GITHUB_REPOSITORY:'MarkmanGilad/EditorLM',GITHUB_REPOSITORY_ID:'1335407330',GITHUB_ACTOR:'MarkmanGilad',GITHUB_ACTOR_ID:'83140578',GITHUB_TRIGGERING_ACTOR:'MarkmanGilad',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/cloud-legacy',GITHUB_WORKFLOW_REF:WORKFLOW,RELEASE_ID:'infra-proof-20261008',PAYLOAD_SHA256:hash,SIGNING_CONFIRMATION:`SIGN infra-proof-20261008 ${hash}`,ACTIONS_ID_TOKEN_REQUEST_URL:'https://vstoken.actions.githubusercontent.com/token',ACTIONS_ID_TOKEN_REQUEST_TOKEN:'fixture-only'};
const claims = { iss:'https://token.actions.githubusercontent.com',aud:'api://AzureADTokenExchange',sub:SUBJECT,repository:'MarkmanGilad/EditorLM',repository_visibility:'private',repository_id:'1335407330',actor_id:'83140578',ref:'refs/heads/cloud-legacy',environment:'cloud-releases',event_name:'workflow_dispatch',workflow_ref:WORKFLOW };
const config={clientId:'8518eab0-3b82-4079-bf12-dc6ad80066f5',tenantId:'651a1cbb-85f5-42bc-90fe-e21607774afb',keyUri:'https://kv-editorlm-release-0066.vault.azure.net/keys/editorlm-release-signing/d6b108307fcf492eb86ea14f14edfbd3'};
test('only original owner and owner rerun on main can approve the exact hash',()=>{
  assert.equal(authorize(base,payload).payloadSha256,hash);
  for(const changed of [{GITHUB_ACTOR_ID:'other'},{GITHUB_TRIGGERING_ACTOR:'other'},{GITHUB_REF:'refs/heads/feature'},{GITHUB_EVENT_NAME:'push'},{GITHUB_REPOSITORY_ID:'other'},{GITHUB_WORKFLOW_REF:'other'},{PAYLOAD_SHA256:'0'.repeat(64)},{SIGNING_CONFIRMATION:'yes'}]) assert.throws(()=>authorize({...base,...changed},payload));
});
test('federation claims cannot switch repository, actor, workflow, environment or ref',()=>{
  claimsGuard(claims);
  for(const field of ['iss','aud','sub','repository_id','repository_visibility','actor_id','ref','environment','event_name','workflow_ref']) assert.throws(()=>claimsGuard({...claims,[field]:'other'}));
});
function fixture(options={}) {
  const pair=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});const jwk=pair.publicKey.export({format:'jwk'});const calls=[];
  const fetcher=async(url,request)=>{
    calls.push({url,request});let result;
    if(url.includes('vstoken.'))result={value:'header.'+Buffer.from(JSON.stringify({...claims,...options.claims})).toString('base64url')+'.signature'};
    else if(url.includes('login.microsoftonline.com'))result={access_token:'temporary-test-only'};
    else if(url.includes('/sign?'))result={kid:config.keyUri,value:(options.badSignature?Buffer.alloc(64):crypto.sign('sha256',payload,{key:pair.privateKey,dsaEncoding:'ieee-p1363'})).toString('base64url')};
    else result={key:{...jwk,kid:config.keyUri,key_ops:['sign','verify'],...(options.privateValue?{d:'do-not-export'}:{})},attributes:{enabled:true}};
    return {ok:true,status:200,json:async()=>result};
  };return {calls,fetcher};
}
test('remote digest signing returns only a public key and verified envelope',async()=>{
  const f=fixture();const result=await signProof(base,config,payload,f.fetcher);
  assert.equal(result.receipt.privateKeyExported,false);assert.equal(result.envelope.signature.algorithm,'ES256');assert.equal(f.calls.length,4);
  const sent=JSON.parse(f.calls[3].request.body);assert.equal(sent.alg,'ES256');assert.equal(sent.value,crypto.createHash('sha256').update(payload).digest('base64url'));
  assert.ok(!JSON.stringify(result).includes('temporary-test-only'));assert.ok(f.calls.every(c=>c.request.redirect==='error'));
});
test('no network request is made before owner/hash approval',async()=>{
  const f=fixture();await assert.rejects(()=>signProof({...base,GITHUB_ACTOR_ID:'other'},config,payload,f.fetcher));assert.equal(f.calls.length,0);
});
test('malformed scope or token claims stop before token exchange',async()=>{
  const f=fixture({claims:{sub:'another-repository'}});await assert.rejects(()=>signProof(base,config,payload,f.fetcher),/oidc_scope_invalid/);assert.equal(f.calls.length,1);
  const other=fixture();await assert.rejects(()=>signProof(base,{...config,keyUri:config.keyUri.replace('kv-editorlm-release-0066','other-vault')},payload,other.fetcher));assert.equal(other.calls.length,0);
});
test('private key response and invalid remote signature are rejected',async()=>{
  for(const options of [{privateValue:true},{badSignature:true}]){const f=fixture(options);await assert.rejects(()=>signProof(base,config,payload,f.fetcher));}
});
test('server failures never expose the OAuth or vault response body',async()=>{
  await assert.rejects(()=>signProof(base,config,payload,async()=>({ok:false,status:403,json:async()=>{throw Error('sensitive body');}})),/github_oidc_http_403/);
});
test('workflow is manual owner/main only and contains no signing credential secret',()=>{
  const workflow=fs.readFileSync(path.join(__dirname,'../.github/workflows/cloud-release-signing.yml'),'utf8');
  assert.match(workflow,/workflow_dispatch:/);assert.match(workflow,/github.actor_id == '83140578'/);assert.match(workflow,/github.ref == 'refs\/heads\/cloud-legacy'/);assert.ok(!workflow.includes('secrets.'));assert.ok(!workflow.includes('schedule:'));assert.match(workflow,/persist-credentials: false/);
  const attributes=fs.readFileSync(path.join(__dirname,'../.gitattributes'),'utf8');
  assert.match(attributes,/infrastructure\/azure\/cloud-release-signing-proof\.json text eol=lf/);
  assert.equal(hash,'f277874f5d954608a04229c7d63f850ce9311e8d4b18c69507dc0ee8e889610f');
});
test('configuration cannot redirect signing to root key, fragments or malformed identities',async()=>{
  for(const changed of [{keyUri:config.keyUri.replace('editorlm-release-signing','editorlm-release-root')},
    {keyUri:config.keyUri+'#unexpected'}, {keyUri:config.keyUri+'?unexpected=true'},
    {clientId:'-'.repeat(36)}, {tenantId:'a'.repeat(36)}]) {
    const f=fixture(); await assert.rejects(()=>signProof(base,{...config,...changed},payload,f.fetcher));assert.equal(f.calls.length,0);
  }
});
test('role definitions limit access to public-key read and signing in the dedicated group',()=>{
  const root=path.join(__dirname,'../infrastructure/azure/');
  const portal=JSON.parse(fs.readFileSync(path.join(root,'cloud-release-key-signer-role-portal.json'),'utf8')).properties;
  const cli=JSON.parse(fs.readFileSync(path.join(root,'cloud-release-key-signer-role.json'),'utf8'));
  assert.equal(portal.roleName,'EditorLM Release Key Signer'); assert.equal(cli.Name,portal.roleName);
  assert.deepEqual(portal.permissions,[{actions:[],notActions:[],dataActions:['Microsoft.KeyVault/vaults/keys/read','Microsoft.KeyVault/vaults/keys/sign/action'],notDataActions:[]}]);
  assert.deepEqual(cli.DataActions,portal.permissions[0].dataActions); assert.deepEqual(cli.Actions,[]);
  assert.deepEqual(portal.assignableScopes,['/subscriptions/0066c9e7-8dbb-4ceb-b33a-4db95c4e89ce/resourceGroups/rg-editorlm-cloud-pilot']);
  assert.deepEqual(cli.AssignableScopes,portal.assignableScopes);
});
