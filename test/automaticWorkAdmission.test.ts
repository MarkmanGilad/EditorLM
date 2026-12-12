import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { FundingWorkAdmission, StorageWorkAdmission } from "../src/core/automaticWorkAdmission.js";
import { SourceProcessingQueue } from "../src/sources/sourceProcessingQueue.js";
import { enqueueAutomaticSourceExtraction } from "../src/sources/automaticSourceExtraction.js";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry, saveSourceRegistry, withRegistryLock } from "../src/sources/sourceRegistry.js";
import { publishDomainState, sourceRevision, type SourceLifecycle } from "../src/shared/sourceState.js";
import { createHash, randomUUID } from "node:crypto";
import { enqueueSourceProcessingRequest, type SourceProcessingRequest } from "../src/sources/sourceProcessingRequests.js";
import { recoverAzureOcr } from "../src/sources/azureOcrWork.js";

async function sourceFixture() {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-funded-queue-"));
  await fs.mkdir(path.join(root, "sources")); await fs.mkdir(path.join(root, ".editorlm"));
  await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2 });
  for (const file of ["a.csv", "b.csv"]) await fs.writeFile(path.join(root, "sources", file), "name,value\nsynthetic,1\n");
  await processExistingBasicTextSources(root); await enqueueAutomaticSourceExtraction(root);
  return root;
}
async function publish(root: string, source: string) {
  await withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root), record = registry.sources[source] as SourceLifecycle;
    publishDomainState(record, sourceRevision(record), "extraction", { status: "finished", note: "Synthetic worker completed." });
    await saveSourceRegistry(root, registry, { reconcileProcessing: false });
  });
}
async function until(done: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5000;
  while (!await done()) {
    if (Date.now() > deadline) throw Error("Synthetic worker did not settle");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test("funding admission requires both coverage and a native fence, and never revokes an existing lease", () => {
  let state = "funded", held = false, active = 0;
  const gate = new FundingWorkAdmission(() => ({ state }), () => {
    if (held) throw Error("cloud_idle_preparing");
    active++; return () => { active--; };
  });
  const release = gate.begin()!; assert.equal(active, 1);
  state = "draining"; assert.equal(gate.begin(), undefined); assert.equal(active, 1);
  release(); release(); assert.equal(active, 0);
  state = "grace"; held = true; assert.equal(gate.begin(), undefined);
  held = false; gate.begin()!(); assert.equal(active, 0);
  assert.equal(new FundingWorkAdmission(() => { throw Error("Unreadable grant"); }, () => () => {}).begin(), undefined);
  assert.equal(new FundingWorkAdmission(() => ({ state: "funded" }), () => undefined).begin(), undefined);
  state = "draining"; held = true; assert.equal(gate.beginRecovery(), undefined);
  held = false; const recovered = gate.beginRecovery()!; assert.equal(active, 1);
  assert.equal(gate.begin(), undefined); recovered(); recovered(); assert.equal(active, 0);
});

const recoveryResult = JSON.stringify({status:"succeeded",analyzeResult:{modelId:"prebuilt-read",apiVersion:"2024-11-30",
  pages:[{pageNumber:1,width:8.5,height:11,unit:"inch",lines:[],words:[]}]}});
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
async function ocrRequest(root: string, phase: "saved" | "running") {
  const request = await enqueueSourceProcessingRequest(root,"sources/b.csv",{processor:"ocr",mode:"ocr",languages:["eng"]});
  const dir = path.join(root,".editorlm/ocr-jobs",request.id), id=randomUUID();
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,"request.json"),JSON.stringify({
    binding:{sourceId:request.sourceId,versionId:request.versionId,sourceSha256:request.sourceSha256},
    languageSelection:{selectedCodes:["eng"],locale:"en",mode:"hint"},signature:digest("synthetic-schema"),pages:[1],
    batches:[{index:0,pages:[1],payload:"batch-0000.payload",result:"batch-0000.result.json",sha256:digest("synthetic"),bytes:9,contentType:"application/pdf"}]
  }));
  const journal = path.join(dir,"batch-0000.job.json");
  await fs.writeFile(journal,JSON.stringify({id,phase,failures:0,retryAt:0,
    ...(phase==="saved"?{resultSha256:digest(recoveryResult)}:{})}));
  if(phase==="saved")await fs.writeFile(path.join(dir,"batch-0000.result.json"),recoveryResult);
  // No payload file: restart recovery must use saved results/remote IDs only.
  return {request,id,journal};
}

