
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {requestDocumentsTrust,patch,strip}=require('../infrastructure/azure/cloud-documents-trust.cjs');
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
