import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createSourceLifecycle, sourceRevision, advanceSourceVersion, publishCanonicalRevision, type SourceLifecycle } from "../src/shared/sourceState.js";
import { emptySourceRegistry, readSourceRegistry, saveSourceRegistry, withRegistryLock, type RegistryRecord } from "../src/sources/sourceRegistry.js";
import { acquireRegisteredSourceOperation, finishRegisteredSourceOperation, recoverInterruptedSourceOperations } from "../src/sources/sourceOperationRegistry.js";
import { enqueueSourceProcessingRequest, failQueuedProcessingRequest, failedOcrJournalRename, failedOcrRoute } from "../src/sources/sourceProcessingRequests.js";
const owner = { ownerId: "test-owner", ownerPid: process.pid };
const asLifecycle = (record: RegistryRecord) => record as RegistryRecord & SourceLifecycle;
async function fixture() {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-operation-"));
  await fs.mkdir(path.join(root, "sources"));
  const registry = emptySourceRegistry();
  for (const name of ["a", "b", "c", "d"]) {
    await fs.writeFile(path.join(root, `sources/${name}.txt`), name);
    const hash = createHash("sha256").update(name).digest("hex");
    registry.sources[`sources/${name}.txt`] = { ...createSourceLifecycle(hash), sourceSha256: hash, format: "text" };
  }
  await saveSourceRegistry(root, registry, { reconcileProcessing: false });
  return { root, registry };
}

