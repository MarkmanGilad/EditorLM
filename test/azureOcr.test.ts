import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { advanceAzureOcr, recoverAzureOcr, hasRecoverableAzureOcr, SourceProcessingDeferred } from '../src/sources/azureOcrWork.js';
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

const journalFile = (dir: string, index = 0) => path.join(dir, `batch-${String(index).padStart(4,'0')}.job.json`);
async function saveJob(dir: string, phase: string, index = 0, retryAt = 0): Promise<string> {
  const id = randomUUID();
  await fs.writeFile(journalFile(dir,index), JSON.stringify({id,phase,failures:0,retryAt,
    ...(['saved','acknowledged'].includes(phase) ? {resultSha256:sha(raw)} : {})}));
  if (['saved','acknowledged'].includes(phase)) {
    await fs.writeFile(path.join(dir,`batch-${String(index).padStart(4,'0')}.result.json`),raw);
  }
  return id;
}
async function addBatch(dir: string): Promise<void> {
  const file=path.join(dir,'request.json'), descriptor=JSON.parse(await fs.readFile(file,'utf8'));
  const index=descriptor.batches.length, stem=`batch-${String(index).padStart(4,'0')}`;
  descriptor.batches.push({...descriptor.batches[0],index,pages:[index+3],payload:`${stem}.payload`,result:`${stem}.result.json`});
  descriptor.pages.push(index+3);
  await fs.writeFile(file,JSON.stringify(descriptor));
}
const forbidden = async (): Promise<never> => { throw Error('Recovery must not call this operation'); };

test('recovery never creates a journal or uploads an unstarted batch',async()=>fixture(async(root,dir,request)=>{
  await fs.unlink(path.join(dir,'batch-0000.payload'));
  await assert.rejects(recoverAzureOcr(root,request,signal(),{poll:forbidden,acknowledge:forbidden}),SourceProcessingDeferred);
  await assert.rejects(fs.access(journalFile(dir)),{code:'ENOENT'});
}));

test('restart recovers both a lost submission reply and a running job without payload files',async()=>{
  for (const phase of ['submitting','running']) await fixture(async(root,dir,request)=>{
    const id=await saveJob(dir,phase), calls:string[]=[];
    await fs.unlink(path.join(dir,'batch-0000.payload'));
    const service:Pick<OcrGateway,'poll'|'acknowledge'>={
      async poll(job){assert.equal(job,id);calls.push('poll');return success;},
      async acknowledge(job,hash){assert.equal(job,id);assert.equal(hash,sha(raw));
        assert.equal(await fs.readFile(path.join(dir,'batch-0000.result.json'),'utf8'),raw);
        assert.equal(JSON.parse(await fs.readFile(journalFile(dir),'utf8')).phase,'saved');
        calls.push('ack');return {status:'acknowledged'};}
    };
    await recoverAzureOcr(root,request,signal(),service);
    await recoverAzureOcr(root,request,signal(),service);
    assert.deepEqual(calls,['poll','ack']);
    assert.equal(JSON.parse(await fs.readFile(journalFile(dir),'utf8')).phase,'acknowledged');
  });
});

test('not-found submission stays recoverable and resumes with the same id only through funded admission',async()=>fixture(async(root,dir,request)=>{
  const id=await saveJob(dir,'submitting');
  await assert.rejects(recoverAzureOcr(root,request,signal(),{
    async poll(job){assert.equal(job,id);throw new OcrGatewayError('azure_ocr_request_not_found');},acknowledge:forbidden
  }),SourceProcessingDeferred);
  const job=JSON.parse(await fs.readFile(journalFile(dir),'utf8'));
  assert.equal(job.id,id);assert.equal(job.phase,'submitting');assert.equal(job.failures,0);
  assert.ok(job.retryAt>Date.now());job.retryAt=0;
  await fs.writeFile(journalFile(dir),JSON.stringify(job));
  let uploads=0;
  await advanceAzureOcr(root,request,signal(),{
    async submit(received,data){assert.equal(received,id);assert.equal(data.toString(),'synthetic');uploads++;return success;},
    poll:forbidden,async acknowledge(received){assert.equal(received,id);return {status:'acknowledged'};}
  });
  assert.equal(uploads,1);
}));

