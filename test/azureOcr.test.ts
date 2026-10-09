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