test("an OCR preparation failure retains only the current version's original routing", async () => {
  const { root } = await fixture(), source = "sources/a.txt";
  try {
    const input = { mode: "agent_vision_pages" as const, pages: "3-5", languages: ["heb"] };
    const request = await enqueueSourceProcessingRequest(root, source, input);
    await failQueuedProcessingRequest(root, source, request, "Source remained locked.");
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.deepEqual(failedOcrRoute(record), input);
    assert.equal(record.extractionRequest, undefined);
    advanceSourceVersion(asLifecycle(record), "b".repeat(64));
    assert.equal(failedOcrRoute(record), undefined);
    const state = record.versions[record.currentVersion].domains.extraction;
    state.status = "failed";
    state.note = "EPERM: operation not permitted, rename 'tmp' -> 'C:\\project\\.editorlm\\ocr-jobs\\12345678-1234-1234-1234-123456789abc\\batch-0000.job.json'";
    assert.equal(failedOcrJournalRename(record), true);
    state.note = "EPERM: operation not permitted, rename 'tmp' -> 'other.json'";
    assert.equal(failedOcrJournalRename(record), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("inventory queue work preserves published extraction on failure and never replaces an OCR request", async () => {
  const { enqueueSourceProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const { root, registry } = await fixture();
  const source = "sources/a.txt";
  try {
    const record = registry.sources[source]!;
    record.format = "pdf";
    record.versions[record.currentVersion].domains.extraction = { status: "finished", note: "Published text" };
    await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    const queued = await enqueueSourceProcessingRequest(root, source, { processor: "pdf_inventory", mode: "ocr", languages: [] });
    const operation = await acquireRegisteredSourceOperation(root, source, sourceRevision(asLifecycle(record)), "extraction", owner, queued.id);
    assert.ok(operation);
    await finishRegisteredSourceOperation(root, "extraction", operation, "Inventory child failed");
    const after = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(after.versions[after.currentVersion].domains.extraction.status, "finished");
    assert.equal(after.extractionRequest, undefined);
    const explicit = await enqueueSourceProcessingRequest(root, source, { processor: "ocr", mode: "ocr", languages: ["eng"] });
    const maintenance = await enqueueSourceProcessingRequest(root, source, { processor: "pdf_inventory", mode: "ocr", languages: [] });
    assert.equal(maintenance.id, explicit.id);
    assert.deepEqual(maintenance.languages, ["eng"]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("concurrent windows share the three-operation project limit and the fourth acquisition leaves no owner", async () => {
  const { root, registry } = await fixture();
  try {
    const results = await Promise.all(Object.entries(registry.sources).map(async ([source, record]) => ({ source,
      operation: await acquireRegisteredSourceOperation(root, source, sourceRevision(asLifecycle(record)), "extraction", owner) })));
    assert.equal(results.filter(item => item.operation).length, 3);
    const waiting = results.find(item => !item.operation)!;
    const first = results.find(item => item.operation)!;
    assert.equal((await readSourceRegistry(root)).sources[waiting.source]!.activeOperations, undefined);
    assert.equal(await finishRegisteredSourceOperation(root, "extraction", first.operation!), true);
    const next = await acquireRegisteredSourceOperation(root, waiting.source, sourceRevision(asLifecycle(registry.sources[waiting.source]!)), "extraction", owner);
    assert.ok(next);
    assert.equal(await finishRegisteredSourceOperation(root, "extraction", first.operation!, "late failure"), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("late close releases old ownership without marking a newer source version failed", async () => {
  const { root, registry } = await fixture();
  try {
    const source = "sources/a.txt";
    const operation = (await acquireRegisteredSourceOperation(root, source, sourceRevision(asLifecycle(registry.sources[source]!)), "extraction", owner))!;
    await withRegistryLock(root, async () => {
      const latest = await readSourceRegistry(root);
      const record = asLifecycle(latest.sources[source]!);
      advanceSourceVersion(record, "b".repeat(64));
      record.sourceSha256 = "b".repeat(64);
      await saveSourceRegistry(root, latest, { reconcileProcessing: false });
    });
    const priorAttempt = (await readSourceRegistry(root)).sources[source]!.lastAttempt;
    await finishRegisteredSourceOperation(root, "extraction", operation, "old OCR failed", false, "managed_file_missing");
    const record = asLifecycle((await readSourceRegistry(root)).sources[source]!);
    assert.equal(record.versions.v2!.domains.extraction.status, "pending");
    assert.equal(record.activeOperations, undefined);
    assert.deepEqual(record.lastAttempt, priorAttempt);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("recovery retains living owners and requeues only confirmed interrupted work", async () => {
  const { root, registry } = await fixture();
  try {
    const source = "sources/a.txt";
    const child = spawn(process.execPath, ["-e", ""], { windowsHide: true });
    const pid = child.pid!;
    await once(child, "close");
    await acquireRegisteredSourceOperation(root, source, sourceRevision(asLifecycle(registry.sources[source]!)), "extraction", { ownerId: "exited-owner", ownerPid: pid });
    await acquireRegisteredSourceOperation(root, "sources/b.txt", sourceRevision(asLifecycle(registry.sources["sources/b.txt"]!)), "extraction", owner);
    assert.equal(await recoverInterruptedSourceOperations(root), 1);
    const latest = await readSourceRegistry(root);
    assert.equal(asLifecycle(latest.sources[source]!).versions.v1!.domains.extraction.status, "pending");
    assert.equal(latest.sources[source]!.activeOperations, undefined);
    assert.ok(latest.sources["sources/b.txt"]!.activeOperations.extraction);
    assert.equal(await recoverInterruptedSourceOperations(root), 0);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("Python commit rejects missing or superseded ownership without touching registry or backup", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { root, registry } = await fixture();
  try {
    const source = "sources/a.txt";
    const operation = (await acquireRegisteredSourceOperation(root, source, sourceRevision(asLifecycle(registry.sources[source]!)), "extraction", owner))!;
    const snapshot = async () => Promise.all(["source-registry.json", "source-registry.json.bak"].map(name => fs.readFile(path.join(root, ".editorlm/state", name), "utf8")));
    const before = await snapshot();
    const script = `import sys,json,os
sys.path.insert(0,'resources/project-shell/tools')
from registry_state import read_registry_file,save_registry_state
from pathlib import Path
root=Path(sys.argv[1]);data=read_registry_file(root/'.editorlm/state/source-registry.json')
source='sources/a.txt'
data['sources'][source]['lastAttempt']={'at':'2026-09-19T12:00:00Z','outcome':'failed','error':'controlled worker failure'}
try:
    save_registry_state(root,data,{'at':'2026-09-19T12:00:00Z','relativePath':source,'outcome':'failed','operation':'ocr-extraction'})
except ValueError:
    print('rejected')
else:
    print('committed')`;
    const execute = async (token?: unknown) => {
      const env = { ...process.env };
      delete env.EDITORLM_SOURCE_OPERATION;
      if (token) env.EDITORLM_SOURCE_OPERATION = JSON.stringify(token);
      return (await promisify(execFile)("python", ["-B", "-c", script, root], { env })).stdout.trim();
    };
    assert.equal(await execute(), "rejected");
    assert.deepEqual(await snapshot(), before);
    assert.equal(await execute({ domain: "extraction", operation: { ...operation, operationId: "superseded" } }), "rejected");
    assert.deepEqual(await snapshot(), before);
    assert.equal(await execute({ domain: "extraction", operation }), "committed");
    const updated = await readSourceRegistry(root);
    assert.equal(updated.sources[source]!.lastAttempt.error, "controlled worker failure");
    assert.equal(updated.sources[source]!.activeOperations.extraction.operationId, operation.operationId);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("one Python worker advances its own fence across successive canonical publications", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { root, registry } = await fixture();
  try {
    const source = "sources/a.txt";
    const operation = (await acquireRegisteredSourceOperation(root, source, sourceRevision(asLifecycle(registry.sources[source]!)), "extraction", owner))!;
    const script = `import sys,json
sys.path.insert(0,'resources/project-shell/tools')
from registry_state import read_registry_file,save_registry_state
from pathlib import Path
root=Path(sys.argv[1]);data=read_registry_file(root/'.editorlm/state/source-registry.json')
source='sources/a.txt'
for revision in (1,2):
    artifact=root/('.editorlm/processed/canonical-'+str(revision)+'.txt')
    artifact.parent.mkdir(parents=True,exist_ok=True)
    artifact.write_text('canonical '+str(revision),encoding='utf-8')
    r=data['sources'][source]
    r['lastProcessed']={'kind':'text','sourceSha256':r['sourceSha256'],'parsedTextPath':artifact.relative_to(root).as_posix(),'sourceSizeBytes':1,'sourceModifiedAtMs':0,'processedAt':'2026-09-19T12:00:00Z','processorVersion':1}
    r['lastAttempt']={'at':'2026-09-19T12:00:00Z','outcome':'processed'}
    save_registry_state(root,data,{'at':'2026-09-19T12:00:00Z','relativePath':source,'outcome':'processed','operation':'extraction'})
    assert data['sources'][source]['activeOperations']['extraction']['canonicalRevision']==revision
print('published twice')`;
    const result = await promisify(execFile)("python", ["-B", "-c", script, root], {
      env: { ...process.env, EDITORLM_SOURCE_OPERATION: JSON.stringify({ domain: "extraction", operation }) },
    });
    assert.equal(result.stdout.trim(), "published twice");
    assert.equal(await finishRegisteredSourceOperation(root, "extraction", operation), true);
    const record = asLifecycle((await readSourceRegistry(root)).sources[source]!);
    assert.equal(record.versions.v1!.canonicalRevision, 2);
    assert.equal(record.versions.v1!.domains.extraction.status, "finished");
    assert.equal(record.activeOperations, undefined);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("OCR requests survive registry reads, coalesce identical input and retain changed input after old close", async () => {
  const { enqueueSourceProcessingRequest, registeredProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const { root } = await fixture();
  try {
    const source = "sources/a.txt";
    const first = await enqueueSourceProcessingRequest(root, source, { mode: "ocr", languages: ["heb", "eng"] });
    assert.equal((await enqueueSourceProcessingRequest(root, source, { mode: "ocr", languages: ["eng", "heb"] })).id, first.id);
    let record = asLifecycle((await readSourceRegistry(root)).sources[source]!);
    assert.equal(registeredProcessingRequest(record)!.id, first.id);
    const operation = (await acquireRegisteredSourceOperation(root, source, sourceRevision(record), "extraction", owner, first.id))!;
    assert.ok(operation);
    const second = await enqueueSourceProcessingRequest(root, source, { mode: "agent_vision_pages", languages: ["eng"], pages: "1-3,5" });
    assert.notEqual(second.id, first.id);
    await finishRegisteredSourceOperation(root, "extraction", operation);
    record = asLifecycle((await readSourceRegistry(root)).sources[source]!);
    assert.equal(registeredProcessingRequest(record)!.id, second.id);
    assert.equal(await acquireRegisteredSourceOperation(root, source, sourceRevision(record), "extraction", owner, first.id), undefined);
    const next = (await acquireRegisteredSourceOperation(root, source, sourceRevision(record), "extraction", owner, second.id))!;
    assert.ok(next);
    await finishRegisteredSourceOperation(root, "extraction", next, "controlled failure");
    assert.equal(registeredProcessingRequest((await readSourceRegistry(root)).sources[source]!), undefined);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("OCR queue preserves invalid requests as errors and rejects malformed input without writes", async () => {
  const { enqueueSourceProcessingRequest, registeredProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const { root } = await fixture();
  try {
    const target = path.join(root, ".editorlm/state/source-registry.json");
    const before = await fs.readFile(target, "utf8");
    await assert.rejects(enqueueSourceProcessingRequest(root, "sources/a.txt", { mode: "agent_vision_pages", languages: ["eng"], pages: "3-1" }), /range/);
    await assert.rejects(enqueueSourceProcessingRequest(root, "sources/a.txt", { mode: "ocr", languages: ["eng"], pages: "1" }), /requires/);
    assert.equal(await fs.readFile(target, "utf8"), before);
    assert.throws(() => registeredProcessingRequest({ extractionRequest: { mode: "ocr" } }), /Invalid persisted/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("restart does not rerun a request whose worker committed before its close callback", async () => {
  const { enqueueSourceProcessingRequest, registeredProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const { root } = await fixture();
  try {
    const child = spawn(process.execPath, ["-e", ""], { windowsHide: true });
    const pid = child.pid!;
    await once(child, "close");
    const source = "sources/a.txt";
    const request = await enqueueSourceProcessingRequest(root, source, { mode: "ocr", languages: ["eng"] });
    const record = asLifecycle((await readSourceRegistry(root)).sources[source]!);
    await acquireRegisteredSourceOperation(root, source, sourceRevision(record), "extraction", { ownerId: "finished-worker", ownerPid: pid }, request.id);
    await withRegistryLock(root, async () => {
      const registry = await readSourceRegistry(root);
      asLifecycle(registry.sources[source]!).versions.v1!.domains.extraction = { status: "finished", note: "Committed before close" };
      await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    });
    assert.equal(await recoverInterruptedSourceOperations(root), 1);
    const recovered = asLifecycle((await readSourceRegistry(root)).sources[source]!);
    assert.equal(registeredProcessingRequest(recovered), undefined);
    assert.equal(recovered.versions.v1!.domains.extraction.status, "finished");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("the scheduler runs three sources and starts the queued fourth after a slot is released", async () => {
  const { SourceProcessingQueue } = await import("../src/sources/sourceProcessingQueue.js");
  const { root } = await fixture();
  const releases = new Map<string, () => void>();
  const launched: string[] = [];
  const errors: unknown[] = [];
  const queue = new SourceProcessingQueue(root, (source) => new Promise<void>(resolve => {
    launched.push(source); releases.set(source, resolve);
  }), error => errors.push(error), 60_000);
  async function waitFor(condition: () => Promise<boolean>) {
    for (let i = 0; i < 100; i++) {
      if (await condition()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("Queue condition did not become true");
  }
  try {
    const input = { mode: "ocr" as const, languages: ["eng"] };
    assert.equal((await queue.submit("sources/a.txt", input)).status, "started");
    assert.equal((await queue.submit("sources/b.txt", input)).status, "started");
    assert.equal((await queue.submit("sources/c.txt", input)).status, "started");
    assert.equal((await queue.submit("sources/d.txt", input)).status, "queued");
    assert.equal((await queue.submit("sources/a.txt", input)).status, "started");
    assert.equal(launched.length, 3);
    releases.get("sources/a.txt")!();
    await waitFor(async () => launched.length === 4);
    assert.deepEqual(launched, ["sources/a.txt", "sources/b.txt", "sources/c.txt", "sources/d.txt"]);
    queue.dispose();
    for (const release of releases.values()) release();
    await waitFor(async () => Object.values((await readSourceRegistry(root)).sources).every(record => !record.activeOperations));
    assert.deepEqual(errors, []);
  } finally {
    queue.dispose();
    for (const release of releases.values()) release();
    await waitFor(async () => Object.values((await readSourceRegistry(root)).sources).every(record => !record.activeOperations));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("a new scheduler resumes a persisted request and worker failure is terminal, not a retry loop", async () => {
  const { SourceProcessingQueue } = await import("../src/sources/sourceProcessingQueue.js");
  const { enqueueSourceProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const { root } = await fixture();
  let calls = 0;
  const errors: unknown[] = [];
  const queue = new SourceProcessingQueue(root, async () => { calls++; throw new Error("controlled engine failure"); }, error => errors.push(error));
  try {
    await enqueueSourceProcessingRequest(root, "sources/a.txt", { mode: "ocr", languages: ["eng"] });
    await queue.wake();
    for (let i = 0; i < 100; i++) {
      if (!(await readSourceRegistry(root)).sources["sources/a.txt"]!.activeOperations) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await queue.wake();
    const record = asLifecycle((await readSourceRegistry(root)).sources["sources/a.txt"]!);
    assert.equal(record.versions.v1!.domains.extraction.status, "failed");
    assert.equal(record.versions.v1!.domains.extraction.note, "controlled engine failure");
    assert.equal(record.extractionRequest, undefined);
    assert.equal(calls, 1);
    assert.deepEqual(errors, []);
  } finally { queue.dispose(); await fs.rm(root, { recursive: true, force: true }); }
});

test("disposal preserves waiting requests for the next extension session", async () => {
  const { SourceProcessingQueue } = await import("../src/sources/sourceProcessingQueue.js");
  const { enqueueSourceProcessingRequest, registeredProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const { root } = await fixture();
  let calls = 0;
  const queue = new SourceProcessingQueue(root, async () => { calls++; }, () => {});
  try {
    const request = await enqueueSourceProcessingRequest(root, "sources/a.txt", { mode: "ocr", languages: ["eng"] });
    queue.dispose();
    assert.equal((await queue.wake()).size, 0);
    assert.equal(calls, 0);
    assert.equal(registeredProcessingRequest((await readSourceRegistry(root)).sources["sources/a.txt"]!)!.id, request.id);
    await assert.rejects(queue.submit("sources/a.txt", { mode: "ocr", languages: ["eng"] }), /stopped/);
  } finally { queue.dispose(); await fs.rm(root, { recursive: true, force: true }); }
});

test("cancelled dispatch releases ownership but preserves the exact request for reopening", async () => {
  const { enqueueSourceProcessingRequest, registeredProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const { root } = await fixture();
  try {
    const source = "sources/a.txt";
    const request = await enqueueSourceProcessingRequest(root, source, { mode: "agent_vision_pages", pages: "2-4", languages: ["heb"] });
    const record = asLifecycle((await readSourceRegistry(root)).sources[source]!);
    const run = (await acquireRegisteredSourceOperation(root, source, sourceRevision(record), "extraction", owner, request.id))!;
    assert.equal(await finishRegisteredSourceOperation(root, "extraction", run, undefined, true), true);
    const latest = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(latest.activeOperations, undefined);
    assert.deepEqual(registeredProcessingRequest(latest), request);
    assert.equal(asLifecycle(latest).versions.v1!.domains.extraction.status, "pending");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("unstable source retries are bounded and never dispatch the obsolete snapshot", async () => {
  const { SourceProcessingQueue } = await import("../src/sources/sourceProcessingQueue.js");
  const { enqueueSourceProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const { maximumSourceStabilityAttempts } = await import("../src/sources/sourceFileStability.js");
  const { root } = await fixture();
  let calls = 0;
  const errors: unknown[] = [];
  const queue = new SourceProcessingQueue(root, async () => { calls++; }, error => errors.push(error), 60_000);
  try {
    await enqueueSourceProcessingRequest(root, "sources/a.txt", { mode: "ocr", languages: ["eng"] });
    await fs.writeFile(path.join(root, "sources/a.txt"), "a save still waiting for registration");
    for (let i = 0; i < maximumSourceStabilityAttempts - 1; i++) {
      await queue.wake();
      assert.ok((await readSourceRegistry(root)).sources["sources/a.txt"]!.extractionRequest);
    }
    await queue.wake();
    const record = asLifecycle((await readSourceRegistry(root)).sources["sources/a.txt"]!);
    assert.equal(record.extractionRequest, undefined);
    assert.equal(record.versions.v1!.domains.extraction.status, "failed");
    assert.equal(calls, 0);
    assert.equal(errors.length, 1);
    await queue.wake();
    assert.equal(calls, 0);
  } finally { queue.dispose(); await fs.rm(root, { recursive: true, force: true }); }
});

test("automatic discovery selects converters and per-page OCR while excluding protected, direct and failed sources", async () => {
  const { enqueueAutomaticSourceExtraction } = await import("../src/sources/automaticSourceExtraction.js");
  const { writeProjectSettings } = await import("../src/core/projectSettings.js");
  const { root, registry } = await fixture();
  try {
    await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2, ocrLanguages: ["eng"] });
    for (const source of ["sources/missing.docx", "sources/doc.docx", "sources/scan.pdf", "sources/photo.png", "sources/failed.html", "sources/starter/base.docx", "sources/excluded/hidden.pdf", "sources/unknown.bin"]) {
      const full = path.join(root, source);
      await fs.mkdir(path.dirname(full), { recursive: true });
      if (!source.includes("missing")) await fs.writeFile(full, "fixture");
      const hash = createHash("sha256").update("fixture").digest("hex");
      registry.sources[source] = { ...createSourceLifecycle(hash), sourceSha256: hash };
    }
    asLifecycle(registry.sources["sources/failed.html"]!).versions.v1!.domains.extraction = { status: "failed", note: "No automatic retry" };
    await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    assert.equal(await enqueueAutomaticSourceExtraction(root), 3);
    const latest = await readSourceRegistry(root);
    assert.equal(latest.sources["sources/doc.docx"]!.extractionRequest.processor, "extract");
    for (const source of ["sources/scan.pdf", "sources/photo.png"]) {
      assert.equal(latest.sources[source]!.extractionRequest.processor, "ocr");
      assert.deepEqual(latest.sources[source]!.extractionRequest.languages, ["eng"]);
    }
    assert.equal(Object.values(latest.sources).filter(item => item.extractionRequest).length, 3);
    assert.equal(await enqueueAutomaticSourceExtraction(root), 0);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("an explicit OCR selection made during automatic hashing wins over the pending automatic batch", async t => {
  const { enqueueAutomaticSourceExtraction } = await import("../src/sources/automaticSourceExtraction.js");
  const { enqueueSourceProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const {root,registry} = await fixture();
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const source = "sources/scanned.pdf";
  const hash = createHash("sha256").update("fixture").digest("hex");
  await fs.writeFile(path.join(root,source),"fixture");
  registry.sources[source] = {...createSourceLifecycle(hash),sourceSha256:hash,format:"pdf"};
  await saveSourceRegistry(root,registry,{reconcileProcessing:false});
  const io = require("../src/sources/sourceRegistry.js") as typeof import("../src/sources/sourceRegistry.js");
  const digest = io.fileSha256;
  // safeProjectFile hands the hasher the physical spelling of the path.
  const selectedPath = await fs.realpath(path.join(root, source));
  let selected = false;
  t.mock.method(io,"fileSha256",async (file:string) => {
    const actual = await digest(file);
    if (!selected && file === selectedPath) {
      selected = true;
      await enqueueSourceProcessingRequest(root,source,{processor:"ocr",mode:"agent_vision_pages",pages:"2,5",languages:["heb"]});
    }
    return actual;
  });
  assert.equal(await enqueueAutomaticSourceExtraction(root),0);
  assert.ok(selected);
  const request = (await readSourceRegistry(root)).sources[source]!.extractionRequest;
  assert.equal(request.pages,"2,5");
  assert.deepEqual(request.languages,["heb"]);
});

test("deletion during an owned run fences Python publication and late close releases the tombstone slot", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { removeBasicSourcePath } = await import("../src/sources/basicProcessing.js");
  const { enqueueSourceProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const { root } = await fixture();
  try {
    const source = "sources/a.txt";
    const request = await enqueueSourceProcessingRequest(root, source, { mode: "ocr", languages: ["eng"] });
    const record = asLifecycle((await readSourceRegistry(root)).sources[source]!);
    const operation = (await acquireRegisteredSourceOperation(root, source, sourceRevision(record), "extraction", owner, request.id))!;
    const snapshot = await readSourceRegistry(root);
    await fs.unlink(path.join(root, source));
    await removeBasicSourcePath(root, source);
    const before = await fs.readFile(path.join(root, ".editorlm/state/source-registry.json"), "utf8");
    const script = `import sys,json
sys.path.insert(0,'resources/project-shell/tools')
from registry_state import save_registry_state
snapshot=json.loads(sys.argv[2])
try:
    save_registry_state(sys.argv[1],snapshot,{'relativePath':'sources/a.txt','at':'2026-09-19T12:00:00Z','outcome':'failed','operation':'ocr-extraction'})
except ValueError as error:
    assert 'no longer registered' in str(error)
    print('rejected')
else:
    raise AssertionError('deleted source was resurrected')`;
    const result = await promisify(execFile)("python", ["-B", "-c", script, root, JSON.stringify(snapshot)], {
      env: { ...process.env, EDITORLM_SOURCE_OPERATION: JSON.stringify({ domain: "extraction", operation }) },
    });
    assert.equal(result.stdout.trim(), "rejected");
    assert.equal(await fs.readFile(path.join(root, ".editorlm/state/source-registry.json"), "utf8"), before);
    assert.equal(await finishRegisteredSourceOperation(root, "extraction", operation, "source deleted"), true);
    const registry = await readSourceRegistry(root);
    assert.equal(registry.sources[source], undefined);
    const deleted = registry.deletedSources[record.sourceId]!;
    assert.equal(deleted.record.activeOperations, undefined);
    assert.equal(deleted.record.extractionRequest, undefined);
    assert.equal(deleted.lastPath, source);
    assert.equal(await finishRegisteredSourceOperation(root, "extraction", operation), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test("stopping an active queue aborts its worker but keeps ownership until close and preserves uncommitted input", async () => {
  const { SourceProcessingQueue } = await import("../src/sources/sourceProcessingQueue.js");
  const { registeredProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const { root } = await fixture();
  let aborted = false;
  let close!: () => void;
  const closed = new Promise<void>(resolve => { close = resolve; });
  const errors: unknown[] = [];
  const queue = new SourceProcessingQueue(root, async (_source, _request, _operation, signal) => {
    signal.addEventListener("abort", () => { aborted = true; }, { once: true });
    await closed;
    throw new Error("interrupted for extension shutdown");
  }, error => errors.push(error));
  try {
    const source = "sources/a.txt";
    const result = await queue.submit(source, { mode: "ocr", languages: ["eng"] });
    queue.dispose();
    assert.equal(aborted, true);
    assert.ok((await readSourceRegistry(root)).sources[source]!.activeOperations);
    close();
    let record = (await readSourceRegistry(root)).sources[source]!;
    const deadline = Date.now() + 5000;
    while (record.activeOperations && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
      record = (await readSourceRegistry(root)).sources[source]!;
    }
    assert.equal(record.activeOperations, undefined);
    assert.equal(registeredProcessingRequest(record)?.id, result.requestId);
    assert.equal(registeredProcessingRequest(record)?.operationId, undefined);
    assert.equal(asLifecycle(record).versions.v1!.domains.extraction.status, "pending");
    assert.deepEqual(errors, []);
  } finally {
    close(); queue.dispose();
    // A released registry fence can become visible before the worker's final
    // callbacks finish. Drain owned work before deleting the test project.
    const deadline = Date.now() + 10_000;
    while (queue.hasPendingWork && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(queue.hasPendingWork, false, "Stopped queue must finish before fixture cleanup.");
    await fs.rm(root, { recursive: true, force: true });
  }
});


test("shutdown after canonical commit does not preserve a completed request for replay", async () => {
  const { enqueueSourceProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const { root } = await fixture();
  try {
    const source = "sources/a.txt";
    const request = await enqueueSourceProcessingRequest(root, source, { mode: "ocr", languages: ["eng"] });
    const record = asLifecycle((await readSourceRegistry(root)).sources[source]!);
    const operation = (await acquireRegisteredSourceOperation(root, source, sourceRevision(record), "extraction", owner, request.id))!;
    await withRegistryLock(root, async () => {
      const registry = await readSourceRegistry(root);
      const current = asLifecycle(registry.sources[source]!);
      // Model the atomic worker commit: canonical revision and held fence advance together.
      publishCanonicalRevision(current, sourceRevision(current), {
        canonicalTextSha256: current.versions.v1!.sourceSha256, locationMapSha256: null,
        locationsSha256: null, parsedTextPath: source,
      }, { status: "not_required", note: "No remaining review" });
      current.activeOperations!.extraction!.canonicalRevision = current.versions.v1!.canonicalRevision;
      await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    });
    await finishRegisteredSourceOperation(root, "extraction", operation, undefined, true);
    const final = asLifecycle((await readSourceRegistry(root)).sources[source]!);
    assert.equal(final.extractionRequest, undefined);
    assert.equal(final.activeOperations, undefined);
    assert.equal(final.versions.v1!.domains.extraction.status, "finished");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test("registered content replacement aborts an old worker without failing the new version", async () => {
  const { SourceProcessingQueue } = await import("../src/sources/sourceProcessingQueue.js");
  const { root } = await fixture();
  const source = "sources/a.txt";
  let aborted = false, close!: () => void;
  const closed = new Promise<void>(resolve => { close = resolve; });
  const errors: unknown[] = [];
  const queue = new SourceProcessingQueue(root, async (_source, _request, _operation, signal) => {
    signal.addEventListener("abort", () => { aborted = true; }, { once: true });
    await closed;
  }, error => errors.push(error), 60_000);
  try {
    await queue.submit(source, { mode: "ocr", languages: ["eng"] });
    const registry = await readSourceRegistry(root), record = asLifecycle(registry.sources[source]!);
    const old = record.activeOperations!.extraction!;
    await fs.writeFile(path.join(root, source), "replacement");
    const digest = createHash("sha256").update("replacement").digest("hex");
    advanceSourceVersion(record, digest);
    record.sourceSha256 = digest;
    await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    await queue.wake();
    assert.equal(aborted, true);
    let current = asLifecycle((await readSourceRegistry(root)).sources[source]!);
    assert.equal(current.activeOperations!.extraction!.operationId, old.operationId, "Ownership persists until worker close.");
    assert.equal(current.versions[current.currentVersion]!.domains.extraction.status, "pending");
    close();
    for (let i = 0; i < 50; i++) {
      current = asLifecycle((await readSourceRegistry(root)).sources[source]!);
      if (!current.activeOperations?.extraction) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(current.activeOperations?.extraction, undefined);
    assert.equal(current.versions[current.currentVersion]!.domains.extraction.status, "pending");
    assert.deepEqual(errors, []);
  } finally {
    close(); queue.dispose();
    // A released registry fence can become visible before the worker's final
    // callbacks finish. Drain owned work before deleting the test project.
    const deadline = Date.now() + 10_000;
    while (queue.hasPendingWork && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(queue.hasPendingWork, false, "Stopped queue must finish before fixture cleanup.");
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("a denied registry replacement during claim or completion does not strand a queued source or repeat processing",async t=>{
  const {SourceProcessingQueue}=await import("../src/sources/sourceProcessingQueue.js");
  const {root}=await fixture();
  let calls=0;
  const errors:unknown[]=[];
  const source="sources/a.txt",target=path.join(root,".editorlm","state","source-registry.json");
  const api=require("node:fs/promises") as typeof fs;
  const rename=api.rename;
  const attempts=[0,0];
  const queue=new SourceProcessingQueue(root,async()=>{calls++;},e=>errors.push(e),30);
  try {
    const request=await enqueueSourceProcessingRequest(root,source,{mode:"ocr",languages:["eng"]});
    const prior=await fs.readFile(target,"utf8");
    const mock=t.mock.method(api,"rename",async (from:string,to:string)=>{
      if(to===target) {
        const stage=calls===0?0:1;
        // Exhaust the entire low-level retry window. The next attempt has to
        // release the registry lock, re-read the request and obtain a fresh claim.
        if (++attempts[stage] <= 21) {
          if(stage===0)assert.equal(await fs.readFile(target,"utf8"),prior);
          throw Object.assign(Error("synthetic registry sharing violation"),{code:"EPERM",path:from,dest:to});
        }
      }
      return rename(from,to);
    });
    try {
      const started=await queue.wake();
      assert.ok(started.has(request.id),"claim failed to recover after the registry lock cleared");
      const until=Date.now()+10000;
      while(queue.hasPendingWork && Date.now()<until)await new Promise(resolve=>setTimeout(resolve,25));
      assert.equal(queue.hasPendingWork,false);
    } finally {mock.mock.restore();}
    assert.deepEqual(errors,[]);
    assert.deepEqual(attempts,[22,22]);
    assert.equal(calls,1);
    const current=(await readSourceRegistry(root)).sources[source]!;
    assert.equal(current.activeOperations?.extraction,undefined);
    assert.equal(current.extractionRequest,undefined);
    assert.equal(current.sourceId,request.sourceId);
    assert.equal(JSON.parse(await fs.readFile(target+".bak","utf8")).sources[source].extractionRequest.id,request.id);
  } finally {
    queue.dispose();
    await fs.rm(root,{recursive:true,force:true,maxRetries:5});
  }
});

test("closing during a denied registry claim leaves the original OCR request available to another session", async t => {
  const { SourceProcessingQueue } = await import("../src/sources/sourceProcessingQueue.js");
  const { root } = await fixture();
  const source = "sources/a.txt", target = path.join(root, ".editorlm", "state", "source-registry.json");
  const api = require("node:fs/promises") as typeof fs;
  const rename = api.rename;
  const errors: unknown[] = [];
  let attempts = 0, runs = 0;
  const queue = new SourceProcessingQueue(root, async () => { runs++; }, error => errors.push(error), 30);
  try {
    const request = await enqueueSourceProcessingRequest(root, source, { mode: "ocr", languages: ["eng"] });
    const mock = t.mock.method(api, "rename", async (from: string, to: string) => {
      if (to === target) {
        if (++attempts === 20) queue.dispose();
        throw Object.assign(Error("synthetic sharing violation"), { code: "EBUSY" });
      }
      return rename(from, to);
    });
    try { assert.equal((await queue.wake()).size, 0); }
    finally { mock.mock.restore(); }
    assert.equal(attempts, 20);
    assert.equal(runs, 0);
    assert.equal(errors.length, 0);
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.activeOperations?.extraction, undefined);
    assert.deepEqual(record.extractionRequest, request);
    const resumed = new SourceProcessingQueue(root, async (_source, job) => {
      assert.equal(job.id, request.id);
      runs++;
    }, error => errors.push(error), 30);
    try {
      assert.ok((await resumed.wake()).has(request.id));
      const until = Date.now() + 10_000;
      while (resumed.hasPendingWork && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(resumed.hasPendingWork, false);
      assert.equal(runs, 1);
      assert.deepEqual(errors, []);
      assert.equal((await readSourceRegistry(root)).sources[source]!.extractionRequest, undefined);
    } finally { resumed.dispose(); }
  } finally {
    queue.dispose();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