test('polling an ambiguous submission never erases its ability to resume a pending server reservation',async()=>fixture(async(root,dir,request)=>{
  const id=await saveJob(dir,'submitting');
  await assert.rejects(recoverAzureOcr(root,request,signal(),{
    async poll(job){assert.equal(job,id);return {status:'running'};},acknowledge:forbidden
  }),SourceProcessingDeferred);
  const job=JSON.parse(await fs.readFile(journalFile(dir),'utf8'));
  assert.equal(job.phase,'submitting');assert.equal(job.id,id);
}));

test('unstarted and delayed batches do not strand an already saved result, but still block publication',async()=>fixture(async(root,dir,request)=>{
  await addBatch(dir);await addBatch(dir);
  const delayed=await saveJob(dir,'running',1,Date.now()+60_000);
  const saved=await saveJob(dir,'saved',2), calls:string[]=[];
  await assert.rejects(recoverAzureOcr(root,request,signal(),{poll:forbidden,
    async acknowledge(id,hash){calls.push(id);assert.equal(hash,sha(raw));return {status:'acknowledged'};}
  }),SourceProcessingDeferred);
  assert.deepEqual(calls,[saved]);
  await assert.rejects(fs.access(journalFile(dir)),{code:'ENOENT'});
  assert.equal(JSON.parse(await fs.readFile(journalFile(dir,1),'utf8')).id,delayed);
  assert.equal(JSON.parse(await fs.readFile(journalFile(dir,1),'utf8')).phase,'running');
  assert.equal(JSON.parse(await fs.readFile(journalFile(dir,2),'utf8')).phase,'acknowledged');
}));

test('a failed remote job does not lose a later result and never permits complete publication',async()=>fixture(async(root,dir,request)=>{
  await addBatch(dir);
  const failed=await saveJob(dir,'running'), running=await saveJob(dir,'running',1), acks:string[]=[];
  await assert.rejects(recoverAzureOcr(root,request,signal(),{
    async poll(id){if(id===failed)throw new OcrGatewayError('azure_ocr_provider_failed');assert.equal(id,running);return success;},
    async acknowledge(id){acks.push(id);return {status:'acknowledged'};}
  }),/azure_ocr_provider_failed/);
  assert.deepEqual(acks,[running]);
  assert.equal(JSON.parse(await fs.readFile(journalFile(dir),'utf8')).phase,'running');
  assert.equal(JSON.parse(await fs.readFile(journalFile(dir,1),'utf8')).phase,'acknowledged');
}));

test('recovery persists a saved result across a failed acknowledgement and retries only its receipt',async()=>fixture(async(root,dir,request)=>{
  const id=await saveJob(dir,'saved');
  await fs.unlink(path.join(dir,'batch-0000.payload'));
  await assert.rejects(recoverAzureOcr(root,request,signal(),{poll:forbidden,
    async acknowledge(job){assert.equal(job,id);throw new OcrGatewayError('azure_ocr_unavailable',true);}
  }),SourceProcessingDeferred);
  const job=JSON.parse(await fs.readFile(journalFile(dir),'utf8'));
  assert.equal(job.phase,'saved');assert.equal(job.failures,1);assert.ok(job.retryAt>Date.now());
  assert.equal(await fs.readFile(path.join(dir,'batch-0000.result.json'),'utf8'),raw);
  job.retryAt=0;await fs.writeFile(journalFile(dir),JSON.stringify(job));
  await recoverAzureOcr(root,request,signal(),{poll:forbidden,
    async acknowledge(received,hash){assert.equal(received,id);assert.equal(hash,sha(raw));return {status:'acknowledged'};}
  });
  assert.equal(JSON.parse(await fs.readFile(journalFile(dir),'utf8')).phase,'acknowledged');
}));

test('recovery refuses stale bindings, corrupt results and invalid journal counters before acknowledgement',async()=>fixture(async(root,dir,request)=>{
  await saveJob(dir,'saved');
  const service={poll:forbidden,acknowledge:forbidden};
  await assert.rejects(recoverAzureOcr(root,{...request,sourceSha256:sha('different')},signal(),service),/azure_ocr_request_invalid/);
  await fs.writeFile(path.join(dir,'batch-0000.result.json'),'damaged');
  await assert.rejects(recoverAzureOcr(root,request,signal(),service),/azure_ocr_result_invalid/);
  await saveJob(dir,'saved');
  const job=JSON.parse(await fs.readFile(journalFile(dir),'utf8'));job.failures=-1;
  await fs.writeFile(journalFile(dir),JSON.stringify(job));
  await assert.rejects(recoverAzureOcr(root,request,signal(),service),/azure_ocr_request_invalid/);
}));

