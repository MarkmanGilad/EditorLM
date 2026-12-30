import type { TokenAllowanceSnapshot, CreditAllowanceSnapshot } from "../src/gateway/accountSnapshot.js";
import { readEmbeddingFailure } from "../src/embedding/embeddingFailure.js";
import { SourceEmbeddingMaintenance } from "../src/embedding/sourceEmbeddingMaintenance.js";
import { FundingWorkAdmission, StorageWorkAdmission } from "../src/core/automaticWorkAdmission.js";
import { applyManagedSourceDescription } from "../src/sources/regulationsDescription.js";
import { publishFixtureCoverage } from "./coverageFixture.js";
import { prepareSourceRestart } from "../src/sources/sourceReprocessing.js";
import { ManagedToolService, disposeSourceProcessingQueues } from "../src/tools/managedToolService.js";
import { processBasicTextSource, processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { saveSourceRegistry, readSourceRegistry, currentSourceVersion, updateSourceNavigation, fileSha256 } from "../src/sources/sourceRegistry.js";
import assert from "node:assert/strict";
import { copyFile, mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import { EmbeddingBridgeError, EditorLmEmbeddingService, embeddingQuoteRequest, type EmbeddingBridge } from "../src/embedding/embeddingService.js";
import { EmbeddingIndexStore } from "../src/embedding/indexStore.js";
import { sourceRevision, type SourceLifecycle } from "../src/shared/sourceState.js";
import type { AccountAllowanceSnapshot } from "../src/embedding/models.js";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { collectUsage } from "../src/usage/usageCollector.js";
import { loadEmbeddableSources } from "../src/embedding/projectCorpus.js";
import { chunkSource } from "../src/embedding/chunker.js";
import { getSourceLineMetadata, readSourceText } from "../src/sources/sourceText.js";
import { initializeTestProject } from "./projectFixture.js";
import { coverageAdapter } from "../src/shared/sourceCoverage.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { responseFitsBudget } from "../src/shared/responseBudget.js";

test("retrieval pages full passages without re-chunking or new query calls and detects index changes", async t => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const source = "sources/alpha.md";
  try {
    await updateRegisteredSource(root, source, Array.from({ length: 60 }, (_, i) => `Alpha passage ${i}: ${"evidence ".repeat(100)}`).join("\n\n"));
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([source])).quoteId);
    const chunker = require("../src/embedding/chunker.js");
    const spy = t.mock.method(chunker, "chunkSource", () => { throw new Error("Search must not chunk sources"); });
    const first = await service.semanticSearch("alpha pages", [source]);
    assert.equal(first.results.length, 12);
    assert.ok(first.results.every(r => r.excerpt.length > 600 && r.excerpt.length <= 1800));
    assert.equal(first.hasMore, true);
    const calls = bridge.calls.length, all = [...first.results];
    let page = first;
    while (page.hasMore) {
      page = await service.semanticSearch("alpha pages", [source], 12, page.nextOffset!, first.indexGeneration);
      assert.equal(page.indexChanged, undefined);
      assert.ok(responseFitsBudget(page));
      all.push(...page.results);
    }
    assert.equal(all.length, 50);
    assert.equal(new Set(all.map(r => `${r.lineStart}:${r.lineEnd}`)).size, 50);
    assert.equal(bridge.calls.length, calls);
    assert.equal(spy.mock.callCount(), 0);
    const wide = await service.semanticSearch("alpha pages", [source], 50);
    assert.equal(wide.truncatedByBudget, true);
    assert.ok(wide.results.length < 50 && responseFitsBudget(wide));
    const afterWide = await service.semanticSearch("alpha pages", [source], 1, wide.nextOffset!, wide.indexGeneration);
    assert.deepEqual(afterWide.results[0], all[wide.results.length]);
    await assert.rejects(service.semanticSearch("alpha pages", [source], 51), /limit/);
    await assert.rejects(service.semanticSearch("alpha pages", [source], 1, -1), /offset/);
    const store = new EmbeddingIndexStore(root);
    try {
      const saved = store.allVectors([source]);
      store.replaceSourceVectors(source, saved[0]!.sourceFingerprint, saved, saved.map(c => c.vector), saved[0]!.sourceRevision);
    } finally { store.close(); }
    assert.equal((await service.semanticSearch("alpha pages", [source], 1, 12, first.indexGeneration)).indexChanged, true);
  } finally { t.mock.restoreAll(); await rm(root, { recursive: true, force: true }); }
});

for (const storedVersion of [undefined, "large-passages-v0"]) test(`unchanged paid passages survive ${storedVersion ?? "missing"} chunker metadata without background embedding`, async () => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  let runs = 0;
  const maintenance = new SourceEmbeddingMaintenance(root, async () => true, async (source, enabled) => { runs++; return service.maintainSourceEmbedding(source, enabled); });
  try {
    await updateRegisteredSource(root, source, Array.from({length:12}, (_,i) => `Alpha evidence ${i}: ${"preserved passage ".repeat(150)}`).join("\n\n"));
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding()).quoteId);
    const [canonical] = await loadEmbeddableSources(root, [source]);
    const oldChunks = chunkSource(canonical, {targetCharacters:5000,maximumCharacters:6000,overlapCharacters:200});
    assert.ok(oldChunks.some(chunk => chunk.text.length > 1800));
    const before = new EmbeddingIndexStore(root);
    before.replaceSourceVectors(source, canonical.sourceFingerprint, oldChunks, oldChunks.map(()=>[1,0]), canonical.sourceRevision!);
    const vectors = before.allVectors(), generation = before.indexGeneration(); before.close();
    const db = new DatabaseSync(path.join(root, ".editorlm/index.sqlite"));
    try {
      const key = `chunker_version:${canonical.sourceRevision!.sourceId}`;
      if (storedVersion) db.prepare("UPDATE metadata SET value=? WHERE key=?").run(storedVersion,key);
      else db.prepare("DELETE FROM metadata WHERE key=?").run(key);
    } finally { db.close(); }
    const first = await service.semanticSearch("alpha", [source]);
    assert.ok(first.results.some(result => result.excerpt.length > 1800));
    assert.ok(first.results.every(result => !result.stale));
    const calls = bridge.calls.length;
    await maintenance.wake(); await maintenance.wake(true);
    assert.equal(runs,0); assert.equal(bridge.calls.length,calls);
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.versions[record.currentVersion].domains.embedding.status,"finished");
    assert.equal((await service.maintainSourceEmbedding(source)).status,"skipped");
    assert.deepEqual((await service.semanticSearch("alpha",[source])).results,first.results);
    assert.equal(bridge.calls.length,calls);
    const after = new EmbeddingIndexStore(root);
    try { assert.deepEqual(after.allVectors(),vectors); assert.equal(after.indexGeneration(),generation); assert.equal(after.sourceChunkerCurrent(canonical.sourceRevision!.sourceId),false); }
    finally { after.close(); }
    // A real source edit still invalidates its index and uses the current chunker.
    await updateRegisteredSource(root,source,canonical.text+"\n\nAlpha new evidence.");
    await maintenance.wake();
    assert.equal(runs,1); assert.ok(bridge.calls.length>calls);
    const changed = new EmbeddingIndexStore(root);
    try {assert.equal(changed.sourceChunkerCurrent(canonical.sourceRevision!.sourceId),true);}
    finally {changed.close();}
  } finally {maintenance.dispose();await rm(root,{recursive:true,force:true});}
});

class FakeBridge implements EmbeddingBridge {
  calls: Array<{ requestId: string; chunks: string[]; recoveryOfRequestId?: string }> = [];
  readonly snapshot: TokenAllowanceSnapshot = {
    schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    accountStatus: "active", allowanceTokens: 100_000, usedTokens: 0, reservedTokens: 0,
    model: "text-embedding-3-large", pricingVersion: "test-v1", inputMicrousdPerMillionTokens: 130_000,
  };
  async accountSnapshot(): Promise<AccountAllowanceSnapshot> { return this.snapshot; }
  async embed(_root: string, request: { requestId: string; chunks: string[]; recoveryOfRequestId?: string }): Promise<{ embeddings: number[][]; usage: { totalTokens: number | null; basis: "measured" | "unknown"; chargedTokens: number } }> {
    this.calls.push(request);
    return {
      embeddings: request.chunks.map((text) => text.toLowerCase().includes("alpha") ? [1, 0] : [0, 1]),
      usage: { totalTokens: request.chunks.length * 10, basis: "measured", chargedTokens: request.recoveryOfRequestId ? 0 : request.chunks.length * 10 },
    };
  }
}

for (const gateKind of ["funding", "storage"]) test(`automatic embedding commits an admitted result after ${gateKind} limit and defers other sources until admission returns`, async () => {
  const root = await createProject(), bridge = new FakeBridge();
  let state = "unknown", active = 0, releaseResult!: () => void, entered!: () => void, first = true;
  const waiting = new Promise<void>(resolve => { releaseResult = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const original = bridge.embed.bind(bridge);
  bridge.embed = async (...args) => {
    if (first) { first = false; state = "draining"; entered(); await waiting; }
    return original(...args);
  };
  const service = new EditorLmEmbeddingService(root, bridge), errors: unknown[] = [];
  const funded = new FundingWorkAdmission(() => ({ state:gateKind==="funding"?state:"funded" }), () => { active++; return () => { active--; }; });
  const gate = gateKind==="storage"?new StorageWorkAdmission(funded,()=>({state:["funded","grace"].includes(state)?"available":"full"})):funded;
  const maintenance = new SourceEmbeddingMaintenance(root, async () => true,
    (source, enabled) => service.maintainSourceEmbedding(source, enabled), error => errors.push(error),
    new MaintenanceTestClock(), gate);
  let pumping: Promise<void> | undefined;
  try {
    await maintenance.wake(); assert.equal(bridge.calls.length, 0); assert.equal(active, 0);
    assert.equal(maintenance.hasPendingWork, false);
    state = "funded"; pumping = maintenance.wake(); await started;
    assert.equal(active, 1); assert.equal(maintenance.hasPendingWork, true);
    releaseResult(); await pumping;
    assert.equal(active, 0); assert.equal(bridge.calls.length, 1);
    assert.equal((await service.embeddingStatus()).indexedSources, 1, "Already accepted provider result is committed");
    await maintenance.wake(); assert.equal(bridge.calls.length, 1); assert.equal(maintenance.hasPendingWork, false);
    state = "grace"; await maintenance.wake();
    assert.equal((await service.embeddingStatus()).indexedSources, 2);
    assert.equal(bridge.calls.length, 2, "Funded resumption must not repeat the first paid source");
    assert.deepEqual(errors, []);
  } finally { releaseResult(); await pumping; maintenance.dispose(); await rm(root, { recursive: true, force: true }); }
});

for (const deniedState of ["full", "unknown", "unexpected", "throw"]) test(`manual embedding with ${deniedState} storage creates no request and resumes the same quote after capacity returns`, async () => {
  const root=await createProject(), bridge=new FakeBridge();let state=deniedState;
  const service=new EditorLmEmbeddingService(root,bridge,()=>{
    if(state==="throw")throw Error("private storage metadata error");return {state};
  });
  try {
    await service.projectStatus();
    const quote=await service.quoteEmbedding(["sources/alpha.md"]);
    for(let attempt=0;attempt<2;attempt++) {
      await assert.rejects(service.embedSources(quote.quoteId),(error:unknown)=>error instanceof EmbeddingBridgeError
        && error.code===(deniedState==="full"?"storage_quota_exceeded":"storage_policy_unavailable"));
      assert.equal(bridge.calls.length,0);
      const store=new EmbeddingIndexStore(root);
      try {assert.equal(store.loadJobBatch(quote.quoteId,0),undefined);assert.equal(store.unsettledInputs().length,0);}
      finally {store.close();}
      const record=(await readSourceRegistry(root)).sources["sources/alpha.md"]!;
      assert.equal(record.activeOperations?.embedding,undefined);
      assert.equal(record.versions[record.currentVersion]!.domains.embedding.status,"pending");
      assert.doesNotMatch(record.versions[record.currentVersion]!.domains.embedding.note??"",/private storage metadata/);
    }
    state="available";await service.embedSources(quote.quoteId);
    assert.equal(bridge.calls.length,1);assert.equal((await service.embeddingStatus()).indexedSources,1);
  } finally {await rm(root,{recursive:true,force:true});}
});

test("full storage preserves existing vectors and semantic search without admitting new source material", async()=>{
  const root=await createProject(),bridge=new FakeBridge();let state="available";
  const service=new EditorLmEmbeddingService(root,bridge,()=>({state}));
  try {
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding(["sources/alpha.md"])).quoteId);
    const before=bridge.calls.length;state="full";
    const reused=await service.embedSources((await service.quoteEmbedding(["sources/alpha.md"])).quoteId);
    assert.equal(reused.embeddedChunks,0);assert.ok(reused.reusedChunks>0);assert.equal(bridge.calls.length,before);
    assert.ok((await service.semanticSearch("alpha",["sources/alpha.md"])).results.length);
    const queryCount=bridge.calls.length;
    await assert.rejects(service.embedSources((await service.quoteEmbedding(["sources/beta.md"])).quoteId),
      (error:unknown)=>error instanceof EmbeddingBridgeError&&error.code==="storage_quota_exceeded");
    assert.equal(bridge.calls.length,queryCount);assert.equal((await service.embeddingStatus()).indexedSources,1);
  } finally {await rm(root,{recursive:true,force:true});}
});

test("manual storage admission lets an active multi-batch invocation finish but does not admit a later source", async()=>{
  const root=await createProject(),bridge=new FakeBridge();let state="available",reads=0;
  bridge.snapshot.allowanceTokens=1_000_000;
  const service=new EditorLmEmbeddingService(root,bridge,()=>{reads++;return {state};});
  try {
    await updateRegisteredSource(root,"sources/alpha.md",Array.from({length:12},(_,i)=>`Alpha ${i} ${"x".repeat(5900)}`).join("\n\n"));
    await service.projectStatus();
    const original=bridge.embed.bind(bridge);
    bridge.embed=async(...args)=>{state="full";return original(...args);};
    const quote=await service.quoteEmbedding(["sources/alpha.md"]);
    await service.embedSources(quote.quoteId);
    assert.ok(bridge.calls.length>1);assert.equal(reads,1);
    const before=bridge.calls.length;
    await assert.rejects(service.embedSources((await service.quoteEmbedding(["sources/beta.md"])).quoteId),
      (error:unknown)=>error instanceof EmbeddingBridgeError&&error.code==="storage_quota_exceeded");
    assert.equal(bridge.calls.length,before);
  } finally {await rm(root,{recursive:true,force:true});}
});

test("over-quota expanded quote recovers old paid inputs but cannot turn that recovery into new material admission", async()=>{
  const root=await createProject(),bridge=new FakeBridge();let state="available",attempts=0;
  const service=new EditorLmEmbeddingService(root,bridge,()=>({state}));
  try {
    await service.projectStatus();
    const original=bridge.embed.bind(bridge);
    bridge.embed=async(project,request)=>{
      attempts++;
      if(attempts<=2) {
        bridge.calls.push(request);
        if(attempts===1)throw Error("synthetic lost paid reply");
        throw new EmbeddingBridgeError("request_already_completed","Already paid.");
      }
      return original(project,request);
    };
    await assert.rejects(service.embedSources((await service.quoteEmbedding(["sources/alpha.md"])).quoteId),/synthetic lost paid reply/);
    state="full";
    const expanded=await service.quoteEmbedding(["sources/alpha.md","sources/beta.md"]);
    await assert.rejects(service.embedSources(expanded.quoteId),(error:unknown)=>error instanceof EmbeddingBridgeError&&error.code==="storage_quota_exceeded");
    assert.equal(bridge.calls.length,3);
    assert.equal(bridge.calls[1]!.requestId,bridge.calls[0]!.requestId);
    assert.equal(bridge.calls[2]!.recoveryOfRequestId,bridge.calls[0]!.requestId);
    assert.deepEqual(bridge.calls[2]!.chunks,bridge.calls[0]!.chunks);
    const store=new EmbeddingIndexStore(root);
    try {assert.equal(store.loadJobBatch(expanded.quoteId,0),undefined);}finally{store.close();}
    state="available";await service.embedSources(expanded.quoteId);
    assert.equal(bridge.calls.length,4);assert.equal(bridge.calls[3]!.chunks.length,1);
    assert.ok(!bridge.calls[0]!.chunks.includes(bridge.calls[3]!.chunks[0]!));
    assert.equal((await service.embeddingStatus()).indexedSources,2);
  } finally {await rm(root,{recursive:true,force:true});}
});