for (const gateKind of ["funding", "storage"]) test(`${gateKind} denial skips new requests and recovers saved OCR only through a separately registered fenced worker`, async () => {
  const root=await sourceFixture(), errors:unknown[]=[];let active=0, held=false, acknowledgements=0;
  const funded=new FundingWorkAdmission(()=>({state:gateKind==="funding"?"draining":"funded"}),()=>{
    if(held)return undefined;active++;return()=>{active--;};
  });
  const gate=gateKind==="storage"?new StorageWorkAdmission(funded,()=>({state:"full"})):funded;
  const fail=async()=>{throw Error("An unfunded ordinary worker must never run");};
  let finishAck!:()=>void;const pendingAck=new Promise<void>(resolve=>{finishAck=resolve;});
  let queue=new SourceProcessingQueue(root,fail,error=>errors.push(error),60000,gate);
  try {
    const {request,id}=await ocrRequest(root,"saved");
    const before=await readSourceRegistry(root);
    await queue.wake();assert.equal(active,0);assert.equal(queue.hasPendingWork,false);
    assert.deepEqual((await readSourceRegistry(root)).sources,before.sources);
    queue.dispose();
    queue=new SourceProcessingQueue(root,fail,error=>errors.push(error),60000,gate,async(source,received,_operation,signal)=>{
      assert.equal(received.id,request.id);assert.equal(source,"sources/b.csv");
      await recoverAzureOcr(root,received,signal,{poll:fail,async acknowledge(job,hash){
        assert.equal(job,id);assert.equal(hash,digest(recoveryResult));acknowledgements++;
        await pendingAck;return {status:"acknowledged"};
      }});
      await publish(root,source);
    });
    held=true;await queue.wake();assert.equal(active,0);assert.equal(acknowledgements,0);
    const stopped=await readSourceRegistry(root);
    assert.equal(stopped.sources["sources/b.csv"]!.activeOperations?.extraction,undefined);
    assert.deepEqual(stopped.sources["sources/b.csv"]!.extractionRequest,request);
    held=false;await queue.wake();await until(()=>acknowledgements===1);
    assert.equal(active,1);assert.equal(queue.hasPendingWork,true);
    assert.ok((await readSourceRegistry(root)).sources["sources/b.csv"]!.activeOperations?.extraction);
    finishAck();await until(()=>active===0);
    const after=await readSourceRegistry(root);
    assert.equal(after.sources["sources/b.csv"]!.extractionRequest,undefined);
    assert.deepEqual(after.sources["sources/a.csv"]!.extractionRequest,before.sources["sources/a.csv"]!.extractionRequest);
    assert.equal(queue.hasPendingWork,false);assert.deepEqual(errors,[]);
  } finally {finishAck();queue.dispose();await until(()=>active===0);await fs.rm(root,{recursive:true,force:true});}
});

test("storage rechecks after acquiring a fence, preserves held work, and recovers without new admission", () => {
  let storage="available",active=0,fillOnAcquire=false;
  const gate=new StorageWorkAdmission(new FundingWorkAdmission(()=>({state:"funded"}),()=>{
    active++;if(fillOnAcquire)storage="full";return()=>{active--;};
  }),()=>({state:storage}));
  const release=gate.begin()!;assert.equal(active,1);
  storage="full";assert.equal(gate.begin(),undefined);assert.equal(active,1);
  release();release();assert.equal(active,0);
  storage="unknown";assert.equal(gate.begin(),undefined);
  const recover=gate.beginRecovery()!;assert.equal(active,1);recover();assert.equal(active,0);
  storage="available";fillOnAcquire=true;
  assert.equal(gate.begin(),undefined);assert.equal(active,0);
});

test("deferred OCR releases source ownership without failing or replacing its request, then resumes after queue restart", async () => {
  const root=await sourceFixture(), errors:unknown[]=[];let active=0,polls=0,acks=0,complete=false;
  const gate=new FundingWorkAdmission(()=>({state:"denied"}),()=>{active++;return()=>{active--;};});
  const fail=async()=>{throw Error("New work is forbidden");};
  const recover=async(source:string,request:SourceProcessingRequest,_operation:unknown,signal:AbortSignal)=>{
    await recoverAzureOcr(root,request,signal,{
      async poll(){polls++;return complete?{status:"succeeded",resultJson:recoveryResult,resultSha256:digest(recoveryResult)}:{status:"running"};},
      async acknowledge(){acks++;return {status:"acknowledged"};}
    });
    await publish(root,source);
  };
  let queue=new SourceProcessingQueue(root,fail,error=>errors.push(error),60000,gate,recover);
  try {
    const {request,journal}=await ocrRequest(root,"running");
    await queue.wake();await until(()=>polls===1&&active===0);
    const record=(await readSourceRegistry(root)).sources["sources/b.csv"]!;
    assert.deepEqual(record.extractionRequest,request);assert.equal(record.activeOperations?.extraction,undefined);
    assert.notEqual(record.versions[record.currentVersion].domains.extraction.status,"failed");
    await queue.wake();assert.equal(polls,1);assert.equal(acks,0);
    queue.dispose();
    const saved=JSON.parse(await fs.readFile(journal,"utf8"));assert.ok(saved.retryAt>Date.now());
    saved.retryAt=0;await fs.writeFile(journal,JSON.stringify(saved)); // Simulate the persisted deadline having elapsed.
    complete=true;queue=new SourceProcessingQueue(root,fail,error=>errors.push(error),60000,gate,recover);
    await queue.wake();await until(()=>acks===1&&active===0);
    assert.equal(polls,2);assert.equal((await readSourceRegistry(root)).sources["sources/b.csv"]!.extractionRequest,undefined);
    assert.deepEqual(errors,[]);
  } finally {queue.dispose();await until(()=>active===0);await fs.rm(root,{recursive:true,force:true});}
});