test('recovery honors cancellation before polling existing jobs',async()=>fixture(async(root,dir,request)=>{
  await saveJob(dir,'running');const controller=new AbortController();controller.abort();
  await assert.rejects(recoverAzureOcr(root,request,controller.signal,{poll:forbidden,acknowledge:forbidden}),{name:'AbortError'});
}));

test('gateway preserves not-found classification for recovery without exposing private error text',async()=>{
  const calls:RequestInit[]=[];
  const transport:typeof fetch=async(_url,init)=>{calls.push(init!);return new Response(JSON.stringify({code:'azure_ocr_request_not_found',message:'private server detail'}),{status:404});};
  const client=new OcrGatewayClient({getActiveAccessToken:async()=> 'synthetic-token'},transport);
  await assert.rejects(client.poll(randomUUID(),signal()),error=>error instanceof OcrGatewayError
    && error.code==='azure_ocr_request_not_found' && error.message==='azure_ocr_request_not_found' && !error.retryable);
  assert.equal(calls.length,1);assert.equal(calls[0]!.method,'GET');assert.equal(calls[0]!.body,undefined);
});

test('recovery eligibility uses only matching existing journals and checks every batch before admitting work',async()=>fixture(async(root,dir,request)=>{
  assert.equal(await hasRecoverableAzureOcr(root,request),false);
  await saveJob(dir,'running');await fs.unlink(path.join(dir,'batch-0000.payload'));
  assert.equal(await hasRecoverableAzureOcr(root,request),true);
  assert.equal(await hasRecoverableAzureOcr(root,{...request,processor:'extract'}),false);
  assert.equal(await hasRecoverableAzureOcr(root,{...request,mode:'agent_vision'}),false);
  await assert.rejects(hasRecoverableAzureOcr(root,{...request,sourceSha256:sha('other')}),/azure_ocr_request_invalid/);
  await addBatch(dir);await fs.writeFile(journalFile(dir,1),JSON.stringify({id:randomUUID(),phase:'running',failures:-1,retryAt:0}));
  await assert.rejects(hasRecoverableAzureOcr(root,request),/azure_ocr_request_invalid/);
}));

test('loss of funding after one completed batch cannot submit or create a journal for the next batch',async()=>fixture(async(root,dir,request)=>{
  await addBatch(dir);await fs.writeFile(path.join(dir,'batch-0001.payload'),'synthetic');
  let funded=true,submits=0,acks=0;
  const service:OcrGateway={async submit(){submits++;funded=false;return success;},poll:forbidden,
    async acknowledge(){acks++;return {status:'acknowledged'};}};
  await assert.rejects(advanceAzureOcr(root,request,signal(),service,()=>funded),SourceProcessingDeferred);
  assert.equal(submits,1);assert.equal(acks,1);
  assert.equal(JSON.parse(await fs.readFile(journalFile(dir),'utf8')).phase,'acknowledged');
  await assert.rejects(fs.access(journalFile(dir,1)),{code:'ENOENT'});
  funded=true;await advanceAzureOcr(root,request,signal(),service,()=>funded);
  assert.equal(submits,2);assert.equal(acks,2);
}));

test('funding is rechecked after asynchronous payload preparation before an upload',async()=>fixture(async(root,dir,request)=>{
  await saveJob(dir,'submitting');let funded=true;
  await assert.rejects(advanceAzureOcr(root,request,signal(),{submit:forbidden,poll:forbidden,acknowledge:forbidden},()=>{
    if(funded)queueMicrotask(()=>{funded=false;});
    return funded;
  }),SourceProcessingDeferred);
  assert.equal(JSON.parse(await fs.readFile(journalFile(dir),'utf8')).phase,'submitting');
}));

test('a missing saved result is recovered by the exact request and digest, with no upload or second acknowledgement', async () => fixture(async (root,dir,request) => {
  const id=await saveJob(dir,'saved'), file=path.join(dir,'batch-0000.result.json');
  await fs.unlink(file);
  await fs.unlink(path.join(dir,'batch-0000.payload'));
  const calls:string[]=[];
  const service:Pick<OcrGateway,'poll'|'acknowledge'>={
    async poll(received){ assert.equal(received,id); calls.push("read"); return success; },
    async acknowledge(received,hash){
      assert.equal(received,id); assert.equal(hash,sha(raw)); assert.equal(await fs.readFile(file,'utf8'),raw);
      calls.push("ack"); return {status:'acknowledged'};
    },
  };
  await recoverAzureOcr(root,request,signal(),service);
  await recoverAzureOcr(root,request,signal(),service);
  assert.deepEqual(calls,["read","ack"]);
  assert.equal((await fs.readdir(dir)).some(f=>f.endsWith(".restore")),false);
  await fs.unlink(file);
  await assert.rejects(recoverAzureOcr(root,request,signal(),service),{code:"azure_ocr_result_missing"});
  assert.deepEqual(calls,["read","ack"]);
}));

