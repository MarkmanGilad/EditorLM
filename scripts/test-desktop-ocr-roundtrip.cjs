'use strict';
// Isolated integration test. Real WSGI routes and journals, synthetic policy,
// identity, input and provider. Deliberately lose replies across fresh clients.
const assert = require('node:assert/strict');
const {createHash,randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {once} = require('node:events');
const {spawn,execFile} = require('node:child_process');
const run = require('node:util').promisify(execFile);
const {createInterface} = require('node:readline');
const source = process.env.EDITORLM_QA_COMPONENT || path.join(__dirname,'..');
const digest = data => createHash('sha256').update(data).digest('hex');
const shell = path.join(source,'resources','project-shell','tools');

const localServer = `
import sys, json, threading
from pathlib import Path
from wsgiref.simple_server import make_server,WSGIRequestHandler
sys.path.insert(0,str(Path("test").resolve()))
from azure_ocr_test import Policy, Provider, Application, Fault
class Quiet(WSGIRequestHandler):
    def log_message(self,*args): pass
class Billing(Policy):
    def admit(self,owner,job=None):
        super().admit(owner,job)
        if job and self.states.get(job) not in (None,'reserved'):
            raise Fault('azure_ocr_request_invalid',403)
class OCR(Provider):
    def poll(self,op):
        assert op not in self.deleted
        return super().poll(op)
provider,policy=OCR(),Billing()
gateway=Application(Path(sys.argv[1])/'jobs.sqlite',provider,policy)
events=[]
def traced(env,start):
    events.append([env['REQUEST_METHOD'],env['PATH_INFO']])
    return gateway(env,start)
http=make_server('127.0.0.1',0,traced,handler_class=Quiet)
worker=threading.Thread(target=http.serve_forever,daemon=True)
worker.start()
print(json.dumps(http.server_port),flush=True)
try:
    for line in sys.stdin:
        if line.strip()=='close': break
        print(json.dumps(dict(submissions=provider.calls,events=events,captured=policy.captured,
            deliveries=len(policy.deliveries),reserved=policy.reserved,attempts=len(policy.attempts),
            states=policy.states,deleted=len(set(provider.deleted)))),flush=True)
finally:
    http.shutdown()
    worker.join(5)
    http.server_close()
`;

const pythonPrepare = `
import sys,os,json
from pathlib import Path
from PIL import Image
sys.path.insert(0,sys.argv[1])
import azure_ocr as ocr
assert Path(ocr.__file__).resolve().parent==Path(sys.argv[1]).resolve()
root=Path(sys.argv[2]); spec=json.loads(sys.argv[3]); stage=sys.argv[4]
os.environ['EDITORLM_OCR_REQUEST_ID']=spec['id']
scan=root/'sources'/('scan.png' if stage=='first' else 'סריקה מועברת.png')
if stage=='first':
    scan.parent.mkdir()
    with Image.new('RGB',(200,200),'white') as frame:
        frame.save(scan)
binding=dict(sourceId=spec['sourceId'],versionId='v1',sourceSha256=ocr.digest(scan))
with Image.open(scan) as frame:
    try:
        pages=ocr.prepare(root,scan,binding,{1},[frame],languages='eng+heb')
    except ocr.AzureOcrPending:
        assert stage in ('first','retry','unconfirmed'),stage
    else:
        assert stage=='published'
        assert set(pages)=={1} and 'Synthetic evidence' in pages[1][1]['text']
print(json.dumps(binding))
`;

async function client(root,request,port,stage) {
  const {OcrGatewayClient}=require(path.join(source,'out/src/gateway/ocrGatewayClient.js'));
  const {advanceAzureOcr,recoverAzureOcr,SourceProcessingDeferred}=require(path.join(source,'out/src/sources/azureOcrWork.js'));
  assert(Number.isSafeInteger(port)&&port>0&&port<65536);
  const transport=async (url,options)=>{
    const endpoint=new URL(url);
    assert.equal(endpoint.origin,'https://ocr-test.invalid');
    assert(!endpoint.search && !endpoint.hash && /^\/v1\/jobs\/[a-f0-9-]{36}(\/ack|\/admission)?$/.test(endpoint.pathname));
    assert.equal(options.headers.Authorization,'Bearer valid');
    if(stage==='local') throw Error('Local recovery must not contact a gateway');
    const ack=endpoint.pathname.endsWith('/ack');
    if (ack && stage==='lose-before-ack') throw Error('No connection to acknowledge');
    const answer=await fetch('http://127.0.0.1:'+port+endpoint.pathname,options);
    if ((stage==='lose-put' && options.method==='PUT') || (stage==='lose-ack-reply' && ack)){
      await answer.arrayBuffer();
      if(answer.status===200) throw Error('Simulated lost receipt');
    }
    return answer;
  };
  const api=new OcrGatewayClient({getActiveAccessToken:async()=>'valid'},transport);
  const signal=new AbortController().signal;
  const step=()=>stage==='lose-put' || stage==='lose-before-ack'
    ? advanceAzureOcr(root,request,signal,api,()=>true)
    : recoverAzureOcr(root,request,signal,{poll:api.poll.bind(api),acknowledge:api.acknowledge.bind(api)});
  if(stage.startsWith('lose-')) await assert.rejects(step(),SourceProcessingDeferred);
  else await step();
}


if (process.argv[2]==='client') {
  const [root,payload,port,stage]=process.argv.slice(3);
  client(root,JSON.parse(payload),Number(port),stage).catch(error=>{console.error(error.stack);process.exitCode=1;});
} else for (const dropEarly of [false,true]) require('node:test')(
  'real OCR gateway recovers a moved scan after lost PUT and ACK replies, missing result and '+(dropEarly?'early':'late')+' payload loss',
  {timeout:90000},async ()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-ocr-roundtrip-'));
  const options={windowsHide:true,timeout:30000,env:{...process.env,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1'}};
  const server=spawn('python',['-B','-u','-c',localServer,root],{...options,timeout:85000,stdio:['pipe','pipe','pipe']});
  const closed=once(server,'close');
  let stderr='';
  server.stderr.on('data',part=>{stderr+=part;});
  const lines=createInterface({input:server.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  const response=async()=>{
    let timer;
    try {
      const line=await Promise.race([lines.next(),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('No reply from isolated OCR service')),15000);
      })]);
      if(line.done)throw Error('OCR fixture exited '+stderr.slice(-750));
      return JSON.parse(line.value);
    } finally {clearTimeout(timer);}
  };
  try {
    const port=await response();
    const request={id:randomUUID(),sourceId:randomUUID(),versionId:'v1',mode:'ocr',processor:'ocr',languages:['eng','heb'],requestedAt:new Date().toISOString()};
    const invoke=async(stage,job=request)=>{
      await run(process.execPath,[__filename,'client',root,JSON.stringify(job),String(port),stage],options);
    };
    const prepare=async(stage,job=request)=>{
      const {stdout}=await run('python',['-B','-c',pythonPrepare,shell,root,JSON.stringify(job),stage],options);
      return JSON.parse(stdout);
    };
    const binding=await prepare('first');
    request.sourceSha256=binding.sourceSha256;
    const dir=job=>path.join(root,'.editorlm','ocr-jobs',job.id);
    const saved=job=>path.join(dir(job),'batch-0000.result.json');
    const journal=path.join(dir(request),'batch-0000.job.json');
    const wake=async phase=>{
      const record=JSON.parse(await fs.readFile(journal,'utf8'));
      assert.equal(record.phase,phase);
      if(phase!=='acknowledged'){
        assert(record.retryAt>0);
        // Advance the persisted retry clock only in this synthetic workspace.
        await fs.writeFile(journal,JSON.stringify({...record,retryAt:0}));
      }
      return record;
    };
    await invoke('lose-put');
    const id=(await wake('submitting')).id;
    await fs.rename(path.join(root,'sources','scan.png'),path.join(root,'sources','סריקה מועברת.png'));
    const payload=path.join(dir(request),'batch-0000.payload');
    if(dropEarly)await fs.unlink(payload);
    await invoke('lose-before-ack');
    const pending=await wake('saved');
    assert.equal(pending.id,id);
    const data=await fs.readFile(saved(request));
    assert.equal(digest(data),pending.resultSha256);
    assert.deepEqual(await prepare('unconfirmed'),binding);
    // The source payload and the local result disappear before the next client.
    if(!dropEarly)await fs.unlink(payload);
    await fs.unlink(saved(request));
    await invoke('lose-ack-reply');
    assert.equal((await wake('saved')).id,id);
    assert.deepEqual(await fs.readFile(saved(request)),data);
    await invoke('resume');
    assert.equal((await wake('acknowledged')).id,id);
    assert.deepEqual(await prepare('published'),binding);
    // An explicit retry can reuse the already settled local bytes after cleanup.
    const second={...request,id:randomUUID()};
    assert.deepEqual(await prepare('retry',second),binding);
    await fs.unlink(saved(second));
    await invoke('local',second);
    assert.deepEqual(await fs.readFile(saved(second)),data);
    assert.deepEqual(await prepare('published',second),binding);
    server.stdin.write('counts\n');
    const result=await response();
    assert.equal(result.submissions,1);assert.equal(result.attempts,1);
    assert.deepEqual(result.captured,{[id]:1});
    assert.deepEqual(result.reserved,{[id]:1});
    assert.deepEqual(result.states,{[id]:'settled'});
    assert.equal(result.deliveries,1);assert.equal(result.deleted,1);
    const job='/v1/jobs/'+id;
    assert.deepEqual(result.events,[['POST',job+'/admission'],['PUT',job],...(dropEarly?[]:[['POST',job+'/admission']]),
      ['GET',job],['GET',job],['POST',job+'/ack'],['POST',job+'/ack']]);
    console.log('5 client processes, 1 upload, 1 synthetic provider submission, 1 settled page, identical restored bytes, original binding preserved.');
  } finally {
    if(server.exitCode===null){
      server.stdin.end('close\n');
      const timeout=setTimeout(()=>server.kill(),5000);
      try {await closed;} finally {clearTimeout(timeout);}
    }
    await fs.rm(root,{recursive:true,force:true,maxRetries:5});
  }
});
