import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { advanceAzureOcr, SourceProcessingDeferred } from '../src/sources/azureOcrWork.js';
import { OcrGatewayClient, OcrGatewayError, type OcrGateway, type OcrReply } from '../src/gateway/ocrGatewayClient.js';
import type { SourceProcessingRequest } from '../src/sources/sourceProcessingRequests.js';
import { validateOcrLanguages } from '../src/core/languages.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const signal = () => new AbortController().signal;
const raw = JSON.stringify({status:'succeeded',analyzeResult:{apiVersion:'2024-11-30',modelId:'prebuilt-read',pages:[{
  pageNumber:1,width:8.5,height:11,unit:'inch',angle:0,lines:[{content:'Synthetic',polygon:[1,1,2,1,2,2,1,2]}],words:[]
}]}});
const success: OcrReply = {status:'succeeded',resultJson:raw,resultSha256:sha(raw)};

async function fixture(action: (root: string, dir: string, request: SourceProcessingRequest) => Promise<void>): Promise<void> {
  const root=await fs.mkdtemp(path.join(tmpdir(),'editorlm-azure-'));
  const request: SourceProcessingRequest={id:randomUUID(),sourceId:randomUUID(),versionId:'v1',sourceSha256:sha('source'),mode:'ocr',processor:'ocr',languages:['eng'],requestedAt:new Date().toISOString()};
  const dir=path.join(root,'.editorlm','ocr-jobs',request.id);
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,'batch-0000.payload'),'synthetic');
  await fs.writeFile(path.join(dir,'request.json'),JSON.stringify({binding:{sourceId:request.sourceId,versionId:'v1',sourceSha256:request.sourceSha256},pages:[3],batches:[{
    index:0,pages:[3],payload:'batch-0000.payload',result:'batch-0000.result.json',sha256:sha('synthetic'),bytes:9,contentType:'application/pdf'
  }]}));
  try {await action(root,dir,request);} finally {await fs.rm(root,{recursive:true,force:true});}
}

test('OCR journal resumes polling and persists results before retrying settlement',async()=>fixture(async(root,dir,request)=>{
  let submits=0,polls=0,acks=0;
  const service:OcrGateway={async submit(){submits++;return {status:'running'};},async poll(){polls++;return success;},async acknowledge(){acks++;if(acks===1)throw new OcrGatewayError('azure_ocr_unavailable',true);return {status:'acknowledged'};}};
  const journal=path.join(dir,'batch-0000.job.json');
  const wake=async()=>{const j=JSON.parse(await fs.readFile(journal,'utf8'));j.retryAt=0;await fs.writeFile(journal,JSON.stringify(j));};
  await assert.rejects(advanceAzureOcr(root,request,signal(),service),SourceProcessingDeferred);
  await wake();
  await assert.rejects(advanceAzureOcr(root,request,signal(),service),SourceProcessingDeferred);
  assert.equal(await fs.readFile(path.join(dir,'batch-0000.result.json'),'utf8'),raw);
  await wake();await advanceAzureOcr(root,request,signal(),service);
  await advanceAzureOcr(root,request,signal(),service);
  assert.deepEqual([submits,polls,acks],[1,1,2]);
}));

test('invalid geometry is rejected before acknowledgement and publication',async()=>fixture(async(root,dir,request)=>{
  let ack=false;const broken=JSON.parse(raw);broken.analyzeResult.pages[0].lines[0].polygon=[0];const json=JSON.stringify(broken);
  const service:OcrGateway={async submit(){return {status:'succeeded',resultJson:json,resultSha256:sha(json)};},async poll(){throw Error('Unexpected poll');},async acknowledge(){ack=true;return {status:'acknowledged'};}};
  await assert.rejects(advanceAzureOcr(root,request,signal(),service),/azure_ocr_result_invalid/);
  assert.equal(ack,false);await assert.rejects(fs.access(path.join(dir,'batch-0000.result.json')));
}));

test('changed source binding and corrupt payload cannot reach the gateway',async()=>fixture(async(root,dir,request)=>{
  const fail=async():Promise<never>=>{throw Error('Network must not run');};
  const service:OcrGateway={submit:fail,poll:fail,acknowledge:fail};
  await assert.rejects(advanceAzureOcr(root,{...request,sourceSha256:sha('changed')},signal(),service),/azure_ocr_request_invalid/);
  await fs.writeFile(path.join(dir,'batch-0000.payload'),'corrupted');
  await assert.rejects(advanceAzureOcr(root,request,signal(),service),/azure_ocr_request_invalid/);
}));

test('consent refusal sends no document bytes and accepts no provider error text',async()=>{
  const calls:RequestInit[]=[];
  const transport:typeof fetch=async(_url,init)=>{calls.push(init!);return new Response(JSON.stringify({code:'azure_ocr_consent_required',message:'private data'}),{status:403});};
  const client=new OcrGatewayClient({getActiveAccessToken:async()=> 'synthetic-token'},transport);
  await assert.rejects(client.submit(randomUUID(),Buffer.from('private document'),sha('private document'),1,'application/pdf',signal()),/azure_ocr_consent_required/);
  assert.equal(calls.length,1);assert.equal(calls[0]!.body,undefined);assert.equal(calls[0]!.redirect,'error');
});