test('receipt repair rejects another result, respects cancellation and preserves concurrent local writes',async()=>{
  for (const mode of ['wrong','cancel','concurrent']) await fixture(async(root,dir,request)=>{
    const id=await saveJob(dir,'saved'), file=path.join(dir,'batch-0000.result.json');
    await fs.unlink(file);
    const controller=new AbortController();
    await assert.rejects(recoverAzureOcr(root,request,controller.signal,{
      async poll(received){
        assert.equal(received,id);
        if (mode==='cancel') controller.abort();
        if (mode==='concurrent') await fs.writeFile(file,'another-writer');
        return mode!=='wrong' ? success : {...success,resultJson:raw+' ',resultSha256:sha(raw+' ')};
      },acknowledge:forbidden,
    }), mode==='cancel' ? {name:'AbortError'} : /azure_ocr_result_invalid/);
    assert.equal(JSON.parse(await fs.readFile(journalFile(dir),'utf8')).phase,'saved');
    if(mode==='concurrent')assert.equal(await fs.readFile(file,'utf8'),'another-writer');
    else await assert.rejects(fs.access(file),{code:'ENOENT'});
    assert.equal((await fs.readdir(dir)).some(f=>f.endsWith(".restore")),false);
  });
});

test('an acknowledged result can be restored from another exact retry without a gateway or payload',async t=>{
  for (const phase of ["acknowledged","saved"]) await fixture(async(root,dir,request)=>{
    const id=await saveJob(dir,phase);
    const copy=path.join(path.dirname(dir),randomUUID());
    await fs.cp(dir,copy,{recursive:true});
    const target=path.join(dir,"batch-0000.result.json");
    await fs.unlink(target);
    for (const d of [copy,dir]) await fs.unlink(path.join(d,"batch-0000.payload"));
    let acknowledgements=0;
    const service = {poll:forbidden, async acknowledge(job:string,hash:string) {
      assert.equal(job,id);assert.equal(hash,sha(raw));acknowledgements++;
      assert.equal(await fs.readFile(target,"utf8"),raw);
      return {status:"acknowledged" as const};
    }};
    const nativeFs=require("node:fs/promises") as typeof fs;
    const link=nativeFs.link;
    let interrupted=false;
    const stub=t.mock.method(nativeFs,"link",async (from:string,to:string)=>{
      if (process.platform==="win32" && !interrupted) {
        interrupted=true;throw Object.assign(Error("sync lock"),{code:"EPERM"});
      }
      return link(from,to);
    });
    try {
      await recoverAzureOcr(root,request,signal(),service);
      await recoverAzureOcr(root,request,signal(),service);
    } finally {stub.mock.restore();}
    assert.equal(await fs.readFile(target,"utf8"),raw);
    assert.equal(acknowledgements,phase==="saved"?1:0);
    if(process.platform==="win32")assert.equal(interrupted,true);
    assert.equal((await fs.readdir(dir)).some(f=>f.endsWith(".restore")),false);
  });
});

test('another source, batch order, provider ID or altered copy can never repair a settled result',async()=>{
  for(const mistake of ["source","batch","id","receipt","raw","language"])await fixture(async(root,dir,request)=>{
    await saveJob(dir,"acknowledged");
    const copy=path.join(path.dirname(dir),randomUUID());
    await fs.cp(dir,copy,{recursive:true});
    const target=path.join(dir,"batch-0000.result.json");
    await fs.unlink(target);
    const descriptorFile=path.join(copy,"request.json");
    const descriptor=JSON.parse(await fs.readFile(descriptorFile,"utf8"));
    const job=JSON.parse(await fs.readFile(journalFile(copy),"utf8"));
    if(mistake==="source") descriptor.binding.versionId="v2";
    if(mistake==="batch") descriptor.batches[0].pages=[8];
    if(mistake==="language") descriptor.languageSelection={selectedCodes:["heb"],locale:"he"};
    if(mistake==="id") job.id=randomUUID();
    if(mistake==="receipt") job.resultSha256=sha(raw+" ");
    if(mistake==="raw")await fs.appendFile(path.join(copy,"batch-0000.result.json")," ");
    await fs.writeFile(journalFile(copy),JSON.stringify(job));
    await fs.writeFile(descriptorFile,JSON.stringify(descriptor));
    await assert.rejects(advanceAzureOcr(root,request,signal(),{submit:forbidden,poll:forbidden,acknowledge:forbidden},()=>true),
      {code:"azure_ocr_result_missing"});
    await assert.rejects(fs.access(target),{code:"ENOENT"});
  });
});

