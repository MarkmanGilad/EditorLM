const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync('infrastructure/azure/cloud-sign-out.js','utf8');
async function run(statusCode=200,csrf='csrf-token') {
 const calls=[],elements={status:{},retry:{},title:{}},redirects=[];
 const scope={URLSearchParams,location:{search:'?locale=he',replace:v=>redirects.push(v)},document:{documentElement:{},getElementById:id=>elements[id]},
  DOMParser:class{parseFromString(){return {querySelector:()=>csrf?{getAttribute:()=>csrf}:null};}},
  fetch:async(url,options)=>{calls.push([url,options]);return url==='/login'?{ok:true,text:async()=>'<html>'}:{ok:statusCode===200,status:statusCode};}};
 vm.runInNewContext(code,scope);await new Promise(resolve=>setImmediate(resolve));
 return {calls,elements,redirects};
}
test('cloud logout revokes only Coder browser access before switching EditorLM account',async()=>{
 const h=await run();assert.deepEqual(h.calls.map(row=>row[0]),['/login','/api/v2/users/logout']);
 assert.equal(h.calls[1][1].method,'POST');assert.equal(h.calls[1][1].headers['X-CSRF-TOKEN'],'csrf-token');
 assert.deepEqual(h.redirects,['https://app.editorlm.com/cloud/sign-out']);
 assert.equal(h.elements.retry.hidden,true);
});
test('expired Coder session continues, while CSRF or server failures stay retryable',async()=>{
 assert.equal((await run(401)).redirects.length,1);
 for(const h of [await run(500),await run(403),await run(200,null)]){
  assert.equal(h.redirects.length,0);assert.equal(h.elements.retry.hidden,false);
 }
});