test('automatic recognition is explicit and language hints reach the dedicated gateway',async()=>{
  assert.deepEqual(validateOcrLanguages(['auto']),['auto']);
  assert.throws(()=>validateOcrLanguages(['auto','eng']),/ocr_languages_invalid/);
  const calls:RequestInit[]=[];
  const transport:typeof fetch=async(_url,init)=>{calls.push(init!);return new Response(JSON.stringify({status:calls.length===1?'admitted':'running'}));};
  const client=new OcrGatewayClient({getActiveAccessToken:async()=> 'synthetic-token'},transport);
  await client.submit(randomUUID(),Buffer.from('synthetic'),sha('synthetic'),1,'application/pdf',signal(),'ar');
  assert.equal((calls[1]!.headers as Record<string,string>)['X-OCR-Locale'],'ar');
});


test('trial consent precedes upload and concurrent requests share one session-bound prompt', async()=>{
  let prompts=0, consented=false, uploads=0, accepted!:()=>void;
  const gate=new Promise<void>(r=>accepted=r);
  const client=new OcrGatewayClient({getActiveAccessToken:async()=> 'account-a'},async(url,init)=>{
    if(String(url).endsWith('/status')) return Response.json({consented:false,consentVersion:'ocr-trial-2026-10-10'});
    if(String(url).endsWith('/consent')) { consented=true; return Response.json({consented:true,consentVersion:'ocr-trial-2026-10-10'}); }
    if(!consented) return Response.json({code:'azure_ocr_consent_required'},{status:403});
    if(init?.method==='PUT') { uploads++;return Response.json({status:'running'}); }
    return Response.json({status:'admitted'});
  },async()=>{prompts++;await gate;return true;});
  const submit=()=>client.submit(randomUUID(),Buffer.from('synthetic'),sha('synthetic'),1,'application/pdf',signal());
  const first=submit(),second=submit();
  await new Promise(r=>setImmediate(r));assert.equal(prompts,1);assert.equal(uploads,0);
  accepted();await Promise.all([first,second]);assert.equal(uploads,2);
});

test('declined trial and changed session never upload or inherit another account consent',async()=>{
  let token='a',prompts=0;const grants:string[]=[];let accept=false;
  const client=new OcrGatewayClient({getActiveAccessToken:async()=>token},async(url,init)=>{
    if(String(url).endsWith('/status')) return Response.json({consented:false,consentVersion:'ocr-trial-2026-10-10'});
    assert.notEqual(init?.method,'PUT');
    if(String(url).endsWith('/consent')) {grants.push((init!.headers as Record<string,string>).Authorization);return Response.json({consented:true,consentVersion:'ocr-trial-2026-10-10'});}
    return Response.json({code:'azure_ocr_consent_required'},{status:403});
  },async()=>{prompts++;if(accept)token='b';return accept;});
  const submit=()=>client.submit(randomUUID(),Buffer.from('private'),sha('private'),1,'application/pdf',signal());
  await assert.rejects(submit(),/consent_required/);assert.deepEqual(grants,[]);
  accept=true;await assert.rejects(submit(),/consent_required/);assert.deepEqual(grants,['Bearer a']);
  accept=false;await assert.rejects(submit(),/consent_required/);assert.equal(prompts,3);
});

test('exhausted trial allowance is a terminal denial before upload',async()=>{
  const client=new OcrGatewayClient({getActiveAccessToken:async()=> 'synthetic'},async(_url,init)=>{
    assert.equal(init?.body,undefined);return Response.json({code:'azure_ocr_allowance_required'},{status:403});
  },async()=>{throw Error('Must not prompt');});
  await assert.rejects(client.submit(randomUUID(),Buffer.from('private'),sha('private'),1,'application/pdf',signal()),
    (error:unknown)=>error instanceof OcrGatewayError && error.code==='azure_ocr_allowance_required' && !error.retryable);
});


test('token-price consent is read from account activation without a legacy popup',async()=>{
  let admissions=0,uploads=0,prompts=0;
  const client=new OcrGatewayClient({getActiveAccessToken:async()=> 'account-a'},async(url,init)=>{
    if(String(url).endsWith('/status')) return Response.json({consented:true,consentVersion:'ocr-tokens-50-2026-10-11',tokensPerPage:50});
    assert.ok(!String(url).endsWith('/consent'));
    if(init?.method==='PUT'){uploads++;return Response.json({status:'running'});}
    admissions++;return admissions===1?Response.json({code:'azure_ocr_consent_required'},{status:403}):Response.json({status:'admitted'});
  },async()=>{prompts++;throw Error('Legacy popup must not be used');});
  await client.submit(randomUUID(),Buffer.from('synthetic'),sha('synthetic'),1,'application/pdf',signal());
  assert.equal(uploads,1);assert.equal(prompts,0);
});

test('unaccepted token price or a changed account never falls back to free-trial consent',async()=>{
  for(const changeAccount of [false,true]){
    let token='account-a';
    const client=new OcrGatewayClient({getActiveAccessToken:async()=>token},async(url,init)=>{
      assert.notEqual(init?.method,'PUT');assert.ok(!String(url).endsWith('/consent'));
      if(String(url).endsWith('/status')){
        if(changeAccount)token='account-b';
        return Response.json({consented:changeAccount,consentVersion:'ocr-tokens-50-2026-10-11',tokensPerPage:50});
      }
      return Response.json({code:'azure_ocr_consent_required'},{status:403});
    },async()=>{throw Error('Legacy popup must not be used');});
    await assert.rejects(client.submit(randomUUID(),Buffer.from('private'),sha('private'),1,'application/pdf',signal()),/consent_required/);
  }
});