test("credit quotes round-trip exact available units without subtracting token counts", async () => {
  const root = await createProject(), original = new FakeBridge();
  const snapshot: CreditAllowanceSnapshot = {
    schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300000).toISOString(),
    accountStatus: "active", balanceUnit: "microcredits", allowanceCreditUnits: "9223372036854775807",
    usedCreditUnits: "1", reservedCreditUnits: "1", model: "text-embedding-3-large", pricingVersion: "fixture",
    inputMicrousdPerMillionTokens: 130000,
  };
  const bridge: EmbeddingBridge = { accountSnapshot: async () => snapshot, embed: original.embed.bind(original) };
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding();
    assert.ok(quote.inputTokens > 0);
    assert.equal(quote.availableCreditUnits, "9223372036854775805");
    assert.equal(quote.allowanceRemainingBefore, undefined);
    assert.equal(quote.allowanceRemainingAfterMaximum, undefined);
    const store = new EmbeddingIndexStore(root);
    try {
      const restored = store.loadQuote(quote.quoteId)!.quote;
      assert.equal(restored.balanceUnit, "microcredits");
      assert.equal(restored.availableCreditUnits, quote.availableCreditUnits);
      assert.equal(restored.allowanceRemainingAfterMaximum, undefined);
    } finally { store.close(); }
    snapshot.allowanceCreditUnits = "3";
    await service.projectStatus();
    const tiny = await service.quoteEmbedding();
    assert.equal(tiny.availableCreditUnits, "1", "server reservation determines credit cost, not input-token subtraction");
    snapshot.allowanceCreditUnits = "2";
    await service.projectStatus();
    await assert.rejects(service.quoteEmbedding(), /allowance|credit|balance/i);
    assert.equal(original.calls.length, 0, "quoting and rejecting exhausted balances do not buy embeddings");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("published PDF table values carry verified row and column labels through read, metadata and retrieval", async t => {
  const runtime = process.env.EDITORLM_TEST_SERVICE_PYTHON ??
    path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe");
  if (!await stat(runtime).then(() => true, () => false)) {
    t.skip("The packaged PDF runtime is required."); return;
  }
  for (const route of ["direct", "auto"]) {
    const root = await mkdtemp(path.join(tmpdir(), "editorlm-pdf-table-"));
    const source = "sources/table.pdf";
    const service = new EditorLmEmbeddingService(root, new FakeBridge());
    try {
      await initializeTestProject(root);
      const run = promisify(execFile);
      await run(runtime, ["-B", "-X", "utf8", "-c",
        "import sys;sys.path.insert(0,'test');from pathlib import Path;from pdf_tables_test import table_pdf;table_pdf(Path(sys.argv[1]))",
        path.join(root, source)]);
      await processExistingBasicTextSources(root);
      await run(runtime, ["-B", "-X", "utf8", path.join(root, ".editorlm/tools",
        route === "direct" ? "extract-source.py" : "ocr-source.py"), "--project-root", root, "--source", source]);
      const read = await readSourceText(root, source, { location: "page[2]", query: "19%", context_lines: 0 });
      assert.equal(read.tableCells.length, 1);
      const cell = read.tableCells[0];
      assert.equal(cell.pageNumber, 2);
      assert.equal(cell.rowHeader, "בוקר");
      assert.equal(cell.value, "19%");
      assert.equal(cell.unit, "%");
      assert.deepEqual(cell.headers, ["משקל", "מזרח"]);
      assert.equal(read.matches[0], cell.line);
      const result = await getSourceLineMetadata(root, source, { version: read.version, line_ranges: [cell.line], detail: "full" });
      assert.ok(result.locations.some(location => location.tableCells?.some((item: any) =>
        item.startColumn === cell.startColumn && item.value === cell.value && item.pageNumber === 2)));
      await service.projectStatus();
      await service.embedSources((await service.quoteEmbedding([source])).quoteId);
      const hits = await service.semanticSearch("19%", [source]);
      assert.ok(hits.results.some(hit => hit.tableCells?.some(value => value.pageNumber === 2 &&
        value.value === "19%" && value.headers.join("/") === "משקל/מזרח" && value.rowHeader === "בוקר")));
      assert.ok(hits.results.every(hit => !hit.stale && !hit.excerptWithheld));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("one confirmed document restart replaces only its own publication and withholds stale PDF quotes", async t => {
  const runtime = path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe");
  if (process.platform !== "win32" || !await stat(runtime).then(() => true, () => false)) {
    t.skip("Requires the installed Windows pilot runtime for the real queue."); return;
  }
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-restart-"));
  const source = "sources/דוגמה.pdf", other = "sources/other.docx";
  const bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const worker = new ManagedToolService(root, async () => { throw new Error("No automatic agent work"); });
  const waitForPublication = async (name: string) => {
    for (let i = 0; i < 400; i++) {
      const record = (await readSourceRegistry(root)).sources[name]!;
      if (!record.activeOperations?.extraction && !record.extractionRequest) {
        assert.equal(record.versions[record.currentVersion].domains.extraction.status, "finished", JSON.stringify(record.lastAttempt));
        return record;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error("Document processing did not finish");
  };
  try {
    await initializeTestProject(root);
    const exec = promisify(execFile);
    await exec(runtime, ["-B", "-c", `import sys
from pathlib import Path
from docx import Document
sys.path.insert(0, 'test')
from pdf_text_extraction_test import digital_pdf
digital_pdf(Path(sys.argv[1]), overlap=True, numbered=True)
doc = Document(); doc.add_paragraph('Other document with separate evidence.'); doc.save(sys.argv[2])`,
      path.join(root, source), path.join(root, other)]);
    await processExistingBasicTextSources(root);
    // Publish different text on the first page only, then let the actual
    // managed worker read the unchanged original through the new extractor.
    await exec(runtime, ["-B", "-c", `import sys
from pathlib import Path
sys.path.insert(0, 'test')
from pdf_text_extraction_test import ocr, PdfTextExtractor
root = Path(sys.argv[1]); source = sys.argv[2]
registry = ocr.read_registry(root/'.editorlm/state/source-registry.json')
read_page = PdfTextExtractor.page
PdfTextExtractor.page = lambda self, n: ('alpha original source publication pending an explicit restart.', None) if n == 1 else read_page(self, n)
ocr.process_ocr(root, source, root/source, registry)`, root, source]);
    await exec(runtime, ["-B", path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", other]);
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([source, other])).quoteId);
    const before = await readSourceRegistry(root);
    const old = before.sources[source]!, original = await fileSha256(path.join(root, source));
    const oldText = await readFile(path.join(root, old.lastProcessed.parsedTextPath), "utf8");
    assert.match(oldText, /alpha original/);
    const initial = await service.semanticSearch("alpha", [source]);
    assert.ok(initial.results.some(hit => hit.excerpt.includes("alpha original")));
    const { fingerprint } = await prepareSourceRestart(root, source);
    await assert.rejects(worker.restartSource(other, fingerprint), /changed/);
    await assert.rejects(prepareSourceRestart(root, "sources/templates/a.pdf"));
    await assert.rejects(prepareSourceRestart(root, "work/a.pdf"));
    await assert.rejects(prepareSourceRestart(root, "sources/notes.md"));
    const embed = bridge.embed.bind(bridge);
    bridge.embed = async (project, request) => {
      if (request.chunks[0] === "during restart") {
        await worker.restartSource(source, fingerprint);
        await waitForPublication(source);
      }
      return embed(project, request);
    };
    const race = await service.semanticSearch("during restart", [source]);
    assert.ok(race.results.length);
    assert.ok(race.results.every(hit => hit.stale && hit.excerptWithheld && !hit.excerpt && !hit.pages && !hit.sourceLocations.length));
    const current = await waitForPublication(source);
    await assert.rejects(worker.extractSource(source), { code: "source_already_processed" });
    await assert.rejects(worker.restartSource(source, fingerprint), /changed/);
    assert.equal(current.sourceId, old.sourceId);
    assert.equal(current.sourceSha256, original);
    assert.equal(await fileSha256(path.join(root, source)), original);
    assert.equal(await readFile(path.join(root, old.lastProcessed.parsedTextPath), "utf8"), oldText);
    assert.equal(current.versions[current.currentVersion].domains.embedding.status, "pending");
    const read = await readSourceText(root, source);
    assert.doesNotMatch(read.text, /alpha original/);
    assert.match(read.text, /\[1\?\]/);
    assert.match(read.text, /\[2\] weekly guidance/);
    assert.equal(read.readingOrderWarnings[0].pageNumber, 1);
    const stale = await service.semanticSearch("alpha", [source]);
    assert.ok(stale.results.length);
    assert.ok(stale.results.every(hit => hit.stale && hit.excerptWithheld && !hit.excerpt));
    const calls = bridge.calls.length;
    await service.maintainSourceEmbedding(source);
    assert.equal(bridge.calls.slice(calls).flatMap(call => call.chunks).length, 1, "only the changed page requires a new vector");
    const refreshed = await service.semanticSearch("alpha", [source]);
    assert.ok(refreshed.results.every(hit => !hit.stale && !hit.excerpt.includes("alpha original")));
    assert.ok(refreshed.results.some(hit => hit.readingOrderWarnings?.[0]?.reason === "overlapping_characters"));
    const after = await readSourceRegistry(root);
    assert.deepEqual(after.sources[other], before.sources[other]);
    assert.equal(after.sources[source]!.versions[current.currentVersion].domains.embedding.status, "finished");

    const docx = await prepareSourceRestart(root, other);
    await worker.restartSource(other, docx.fingerprint);
    const updated = await waitForPublication(other);
    assert.notEqual(updated.lastProcessed.parsedTextPath, before.sources[other]!.lastProcessed.parsedTextPath);
    assert.equal(updated.lastProcessed.canonicalTextSha256, before.sources[other]!.lastProcessed.canonicalTextSha256);
    assert.deepEqual((await readSourceRegistry(root)).sources[source], after.sources[source]);
  } finally {
    disposeSourceProcessingQueues();
    await rm(root, { recursive: true, force: true });
  }
});

test("PDF vector proposals travel with eligible search results and deferred proposals stay unreviewed", async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'editorlm-vector-search-')), source = 'sources/targeted.pdf';
  const exec = promisify(execFile), bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const managed = new ManagedToolService(root, async () => { throw new Error('No process dispatch expected'); });
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from pdf_targeted_review_test import fixture;fixture(sys.argv[1],b'30 40 100 100 re S BT /F1 12 Tf 40 100 Td (alpha evidence without any mention of a graph) Tj ET')", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', ['-B', path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const nativeBefore = (await readSourceRegistry(root)).sources[source]!.lastProcessed;
    assert.equal((await managed.extractSource(source) as { status: string }).status, "reused");
    assert.deepEqual((await readSourceRegistry(root)).sources[source]!.lastProcessed, nativeBefore);
    const completeFixtureSource = async () => {
      const record = (await readSourceRegistry(root)).sources[source]!;
      await updateSourceNavigation(root, source, await currentSourceVersion(root, source, record), {
        description: 'Alpha evidence with optional vector drawing', complete: true });
    };
    await completeFixtureSource();
    await service.projectStatus();
    assert.match(await readFile(path.join(root, '.editorlm/knowledge/corpus/CORPUS_MAP.md'), 'utf8'),
      /Optional visual review: page\[1\]: vector drawing, not reviewed/);
    const quote = await service.quoteEmbedding([source]);
    await service.embedSources(quote.quoteId);
    const before = await service.semanticSearch('alpha', [source]);
    assert.equal(before.results.length, 1);
    assert.match(before.results[0]!.reviewSuggestions![0]!.note, /not reviewed/);
    assert.equal(before.results[0]!.reviewSuggestions![0]!.deferred, false);
    const queue = await managed.getSourceReviewQueue(source, 'all', { item_type: 'visual' });
    await managed.submitSourceReview(source, { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
      element_id: queue.items[0].elementId, status: 'deferred', note: 'User declined optional vector review' });
    await completeFixtureSource();
    const calls = bridge.calls.length;
    assert.match(await readFile(path.join(root, '.editorlm/knowledge/corpus/CORPUS_MAP.md'), 'utf8'), /deferred by user/);
    const after = await service.semanticSearch('alpha', [source]);
    assert.equal(after.results[0]!.reviewSuggestions![0]!.deferred, true);
    assert.match(after.results[0]!.reviewSuggestions![0]!.note, /not reviewed/);
    assert.equal(bridge.calls.length, calls, 'metadata update reuses vectors and the cached query');
    const moved = 'sources/renamed-targeted.pdf';
    await rename(path.join(root, source), path.join(root, moved));
    await processExistingBasicTextSources(root);
    const renamed = await service.semanticSearch('alpha', [moved]);
    assert.equal(renamed.results[0]!.sourcePath, moved);
    assert.deepEqual(renamed.results[0]!.sourceRevision, after.results[0]!.sourceRevision);
    assert.deepEqual(renamed.results[0]!.pageSpans, after.results[0]!.pageSpans);
    assert.equal(renamed.results[0]!.reviewSuggestions![0]!.deferred, true);
    assert.equal(bridge.calls.length, calls, 'mapped PDF rename preserves exact provenance and cached vectors');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("unified estimate preserves explicit scope and never constructs an index or requests an account", async t => {
  const root = await createProject(false);
  const indexModule = require("../src/embedding/indexStore.js");
  const indexSpy = t.mock.method(indexModule, "EmbeddingIndexStore", function () { throw new Error("estimate must not construct an index"); });
  const managed = new ManagedToolService(root, async () => { throw new Error("no tool process required"); });
  const quote = t.mock.fn(async (): Promise<never> => { throw new Error("estimate must not enter account/quote path"); });
  const estimate = (sources?: string[]) => embeddingQuoteRequest("estimate", {
    estimate: () => managed.estimateEmbeddingTokens(sources), quote,
  });
  try {
    await reportFixtureSource(root, "sources/alpha.md");
    assert.equal((await estimate()).sourcePaths.length, 2);
    assert.equal((await estimate(["sources/alpha.md", "sources/beta.md"])).sourcePaths.length, 2);
    const ready = await estimate(["sources/alpha.md"]);
    assert.equal(ready.mode, "estimate");
    assert.equal(ready.tokenBasis, "total");
    assert.ok(ready.inputTokens > 0);
    assert.deepEqual(ready.sourcePaths, ["sources/alpha.md"]);
    assert.equal("quoteId" in ready, false);
    assert.equal(indexSpy.mock.callCount(), 0);
    assert.equal(quote.mock.callCount(), 0);
    assert.equal((await readdir(path.join(root, ".editorlm"))).some(name => name.startsWith("index.sqlite")), false);
    await assert.rejects(embeddingQuoteRequest("unknown", { estimate: () => managed.estimateEmbeddingTokens(), quote }), /estimate or quote/);
    assert.equal(quote.mock.callCount(), 0);
  } finally { t.mock.restoreAll(); await rm(root, { recursive: true, force: true }); }
});

test("unified quote defaults to changed tokens while estimate retains total input after embedding", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const managed = new ManagedToolService(root, async () => {});
  const operations = { estimate: () => managed.estimateEmbeddingTokens(), quote: () => service.quoteEmbedding() };
  try {
    await service.projectStatus();
    const initial = await embeddingQuoteRequest(undefined, operations);
    assert.equal(initial.mode, "quote");
    assert.equal(initial.tokenBasis, "changed");
    if (initial.mode !== "quote") throw new Error("expected quote");
    assert.equal(initial.changedInputTokens, initial.inputTokens);
    await service.embedSources(initial.quoteId);
    const next = await embeddingQuoteRequest("quote", operations);
    const total = await embeddingQuoteRequest("estimate", operations);
    assert.equal(next.inputTokens, 0);
    assert.ok(total.inputTokens > 0);
    if (total.mode !== "estimate") throw new Error("expected estimate");
    assert.equal(total.totalInputTokens, total.inputTokens);
    assert.equal(bridge.calls.length, 1, "only the explicit embed calls the provider mock");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("estimate refresh cannot invent missing or stale coverage approval", async () => {
  const root = await createProject();
  const managed = new ManagedToolService(root, async () => {});
  const registryPath = path.join(root, ".editorlm/state/source-registry.json");
  try {
    const registry = await readSourceRegistry(root);
    const processed = registry.sources["sources/alpha.md"].lastProcessed!;
    const coverage = processed.coverage!;
    delete processed.coverage;
    await writeFile(registryPath, JSON.stringify(registry));
    assert.ok((await managed.estimateEmbeddingTokens(["sources/alpha.md"])).inputTokens > 0);
    assert.equal((await readSourceRegistry(root)).sources["sources/alpha.md"].lastProcessed?.coverage, undefined);
    processed.coverage = { ...coverage, sourceSha256: "0".repeat(64) };
    await writeFile(registryPath, JSON.stringify(registry));
    assert.ok((await managed.estimateEmbeddingTokens(["sources/alpha.md"])).inputTokens > 0);
    assert.equal((await readSourceRegistry(root)).sources["sources/alpha.md"].lastProcessed?.coverage?.sourceSha256, "0".repeat(64));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Stage 8 quote is local, execution is quote-bound, unchanged vectors are reused, and search needs no timed authorization", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await assert.rejects(() => service.quoteEmbedding(), (error: unknown) => (error as { code?: string }).code === "account_snapshot_required");
    const status = await service.projectStatus();
    assert.equal(status.registeredSources, 2);
    assert.equal(status.processedSources, 2);
    assert.equal(status.corpusMappedSources, 2);
    assert.equal(status.sourceProcessingComplete, true);
    assert.equal(status.embeddableSources, 2);
    await assert.rejects(
      () => service.quoteEmbedding(["sources/examples/model.md"]),
      /must contain only relative paths beneath sources/,
    );
    const quote = await service.quoteEmbedding();
    assert.equal(bridge.calls.length, 0);
    assert.equal(quote.changedChunkCount, 2);
    const completed = await service.embedSources(quote.quoteId);
    assert.equal(completed.embeddedChunks, 2);
    assert.equal(bridge.calls.length, 1);

    const repeated = await service.quoteEmbedding();
    assert.equal(repeated.changedChunkCount, 0);
    const repeatedResult = await service.embedSources(repeated.quoteId);
    assert.equal(repeatedResult.reusedChunks, 2);
    assert.equal(bridge.calls.length, 1);

    const absent = await service.semanticSearch("must remain local", ["sources/not-indexed.md"]);
    assert.equal(absent.status, "no_eligible_candidates");
    assert.deepEqual(absent.excludedSources, [{ sourcePath: "sources/not-indexed.md", reason: "unregistered" }]);
    assert.equal(bridge.calls.length, 1, "an invalid local search scope is rejected before a provider call");

    const results = await service.semanticSearch("alpha question", undefined, 2);
    assert.equal(bridge.calls.length, 2);
    assert.equal(results.results[0]?.sourcePath, "sources/alpha.md");
    assert.ok((results.results[0]?.lineStart ?? 0) >= 1);
    assert.equal(results.results[0]?.stale, undefined);
    await service.semanticSearch("alpha question", undefined, 2);
    assert.equal(bridge.calls.length, 2, "identical normalized query reuses its local cached vector");
    const journal = await readFile(path.join(root, ".editorlm", "query-usage.jsonl"), "utf8");
    assert.equal(journal.trim().split("\n").length, 1, "A cached query adds no token record");
    assert.doesNotMatch(journal, /alpha question|chunks|vector|chargedTokens/);
    assert.equal(collectUsage({ projectRoot: root, codexRoots: [], claudeRoots: [], timeZone: "UTC" }).totals[0].total, 30,
      "Source batches and the one measured query are combined without new provider calls");

    await updateRegisteredSource(root, "sources/beta.md", "Beta evidence passage changed.");
    const incremental = await service.quoteEmbedding();
    assert.equal(incremental.changedChunkCount, 1);
    assert.equal(incremental.reusedChunkCount, 1);
    assert.equal(bridge.calls.length, 2, "incremental quote makes no provider call");
    await service.semanticSearch("alpha again");
    assert.equal(bridge.calls.length, 3, "a new semantic query proceeds without a timed authorization prompt");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("semantic search excludes an indexed source changed behind matching registration metadata", async t => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding();
    await service.embedSources(quote.quoteId);
    const source = "sources/alpha.md", target = await realpath(path.join(root, source));
    const text = await readFile(target, "utf8"), info = await stat(target);
    const indexedHash = await fileSha256(target);
    await writeFile(target, text.replace("Alpha", "ALPHA"));
    await utimes(target, info.atime, info.mtime);
    // Even ctime and file identity appear unchanged on this simulated mount.
    // Search must independently check the content before querying a provider.
    const fs = require("node:fs/promises");
    const original = fs.stat;
    const hidden = t.mock.method(fs, "stat", async (...args: any[]) =>
      path.resolve(String(args[0])) === target ? info : original(...args));
    try { await processBasicTextSource(root, source); }
    finally { hidden.mock.restore(); }
    assert.equal((await readSourceRegistry(root)).sources[source]?.sourceSha256, indexedHash);
    assert.notEqual(await fileSha256(target), indexedHash);
    const calls = bridge.calls.length;
    assert.equal((await service.semanticSearch("alpha", [source])).status, "no_eligible_candidates");
    assert.equal(bridge.calls.length, calls, "no provider call is made for an invalid source");
    assert.equal((await service.projectStatus()).sourceProcessingComplete, false);
    await processBasicTextSource(root, source);
    assert.equal((await readSourceRegistry(root)).sources[source]?.sourceSha256, await fileSha256(target));
    assert.equal((await service.semanticSearch("alpha", [source])).results[0]?.stale, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("DOCX incomplete review does not hide valid indexed text or certify source completion", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-docx-retrieval-"));
  const source = "sources/alpha.docx", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const exec = promisify(execFile);
  try {
    await initializeTestProject(root);
    await exec("python", ["-B", "-c", "import sys;from docx import Document;d=Document();d.add_paragraph('Alpha original DOCX evidence.');d.save(sys.argv[1])", path.join(root, source)]);
    const original = await readFile(path.join(root, source));
    await processBasicTextSource(root, source);
    await exec("python", [path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    // Every fixture unit is supplied above; explicit synthetic coverage is not
    // an agent review of a user document.
    await reportFixtureSource(root, source);
    await updateRegisteredSource(root, "sources/beta.md", "Beta current evidence.");
    await service.projectStatus();
    const quote = await service.quoteEmbedding([source, "sources/beta.md"]);
    await service.embedSources(quote.quoteId);
    assert.equal((await service.semanticSearch("alpha", [source], 1)).results[0]?.sourcePath, source);
    const baseline = await readSourceRegistry(root);
    const vectors = () => {
      const store = new EmbeddingIndexStore(root);
      try { return store.allVectors(); } finally { store.close(); }
    };
    const indexed = vectors();
    for (const invalidate of [
      (r: any) => { delete r.lastProcessed.docxInventoryBinding; },
      (r: any) => { r.lastProcessed.coverage.adapter = "docx:1"; },
      (r: any) => { r.lastProcessed.visualCoverage.pendingCount = 1; r.lastProcessed.visualCoverage.resolvedCount = 0; },
    ]) {
      const registry = structuredClone(baseline);
      invalidate(registry.sources[source]);
      await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify(registry));
      const mixed = await service.semanticSearch("alpha", [source, "sources/beta.md"], 1);
      assert.equal(mixed.results[0]?.sourcePath, source);
      assert.deepEqual(mixed.excludedSources, []);
      const only = await service.semanticSearch("DOCX only", [source]);
      assert.equal(only.status, "ok");
      assert.equal(only.results[0]?.sourcePath, source);
      assert.equal((await service.quoteEmbedding([source])).changedChunkCount, 0);
      assert.equal((await service.projectStatus()).sourceProcessingComplete, false);
      assert.match(JSON.stringify(await readSourceText(root, source)), /Alpha original DOCX evidence/);
      assert.deepEqual(vectors(), indexed, "readiness failures preserve stored vectors");
      assert.deepEqual(await readFile(path.join(root, source)), original);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("search marks stale high scores without excluding them and preserves explicit scope and vectors", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(); await service.embedSources(quote.quoteId);
    await updateRegisteredSource(root, "sources/alpha.md", "Alpha changed and reprocessed; old vector remains.");
    const result = await service.semanticSearch("alpha", undefined, 1);
    assert.equal(result.results[0]?.sourcePath, "sources/alpha.md");
    assert.deepEqual(result.excludedSources, []);
    assert.equal(result.results[0]?.stale, true);
    const calls = bridge.calls.length;
    const only = await service.semanticSearch("new query", ["sources/alpha.md"], 1);
    assert.equal(only.status, "ok");
    assert.equal(only.results[0]?.stale, true);
    assert.equal(bridge.calls.length, calls + 1);
    const store = new EmbeddingIndexStore(root);
    try { assert.equal(store.allVectors().length, 2); } finally { store.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("search and explicit embedding use valid text while source completion stays pending", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(); await service.embedSources(quote.quoteId);
    const registry = await readSourceRegistry(root);
    registry.sources["sources/alpha.md"]!.navigation!.complete = false;
    await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify(registry));
    const result = await service.semanticSearch("alpha", ["sources/alpha.md", "sources/beta.md"], 1);
    assert.equal(result.results[0]?.sourcePath, "sources/alpha.md");
    assert.deepEqual(result.excludedSources, []);
    assert.match(JSON.stringify(await readSourceText(root, "sources/alpha.md")), /Alpha/);
    assert.equal((await service.quoteEmbedding(["sources/alpha.md"])).changedChunkCount, 0);
    assert.ok((await new ManagedToolService(root, async () => {}).estimateEmbeddingTokens(["sources/alpha.md"])).inputTokens > 0);
    assert.equal((await readSourceRegistry(root)).sources['sources/alpha.md']!.navigation!.complete, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("search uses one readiness snapshot and canonical reads remain authoritative", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(); await service.embedSources(quote.quoteId);
    const original = bridge.embed.bind(bridge);
    bridge.embed = async (projectRoot, request) => {
      await writeFile(path.join(root, "sources/alpha.md"), "Changed while query was in flight.");
      return original(projectRoot, request);
    };
    const result = await service.semanticSearch("alpha", undefined, 1);
    assert.equal(result.results[0]?.sourcePath, "sources/alpha.md");
    assert.deepEqual(result.excludedSources, []);
    assert.equal(result.results[0]?.stale, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("search propagates I/O failures and validates limits before provider calls", async t => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(); await service.embedSources(quote.quoteId);
    const calls = bridge.calls.length;
    await assert.rejects(service.semanticSearch("alpha", undefined, 0), /limit/);
    const nodeFs = require("node:fs/promises"), read = nodeFs.readFile;
    t.mock.method(nodeFs, "readFile", async (...args: any[]) => {
      if (String(args[0]).endsWith("alpha.md")) throw Object.assign(new Error("synthetic storage denied"), { code: "EACCES" });
      return read(...args);
    });
    await assert.rejects(service.semanticSearch("alpha"), /synthetic storage denied/);
    assert.equal(bridge.calls.length, calls);
  } finally { t.mock.restoreAll(); await rm(root, { recursive: true, force: true }); }
});

test("search marks outdated logical locations and excludes corrupt source maps", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(); await service.embedSources(quote.quoteId);
    const registry = await readSourceRegistry(root);
    const mapPath = ".editorlm/changed-locations.json";
    await writeFile(path.join(root, mapPath), JSON.stringify({ schemaVersion: 4, sourcePath: "sources/alpha.md", entries: [
      { sourceLocation: "section[new]", parsedTextLineStart: 1, parsedTextLineEnd: 1 },
    ] }));
    registry.sources["sources/alpha.md"]!.lastProcessed.locationMapPath = mapPath;
    await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify(registry));
    await reportFixtureSource(root, "sources/alpha.md");
    const calls = bridge.calls.length;
    const result = await service.semanticSearch("alpha new location", ["sources/alpha.md"]);
    assert.equal(result.status, "ok");
    assert.equal(result.results[0]?.stale, true);
    await writeFile(path.join(root, mapPath), "{broken");
    const corrupt = await service.semanticSearch("alpha corrupt map", ["sources/alpha.md"]);
    assert.equal(corrupt.status, "no_eligible_candidates");
    assert.deepEqual(corrupt.excludedSources, [{ sourcePath: "sources/alpha.md", reason: "not_ready" }]);
    assert.equal(bridge.calls.length, calls + 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("location changes refresh indexed metadata without buying an identical vector", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const source = "sources/alpha.md";
  try {
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([source])).quoteId);
    await service.semanticSearch("alpha location", [source]);
    const calls = bridge.calls.length;
    const registry = await readSourceRegistry(root), mapPath = ".editorlm/current-locations.json";
    await writeFile(path.join(root, mapPath), JSON.stringify({ schemaVersion: 4, sourcePath: source, entries: [
      { sourceLocation: "page[7]", pageNumber: 7, parsedTextLineStart: 1, parsedTextLineEnd: 1 },
    ] }));
    registry.sources[source]!.lastProcessed.locationMapPath = mapPath;
    await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify(registry));
    await reportFixtureSource(root, source);
    const stale = await service.semanticSearch("alpha location", [source]);
    assert.equal(stale.status, "ok");
    assert.equal(stale.results[0]?.stale, true);
    const quote = await service.quoteEmbedding([source]);
    assert.equal(quote.changedChunkCount, 0);
    assert.equal(quote.inputTokens, 0);
    const result = await service.embedSources(quote.quoteId);
    assert.equal(result.embeddedChunks, 0);
    assert.equal(result.reusedChunks, 1);
    const search = await service.semanticSearch("alpha location", [source]);
    assert.deepEqual(search.results[0]!.pages, [7]);
    assert.deepEqual(search.results[0]!.sourceLocations, ["page[7]"]);
    assert.equal(bridge.calls.length, calls, "location refresh and the cached query use no provider calls");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("new original bytes with identical normalized text require current provenance but reuse vector input", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const source = "sources/alpha.md";
  try {
    await updateRegisteredSource(root, source, "Alpha evidence passage.\n");
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([source])).quoteId);
    const previous = (await service.semanticSearch("alpha provenance", [source])).results[0]!;
    const calls = bridge.calls.length;
    await updateRegisteredSource(root, source, "Alpha evidence passage.\r\n");
    const current = (await loadEmbeddableSources(root, [source]))[0]!;
    assert.notEqual(current.sourceFingerprint, previous.sourceFingerprint, "original bytes are part of index provenance");
    assert.equal((await service.semanticSearch("alpha provenance", [source])).results[0]?.stale, true);
    const quote = await service.quoteEmbedding([source]);
    assert.equal(quote.changedChunkCount, 0);
    await service.embedSources(quote.quoteId);
    const result = (await service.semanticSearch("alpha provenance", [source])).results[0]!;
    assert.equal(result.sourceFingerprint, current.sourceFingerprint);
    assert.equal(bridge.calls.length, calls);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("lost reusable vectors require a new quote before additional provider use", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const source = "sources/alpha.md";
  try {
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([source])).quoteId);
    const quote = await service.quoteEmbedding([source]), calls = bridge.calls.length;
    assert.equal(quote.inputTokens, 0);
    const database = new DatabaseSync(path.join(root, ".editorlm/index.sqlite"));
    try { database.exec("DELETE FROM vector_inputs; DELETE FROM vectors"); }
    finally { database.close(); }
    await assert.rejects(service.embedSources(quote.quoteId), (error: unknown) => (error as { code?: string }).code === "requote_required");
    assert.equal(bridge.calls.length, calls);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("inserted chunks reuse later identical text despite shifted ordinals and refresh line positions", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const source = "sources/alpha.md";
  try {
    const original = Array.from({ length: 25 }, (_, i) => `Alpha paragraph ${i} ${"x".repeat(800)}`).join("\n\n");
    await updateRegisteredSource(root, source, original);
    await service.projectStatus();
    const oldChunks = chunkSource((await loadEmbeddableSources(root, [source]))[0]!);
    await service.embedSources((await service.quoteEmbedding([source])).quoteId);
    bridge.calls.length = 0;
    await updateRegisteredSource(root, source, `New preface ${"y".repeat(1700)}\n\n${original}`);
    const current = chunkSource((await loadEmbeddableSources(root, [source]))[0]!);
    const oldTexts = new Set(oldChunks.map(chunk => chunk.text));
    const newInputs = current.filter(chunk => !oldTexts.has(chunk.text));
    assert.equal(newInputs.length, 1);
    assert.equal(current.length, oldChunks.length + 1);
    const quote = await service.quoteEmbedding([source]);
    assert.equal(quote.changedChunkCount, 1);
    assert.equal(quote.reusedChunkCount, oldChunks.length);
    await service.embedSources(quote.quoteId);
    assert.deepEqual(bridge.calls.flatMap(call => call.chunks), newInputs.map(chunk => chunk.text));
    const store = new EmbeddingIndexStore(root);
    try {
      assert.deepEqual(store.allVectors([source]).sort((a, b) => a.ordinal - b.ordinal).map(chunk => [chunk.id, chunk.lineStart, chunk.sourceFingerprint]),
        current.map(chunk => [chunk.id, chunk.lineStart, chunk.sourceFingerprint]));
    } finally { store.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("an edit in a shared overlap recomputes both affected chunks and reuses the remainder", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const source = "sources/alpha.md";
  try {
    const paragraphs = Array.from({ length: 90 }, (_, i) => `Alpha paragraph ${String(i).padStart(3, "0")} ${"x".repeat(180)}`);
    await updateRegisteredSource(root, source, paragraphs.join("\n\n"));
    await service.projectStatus();
    const chunks = chunkSource((await loadEmbeddableSources(root, [source]))[0]!);
    await service.embedSources((await service.quoteEmbedding([source])).quoteId);
    const shared = paragraphs.find(text => chunks[0]!.text.includes(text) && chunks[1]!.text.includes(text))!;
    assert.ok(shared, "fixture must exercise actual overlap");
    bridge.calls.length = 0;
    await updateRegisteredSource(root, source, paragraphs.map(text => text === shared ? text.replace("xxx", "yyy") : text).join("\n\n"));
    const current = chunkSource((await loadEmbeddableSources(root, [source]))[0]!);
    const novel = current.filter(chunk => !chunks.some(old => old.text === chunk.text));
    assert.equal(novel.length, 2);
    const quote = await service.quoteEmbedding([source]);
    assert.equal(quote.changedChunkCount, 2);
    assert.equal(quote.reusedChunkCount, current.length - 2);
    await service.embedSources(quote.quoteId);
    assert.deepEqual(bridge.calls.flatMap(call => call.chunks), novel.map(chunk => chunk.text));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("source changes during a provider request cannot complete an obsolete embedding quote", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const source = "sources/alpha.md";
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding([source]), normalEmbed = bridge.embed.bind(bridge);
    bridge.embed = async (projectRoot, request) => {
      const result = await normalEmbed(projectRoot, request);
      await updateRegisteredSource(root, source, "Alpha replaced while the provider was working.");
      return result;
    };
    await assert.rejects(service.embedSources(quote.quoteId), (error: unknown) => (error as { code?: string }).code === "requote_required");
    const search = await service.semanticSearch("alpha", [source]);
    assert.equal(search.status, "no_eligible_candidates");
    assert.equal(search.excludedSources[0]!.reason, "not_indexed");
    const store = new EmbeddingIndexStore(root);
    try { assert.equal(store.loadQuote(quote.quoteId)!.status, "failed"); }
    finally { store.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a newer source waits for the old provider owner and then reuses its paid input receipt", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const source = "sources/alpha.md";
  try {
    await service.projectStatus();
    const oldQuote = await service.quoteEmbedding([source]), normalEmbed = bridge.embed.bind(bridge);
    let nextQuote: string | undefined;
    const newerBridge = new FakeBridge(), newer = new EditorLmEmbeddingService(root, newerBridge);
    bridge.embed = async (projectRoot, request) => {
      const result = await normalEmbed(projectRoot, request);
      // Same provider text and chunk id, but a newer original version. The
      // earlier implementation overwrote this newer occurrence on receipt.
      await updateRegisteredSource(root, source, "Alpha evidence passage.\n");
      nextQuote = (await newer.quoteEmbedding([source])).quoteId;
      await assert.rejects(newer.embedSources(nextQuote), (error: any) => error.code === "embedding_in_progress");
      assert.equal(newerBridge.calls.length, 0);
      return result;
    };
    await assert.rejects(service.embedSources(oldQuote.quoteId), (error: unknown) => (error as { code?: string }).code === "requote_required");
    bridge.embed = normalEmbed;
    const store = new EmbeddingIndexStore(root);
    try {
      assert.deepEqual(store.allVectors([source]), [], "late results cannot publish obsolete evidence metadata");
      assert.equal(store.completedJobSummary(oldQuote.quoteId).chunks, 1, "charged response remains durably accounted for");
    } finally { store.close(); }
    await newer.embedSources(nextQuote!);
    assert.equal(newerBridge.calls.length, 0, "new version reuses the paid input after the old owner releases it");
    assert.equal((await service.semanticSearch("alpha after concurrent publication", [source])).status, "ok");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("manual and maintained embedding share one owner and conflicting multi-source quotes acquire nothing", async () => {
  for (const maintained of [false, true]) {
    const root = await createProject(), source = "sources/alpha.md", other = "sources/beta.md";
    const bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
    const competitor = new EditorLmEmbeddingService(root, bridge);
    let release!: () => void, entered!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    let running: Promise<unknown> | undefined;
    try {
      await service.projectStatus();
      await approveMaintainedEmbedding(root, source);
      const quote = await service.quoteEmbedding([source]);
      const competing = await service.quoteEmbedding([other, source]);
      const priorOther = (await readSourceRegistry(root)).sources[other]!;
      const actual = bridge.embed.bind(bridge);
      bridge.embed = async (project, request) => {
        const result = await actual(project, request);
        entered(); await waiting;
        return result;
      };
      running = maintained ? service.maintainSourceEmbedding(source) : service.embedSources(quote.quoteId);
      await started;
      await assert.rejects(competitor.embedSources(competing.quoteId), (error: any) => error.code === "embedding_in_progress");
      assert.equal((await competitor.maintainSourceEmbedding(source)).status, "skipped");
      const during = await readSourceRegistry(root);
      assert.ok(during.sources[source]!.activeOperations.embedding);
      assert.deepEqual(during.sources[other], priorOther, "failed acquisition cannot publish ownership or processing for part of a quote");
      assert.equal(bridge.calls.length, 1);
      release(); await running;
      bridge.embed = actual;
      await competitor.embedSources(competing.quoteId);
      assert.equal(bridge.calls.length, 2, "only the second source requires another provider batch");
      assert.deepEqual(bridge.calls[1]!.chunks, ["Beta evidence passage."]);
      for (const record of Object.values((await readSourceRegistry(root)).sources)) assert.equal(record.activeOperations, undefined);
    } finally { release(); await running?.catch(() => undefined); await rm(root, { recursive: true, force: true }); }
  }
});

for (const [failureCode, expectedNote] of [
  ["allowance_exhausted", "Waiting for budget."],
  ["entitlement_required", "Waiting for an active EditorLM plan. Open My Account to request an extension."],
]) test(`manual provider ${failureCode} rejection releases all owners and remains pending for a retry`, async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(["sources/alpha.md", "sources/beta.md"]);
    const actual = bridge.embed.bind(bridge);
    bridge.embed = async () => { throw new EmbeddingBridgeError(failureCode!, "Provider access changed after quote"); };
    await assert.rejects(service.embedSources(quote.quoteId), (error: any) => error.code === failureCode);
    for (const record of Object.values((await readSourceRegistry(root)).sources)) {
      assert.equal(record.activeOperations, undefined);
      const domain = record.versions[record.currentVersion].domains.embedding;
      assert.equal(domain.status, "pending");
      assert.ok(domain.note.startsWith(expectedNote + "\n"));
      assert.equal(readEmbeddingFailure(domain.note)!.code, failureCode);
      assert.equal(readEmbeddingFailure(domain.note)!.stage, "gateway_request");
    }
    bridge.embed = actual;
    await service.embedSources(quote.quoteId);
    assert.equal(bridge.calls.length, 1);
    for (const record of Object.values((await readSourceRegistry(root)).sources)) {
      assert.equal(record.activeOperations, undefined);
      assert.equal(record.versions[record.currentVersion].domains.embedding.status, "finished");
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("semantic search remains successful and caches results when usage recording cannot write", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();const quote = await service.quoteEmbedding();await service.embedSources(quote.quoteId);
    await mkdir(path.join(root, ".editorlm", "query-usage.jsonl"));
    const results = await service.semanticSearch("alpha private search");
    assert.equal(results.results[0].sourcePath, "sources/alpha.md");
    const count = bridge.calls.length;
    assert.deepEqual(await service.semanticSearch("alpha private search"), results);
    assert.equal(bridge.calls.length, count, "Recording failure does not cause another provider request");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("query recovery records one original request, failed requests add nothing and cached retry stays free of new records", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();const quote = await service.quoteEmbedding();await service.embedSources(quote.quoteId);
    const original = bridge.embed.bind(bridge);let attempts = 0;
    bridge.embed = async (project, request) => {
      attempts++;
      if (attempts === 1) throw Error("temporary failure");
      if (!request.recoveryOfRequestId) throw new EmbeddingBridgeError("request_already_completed", "Lost response");
      return original(project, request);
    };
    const file = path.join(root, ".editorlm", "query-usage.jsonl");
    await assert.rejects(service.semanticSearch("alpha private recovery"), /temporary failure/);
    await assert.rejects(readFile(file), { code: "ENOENT" });
    const results = await service.semanticSearch("alpha private recovery");
    assert.equal(results.results[0].sourcePath, "sources/alpha.md");
    const record = JSON.parse((await readFile(file, "utf8")).trim());
    assert.equal(record.tokens, 10); assert.match(record.request, /^[0-9a-f]{64}$/);
    await service.semanticSearch("alpha private recovery");
    assert.equal((await readFile(file, "utf8")).trim().split("\n").length, 1);
    const summary = collectUsage({ projectRoot: root, codexRoots: [], claudeRoots: [], timeZone: "UTC" });
    assert.equal(summary.totals[0].total, 30);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("local checkpoints preserve unknown usage without inventing a zero measurement", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  bridge.embed = async (_root, request) => ({ embeddings: request.chunks.map(() => [1, 0]), usage: { totalTokens: null, basis: "unknown", chargedTokens: 0 } });
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding();
    const result = await service.embedSources(quote.quoteId);
    assert.equal(result.totalTokens, null);
    assert.equal(result.chargedTokens, 0);
    const store = new EmbeddingIndexStore(root);
    try {
      assert.equal(store.loadJobBatch(quote.quoteId, 0)?.usageBasis, "unknown");
      assert.equal(store.completedJobSummary(quote.quoteId).actualTokens, null);
      assert.equal(store.allVectors().length, 2);
    } finally { store.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("corpus-map mentions do not determine text usability or source completion", async () => {
  const root = await createProject(false);
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await writeFile(
      path.join(root, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md"),
      "# Corpus Map\n\n- sources/alpha.md\n",
    );

    const status = await service.projectStatus();
    assert.equal(status.registeredSources, 2);
    assert.equal(status.processedSources, 0, "map presence is not completion");
    assert.equal(status.corpusMappedSources, 1, "status reads the generated map without an implicit migration refresh");
    assert.equal(status.sourceProcessingComplete, false);
    assert.equal(status.embeddableSources, 2, "published text is usable independently of summaries and map mentions");
    assert.equal(status.embedding.indexedSources, 0);
    assert.equal(status.embedding.indexedChunks, 0);
    assert.equal((await service.quoteEmbedding(["sources/alpha.md"])).changedChunkCount, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("default embedding includes all usable sources in an incomplete corpus and grows incrementally", async () => {
  const root = await createProject(false);
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const corpusMapPath = path.join(root, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md");
  try {
    await reportFixtureSource(root, "sources/alpha.md");

    let status = await service.projectStatus();
    assert.equal(status.registeredSources, 2);
    assert.equal(status.corpusMappedSources, 2);
    assert.equal(status.sourceProcessingComplete, false);
    assert.equal(status.embeddableSources, 2);
    const all = await service.quoteEmbedding();
    assert.deepEqual(all.sourcePaths, ["sources/alpha.md", "sources/beta.md"]);
    assert.deepEqual(all.excludedSources, []);
    assert.equal((await service.quoteEmbedding(["sources/beta.md"])).changedChunkCount, 1);

    const firstQuote = await service.quoteEmbedding(["sources/alpha.md"]);
    assert.equal(firstQuote.changedChunkCount, 1);
    await service.embedSources(firstQuote.quoteId);
    assert.equal(bridge.calls.length, 1);
    const partialResults = await service.semanticSearch("alpha evidence", ["sources/alpha.md"], 2);
    assert.equal(partialResults.results[0]?.sourcePath, "sources/alpha.md");
    assert.equal(bridge.calls.length, 2);

    await reportFixtureSource(root, "sources/beta.md");
    status = await service.projectStatus();
    assert.equal(status.corpusMappedSources, 2);
    assert.equal(status.sourceProcessingComplete, true);
    assert.equal(status.embeddableSources, 2);
    const expandedQuote = await service.quoteEmbedding(["sources/alpha.md", "sources/beta.md"]);
    assert.equal(expandedQuote.changedChunkCount, 1);
    assert.equal(expandedQuote.reusedChunkCount, 1);
    await service.embedSources(expandedQuote.quoteId);
    assert.equal(bridge.calls.length, 3, "only the newly processed source is sent for embedding");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 8 semantic retrieval returns exact ordered page provenance", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    const processedDirectory = path.join(root, ".editorlm", "processed", "alpha");
    await mkdir(processedDirectory, { recursive: true });
    await writeFile(path.join(processedDirectory, "parsed-text.txt"), "Alpha begins on page one.\n\nAlpha continues on page two.\n", "utf8");
    await writeFile(path.join(processedDirectory, "location-map.json"), JSON.stringify({
      schemaVersion: 3,
      sourcePath: "sources/alpha.md",
      entries: [
        { sourcePath: "sources/alpha.md", pageNumber: 1, sourceLocation: "page[1]", parsedTextLineStart: 1, parsedTextLineEnd: 1 },
        { sourcePath: "sources/alpha.md", pageNumber: 2, sourceLocation: "page[2]", parsedTextLineStart: 3, parsedTextLineEnd: 3 },
      ],
    }, null, 2), "utf8");
    const registryPath = path.join(root, ".editorlm", "state", "source-registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as {
      sources: Record<string, { lastProcessed: Record<string, unknown> }>;
    };
    Object.assign(registry.sources["sources/alpha.md"]!.lastProcessed, {
      parsedTextPath: ".editorlm/processed/alpha/parsed-text.txt",
      locationMapPath: ".editorlm/processed/alpha/location-map.json",
    });
    await writeFile(registryPath, JSON.stringify(registry, null, 2), "utf8");

    await reportFixtureSource(root, "sources/alpha.md");
    await service.projectStatus();
    const quote = await service.quoteEmbedding(["sources/alpha.md"]);
    await service.embedSources(quote.quoteId);
    const result = (await service.semanticSearch("alpha", ["sources/alpha.md"], 1)).results[0];
    assert.equal(result?.pageStart, 1);
    assert.equal(result?.pageEnd, 1);
    assert.deepEqual(result?.pages, [1]);
    assert.deepEqual(result?.pageSpans, [
      { pageNumber: 1, lineStart: 1, lineEnd: 1 },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("project status and quotes use the same trimmed-text readiness validation", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await updateRegisteredSource(root, "sources/alpha.md", "  \n\t\n");
    const status = await service.projectStatus();
    assert.equal(status.corpusMappedSources, 2);
    assert.equal(status.embeddableSources, 1);
    await assert.rejects(
      () => service.quoteEmbedding(["sources/alpha.md"]),
      /no readable text|version changed|Location map|location map/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("project status and quotes use the same parsed location-map validation", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    const processedDirectory = path.join(root, ".editorlm", "processed", "alpha");
    await mkdir(processedDirectory, { recursive: true });
    await writeFile(path.join(processedDirectory, "parsed-text.txt"), "Parsed alpha evidence.\n", "utf8");
    await writeFile(path.join(processedDirectory, "location-map.json"), "{not valid json", "utf8");
    const registryPath = path.join(root, ".editorlm", "state", "source-registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as {
      sources: Record<string, { lastProcessed: Record<string, unknown> }>;
    };
    Object.assign(registry.sources["sources/alpha.md"]!.lastProcessed, {
      parsedTextPath: ".editorlm/processed/alpha/parsed-text.txt",
      locationMapPath: ".editorlm/processed/alpha/location-map.json",
    });
    await writeFile(registryPath, JSON.stringify(registry, null, 2), "utf8");

    const status = await service.projectStatus();
    assert.equal(status.corpusMappedSources, 2);
    assert.equal(status.embeddableSources, 1);
    await assert.rejects(() => service.quoteEmbedding(["sources/alpha.md"]), /no readable text|version changed|Location map|location map/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("readiness uses content versions and publication state rather than metadata-only cache", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const registryPath = path.join(root, ".editorlm", "state", "source-registry.json");
  const processedDirectory = path.join(root, ".editorlm", "processed", "alpha");
  const parsedTextPath = path.join(processedDirectory, "parsed-text.txt");
  const locationMapPath = path.join(processedDirectory, "location-map.json");
  try {
    assert.equal((await service.projectStatus()).embeddableSources, 2);

    const sourcePath = path.join(root, "sources", "alpha.md");
    await writeFile(sourcePath, "Alpha changed without registry reconciliation.", "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "the original source stat invalidates readiness");
    await updateRegisteredSource(root, "sources/alpha.md", "Alpha reconciled evidence.");
    assert.equal((await service.projectStatus()).embeddableSources, 2, "updated registry metadata restores readiness");

    let registry = JSON.parse(await readFile(registryPath, "utf8")) as {
      sources: Record<string, { lastProcessed: Record<string, unknown>; lastAttempt: Record<string, unknown> }>;
    };
    registry.sources["sources/alpha.md"]!.lastAttempt = { outcome: "failed" };
    await writeFile(registryPath, JSON.stringify(registry, null, 2), "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 2, "a failed later attempt does not revoke a valid committed text publication");

    await mkdir(processedDirectory, { recursive: true });
    await writeFile(parsedTextPath, "Parsed alpha evidence.\n", "utf8");
    await writeFile(locationMapPath, JSON.stringify({ schemaVersion: 1, entries: [] }), "utf8");
    registry = JSON.parse(await readFile(registryPath, "utf8")) as typeof registry;
    registry.sources["sources/alpha.md"]!.lastAttempt = { outcome: "processed" };
    Object.assign(registry.sources["sources/alpha.md"]!.lastProcessed, {
      parsedTextPath: ".editorlm/processed/alpha/parsed-text.txt",
      locationMapPath: ".editorlm/processed/alpha/location-map.json",
    });
    await writeFile(registryPath, JSON.stringify(registry, null, 2), "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "new paths alone cannot establish a published version");
    await reportFixtureSource(root, "sources/alpha.md");
    assert.equal((await service.projectStatus()).embeddableSources, 2);

    await writeFile(locationMapPath, "{invalid location map", "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "the location-map stat invalidates readiness");
    await writeFile(locationMapPath, JSON.stringify({ schemaVersion: 1, entries: [] }), "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "repair requires a fresh completion report");
    await reportFixtureSource(root, "sources/alpha.md");
    assert.equal((await service.projectStatus()).embeddableSources, 2);

    await writeFile(parsedTextPath, "  \n\t\n", "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "the canonical-text stat invalidates readiness");
    await assert.rejects(
      () => service.quoteEmbedding(["sources/alpha.md"]),
      /no readable text|version changed|Location map|location map/,
      "quote creation remains authoritative and does not trust the status cache",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("registered code sources are directly embeddable after Source Processing", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    const relativePath = "sources/analysis.py";
    const target = path.join(root, "sources", "analysis.py");
    await writeFile(target, "def evidence():\n    return 'alpha'\n", "utf8");
    const registryPath = path.join(root, ".editorlm/state/source-registry.json");
    const registry = await readSourceRegistry(root);
    delete registry.sources["sources/alpha.md"];
    await writeFile(registryPath, JSON.stringify(registry));
    await processBasicTextSource(root, relativePath);
    await reportFixtureSource(root, relativePath);

    const status = await service.projectStatus();
    assert.equal(status.embeddableSources, 2);
    const quote = await service.quoteEmbedding([relativePath]);
    assert.equal(quote.sourcePaths[0], relativePath);
    assert.equal(quote.changedChunkCount, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 8 retries keep a stable request ID and use one EditorLM-funded recovery after a lost completed response", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(["sources/alpha.md"]);
    const originalEmbed = bridge.embed.bind(bridge);
    let attempt = 0;
    bridge.embed = async (projectRoot, request) => {
      attempt += 1;
      bridge.calls.push(request);
      if (attempt === 1) throw new Error("temporary local connection loss");
      if (attempt === 2) throw new EmbeddingBridgeError("request_already_completed", "The original response was lost.");
      return originalEmbed(projectRoot, request);
    };
    await assert.rejects(() => service.embedSources(quote.quoteId), /temporary local connection loss/);
    const firstRequestId = bridge.calls[0]?.requestId;
    const completed = await service.embedSources(quote.quoteId);
    assert.equal(completed.embeddedChunks, 1);
    assert.equal(bridge.calls[1]?.requestId, firstRequestId);
    assert.equal(bridge.calls[2]?.recoveryOfRequestId, firstRequestId);
    assert.notEqual(bridge.calls[2]?.requestId, firstRequestId);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 8 checkpoints each successful batch before a later local interruption", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  bridge.snapshot.allowanceTokens = 1_000_000;
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    const longText = Array.from({ length: 40 }, (_, index) => `Alpha paragraph ${index} ${"x".repeat(5_900)}`).join("\n\n");
    await updateRegisteredSource(root, "sources/alpha.md", longText);
    await service.projectStatus();
    const quote = await service.quoteEmbedding(["sources/alpha.md"]);
    assert.ok(quote.changedChunkCount > 32);

    const normalEmbed = bridge.embed.bind(bridge);
    let attempt = 0;
    bridge.embed = async (projectRoot, request) => {
      attempt += 1;
      if (attempt === 2) {
        bridge.calls.push(request);
        throw new Error("simulated interruption after the first durable batch");
      }
      return normalEmbed(projectRoot, request);
    };
    await assert.rejects(() => service.embedSources(quote.quoteId), /simulated interruption/);
    const firstRequestId = bridge.calls[0]?.requestId;
    const interruptedStore = new EmbeddingIndexStore(root);
    try {
      assert.equal(interruptedStore.counts().chunks, 0, "paid input checkpoints are not published as evidence before completion");
      const savedChunks = interruptedStore.loadQuote(quote.quoteId)!.chunks;
      const paidInputs = new Set(bridge.calls[0]!.chunks);
      assert.equal(savedChunks.filter(chunk => interruptedStore.reusableVectorForChunk(chunk)).length,
        savedChunks.filter(chunk => paidInputs.has(chunk.text)).length);
      assert.ok(bridge.calls[0]!.chunks.length <= 16);
    } finally {
      interruptedStore.close();
    }

    const completed = await service.embedSources(quote.quoteId);
    assert.ok(completed.embeddedChunks <= quote.changedChunkCount);
    assert.equal(completed.embeddedChunks + completed.reusedChunks, quote.chunkCount);
    assert.ok(bridge.calls.every(call => call.chunks.length <= 16 && call.chunks.reduce((sum, text) => sum + text.length, 0) <= 24_000));
    assert.equal(bridge.calls.filter((call) => call.requestId === firstRequestId).length, 1, "the durable first batch is not submitted again");
    const completedStore = new EmbeddingIndexStore(root);
    try {
      assert.equal(completedStore.counts().chunks, quote.chunkCount);
    } finally {
      completedStore.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("embedding preserves canonical line numbers and invalidates line-shifting whitespace edits", async () => {
  const root = await createProject();
  try {
    const source = "sources/alpha.md";
    await updateRegisteredSource(root, source, "\r\n\r\nAlpha evidence.\r\n\r\nBeta evidence.\r\n");
    const first = (await loadEmbeddableSources(root, [source]))[0]!;
    assert.equal(first.text, "\n\nAlpha evidence.\n\nBeta evidence.\n");
    const chunk = chunkSource(first)[0]!;
    assert.equal(chunk.lineStart, 3);
    assert.equal(chunk.lineEnd, 5);
    const read = await readSourceText(root, source, {line_start: chunk.lineStart, line_end: chunk.lineEnd, numbered: false});
    assert.equal(read.lines[0]!.text, "Alpha evidence.");
    assert.equal(read.lines.at(-1)!.text, "Beta evidence.");
    await updateRegisteredSource(root, source, "\n\n\nAlpha evidence.\n\nBeta evidence.\n");
    const second = (await loadEmbeddableSources(root, [source]))[0]!;
    assert.notEqual(second.sourceFingerprint, first.sourceFingerprint);
    assert.equal(chunkSource(second)[0]!.lineStart, 4);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("embedding status neither creates an absent index nor mutates an existing one", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const index = path.join(root, ".editorlm/index.sqlite");
  try {
    assert.equal((await service.embeddingStatus()).indexedSources, 0);
    await assert.rejects(stat(index), (error: any) => error.code === "ENOENT");
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding(["sources/alpha.md"])).quoteId);
    const before = await readFile(index);
    const calls = bridge.calls.length;
    assert.equal((await service.embeddingStatus()).indexedSources, 1);
    assert.deepEqual(await readFile(index), before);
    assert.equal(bridge.calls.length, calls);
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-"));
    await rm(root, { recursive: true, force: true });
  }
});

test("embedding status counts only selected paths and isolates stale sources without reindexing", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const first = "sources/alpha.md", other = "sources/beta.md", nested = "sources/מסמכים/פרק.md";
  const check = async (scope: string[] | undefined, sources: number, chunks: number, stale: string[]) => {
    const status = await service.embeddingStatus(scope);
    assert.equal(status.indexedSources, sources);
    assert.equal(status.indexedChunks, chunks);
    assert.deepEqual(status.staleSources, stale);
  };
  try {
    await mkdir(path.dirname(path.join(root, nested)), { recursive: true });
    await updateRegisteredSource(root, nested, "נספח בדיקה בעברית.");
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([first, nested])).quoteId);
    const index = path.join(root, ".editorlm/index.sqlite");
    const before = await readFile(index), calls = bridge.calls.length;
    await check([nested, nested], 1, 1, []);
    await check([nested.replaceAll("/", "\\")], 1, 1, []);
    await check([other], 0, 0, []);
    await check([], 0, 0, []);
    await check(undefined, 2, 2, []);
    await writeFile(path.join(root, first), "This edit is not yet indexed.");
    await check([nested], 1, 1, []);
    await check([first], 1, 1, [first]);
    await check([other, first, nested], 2, 2, [first]);
    await check(undefined, 2, 2, [first]);
    await assert.rejects(() => service.embeddingStatus(["../outside.md"]), /relative paths/);
    assert.equal(bridge.calls.length, calls);
    assert.deepEqual(await readFile(index), before);
    const scoped = await service.semanticSearch("נספח", [nested.replaceAll("/", "\\")]);
    assert.deepEqual(scoped.searchedSourcePaths, [nested]);
    assert.equal(scoped.results[0]?.sourcePath, nested);
    const db = new DatabaseSync(index);
    try {
      db.prepare("DELETE FROM vectors WHERE chunk_id IN (SELECT chunk_id FROM chunks WHERE source_path=?)").run(nested);
    } finally { db.close(); }
    await check([nested], 1, 0, [nested]);
    await check([first], 1, 1, [first]);
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-service-"));
    await rm(root, { recursive: true, force: true });
  }
});

test("renames and restores retain indexed occurrences, cached queries and paid vectors under the same identity", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const source = "sources/alpha.md", moved = "sources/renamed.md", restored = "sources/restored.md";
  try {
    const original = await readFile(path.join(root, source));
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([source])).quoteId);
    await service.semanticSearch("alpha", [source]);
    const calls = bridge.calls.length;
    const first = new EmbeddingIndexStore(root);
    const previous = first.allVectors([source]); first.close();
    await rename(path.join(root, source), path.join(root, moved));
    await processExistingBasicTextSources(root);
    const movedStore = new EmbeddingIndexStore(root);
    const after = movedStore.allVectors([moved]);
    assert.deepEqual(after.map(item => [item.id, item.vector, item.sourceFingerprint, item.sourceRevision]), previous.map(item => [item.id, item.vector, item.sourceFingerprint, item.sourceRevision]));
    assert.equal(movedStore.allVectors([source]).length, 0);
    // Emulate interruption after registry publication and before index metadata publication.
    movedStore.relocateSource(after[0]!.sourceRevision, source); movedStore.close();
    const search = await service.semanticSearch("alpha", [moved]);
    assert.equal(search.results[0]?.sourcePath, moved);
    assert.deepEqual(search.results[0]?.sourceRevision, previous[0]!.sourceRevision);
    assert.equal((await service.quoteEmbedding([moved])).changedChunkCount, 0);
    assert.deepEqual((await service.embeddingStatus()).staleSources, []);
    assert.equal((await service.embeddingStatus([source])).indexedChunks, 0);
    assert.equal((await service.embeddingStatus([moved])).indexedChunks, 1);
    assert.equal(bridge.calls.length, calls, "neither rename nor retry should call the provider");
    const readOnly = new EmbeddingIndexStore(root);
    try { assert.equal(readOnly.indexedSources()[0]!.sourcePath, source, "search and status must not repair persisted index paths"); }
    finally { readOnly.close(); }
    await processExistingBasicTextSources(root);
    const refreshed = new EmbeddingIndexStore(root);
    try { assert.equal(refreshed.indexedSources()[0]!.sourcePath, moved, "explicit registration retry publishes the current path"); }
    finally { refreshed.close(); }
    await rm(path.join(root, moved));
    await processExistingBasicTextSources(root);
    assert.equal((await service.semanticSearch("alpha", [moved])).status, "no_eligible_candidates");
    await writeFile(path.join(root, restored), original);
    await processExistingBasicTextSources(root);
    assert.equal((await service.semanticSearch("alpha", [restored])).status, "no_eligible_candidates");
    await service.embedSources((await service.quoteEmbedding([restored])).quoteId);
    const restoredSearch = await service.semanticSearch("alpha", [restored]);
    assert.equal(restoredSearch.results[0]?.sourcePath, restored);
    assert.deepEqual(restoredSearch.results[0]?.sourceRevision, previous[0]!.sourceRevision);
    assert.equal(bridge.calls.length, calls);
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-"));
    await rm(root, { recursive: true, force: true });
  }
});

test("a separate identical copy needs its own indexed occurrence and changed versions cannot reuse stale search locations", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const original = "sources/alpha.md", copy = "sources/alpha-copy.md";
  try {
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([original])).quoteId);
    await service.semanticSearch("alpha", [original]);
    const paidCalls = bridge.calls.length;
    await writeFile(path.join(root, copy), await readFile(path.join(root, original)));
    await processBasicTextSource(root, copy);
    const registry = await readSourceRegistry(root);
    assert.notEqual(registry.sources[copy]!.sourceId, registry.sources[original]!.sourceId);
    assert.equal((await service.semanticSearch("alpha", [copy])).status, "no_eligible_candidates");
    const quote = await service.quoteEmbedding([copy]);
    assert.equal(quote.changedChunkCount, 0);
    await service.embedSources(quote.quoteId);
    const result = await service.semanticSearch("alpha", [copy]);
    assert.equal(result.results[0]?.sourcePath, copy);
    assert.deepEqual(result.results[0]?.sourceRevision, sourceRevision(registry.sources[copy] as any));
    const store = new EmbeddingIndexStore(root);
    try {
      assert.equal(store.indexedSources().length, 2);
      assert.notEqual(store.allVectors([original])[0]!.id, store.allVectors([copy])[0]!.id);
    } finally { store.close(); }
    assert.equal(bridge.calls.length, paidCalls, "a newly approved copy reuses exact paid vector inputs");
    await writeFile(path.join(root, copy), "Entirely changed content");
    await processBasicTextSource(root, copy);
    assert.equal((await service.semanticSearch("alpha", [copy])).results[0]?.stale, true);
    assert.equal(bridge.calls.length, paidCalls);
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-"));
    await rm(root, { recursive: true, force: true });
  }
});

test("ambiguous restoration exposes neither candidate's indexed evidence until an explicit identity decision", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const source = "sources/alpha.md", copy = "sources/alpha-copy.md", restored = "sources/restored.md";
  try {
    await writeFile(path.join(root, copy), await readFile(path.join(root, source)));
    await processBasicTextSource(root, copy);
    const registry = await readSourceRegistry(root);
    const selectedId = registry.sources[source]!.sourceId, otherId = registry.sources[copy]!.sourceId;
    assert.notEqual(selectedId, otherId);
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([source, copy])).quoteId);
    await service.semanticSearch("alpha", [source, copy]);
    const paidCalls = bridge.calls.length;
    await rename(path.join(root, source), path.join(root, restored));
    await rm(path.join(root, copy));
    await processExistingBasicTextSources(root);
    const pending = await readSourceRegistry(root);
    assert.equal(pending.sources[restored], undefined);
    const search = await service.semanticSearch("alpha", [restored]);
    assert.equal(search.status, "no_eligible_candidates");
    assert.equal(search.results.length, 0);
    assert.equal(bridge.calls.length, paidCalls, "An unresolved identity must not trigger a paid query.");
    const managed = new ManagedToolService(root, async () => {});
    const status: any = (await managed.sourceProcessingStatus(restored, { detail: "record" })).sources[0];
    await managed.updateSourceRecord(restored, undefined, { identityResolution: {
      inquiryRevision: status.identityInquiry.revision, selectedSourceId: selectedId,
      requestQuote: "This restored file is the original alpha source, not its separate copy.",
    } });
    const result = await service.semanticSearch("alpha", [restored]);
    assert.ok(result.results.length > 0);
    assert.ok(result.results.every(item => item.sourcePath === restored && item.sourceRevision?.sourceId === selectedId));
    assert.equal((await service.semanticSearch("alpha", [copy])).status, "no_eligible_candidates");
    assert.equal((await readSourceRegistry(root)).deletedSources[otherId]!.record.sourceId, otherId);
    assert.equal(bridge.calls.length, paidCalls, "The selected identity reuses its existing vectors and cached query.");
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-"));
    await rm(root, { recursive: true, force: true });
  }
});

async function createProject(completed = true): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-service-"));
  await mkdir(path.join(root, ".editorlm", "state"), { recursive: true });
  await mkdir(path.join(root, ".editorlm", "knowledge", "corpus"), { recursive: true });
  await mkdir(path.join(root, "sources"), { recursive: true });
  await writeFile(path.join(root, "AGENTS.md"), "EditorLM\n");
  await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2 });
  await writeFile(path.join(root, ".editorlm", "PROJECT_MAP.md"), "# Project Map\n");
  await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify({ schemaVersion: 2, sources: {}, deletedSources: {}, approvals: {}, unresolvedIdentities: {} }));
  for (const [relative, text] of [["sources/alpha.md", "Alpha evidence passage."], ["sources/beta.md", "Beta evidence passage."]] as const) {
    await writeFile(path.join(root, relative), text);
    await processBasicTextSource(root, relative);
    if (completed) await reportFixtureSource(root, relative);
  }
  return root;
}

async function updateRegisteredSource(root: string, relative: string, text: string): Promise<void> {
  const target = path.join(root, ...relative.split("/"));
  await writeFile(target, text);
  await processBasicTextSource(root, relative);
  if (text.trim()) await reportFixtureSource(root, relative);
}

async function reportFixtureSource(root: string, relative: string): Promise<void> {
  const registry = await readSourceRegistry(root);
  const record = registry.sources[relative]!;
  const version = await currentSourceVersion(root, relative, record);
  record.sourceSha256 = version.sourceSha256;
  record.lastProcessed.sourceSha256 = version.sourceSha256;
  record.lastProcessed.canonicalTextSha256 = version.canonicalTextSha256;
  if (record.lastProcessed.locationMapPath) {
    const target = path.join(root, record.lastProcessed.locationMapPath);
    const map = JSON.parse(await readFile(target, 'utf8'));
    if (map.sourcePath !== relative || map.sourceSha256 !== version.sourceSha256 || map.canonicalTextSha256 !== version.canonicalTextSha256) {
      Object.assign(map, { sourcePath: relative, sourceSha256: version.sourceSha256, canonicalTextSha256: version.canonicalTextSha256 });
      await writeFile(target, JSON.stringify(map));
    }
    record.lastProcessed.locationMapSha256 = await fileSha256(target);
  }
  publishFixtureCoverage(record);
  record.lastProcessed.coverage.adapter = coverageAdapter(record.format);
  await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify(registry));
  await mkdir(path.join(root, "work"), { recursive: true });
  await updateSourceNavigation(root, relative, version, { description: "Fixture source", complete: true });
}

test("both MCP status services expose physical NFC collisions, including scoped requests", async (t) => {
  const root = await createProject();
  try {
    const nfc = "sources/é.md", nfd = nfc.normalize("NFD");
    await writeFile(path.join(root, nfc), "first physical file");
    await writeFile(path.join(root, nfd), "second physical file");
    const names = await readdir(path.join(root, "sources"));
    if (!names.includes("é.md") || !names.includes("é.md".normalize("NFD"))) {
      t.skip("Filesystem cannot store distinct NFC/NFD spellings"); return;
    }
    const managed = new ManagedToolService(root, async () => {});
    const service = new EditorLmEmbeddingService(root, new FakeBridge());
    const project = await service.projectStatus();
    assert.equal(project.sourceProcessingComplete, false, "unregistered collisions prevent an all-complete claim");
    assert.equal(project.pathCollisions.length, 1);
    const collision = project.pathCollisions[0]!;
    assert.equal(collision.state, "path_collision");
    assert.deepEqual(collision.physicalPaths.sort(), [nfc, nfd].sort());
    assert.match(collision.nextAction, /user.*rename/i);
    for (const scope of [undefined, nfc, nfd]) {
      const status = await managed.sourceProcessingStatus(scope);
      assert.deepEqual(status.sources.filter(item => item.path === nfc), [collision]);
    }
    assert.equal((await managed.sourceProcessingStatus("sources/alpha.md")).sources.some(item => item.state === "path_collision"), false);
    await rename(path.join(root, nfd), path.join(root, "sources/renamed.md"));
    assert.deepEqual((await service.projectStatus()).pathCollisions, []);
    assert.equal((await managed.sourceProcessingStatus(nfc)).sources[0]!.state, "automatic_processing_pending");
  } finally { await rm(root, {recursive: true, force: true}); }
});


for(const storageLimit of [false,true]) test(`a renewed quote reuses an unsettled identical request and its funded recovery${storageLimit?" while storage is full":""}`, async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  let storage="available";
  const service = new EditorLmEmbeddingService(root, bridge,()=>({state:storage}));
  try {
    await service.projectStatus();
    const firstQuote = await service.quoteEmbedding(["sources/alpha.md"]);
    const actual = bridge.embed.bind(bridge);
    let attempts = 0;
    bridge.embed = async (projectRoot, request) => {
      attempts++;
      if (attempts <= 2) {
        bridge.calls.push(request);
        if (attempts === 1) throw new Error("lost completed response");
        throw new EmbeddingBridgeError("request_already_completed", "The original request was billed.");
      }
      return actual(projectRoot, request);
    };
    await assert.rejects(service.embedSources(firstQuote.quoteId), /lost completed response/);
    if(storageLimit)storage="full";
    const index = new EmbeddingIndexStore(root);
    try {
      const saved = index.loadQuote(firstQuote.quoteId)!;
      assert.equal(index.findUnsettledBatch(saved.chunks)?.requestId, bridge.calls[0]!.requestId);
      assert.equal(index.findUnsettledBatch(saved.chunks.map(chunk => ({ ...chunk, text: chunk.text + " changed" }))), undefined);
      assert.equal(index.findUnsettledBatch([...saved.chunks, ...saved.chunks]), undefined);
    } finally { index.close(); }
    const renewed = await service.quoteEmbedding(["sources/alpha.md"]);
    assert.notEqual(renewed.quoteId, firstQuote.quoteId);
    const result = await service.embedSources(renewed.quoteId);
    assert.equal(bridge.calls[1]!.requestId, bridge.calls[0]!.requestId);
    assert.equal(bridge.calls[2]!.recoveryOfRequestId, bridge.calls[0]!.requestId);
    assert.deepEqual(bridge.calls[1]!.chunks, bridge.calls[0]!.chunks);
    assert.equal(result.chargedTokens, 0);
    assert.equal(result.embeddedChunks, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});


async function approveMaintainedEmbedding(root: string, source: string) {
  const registry = await readSourceRegistry(root), record = registry.sources[source]!;
  registry.approvals["maintain-embedding"] = { sourceId: record.sourceId, domains: ["embedding"], scope: { kind: "whole_source" },
    maintainOnUpdate: true, approvedAt: "2026-09-19T12:00:00Z", requestQuote: "Keep this source embedded after updates." };
  record.maintenance.approvalRefs.embedding = ["maintain-embedding"];
  await saveSourceRegistry(root, registry);
}

test("automatic maintenance indexes pending reviews, refreshes corrections, and resumes new sources without approvals", async () => {
  const { SourceEmbeddingMaintenance } = await import("../src/embedding/sourceEmbeddingMaintenance.js");
  const root = await createProject(false), source = "sources/alpha.md";
  const bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const coordinator = new SourceEmbeddingMaintenance(root, async () => true,
    (selected, enabled) => service.maintainSourceEmbedding(selected, enabled));
  try {
    const registry = await readSourceRegistry(root);
    Object.assign(registry.sources[source]!.lastProcessed, { ocrReviewStatus: "required", ocrReviewPendingCount: 1 });
    await saveSourceRegistry(root, registry);
    const status = await service.projectStatus();
    assert.equal(status.processedSources, 0);
    assert.equal(status.embeddableSources, 2);
    assert.deepEqual(registry.approvals, {});
    await coordinator.wake();
    assert.equal((await service.embeddingStatus()).indexedSources, 2);
    assert.equal(bridge.calls.length, 2);
    assert.equal((await service.projectStatus()).sourceProcessingComplete, false);
    let latest = await readSourceRegistry(root);
    const revision = sourceRevision(latest.sources[source]! as unknown as SourceLifecycle);
    Object.assign(latest.sources[source]!.lastProcessed, { ocrReviewStatus: "complete", ocrReviewPendingCount: 0 });
    await saveSourceRegistry(root, latest);
    await coordinator.wake();
    assert.deepEqual(sourceRevision((await readSourceRegistry(root)).sources[source]! as unknown as SourceLifecycle), revision);
    assert.equal(bridge.calls.length, 2, "Review metadata alone must not re-embed.");
    await updateRegisteredSource(root, source, "Corrected alpha evidence.");
    await coordinator.wake();
    assert.equal(bridge.calls.length, 3);
    await writeFile(path.join(root, "sources/new.md"), "New canonical evidence.");
    await processBasicTextSource(root, "sources/new.md");
    const resumed = new SourceEmbeddingMaintenance(root, async () => true,
      (selected, enabled) => service.maintainSourceEmbedding(selected, enabled));
    try { await resumed.wake(); } finally { resumed.dispose(); }
    latest = await readSourceRegistry(root);
    assert.deepEqual(latest.approvals, {});
    assert.equal((await service.embeddingStatus()).indexedSources, 3);
    assert.equal(bridge.calls.length, 4);
  } finally { coordinator.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("default quote and estimate exclude unusable sources and maintenance continues with healthy sources", async () => {
  const { SourceEmbeddingMaintenance } = await import("../src/embedding/sourceEmbeddingMaintenance.js");
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const coordinator = new SourceEmbeddingMaintenance(root, async () => true,
    (source, enabled) => service.maintainSourceEmbedding(source, enabled));
  try {
    await updateRegisteredSource(root, "sources/alpha.md", " \n\t");
    await writeFile(path.join(root, "sources/stale.md"), "Old text.");
    await processBasicTextSource(root, "sources/stale.md");
    await writeFile(path.join(root, "sources/stale.md"), "Changed original before conversion.");
    await writeFile(path.join(root, "sources/broken.md"), "Unusable locations.");
    await processBasicTextSource(root, "sources/broken.md");
    const registry = await readSourceRegistry(root);
    await writeFile(path.join(root, ".editorlm/broken-map.json"), JSON.stringify({ schemaVersion: 4, sourcePath: "sources/broken.md", entries: [{ sourceLocation: "L1", parsedTextLineStart: 1, parsedTextLineEnd: 1 }] }));
    registry.sources["sources/broken.md"]!.lastProcessed.locationMapPath = ".editorlm/broken-map.json";
    await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify(registry));
    await reportFixtureSource(root, "sources/broken.md");
    await writeFile(path.join(root, ".editorlm/broken-map.json"), "{broken");
    await service.projectStatus();
    const before = await readFile(path.join(root, ".editorlm/state/source-registry.json"), "utf8");
    const quote = await service.quoteEmbedding();
    const estimate = await new ManagedToolService(root, async () => {}).estimateEmbeddingTokens();
    assert.deepEqual(quote.sourcePaths, ["sources/beta.md"]);
    assert.deepEqual(estimate.sourcePaths, quote.sourcePaths);
    assert.deepEqual(estimate.excludedSources, quote.excludedSources);
    assert.equal(quote.excludedSources!.length, 3);
    assert.ok(quote.excludedSources!.every(source => source.reason === "not_ready"));
    assert.equal(await readFile(path.join(root, ".editorlm/state/source-registry.json"), "utf8"), before);
    await coordinator.wake();
    assert.equal(bridge.calls.length, 1);
    assert.equal((await service.embeddingStatus()).indexedSources, 1);
    await updateRegisteredSource(root, "sources/alpha.md", "Repaired alpha.");
    await coordinator.wake();
    assert.equal(bridge.calls.length, 2, "A repaired source must wake without another approval.");
  } finally { coordinator.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("embedding maintenance needs no source approval and resumes after budget returns", async () => {
  const root = await createProject(), source = "sources/alpha.md";
  const bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  let accountCalls = 0;
  bridge.accountSnapshot = async () => { accountCalls++; return bridge.snapshot; };
  try {
    assert.equal((await service.maintainSourceEmbedding(source, async () => false)).status, "skipped");
    assert.equal(accountCalls, 0);
    assert.deepEqual((await readSourceRegistry(root)).approvals, {});
    bridge.snapshot.allowanceTokens = 0;
    const before = (await readSourceRegistry(root)).sources[source]!;
    assert.equal((await service.maintainSourceEmbedding(source)).status, "pending");
    let record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.versions[record.currentVersion].domains.embedding.status, "pending");
    assert.match(record.versions[record.currentVersion].domains.embedding.note, /budget/);
    assert.equal(record.activeOperations, undefined);
    assert.equal(bridge.calls.length, 0);
    bridge.snapshot.allowanceTokens = 100000;
    assert.equal((await service.maintainSourceEmbedding(source)).status, "finished");
    record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.activeOperations, undefined);
    assert.equal(record.versions[record.currentVersion].domains.embedding.status, "finished");
    assert.equal(bridge.calls.length, 1);
    assert.equal((await service.maintainSourceEmbedding(source)).status, "skipped");
    assert.equal(bridge.calls.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("source approval changes do not gate automatic index publication", async () => {
  const root = await createProject(), source = "sources/alpha.md";
  const bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await approveMaintainedEmbedding(root, source);
    const actual = bridge.embed.bind(bridge);
    bridge.embed = async (projectRoot, request) => {
      const result = await actual(projectRoot, request);
      const registry = await readSourceRegistry(root);
      registry.sources[source]!.maintenance.approvalRefs.embedding = [];
      await saveSourceRegistry(root, registry);
      return result;
    };
    assert.equal((await service.maintainSourceEmbedding(source)).status, "finished");
    assert.equal((await service.embeddingStatus()).indexedSources, 1);
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.activeOperations, undefined);
    assert.equal(record.versions[record.currentVersion].domains.embedding.status, "finished");
  } finally { await rm(root, { recursive: true, force: true }); }
});


class MaintenanceTestClock {
  private time = 0;
  private readonly timers = new Map<() => void, number>();
  now(): number { return this.time; }
  pendingTimers(): number { return this.timers.size; }
  schedule(callback: () => void, delayMs: number): () => void {
    this.timers.set(callback, this.time + delayMs);
    return () => { this.timers.delete(callback); };
  }
  tick(ms: number): void {
    this.time += ms;
    for (const [callback, due] of this.timers) {
      if (due <= this.time) { this.timers.delete(callback); callback(); }
    }
  }
}

test("rate-limited maintenance resumes automatically, pauses other sources and reuses paid batches and request IDs", async () => {
  const root = await createProject(), source = "sources/alpha.md";
  const bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const clock = new MaintenanceTestClock();
  const coordinator = new SourceEmbeddingMaintenance(root, async () => true,
    (selected, enabled) => service.maintainSourceEmbedding(selected, enabled), undefined, clock);
  try {
    await updateRegisteredSource(root, source, Array.from({ length: 45 }, (_, i) =>
      `Alpha paragraph ${i}: ${"local evidence ".repeat(100)}`).join("\n\n"));
    const normal = bridge.embed.bind(bridge);
    let attempts = 0, rejected: Parameters<EmbeddingBridge["embed"]>[1] | undefined;
    bridge.embed = async (root, request) => {
      if (++attempts === 2) {
        rejected = request;
        throw new EmbeddingBridgeError("rate_limit_exceeded", "Rate limit");
      }
      return normal(root, request);
    };
    await coordinator.wake();
    assert.equal(attempts, 2);
    assert.equal(coordinator.hasPendingWork, true, "A deferred paid retry must prevent idle shutdown");
    assert.equal(bridge.calls.length, 1);
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.versions[record.currentVersion].domains.embedding.status, "pending");
    assert.match(record.versions[record.currentVersion].domains.embedding.note, /rate_limit_exceeded/);
    assert.equal(record.activeOperations, undefined, "No operation lock is held during the cooldown");
    await Promise.all([coordinator.wake(), coordinator.wake(true), coordinator.wake()]);
    clock.tick(64_999);
    await coordinator.wake();
    assert.equal(attempts, 2, "Publication/account events must not bypass the account cooldown");
    clock.tick(1);
    await coordinator.wake(); // Drain the timer-triggered run, too.
    assert.equal(coordinator.hasPendingWork, false);
    assert.equal((await service.embeddingStatus()).indexedSources, 2);
    assert.equal(bridge.calls[1]!.requestId, rejected!.requestId);
    assert.deepEqual(bridge.calls[1]!.chunks, rejected!.chunks);
    assert.equal(bridge.calls.filter(call => call.requestId === bridge.calls[0]!.requestId).length, 1);
    const inputs = bridge.calls.flatMap(call => call.chunks);
    assert.equal(inputs.length, new Set(inputs).size, "Previously paid inputs must not be sent again");
  } finally { coordinator.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("repeated rate rejections back off and shutdown cancels the scheduled retry", async () => {
  const root = await createProject(), bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const clock = new MaintenanceTestClock();
  const coordinator = new SourceEmbeddingMaintenance(root, async () => true,
    (source, enabled) => service.maintainSourceEmbedding(source, enabled), undefined, clock);
  try {
    let attempts = 0;
    bridge.embed = async () => { attempts++; throw new EmbeddingBridgeError("rate_limit_exceeded", "Rate limit"); };
    await coordinator.wake();
    assert.equal(attempts, 1);
    for (const delay of [65_000, 130_000, 260_000, 300_000]) {
      const before: number = attempts;
      clock.tick(delay - 1); await coordinator.wake();
      assert.equal(attempts, before);
      clock.tick(1); await coordinator.wake();
      assert.equal(attempts, before + 1);
    }
    coordinator.dispose();
    clock.tick(300_000); await coordinator.wake(true);
    assert.equal(attempts, 5);
  } finally { coordinator.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("cooldown resumes against the current source and current consent", async () => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  let enabled = true, attempts = 0;
  const clock = new MaintenanceTestClock();
  const coordinator = new SourceEmbeddingMaintenance(root, async () => enabled,
    (source, allowed) => service.maintainSourceEmbedding(source, allowed), undefined, clock);
  try {
    const normal = bridge.embed.bind(bridge);
    bridge.embed = async (root, request) => {
      if (++attempts === 1) throw new EmbeddingBridgeError("rate_limit_exceeded", "Rate limit");
      return normal(root, request);
    };
    await coordinator.wake();
    await updateRegisteredSource(root, source, "Alpha corrected evidence after the cooldown started.");
    enabled = false;
    clock.tick(65_000); await coordinator.wake();
    assert.equal(attempts, 1);
    enabled = true;
    await coordinator.wake(true);
    assert.equal((await service.embeddingStatus()).indexedSources, 2);
    assert.deepEqual(bridge.calls[0]!.chunks, ["Alpha corrected evidence after the cooldown started."]);
  } finally { coordinator.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("other gateway failures retain their code without automatic retries or raw private error text", async () => {
  const root = await createProject(), bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const clock = new MaintenanceTestClock();
  const coordinator = new SourceEmbeddingMaintenance(root, async () => true,
    (source, enabled) => service.maintainSourceEmbedding(source, enabled), undefined, clock);
  try {
    let attempts = 0;
    bridge.embed = async () => { attempts++; throw new EmbeddingBridgeError("embedding_unavailable", "private document content"); };
    await coordinator.wake();
    assert.equal(attempts, 2);
    clock.tick(300_000); await coordinator.wake(true);
    assert.equal(attempts, 2);
    for (const record of Object.values((await readSourceRegistry(root)).sources)) {
      const domain = record.versions[record.currentVersion].domains.embedding;
      assert.equal(domain.status, "failed");
      assert.match(domain.note, /embedding_unavailable/);
      assert.doesNotMatch(domain.note, /private document/);
    }
  } finally { coordinator.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("publication events coalesce maintenance attempts and account changes resume a budget wait", async () => {
  const { SourceEmbeddingMaintenance } = await import("../src/embedding/sourceEmbeddingMaintenance.js");
  const root = await createProject(), source = "sources/alpha.md";
  const bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  let accountReads = 0, enabled = true;
  bridge.accountSnapshot = async () => { accountReads++; return bridge.snapshot; };
  const coordinator = new SourceEmbeddingMaintenance(root, async () => enabled,
    (path, allowed) => service.maintainSourceEmbedding(path, allowed));
  try {
    bridge.snapshot.allowanceTokens = 0;
    await Promise.all([coordinator.wake(), coordinator.wake(), coordinator.wake()]);
    assert.equal(accountReads, 2);
    assert.equal(bridge.calls.length, 0);
    await coordinator.wake(); // Registry writes from its own pending status are not new work.
    assert.equal(accountReads, 2);
    enabled = false;
    bridge.snapshot.allowanceTokens = 100000;
    await coordinator.wake(true);
    assert.equal(accountReads, 2);
    enabled = true;
    await coordinator.wake(true);
    assert.equal(accountReads, 4);
    assert.equal(bridge.calls.length, 2);
    await coordinator.wake();
    assert.equal(bridge.calls.length, 2);
    coordinator.dispose();
    await coordinator.wake(true);
    assert.equal(accountReads, 4);
  } finally { coordinator.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("maintenance shutdown during provider work preserves paid inputs without publishing an index", async () => {
  const { SourceEmbeddingMaintenance } = await import("../src/embedding/sourceEmbeddingMaintenance.js");
  const root = await createProject(), source = "sources/alpha.md";
  const bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  const coordinator = new SourceEmbeddingMaintenance(root, async () => true,
    (path, allowed) => service.maintainSourceEmbedding(path, allowed));
  try {
    await approveMaintainedEmbedding(root, source);
    const actual = bridge.embed.bind(bridge);
    bridge.embed = async (projectRoot, request) => {
      const result = await actual(projectRoot, request);
      assert.equal(coordinator.hasPendingWork, true);
      coordinator.dispose();
      assert.equal(coordinator.hasPendingWork, true, "Disposal is not completion of in-flight provider work");
      return result;
    };
    await coordinator.wake();
    assert.equal(coordinator.hasPendingWork, false);
    assert.equal((await service.embeddingStatus()).indexedSources, 0);
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.activeOperations, undefined);
    assert.equal(record.versions[record.currentVersion].domains.embedding.status, "pending");
    bridge.embed = actual;
    assert.equal((await service.maintainSourceEmbedding(source)).status, "finished");
    assert.equal(bridge.calls.length, 1, "Resume must reuse the durable paid vector.");
  } finally { coordinator.dispose(); await rm(root, { recursive: true, force: true }); }
});


test("explicit technical scopes retain exact boundaries without restricting automatic maintenance", async () => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    const directory = ".editorlm/processed/limited";
    await mkdir(path.join(root, directory), { recursive: true });
    await writeFile(path.join(root, directory, "parsed-text.txt"), "Secret outside scope.\n\nAlpha approved evidence.\n\nAnother private paragraph.");
    await writeFile(path.join(root, directory, "location-map.json"), JSON.stringify({ schemaVersion: 3, sourcePath: source,
      entries: [1, 2, 3].map(page => ({ sourcePath: source, pageNumber: page, sourceLocation: `page[${page}]`, parsedTextLineStart: page * 2 - 1, parsedTextLineEnd: page * 2 - 1 })) }));
    let registry = await readSourceRegistry(root);
    Object.assign(registry.sources[source]!.lastProcessed, { parsedTextPath: `${directory}/parsed-text.txt`, locationMapPath: `${directory}/location-map.json` });
    await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify(registry));
    await reportFixtureSource(root, source);
    const managed = new ManagedToolService(root, async () => { throw new Error("Estimate must not run a processor"); });
    const limitedScope = { [source]: { kind: "source_locations" as const, versionId: registry.sources[source]!.currentVersion, locations: ["page[2]"] } };
    const wholeEstimate = await managed.estimateEmbeddingTokens([source]);
    const limitedEstimate = await managed.estimateEmbeddingTokens([source], limitedScope);
    assert.equal(limitedEstimate.chunkCount, 1);
    assert.ok(limitedEstimate.inputTokens < wholeEstimate.inputTokens);
    assert.equal((await readdir(path.join(root, ".editorlm"))).some(name => name.startsWith("index.sqlite")), false);
    assert.equal(bridge.calls.length, 0);
    await assert.rejects(managed.estimateEmbeddingTokens([source], { [source]: { ...limitedScope[source], versionId: "v999" } }), /mapping/);
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([source], limitedScope)).quoteId);
    assert.equal(bridge.calls.length, 1);
    assert.deepEqual(bridge.calls[0]!.chunks, ["Alpha approved evidence."]);
    const reopened = new EditorLmEmbeddingService(root, bridge);
    const result = await reopened.semanticSearch("alpha", [source]);
    assert.equal(result.results.length, 1);
    assert.deepEqual(result.results[0]!.pages, [2]);
    assert.equal(result.results[0]!.lineStart, 3);
    assert.deepEqual(result.partialSources, [{ sourcePath: source, reasons: ["approved_locations_only"] }]);
    assert.deepEqual(result.excludedSources, []);
    assert.doesNotMatch(JSON.stringify(result.results), /Secret|private paragraph/);
    const before = bridge.calls.length;
    await writeFile(path.join(root, source), "New original content");
    await processBasicTextSource(root, source);
    assert.equal((await service.maintainSourceEmbedding(source)).status, "finished");
    assert.equal(bridge.calls.length, before + 1);
    const previousScope = await service.semanticSearch("alpha", [source]);
    assert.notEqual(previousScope.results[0]?.stale, true);
    assert.match(previousScope.results[0]?.excerpt ?? "", /New original content/);
    assert.equal(bridge.calls.length, before + 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("expanded scope recovers an unsettled smaller batch before paying for added text", async () => {
  const root = await createProject(), bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const first = await service.quoteEmbedding(["sources/alpha.md"]);
    const actual = bridge.embed.bind(bridge);
    let attempts = 0;
    bridge.embed = async (projectRoot, request) => {
      attempts++;
      if (attempts <= 2) {
        bridge.calls.push(request);
        if (attempts === 1) throw new Error("lost completed response");
        throw new EmbeddingBridgeError("request_already_completed", "Already billed.");
      }
      return actual(projectRoot, request);
    };
    await assert.rejects(service.embedSources(first.quoteId), /lost completed response/);
    const expanded = await service.quoteEmbedding(["sources/alpha.md", "sources/beta.md"]);
    const result = await service.embedSources(expanded.quoteId);
    assert.equal(bridge.calls.length, 4);
    assert.equal(bridge.calls[1]!.requestId, bridge.calls[0]!.requestId);
    assert.equal(bridge.calls[2]!.recoveryOfRequestId, bridge.calls[0]!.requestId);
    assert.deepEqual(bridge.calls[2]!.chunks, bridge.calls[0]!.chunks);
    assert.equal(bridge.calls[3]!.chunks.length, 1);
    assert.ok(!bridge.calls[0]!.chunks.includes(bridge.calls[3]!.chunks[0]!));
    assert.equal(result.chargedTokens, 10);
    assert.equal(result.embeddedChunks, 2);
    assert.equal(result.reusedChunks, 0);
    const index = new EmbeddingIndexStore(root);
    try { assert.equal(index.allVectors().length, 2); } finally { index.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("narrowed scope starts a fresh current-scope request without resending excluded old text", async () => {
  const root = await createProject(), bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const first = await service.quoteEmbedding(["sources/alpha.md", "sources/beta.md"]);
    const actual = bridge.embed.bind(bridge);
    let previouslyCharged = 0;
    bridge.embed = async (projectRoot, request) => {
      previouslyCharged += (await actual(projectRoot, request)).usage.chargedTokens;
      throw new Error("lost response");
    };
    await assert.rejects(service.embedSources(first.quoteId), /lost response/);
    bridge.embed = actual;
    const narrowed = await service.quoteEmbedding(["sources/alpha.md"]);
    const result = await service.embedSources(narrowed.quoteId);
    assert.equal(bridge.calls.length, 2);
    assert.notEqual(bridge.calls[1]!.requestId, bridge.calls[0]!.requestId);
    assert.equal(bridge.calls[1]!.recoveryOfRequestId, undefined);
    assert.deepEqual(bridge.calls[1]!.chunks, [bridge.calls[0]!.chunks[0]]);
    assert.equal(result.embeddedChunks, 1);
    assert.equal(previouslyCharged, 20);
    assert.equal(result.chargedTokens, 10, "The fresh request may pay again for the still-approved text.");
    const index = new EmbeddingIndexStore(root);
    try { assert.equal(index.allVectors().length, 1); } finally { index.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("recording a source approval during embedding does not cancel publication or re-embed", async () => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await approveMaintainedEmbedding(root, source);
    const actual = bridge.embed.bind(bridge);
    bridge.embed = async (projectRoot, request) => {
      const result = await actual(projectRoot, request);
      const registry = await readSourceRegistry(root), record = registry.sources[source]!;
      await updateSourceNavigation(root, source, await currentSourceVersion(root, source, record), {
        approval: { id: "new-request", domains: ["embedding"], scope: { kind: "whole_source" },
          maintainOnUpdate: true, requestQuote: "Keep this source indexed under this new request." },
      });
      return result;
    };
    assert.equal((await service.maintainSourceEmbedding(source)).status, "finished");
    const index = new EmbeddingIndexStore(root);
    try { assert.equal(index.allVectors().length, 1); } finally { index.close(); }
    bridge.embed = actual;
    assert.equal((await service.maintainSourceEmbedding(source)).status, "skipped");
    assert.equal(bridge.calls.length, 1, "An unrelated approval must not trigger another embedding.");
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("missing indexed chunks report partial coverage while valid passages remain searchable and repair reuses paid inputs", async () => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await updateRegisteredSource(root, source, Array.from({ length: 25 }, (_, i) => `Alpha paragraph ${i} ${"x".repeat(800)}`).join("\n\n"));
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([source])).quoteId);
    const index = new EmbeddingIndexStore(root);
    const chunks = index.allVectors();
    index.close();
    assert.ok(chunks.length > 1);
    const db = new DatabaseSync(path.join(root, ".editorlm/index.sqlite"));
    try { db.prepare("DELETE FROM vectors WHERE chunk_id=?").run(chunks[0]!.id); } finally { db.close(); }
    const result = await service.semanticSearch("alpha missing occurrence", [source], 20);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.partialSources, [{ sourcePath: source, reasons: ["missing_current_chunks"] }]);
    assert.deepEqual(result.excludedSources, []);
    assert.ok(result.results.length > 0 && result.results.length <= chunks.length - 1);
    assert.equal(result.hasMore, result.results.length < chunks.length - 1);
    const calls = bridge.calls.length;
    const repair = await service.quoteEmbedding([source]);
    assert.equal(repair.changedChunkCount, 0);
    await service.embedSources(repair.quoteId);
    const complete = await service.semanticSearch("alpha missing occurrence", [source], 20);
    assert.equal(complete.partialSources, undefined);
    assert.ok(complete.results.length > 0 && complete.results.length <= chunks.length);
    assert.equal(complete.hasMore, complete.results.length < chunks.length);
    assert.equal(bridge.calls.length, calls);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("project status exposes userSources separately for ready system content and unresolved files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-system-status-"));
  const service = new EditorLmEmbeddingService(root, new FakeBridge());
  const source = "sources/regulations/DisabilityStatue.html";
  try {
    await initializeTestProject(root);
    assert.equal((await service.projectStatus()).userSources, 0);
    await mkdir(path.join(root, "sources/regulations"), { recursive: true });
    await writeFile(path.join(root, source), "<html><body><p>Test statute text.</p></body></html>");
    await processBasicTextSource(root, source);
    let registry = await readSourceRegistry(root);
    applyManagedSourceDescription(registry.sources[source]!, { packageId: "medical.il-disability", packageVersion: "1.0.0", sourceVersion: "1.0.0", sha256: registry.sources[source]!.sourceSha256! });
    await saveSourceRegistry(root, registry);
    await promisify(execFile)("python", ["-B", path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    const pending = await service.projectStatus();
    assert.equal(pending.registeredSources, 1);
    assert.equal(pending.embeddableSources, 0);
    assert.equal(pending.userSources, 0);
    assert.equal((await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source)).sources[0]!.systemSource, true);
    registry = await readSourceRegistry(root);
    const record = registry.sources[source]!;
    publishFixtureCoverage(record);
    await saveSourceRegistry(root, registry);
    const complete = await service.projectStatus();
    assert.equal(complete.processedSources, 1);
    assert.equal(complete.embeddableSources, 0);
    assert.equal(complete.userSources, 0);
    await writeFile(path.join(root, "sources/user.html"), "<p>User evidence awaiting conversion</p>");
    await processBasicTextSource(root, "sources/user.html");
    const mixed = await service.projectStatus();
    assert.equal(mixed.userSources, 1);
    assert.equal(mixed.processedSources, complete.processedSources);
    assert.equal(mixed.embeddableSources, complete.embeddableSources);
    await rm(path.join(root, "sources/user.html"));
    await processExistingBasicTextSources(root);
    await writeFile(path.join(root, "sources/user.html"), "<p>Changed content after deletion</p>");
    await processExistingBasicTextSources(root);
    registry = await readSourceRegistry(root);
    assert.ok(registry.unresolvedIdentities["sources/user.html"]);
    assert.equal(registry.sources["sources/user.html"], undefined);
    const unresolved = await service.projectStatus();
    assert.equal(unresolved.registeredSources, 1);
    assert.equal(unresolved.userSources, 0);
    assert.equal((await new ManagedToolService(root, async () => {}).sourceProcessingStatus("sources/user.html")).sources[0]!.state, "identity_unresolved");
    // The watcher has not registered the new bytes: read-only inspection must
    // use its observed hash, without mutating the retained registry version.
    const registryPath = path.join(root, ".editorlm/state/source-registry.json");
    const registeredBytes = await readFile(registryPath, "utf8");
    await writeFile(path.join(root, source), "<p>Changed statute bytes before registration</p>");
    const changed = await service.projectStatus();
    const managed = new ManagedToolService(root, async () => {});
    assert.equal(changed.userSources, 1);
    assert.equal((await managed.sourceProcessingStatus(source)).sources[0]!.systemSource, false);
    assert.equal(await readFile(registryPath, "utf8"), registeredBytes);
    assert.equal((await managed.sourceProcessingStatus(source, { refresh: true })).sources[0]!.systemSource, false);
    assert.equal((await service.projectStatus()).userSources, 1);

  } finally { await rm(root, { recursive: true, force: true }); }
});

test("held source is excluded before ranking without removing stored vectors", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus(); const quote = await service.quoteEmbedding(); await service.embedSources(quote.quoteId);
    const source = "sources/alpha.md", registry = await readSourceRegistry(root), record = registry.sources[source]!;
    record.migrationHold = { operationId: "test-upgrade", sourceId: record.sourceId, versionId: record.currentVersion,
      reason: "A saved page correction has no proven binding.", artifacts: [], nextAction: "Resolve the saved correction." };
    await saveSourceRegistry(root, registry);
    const count = () => { const store = new EmbeddingIndexStore(root, true); try { return store.allVectors().length; } finally { store.close(); } };
    const before = count();
    const mixed = await service.semanticSearch("Alpha", undefined, 1);
    assert.equal(mixed.results.length, 1); assert.equal(mixed.results[0]!.sourcePath, "sources/beta.md");
    assert.equal(mixed.excludedSources.find(item => item.sourcePath === source)?.reason, "source_migration_hold");
    const scoped = await service.semanticSearch("Alpha", [source]);
    assert.equal(scoped.status, "no_eligible_candidates"); assert.equal(count(), before);
    const status = await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source);
    assert.equal(status.sources[0]!.state, "migration_hold");
    const held = await readSourceRegistry(root); delete held.sources[source]!.migrationHold; await saveSourceRegistry(root, held);
    assert.ok((await service.semanticSearch("Alpha", [source])).results.length); assert.equal(count(), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("snapshot transport failure retains preparation diagnostics without a request and retries only that source", async () => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge), clock = new MaintenanceTestClock();
  const coordinator = new SourceEmbeddingMaintenance(root, async () => true,
    (selected, allowed) => service.maintainSourceEmbedding(selected, allowed), undefined, clock);
  try {
    let snapshots = 0;
    bridge.accountSnapshot = async () => {
      if (++snapshots === 1) throw new TypeError("private URL and account token", { cause: { code: "ECONNRESET" } });
      return bridge.snapshot;
    };
    await coordinator.wake();
    let record = (await readSourceRegistry(root)).sources[source]!;
    const note = record.versions[record.currentVersion].domains.embedding.note;
    const diagnostic = readEmbeddingFailure(note)!;
    assert.equal(diagnostic.stage, "account_snapshot");
    assert.equal(diagnostic.code, "ECONNRESET");
    assert.equal(diagnostic.requestId, undefined);
    assert.equal(diagnostic.automaticRetry, true);
    assert.doesNotMatch(note, /private|token|inspect the existing request/);
    const store = new EmbeddingIndexStore(root);
    try { assert.equal(store.unsettledInputs().length, 0, "Failed preparation must not invent a provider request"); } finally { store.close(); }
    assert.equal((await service.embeddingStatus()).indexedSources, 1, "Healthy sources proceed during another source's cooldown");
    await coordinator.wake(true);
    clock.tick(29_999); await coordinator.wake();
    assert.equal(snapshots, 2, "Account and registry events cannot bypass the source cooldown");
    clock.tick(1); await coordinator.wake();
    assert.equal((await service.embeddingStatus()).indexedSources, 2);
    record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.activeOperations, undefined);
  } finally { coordinator.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("maintenance recovers a saved unknown account preparation failure after account status returns", async () => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const coordinator = new SourceEmbeddingMaintenance(root, async () => true,
    (selected, allowed, recovery) => service.maintainSourceEmbedding(selected, allowed, recovery));
  try {
    let calls = 0;
    bridge.accountSnapshot = async () => {
      if (++calls === 1) throw new Error("private account service response");
      return bridge.snapshot;
    };
    await coordinator.wake();
    const record = (await readSourceRegistry(root)).sources[source]!;
    const failure = readEmbeddingFailure(record.versions[record.currentVersion].domains.embedding.note)!;
    assert.equal(failure.stage, "account_snapshot");
    assert.equal(failure.code, "unknown_error");
    assert.equal(failure.requestId, undefined);
    assert.equal(bridge.calls.length, 1, "Only the healthy source reaches the provider");
    await coordinator.wake();
    assert.equal(calls, 2, "A registry wake does not repeatedly retry the failed preparation");
    await coordinator.wake(true);
    assert.equal((await service.embeddingStatus()).indexedSources, 2);
    assert.equal((await readSourceRegistry(root)).sources[source]!.versions[record.currentVersion].domains.embedding.status, "finished");
  } finally { coordinator.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("a new maintenance session resumes a pre-existing unknown account failure", async () => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  let coordinator: SourceEmbeddingMaintenance | undefined;
  try {
    bridge.accountSnapshot = async () => { throw new Error("private account status error"); };
    const failed = await service.maintainSourceEmbedding(source);
    assert.equal(failed.status, "failed");
    assert.equal(readEmbeddingFailure(failed.reason!)?.code, "unknown_error");
    bridge.accountSnapshot = async () => bridge.snapshot;
    coordinator = new SourceEmbeddingMaintenance(root, async () => true,
      (selected, allowed, recovery) => service.maintainSourceEmbedding(selected, allowed, recovery));
    await coordinator.wake();
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.versions[record.currentVersion].domains.embedding.status, "finished");
    assert.equal((await service.embeddingStatus()).indexedSources, 2);
  } finally { coordinator?.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("an unclassified account transport TypeError receives bounded automatic retry", async () => {
  const root = await createProject(), bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    bridge.accountSnapshot = async () => { throw new TypeError("private network response"); };
    const failure = await service.maintainSourceEmbedding("sources/alpha.md");
    assert.equal(failure.status, "failed");
    assert.equal(failure.retryAfterMs, 30_000);
    assert.equal(readEmbeddingFailure(failure.reason!)?.automaticRetry, true);
    assert.doesNotMatch(failure.reason!, /private network/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("automatic transport recovery retains the paid request and funds its lost-response recovery once", async () => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge), clock = new MaintenanceTestClock();
  const coordinator = new SourceEmbeddingMaintenance(root, async () => true,
    (selected, allowed) => service.maintainSourceEmbedding(selected, allowed), undefined, clock);
  try {
    const normal = bridge.embed.bind(bridge);
    let paidRequest: string | undefined, charges = 0;
    bridge.embed = async (root, request) => {
      if (!paidRequest && request.chunks[0]!.includes("Alpha")) {
        paidRequest = request.requestId;
        const response = await normal(root, request); charges += response.usage.chargedTokens;
        throw new TypeError("lost response with private document text", { cause: { code: "ECONNRESET" } });
      }
      if (request.requestId === paidRequest) {
        bridge.calls.push(request);
        throw new EmbeddingBridgeError("request_already_completed", "Already paid.");
      }
      const response = await normal(root, request); charges += response.usage.chargedTokens; return response;
    };
    await coordinator.wake();
    const record = (await readSourceRegistry(root)).sources[source]!;
    const diagnostic = readEmbeddingFailure(record.versions[record.currentVersion].domains.embedding.note)!;
    assert.equal(diagnostic.stage, "gateway_request");
    assert.equal(diagnostic.requestId, paidRequest);
    assert.equal(record.activeOperations, undefined);
    clock.tick(30_000); await coordinator.wake();
    assert.equal((await service.embeddingStatus()).indexedSources, 2);
    assert.equal(bridge.calls.filter(call => call.requestId === paidRequest).length, 2);
    const recovery = bridge.calls.filter(call => call.recoveryOfRequestId === paidRequest);
    assert.equal(recovery.length, 1);
    assert.equal(charges, 20, "Only the original two source inputs are charged");
    await coordinator.wake(true);
    assert.equal(bridge.calls.filter(call => call.recoveryOfRequestId === paidRequest).length, 1);
  } finally { coordinator.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("transient retry budget survives maintenance restart and exhaustion preserves a failed request", async () => {
  const root = await createProject(), bridge = new FakeBridge(), source = "sources/alpha.md";
  const service = new EditorLmEmbeddingService(root, bridge);
  let coordinator: SourceEmbeddingMaintenance | undefined;
  try {
    const normal = bridge.embed.bind(bridge);
    let attempts = 0;
    bridge.embed = async (root, request) => {
      if (!request.chunks[0]!.includes("Alpha")) return normal(root, request);
      bridge.calls.push(request); attempts++;
      throw new EmbeddingBridgeError("embedding_unavailable", "private provider error", true, 502,
        { stage: "provider_request", providerStatus: 503, providerCode: "server_error" });
    };
    for (let turn = 1; turn <= 5; turn++) {
      coordinator?.dispose();
      coordinator = new SourceEmbeddingMaintenance(root, async () => true,
        (selected, allowed) => service.maintainSourceEmbedding(selected, allowed), undefined, new MaintenanceTestClock());
      await coordinator.wake();
      const record = (await readSourceRegistry(root)).sources[source]!;
      const d = readEmbeddingFailure(record.versions[record.currentVersion].domains.embedding.note)!;
      assert.equal(d.attempt, Math.min(turn, 4));
      assert.equal(d.automaticRetry, turn < 4);
      assert.equal(d.gateway?.providerStatus, 503);
    }
    assert.equal(attempts, 4, "Three retries follow the initial attempt, even across restarts");
    assert.equal(new Set(bridge.calls.filter(call => call.chunks[0]!.includes("Alpha")).map(call => call.requestId)).size, 1);
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.versions[record.currentVersion].domains.embedding.status, "failed");
    assert.match(record.versions[record.currentVersion].domains.embedding.note, /saved request/);
    assert.doesNotMatch(record.versions[record.currentVersion].domains.embedding.note, /private provider/);
    const calls = bridge.calls.length;
    await coordinator!.wake(true); assert.equal(bridge.calls.length, calls);
    bridge.embed = normal;
    await service.projectStatus();
    await service.embedSources((await service.quoteEmbedding([source])).quoteId);
    assert.equal((await service.embeddingStatus()).indexedSources, 2, "Explicit retry remains available after the automatic budget is exhausted");
    assert.equal(bridge.calls.at(-1)!.requestId, bridge.calls[0]!.requestId);
  } finally { coordinator?.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("request checkpoint failure records local preparation and sends no untracked provider input", async t => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    const original = EmbeddingIndexStore.prototype.saveJobBatch;
    let failed = false;
    t.mock.method(EmbeddingIndexStore.prototype, "saveJobBatch", function(this: EmbeddingIndexStore, batch: Parameters<typeof original>[0]) {
      if (!failed) { failed = true; throw Object.assign(new Error("private database path"), { code: "ERR_SQLITE_ERROR", errcode: 5 }); }
      return original.call(this, batch);
    });
    const result = await service.maintainSourceEmbedding(source);
    assert.equal(result.status, "failed"); assert.equal(result.retryAfterMs, 30_000);
    assert.equal(bridge.calls.length, 0);
    const d = readEmbeddingFailure(result.reason!)!;
    assert.equal(d.stage, "request_checkpoint"); assert.equal(d.code, "SQLITE_BUSY"); assert.equal(d.requestId, undefined);
    assert.doesNotMatch(result.reason!, /private database|existing request/);
    assert.equal((await service.maintainSourceEmbedding(source)).status, "finished");
    assert.equal(bridge.calls.length, 1);
  } finally { t.mock.restoreAll(); await rm(root, { recursive: true, force: true }); }
});

test("publication retry reuses committed vectors after a local busy error", async t => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    const original = EmbeddingIndexStore.prototype.replaceSourceVectors;
    let failed = false;
    t.mock.method(EmbeddingIndexStore.prototype, "replaceSourceVectors", function(this: EmbeddingIndexStore, ...args: Parameters<typeof original>) {
      if (!failed) { failed = true; throw Object.assign(new Error("private path"), { code: "SQLITE_BUSY" }); }
      return original.apply(this, args);
    });
    const result = await service.maintainSourceEmbedding(source);
    assert.equal(result.status, "failed"); assert.equal(readEmbeddingFailure(result.reason!)!.stage, "publication");
    assert.equal(readEmbeddingFailure(result.reason!)!.requestId, bridge.calls[0]!.requestId);
    assert.equal((await service.maintainSourceEmbedding(source)).status, "finished");
    assert.equal(bridge.calls.length, 1, "A local publication retry must not call or charge the provider again");
    assert.equal((await service.embeddingStatus()).indexedSources, 1);
  } finally { t.mock.restoreAll(); await rm(root, { recursive: true, force: true }); }
});

test("maintenance repairs a failed publication from the complete current index without re-embedding", async t => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const coordinator = new SourceEmbeddingMaintenance(root, async () => true,
    (selected, enabled) => service.maintainSourceEmbedding(selected, enabled));
  try {
    await updateRegisteredSource(root, source, Array.from({ length: 12 }, (_, i) => `Passage ${i}: ${"alpha evidence ".repeat(45)}`).join("\n\n"));
    await service.projectStatus();
    await service.maintainSourceEmbedding("sources/beta.md");
    const original = EmbeddingIndexStore.prototype.replaceSourceVectors;
    t.mock.method(EmbeddingIndexStore.prototype, "replaceSourceVectors", function(this: EmbeddingIndexStore, ...args: Parameters<typeof original>) {
      original.apply(this, args);
      throw Object.assign(new Error("Publication interrupted after SQLite commit"), { code: "EPERM" });
    });
    await coordinator.wake();
    const domain = async () => {
      const record = (await readSourceRegistry(root)).sources[source]!;
      return record.versions[record.currentVersion].domains.embedding;
    };
    const failed = await domain();
    assert.equal(failed.status, "failed");
    assert.equal(readEmbeddingFailure(failed.note)?.automaticRetry, false);
    const calls = bridge.calls.length;
    t.mock.method(bridge, "accountSnapshot", () => assert.fail("Recovery contacted the account service"));
    t.mock.method(require("../src/embedding/chunker.js"), "chunkSource", () => assert.fail("Recovery re-chunked the source"));
    const index = path.join(root, ".editorlm/index.sqlite");
    const pristine = path.join(root, "saved-index.sqlite");
    const db = new DatabaseSync(index);
    let generation;
    try {
      db.prepare("VACUUM INTO ?").run(pristine);
      assert.ok(Number(db.prepare("SELECT count(*) AS n FROM chunks WHERE source_path=?").get(source)!.n) > 1);
      generation = db.prepare("SELECT value FROM metadata WHERE key='index_generation'").get()!.value;
    } finally { db.close(); }
    const lastChunk = "(SELECT chunk_id FROM chunks WHERE source_path=? ORDER BY ordinal DESC LIMIT 1)";
    for (const mutation of [
      "UPDATE sources SET source_fingerprint='stale' WHERE source_path=?",
      "DELETE FROM metadata WHERE key=(SELECT 'chunk_count:' || source_id FROM sources WHERE source_path=?)",
      "UPDATE sources SET source_revision_json=json_set(source_revision_json,'$.canonicalRevision',99) WHERE source_path=?",
      "UPDATE sources SET embedding_scope_json='{\"kind\":\"source_locations\",\"versionId\":\"v1\",\"locations\":[\"document\"]}' WHERE source_path=?",
      `DELETE FROM vectors WHERE chunk_id=${lastChunk}`,
      `DELETE FROM chunks WHERE chunk_id=${lastChunk}`,
      `UPDATE vectors SET model='other' WHERE chunk_id=${lastChunk}`,
      `UPDATE vectors SET vector_blob=x'00' WHERE chunk_id=${lastChunk}`,
    ]) {
      const damaged = new DatabaseSync(index);
      try { damaged.prepare(mutation).run(source); } finally { damaged.close(); }
      await coordinator.wake();
      assert.deepEqual(await domain(), failed, mutation);
      await copyFile(pristine, index);
    }
    await coordinator.wake();
    assert.equal((await domain()).status, "finished");
    await coordinator.wake();
    const after = new EmbeddingIndexStore(root, true);
    try { assert.equal(String(after.indexGeneration()), generation); } finally { after.close(); }
    assert.equal(bridge.calls.length, calls);
  } finally { coordinator.dispose(); t.mock.restoreAll(); await rm(root, { recursive: true, force: true }); }
});

test("permanent provider rejection and unknown preparation failure keep safe actionable diagnostics without timed retries", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    bridge.embed = async () => { throw new EmbeddingBridgeError("embedding_unavailable", "secret provider body", true, 502,
      { stage: "provider_request", providerStatus: 401, providerCode: "invalid_api_key", providerType: "invalid_request_error" }); };
    const permanent = await service.maintainSourceEmbedding("sources/alpha.md");
    assert.equal(permanent.retryAfterMs, undefined);
    assert.equal(readEmbeddingFailure(permanent.reason!)!.gateway?.providerCode, "invalid_api_key");
    assert.match(permanent.reason!, /saved request/); assert.doesNotMatch(permanent.reason!, /secret/);
    bridge.accountSnapshot = async () => { throw new Error("private account endpoint and token"); };
    const preparation = await service.maintainSourceEmbedding("sources/beta.md");
    assert.equal(preparation.retryAfterMs, undefined);
    assert.equal(readEmbeddingFailure(preparation.reason!)!.stage, "account_snapshot");
    assert.match(preparation.reason!, /No embedding request was created/);
    assert.doesNotMatch(preparation.reason!, /private|endpoint|token|existing request/);
    assert.equal((await service.maintainSourceEmbedding("sources/beta.md")).status, "skipped");
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("transient cooldowns back off, honor consent and cancel on shutdown", async () => {
  const root = await createProject(), bridge = new FakeBridge(), clock = new MaintenanceTestClock();
  const service = new EditorLmEmbeddingService(root, bridge);
  let enabled = true, attempts = 0;
  const coordinator = new SourceEmbeddingMaintenance(root, async () => enabled,
    (selected, allowed) => service.maintainSourceEmbedding(selected, allowed), undefined, clock);
  try {
    const normal = bridge.embed.bind(bridge);
    bridge.embed = async (root, request) => {
      if (!request.chunks[0]!.includes("Alpha")) return normal(root, request);
      attempts++; throw new TypeError("private transport failure", { cause: { code: "ETIMEDOUT" } });
    };
    await coordinator.wake(); assert.equal(attempts, 1);
    for (const delay of [30_000, 60_000, 120_000]) {
      const before: number = attempts;
      await coordinator.wake(true);
      clock.tick(delay - 1); await coordinator.wake(); assert.equal(attempts, before);
      clock.tick(1); await coordinator.wake(); assert.equal(attempts, before + 1);
    }
    assert.equal(clock.pendingTimers(), 0, "Exhaustion stops timed retries");
    await updateRegisteredSource(root, "sources/alpha.md", "Alpha current publication after exhausted attempts.");
    await coordinator.wake(); assert.equal(attempts, 5);
    enabled = false;
    clock.tick(30_000); await coordinator.wake(); assert.equal(attempts, 5);
    enabled = true;
    await coordinator.wake(true); assert.equal(attempts, 6);
    assert.equal(clock.pendingTimers(), 1);
    coordinator.dispose(); assert.equal(clock.pendingTimers(), 0);
    clock.tick(120_000); await coordinator.wake(true); assert.equal(attempts, 6);
  } finally { coordinator.dispose(); await rm(root, { recursive: true, force: true }); }
});

for (const change of ["finished", "active_owner"] as const) test(`transient timer stops when a source becomes ${change}`, async () => {
  const root = await createProject(), source = "sources/alpha.md", bridge = new FakeBridge(), clock = new MaintenanceTestClock();
  const service = new EditorLmEmbeddingService(root, bridge);
  const coordinator = new SourceEmbeddingMaintenance(root, async () => true,
    (selected, allowed) => service.maintainSourceEmbedding(selected, allowed), undefined, clock);
  let operation: import("../src/shared/sourceOperations.js").SourceOperation | undefined;
  const operations = await import("../src/sources/sourceOperationRegistry.js");
  try {
    let attempts = 0;
    const normal = bridge.embed.bind(bridge);
    bridge.embed = async (root, request) => {
      if (request.chunks[0]!.includes("Alpha") && ++attempts === 1) throw new TypeError("lost transport", { cause: { code: "ECONNRESET" } });
      return normal(root, request);
    };
    await coordinator.wake();
    assert.equal(clock.pendingTimers(), 1);
    if (change === "finished") {
      await service.projectStatus();
      await service.embedSources((await service.quoteEmbedding([source])).quoteId);
    } else {
      const record = (await readSourceRegistry(root)).sources[source]!;
      operation = await operations.acquireRegisteredSourceOperation(root, source, sourceRevision(record as SourceLifecycle), "embedding",
        { ownerId: "competing-embedding-worker", ownerPid: process.pid });
      assert.ok(operation);
    }
    const before = attempts;
    clock.tick(30_000); await coordinator.wake();
    assert.equal(attempts, before);
    assert.equal(clock.pendingTimers(), 0, "Ineligible work must not spin an already-due timer");
    if (operation) {
      await operations.finishRegisteredSourceOperation(root, "embedding", operation); operation = undefined;
      await coordinator.wake();
      assert.equal((await service.embeddingStatus()).indexedSources, 2, "Owner release resumes the current source");
    }
  } finally {
    if (operation) await operations.finishRegisteredSourceOperation(root, "embedding", operation);
    coordinator.dispose(); await rm(root, { recursive: true, force: true });
  }
});

test("managed sources from any package are excluded from automatic embedding", async () => {
  const root = await createProject();
  const source = "sources/other-law.txt";
  try {
    await writeFile(path.join(root, source), "Managed statute text");
    await processBasicTextSource(root, source);
    const registry = await readSourceRegistry(root), record = registry.sources[source]!;
    applyManagedSourceDescription(record, {packageId: "legal.other", packageVersion: "1", sourceVersion: "1", sha256: record.sourceSha256!, sourcePaths: [source]});
    await saveSourceRegistry(root, registry);
    const { selectEmbeddableSources, loadSearchSources } = await import("../src/embedding/projectCorpus.js");
    const automatic = await selectEmbeddableSources(root);
    assert.ok(!automatic.sources.some(item => item.relativePath === source));
    assert.ok(automatic.excluded.some(item => item.sourcePath === source && item.reason === "system_source"));
    assert.equal((await loadSearchSources(root, [source])).sources.length, 0);
    await assert.rejects(loadEmbeddableSources(root, [source]), /do not require embedding/);
    const status = await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source);
    assert.equal(status.sources[0]!.state, "system_source");
  } finally { await rm(root, {recursive: true, force: true}); }
});
