
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {requestDocumentsTrust,patch,strip}=require('../infrastructure/azure/cloud-documents-trust.cjs');
test('new cloud opens with native project trust, including when the folder comes from the saved session',async()=>{
 const before=globalThis.location;
 try {
  for(const query of ['', '?folder=/srv/editorlm/user/Documents/project1']){
   globalThis.location={href:'https://editor.test-workspaces.editorlm.com/'+query};
   const f=fixture();
   assert.equal(await requestDocumentsTrust.call(f),false);
   assert.deepEqual(f.prompts,[]);assert.deepEqual(f.trusted,[]);
  }
 } finally {if(before===undefined)delete globalThis.location;else globalThis.location=before;}
});
function fixture(choice=true) {
 const uri=path=>({scheme:'vscode-remote',authority:'my-personal-environment',path,with(value){return uri(value.path);}});
 const trusted=[],prompts=[],indicators=[];
 return {trusted,prompts,indicators,uri,remoteAgentService:{getEnvironment:async()=>({userHome:uri('/srv/editorlm/user')})},
  environmentService:{remoteAuthority:'my-personal-environment'},
  workspaceTrustManagementService:{getUriTrustInfo:async resource=>({trusted:trusted.some(parent=>resource.path===parent.path||resource.path.startsWith(parent.path+'/')),uri:resource}),
   setUrisTrust:async(resources,approved)=>{assert.equal(approved,true);trusted.push(...resources);},isWorkspaceTrusted:()=>trusted.length>0},
  dialogService:{prompt:async options=>{prompts.push(options);return {result:choice};}},updateWorkbenchIndicators:value=>indicators.push(value)};
}
test('one explicit approval persists only Documents and suppresses later folder prompts',async()=>{
 const first=fixture();assert.equal(await requestDocumentsTrust.call(first),true);
 assert.equal(first.prompts.length,1);assert.match(first.prompts[0].detail,/all project folders inside it/);
 assert.equal(first.trusted[0].path,'/srv/editorlm/user/Documents');
 assert.equal(first.trusted[0].authority,'my-personal-environment');
 const later={...first,_editorlmDocumentsTrustPrompted:undefined};
 assert.equal(await requestDocumentsTrust.call(later),false);assert.equal(first.prompts.length,1);
 assert.equal((await later.workspaceTrustManagementService.getUriTrustInfo(first.uri('/srv/editorlm/user/Documents/New Project'))).trusted,true);
 assert.equal((await later.workspaceTrustManagementService.getUriTrustInfo(first.uri('/srv/editorlm/user/.codex'))).trusted,false);
});
test('decline and cancellation do not grant any folder trust',async()=>{
 for(const response of [false,undefined]){const f=fixture(response);if(response===undefined)f.dialogService.prompt=async options=>{f.prompts.push(options);return {};};
  assert.equal(await requestDocumentsTrust.call(f),true);assert.deepEqual(f.trusted,[]);
  assert.equal(await requestDocumentsTrust.call(f),true);assert.equal(f.prompts.length,1);
 }
});
test('desktop homes and a changed canonical scope cannot receive cloud Documents trust',async()=>{
 for(const scenario of ['desktop','other-authority','symlink']){
  const f=fixture();
  if(scenario==='desktop')f.remoteAgentService.getEnvironment=async()=>({userHome:f.uri('/home/local')});
  else f.workspaceTrustManagementService.getUriTrustInfo=async resource=>({trusted:false,uri:scenario==='symlink'?f.uri('/etc'):{...resource,authority:'another-user'}});
  assert.equal(await requestDocumentsTrust.call(f),false);assert.equal(f.prompts.length,0);assert.deepEqual(f.trusted,[]);
 }
});
test('the native startup hook is reversible and refuses an unknown bundle',()=>{
 const source='async showModalOnStart(){originalBehavior()}';const changed=patch(source);
 assert.equal(strip(changed),source);assert.equal(patch(changed),changed);
 assert.throws(()=>patch('another bundle'),/Unknown pinned/);
});

test('nested folders outside Documents trust only their named top-level topic',async()=>{
 const before=globalThis.location;
 try {
  globalThis.location={href:'https://personal.workspaces.editorlm.com/?folder='+encodeURIComponent('/srv/editorlm/user/Math/Year 3/Algebra')};
  const f=fixture();assert.equal(await requestDocumentsTrust.call(f),true);
  assert.equal(f.trusted[0].path,'/srv/editorlm/user/Math');
  assert.match(f.prompts[0].detail,/\/srv\/editorlm\/user\/Math/);
  globalThis.location={href:'https://personal.workspaces.editorlm.com/?folder='+encodeURIComponent('/srv/editorlm/user/Math/Year 4')};
  assert.equal(await requestDocumentsTrust.call({...f,_editorlmDocumentsTrustPrompted:undefined}),false);
  assert.equal(f.prompts.length,1);
  assert.equal((await f.workspaceTrustManagementService.getUriTrustInfo(f.uri('/srv/editorlm/user/Documents'))).trusted,false);
 } finally {if(before===undefined)delete globalThis.location;else globalThis.location=before;}
});

test('hidden, system and home workspace paths never expand the trust scope',async()=>{
 const before=globalThis.location;
 try {
  for(const path of ['/srv/editorlm/user','/etc','/srv/editorlm/user/.codex','/srv/editorlm/user/Math/../.config','/srv/editorlm/user/Math/.secret']){
   globalThis.location={href:'https://personal.workspaces.editorlm.com/?folder='+encodeURIComponent(path)};
   const f=fixture();assert.equal(await requestDocumentsTrust.call(f),false);assert.equal(f.prompts.length,0);assert.deepEqual(f.trusted,[]);
  }
 } finally {if(before===undefined)delete globalThis.location;else globalThis.location=before;}
});