test("funding lost after source acquisition switches only an existing OCR job to the recovery capability", async () => {
  const root=await sourceFixture(),errors:unknown[]=[];let funded=true,active=0,recovered=0;
  const admission={canStart:()=>funded,begin:()=>{funded=false;return undefined;},
    beginRecovery:()=>{active++;return()=>{active--;};}};
  const queue=new SourceProcessingQueue(root,async()=>{throw Error("ordinary worker must not start");},error=>errors.push(error),60000,admission,
    async(source)=>{recovered++;await publish(root,source);});
  try {
    await ocrRequest(root,"saved");
    // Put the recovery candidate first so funding changes after its ownership is acquired.
    await withRegistryLock(root,async()=>{const registry=await readSourceRegistry(root);
      registry.sources["sources/b.csv"]!.extractionRequest.requestedAt="2000-01-01T00:00:00.000Z";
      await saveSourceRegistry(root,registry,{reconcileProcessing:false});});
    await queue.wake();await until(()=>recovered===1&&active===0);
    const after=await readSourceRegistry(root);
    assert.equal(after.sources["sources/b.csv"]!.extractionRequest,undefined);
    assert.ok(after.sources["sources/a.csv"]!.extractionRequest);assert.deepEqual(errors,[]);
  } finally {queue.dispose();await until(()=>active===0);await fs.rm(root,{recursive:true,force:true});}
});

test("queued conversion pauses without discarding requests, while an admitted worker finishes after funding loss", async () => {
  const root = await sourceFixture(), errors: unknown[] = [], calls: string[] = [];
  let state = "unknown", active = 0, first = true, releaseWorker!: () => void;
  const pending = new Promise<void>(resolve => { releaseWorker = resolve; });
  const gate = new FundingWorkAdmission(() => ({ state }), () => { active++; return () => { active--; }; });
  const queue = new SourceProcessingQueue(root, async (source, _request, _operation, signal) => {
    calls.push(source);
    if (first) { first = false; state = "draining"; await pending; }
    assert.equal(signal.aborted, false, "Funding loss must not abort admitted work");
    await publish(root, source);
  }, error => errors.push(error), 60000, gate);
  try {
    const before = await readSourceRegistry(root);
    await queue.wake();
    assert.equal(calls.length, 0); assert.equal(queue.hasPendingWork, false);
    assert.deepEqual((await readSourceRegistry(root)).sources, before.sources);
    state = "funded"; await queue.wake();
    assert.equal(calls.length, 1); assert.equal(active, 1); assert.equal(queue.hasPendingWork, true);
    await queue.wake(); assert.equal(calls.length, 1);
    releaseWorker(); await until(() => active === 0);
    const paused = await readSourceRegistry(root);
    const remaining = Object.entries(paused.sources).filter(([, record]) => record.extractionRequest);
    assert.equal(remaining.length, 1); assert.equal(queue.hasPendingWork, false);
    assert.deepEqual(remaining[0]![1].extractionRequest, before.sources[remaining[0]![0]]!.extractionRequest);
    state = "grace"; await queue.wake();
    // A completed worker releases its funding lease before the trailing
    // registry scan. A leaked paused timer would still outlive this deadline.
    await until(() => active === 0 && !queue.hasPendingWork);
    assert.equal(calls.length, 2); assert.equal(new Set(calls).size, 2);
    assert.equal(queue.hasPendingWork, false, "A funded wake supersedes the old paused retry timer");
    assert.equal(Object.values((await readSourceRegistry(root)).sources).some(record => record.extractionRequest), false);
    assert.deepEqual(errors, []);
  } finally { releaseWorker(); queue.dispose(); await until(() => active === 0); await fs.rm(root, { recursive: true, force: true }); }
});

test("denial after registry acquisition releases its claim and retains exactly the same request for resumption", async () => {
  const root = await sourceFixture(), errors: unknown[] = [];
  let allowed = false, active = 0, calls = 0;
  const admission = { canStart: () => true, begin: () => allowed ? (active++, () => { active--; }) : undefined };
  const queue = new SourceProcessingQueue(root, async source => { calls++; await publish(root, source); },
    error => errors.push(error), 60000, admission);
  try {
    const before = await readSourceRegistry(root);
    await queue.wake();
    const after = await readSourceRegistry(root);
    assert.equal(calls, 0); assert.equal(queue.hasPendingWork, false);
    for (const source of Object.keys(before.sources)) {
      assert.deepEqual(after.sources[source]!.extractionRequest, before.sources[source]!.extractionRequest);
      assert.equal(after.sources[source]!.activeOperations?.extraction, undefined);
    }
    allowed = true; await queue.wake();
    // Releasing the last worker schedules a final scan that may still own the registry lock.
    await until(() => active === 0 && !queue.hasPendingWork);
    assert.equal(calls, 2); assert.deepEqual(errors, []);
  } finally {
    queue.dispose();
    await until(() => active === 0 && !queue.hasPendingWork);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