test('an orphan result prevents a fresh upload when the journal has not finished syncing',async()=>fixture(async(root,dir,request)=>{
  const target=path.join(dir,"batch-0000.result.json");
  await fs.writeFile(target,raw);
  await assert.rejects(advanceAzureOcr(root,request,signal(),{submit:forbidden,poll:forbidden,acknowledge:forbidden},()=>true),
    {code:"azure_ocr_receipt_missing"});
  assert.equal(await fs.readFile(target,"utf8"),raw);
  await assert.rejects(fs.access(journalFile(dir)),{code:"ENOENT"});
}));

test('a poll after provider cleanup is a specific missing-result error and never a retryable bad response',async()=>{
  const client=new OcrGatewayClient({getActiveAccessToken:async()=>"fixture"},async (_url,options)=>{
    assert.equal(options?.method,"GET");return Response.json({status:"acknowledged"});
  });
  await assert.rejects(client.poll(randomUUID(),signal()),{code:"azure_ocr_result_missing",retryable:false});
});

test('a funded restart without the upload file still recovers the existing job by ID',async()=>fixture(async(root,dir,request)=>{
  const id=await saveJob(dir,'submitting');
  await fs.unlink(path.join(dir,'batch-0000.payload'));
  const events:string[]=[];
  await advanceAzureOcr(root,request,signal(),{submit:forbidden,
    async poll(job){assert.equal(job,id); events.push("get"); return success;},
    async acknowledge(job,digest){assert.equal(job,id);assert.equal(digest,sha(raw));
      assert.equal(await fs.readFile(path.join(dir,"batch-0000.result.json"),"utf8"),raw);
      events.push("ack"); return {status:"acknowledged"};}
  },()=>true);
  assert.deepEqual(events,["get","ack"]);
  assert.equal(JSON.parse(await fs.readFile(journalFile(dir),"utf8")).phase,"acknowledged");
}));

test('a missing input and absent remote job cannot trigger a new upload',async()=>fixture(async(root,dir,request)=>{
  await fs.unlink(path.join(dir,'batch-0000.payload'));
  await assert.rejects(advanceAzureOcr(root,request,signal(),{submit:forbidden,poll:forbidden,acknowledge:forbidden},()=>true),
    {code:"azure_ocr_payload_missing"});
  const id=JSON.parse(await fs.readFile(journalFile(dir),"utf8")).id;
  await assert.rejects(advanceAzureOcr(root,request,signal(),{submit:forbidden,acknowledge:forbidden,
    async poll(job){assert.equal(job,id);throw new OcrGatewayError('azure_ocr_request_not_found');}},()=>true),
    {code:"azure_ocr_payload_missing"});
  assert.equal(JSON.parse(await fs.readFile(journalFile(dir),"utf8")).id,id);
}));

test('a transient running reply while recovering a saved result preserves its receipt and schedules a read',async()=>fixture(async(root,dir,request)=>{
  const id=await saveJob(dir,'saved');
  await fs.unlink(path.join(dir,'batch-0000.result.json'));
  await assert.rejects(recoverAzureOcr(root,request,signal(),{acknowledge:forbidden,
    async poll(job){assert.equal(job,id);return {status:"running"};}}),SourceProcessingDeferred);
  const journal=JSON.parse(await fs.readFile(journalFile(dir),"utf8"));
  assert.equal(journal.id,id);assert.equal(journal.phase,"saved");
  assert.equal(journal.resultSha256,sha(raw));assert.ok(journal.retryAt>Date.now());
  await fs.writeFile(journalFile(dir),JSON.stringify({...journal,retryAt:0}));
  await recoverAzureOcr(root,request,signal(),{async poll(){return success;},
    async acknowledge(job,digest){assert.equal(job,id);assert.equal(digest,sha(raw));return {status:"acknowledged"};}});
  assert.equal(await fs.readFile(path.join(dir,"batch-0000.result.json"),"utf8"),raw);
}));
