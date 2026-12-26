const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { OcrGatewayClient, OcrGatewayError } = require("../out/src/gateway/ocrGatewayClient.js");
const { advanceAzureOcr, configureAzureOcr, SourceProcessingDeferred } = require("../out/src/sources/azureOcrWork.js");
const { SourceProcessingQueue } = require("../out/src/sources/sourceProcessingQueue.js");
const { initializeTestProject } = require("../out/test/projectFixture.js");
const { waitForSourceProcessing, removeSourceProcessingFixture } = require("../out/test/sourceProcessingFixtures.js");
const { refreshManagedProjectShell } = require("../out/src/project/projectInitializer.js");
const { ManagedToolService, disposeSourceProcessingQueues, sourceProcessingHasPendingWork } = require("../out/src/tools/managedToolService.js");
const { readSourceRegistry } = require("../out/src/sources/sourceRegistry.js");
const { processExistingBasicTextSources } = require("../out/src/sources/basicProcessing.js");
const { EditorLmEmbeddingService } = require("../out/src/embedding/embeddingService.js");
const { SourceEmbeddingMaintenance } = require("../out/src/embedding/sourceEmbeddingMaintenance.js");
const { EmbeddingIndexStore } = require("../out/src/embedding/indexStore.js");

const sha = data => createHash("sha256").update(data).digest("hex");
const session = { getActiveAccessToken: async () => "synthetic" };
const invalid = "azure_ocr_request_invalid";
const refused = (status = 403, code = invalid) => Response.json({ code }, { status });

for (const timing of ["during upload", "before watcher registration", "after lost receipt"]) test(`moving a scan ${timing} preserves its OCR receipt`, async t => {
  const runtime = (process.env.EDITORLM_DESKTOP_SESSION_FILE && process.env.EDITORLM_DESKTOP_PYTHON)
    || path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe");
  if (process.platform !== "win32" || !await fs.access(runtime).then(() => true, () => false)) {
    return t.skip("Installed document Python required");
  }
  const root = await fs.mkdtemp(path.join(tmpdir(), "ocr-move-"));
  const from = "sources/printed.png", to = "sources/מסמכים להעברה/סריקה #1 %.png";
  const service = new ManagedToolService(root, async () => { throw Error("Unexpected agent call"); });
  const resultJson = JSON.stringify({ status: "succeeded", analyzeResult: {
    modelId: "prebuilt-read", apiVersion: "2024-11-30", pages: [{
      pageNumber: 1, width: 1600, height: 800, unit: "pixel", angle: 0,
      lines: [{ content: "Synthetic scan 123456", polygon: [80,100,900,100,900,160,80,160] }],
      words: [{ content: "Synthetic", confidence: 0.99, polygon: [80,100,250,100,250,160,80,160] }],
    }]
  } });
  const events = [];
  const success = { status: "succeeded", resultJson, resultSha256: sha(resultJson) };
  let moved = false, job;
  configureAzureOcr({
    async submit(id, data, digest, pages, type, signal) {
      events.push("submit");
      assert.equal(job, undefined, "unexpected second upload");
      job = id;
      if (timing !== "during upload") return success;
      await fs.rename(path.join(root, from), path.join(root, to));
      await processExistingBasicTextSources(root);
      await service.resumeSourceProcessing();
      moved = true;
      signal.throwIfAborted();
      return { status: "running" };
    },
    async poll(id) {
      assert.equal(id, job);
      events.push("poll");
      return success;
    },
    async acknowledge(id, digest) {
      assert.equal(id, job);
      assert.equal(digest, sha(resultJson));
      events.push("ack");
      if (timing === "after lost receipt" && !moved) {
        // Simulate a sync interruption after durable download, before the
        // service ever received our first acknowledgement.
        const request = (await readSourceRegistry(root)).sources[from].extractionRequest;
        const batch = path.join(root, ".editorlm", "ocr-jobs", request.id);
        assert.equal(await fs.readFile(path.join(batch, "batch-0000.result.json"), "utf8"), resultJson);
        await fs.unlink(path.join(batch, "batch-0000.result.json"));
        await fs.unlink(path.join(batch, "batch-0000.payload"));
        await fs.rename(path.join(root, from), path.join(root, to));
        moved = true;
        throw new OcrGatewayError("azure_ocr_unavailable", true);
      }
      if (timing === "before watcher registration") {
        await fs.rename(path.join(root, from), path.join(root, to));
        moved = true;
      }
      return { status: "acknowledged" };
    },
  });
  try {
    await initializeTestProject(root);
    await fs.mkdir(path.dirname(path.join(root, to)), { recursive: true });
    require("node:child_process").execFileSync(runtime, ["-B", "-c",
      "from PIL import Image;import sys;Image.new('RGB',(1600,800),'white').save(sys.argv[1])", path.join(root, from)]);
    await processExistingBasicTextSources(root);
    const original = (await readSourceRegistry(root)).sources[from];
    await service.resumeSourceProcessing();
    const deadline = Date.now() + 15000;
    while (!moved && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(moved);
    if (timing !== "during upload") {
      while ((await readSourceRegistry(root)).sources[from].activeOperations?.extraction && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      const pending = (await readSourceRegistry(root)).sources[from];
      assert.ok(pending.extractionRequest, JSON.stringify(pending.lastAttempt));
      if (timing === "after lost receipt") {
        disposeSourceProcessingQueues();
        while (sourceProcessingHasPendingWork() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
        assert.equal(sourceProcessingHasPendingWork(), false);
        const journal = path.join(root, ".editorlm", "ocr-jobs", pending.extractionRequest.id, "batch-0000.job.json");
        const saved = JSON.parse(await fs.readFile(journal, "utf8"));
        assert.equal(saved.phase, "saved");
        assert.equal(saved.id, job);
        assert.equal(saved.resultSha256, sha(resultJson));
        // Stand in for a prior managed copy without running old code. Keep
        // user-authored work, skills and outstanding jobs across shell refresh.
        const helper = path.join(root, ".editorlm", "tools", "azure_ocr.py");
        const approved = await fs.readFile(helper);
        const personal = path.join(root, "user Skills", "פרטי.md");
        const draft = path.join(root, "work", "מסמך.md");
        await fs.writeFile(personal, "keep user skill");
        await fs.writeFile(draft, "שמור את הקובץ");
        await fs.writeFile(helper, "# inert older tool fixture");
        await refreshManagedProjectShell(root);
        assert.deepEqual(await fs.readFile(helper), approved);
        assert.equal(await fs.readFile(personal, "utf8"), "keep user skill");
        assert.equal(await fs.readFile(draft, "utf8"), "שמור את הקובץ");
        assert.deepEqual(JSON.parse(await fs.readFile(journal, "utf8")), saved);
        // Advance only this disposable fixture's persisted retry clock.
        await fs.writeFile(journal, JSON.stringify({ ...saved, retryAt: 0 }));
      }
      await processExistingBasicTextSources(root);
      await service.resumeSourceProcessing();
    }
    const finished = await waitForSourceProcessing(root, to);
    assert.deepEqual(events, timing === "during upload" ? ["submit", "poll", "ack"]
      : timing === "after lost receipt" ? ["submit", "ack", "poll", "ack"] : ["submit", "ack"]);
    assert.equal(finished.sourceId, original.sourceId);
    assert.equal((await readSourceRegistry(root)).sources[from], undefined);
    assert.match(await fs.readFile(path.join(root, finished.lastProcessed.parsedTextPath), "utf8"), /Synthetic scan/);
    if (timing === "after lost receipt") {
      const inputs = [];
      const index = new EditorLmEmbeddingService(root, {
        async accountSnapshot() {
          return { schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now()+300000).toISOString(),
            accountStatus: "active", allowanceTokens: 100000, usedTokens: 0, reservedTokens: 0,
            model: "text-embedding-3-large", pricingVersion: "test-v1", inputMicrousdPerMillionTokens: 130000 };
        },
        async embed(_, request) {
          inputs.push(request.chunks);
          return { embeddings: request.chunks.map(() => [1, 0]), usage: { totalTokens: 10, basis: "measured", chargedTokens: 10 } };
        },
      });
      assert.equal((await index.maintainSourceEmbedding(to)).status, "finished");
      const found = await index.semanticSearch("מצא את הסריקה", [to]);
      assert.equal(found.status, "ok");
      assert.deepEqual(found.searchedSourcePaths, [to]);
      assert.equal(found.results.length, 1);
      assert.equal(found.results[0].sourcePath, to);
      assert.equal(found.results[0].sourceRevision.sourceId, original.sourceId);
      assert.equal(found.results[0].sourceRevision.versionId, original.currentVersion);
      assert.match(found.results[0].excerpt, /Synthetic scan 123456/);
      assert.ok(found.results[0].sourceLocations.length);
      assert.equal(inputs.length, 2, "one source embedding and one query");
      await index.semanticSearch("מצא את הסריקה", [to]);
      assert.equal(inputs.length, 2, "the second query reuses its vector");
    }
  } finally {
    configureAzureOcr(undefined);
    await removeSourceProcessingFixture(root);
  }
});

for (const change of ["replacement", "deletion", "shutdown"]) test(`OCR still stops on ${change} after a move`, async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "ocr-stop-"));
  const from = "sources/a.pdf", to = "sources/b.pdf";
  let signals, release;
  const closed = new Promise(resolve => { release = resolve; });
  const errors = [];
  const queue = new SourceProcessingQueue(root, async (_, request, operation, pathSignal, ocrSignal) => {
    signals = { pathSignal, ocrSignal };
    await closed;
  }, error => errors.push(error));
  try {
    await initializeTestProject(root);
    await fs.writeFile(path.join(root, from), "original");
    await processExistingBasicTextSources(root);
    await queue.submit(from, { mode: "ocr", languages: ["eng"] });
    await fs.rename(path.join(root, from), path.join(root, to));
    await processExistingBasicTextSources(root);
    await queue.wake();
    assert.equal(signals.pathSignal.aborted, true);
    assert.equal(signals.ocrSignal.aborted, false);
    if (change === "shutdown") queue.dispose();
    else {
      if (change === "replacement") await fs.writeFile(path.join(root, to), "replacement");
      else await fs.unlink(path.join(root, to));
      await processExistingBasicTextSources(root);
      await queue.wake();
    }
    assert.equal(signals.ocrSignal.aborted, true);
  } finally {
    queue.dispose();
    release();
    const deadline = Date.now() + 10000;
    while (queue.hasPendingWork && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(queue.hasPendingWork, false);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    assert.deepEqual(errors, []);
  }
});

for (const timing of ["before", "after", "cached"]) test(`a move during index publication reuses saved vectors (${timing})`, async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "embedding-move-"));
  const from = "sources/original.md", to = "sources/renamed.md";
  let calls = 0;
  const attempts = [];
  const service = new EditorLmEmbeddingService(root, {
    async accountSnapshot() {
      return { schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now()+300000).toISOString(),
        accountStatus: "active", allowanceTokens: 100000, usedTokens: 0, reservedTokens: 0,
        model: "text-embedding-3-large", pricingVersion: "test-v1", inputMicrousdPerMillionTokens: 130000 };
    },
    async embed(_, request) {
      calls++;
      if (timing !== "cached") await fs.rename(path.join(root, from), path.join(root, to));
      if (timing === "before") await processExistingBasicTextSources(root);
      return { embeddings: request.chunks.map(() => [1, 0]), usage: { totalTokens: 10, basis: "measured", chargedTokens: 10 } };
    },
  });
  const maintenance = new SourceEmbeddingMaintenance(root, async () => true, async source => {
    attempts.push(source);
    return service.maintainSourceEmbedding(source);
  });
  try {
    await initializeTestProject(root);
    const text = "Synthetic embedding test document.";
    if (timing === "cached") {
      await fs.writeFile(path.join(root, "sources/seed.md"), text);
      await processExistingBasicTextSources(root);
      assert.equal((await service.maintainSourceEmbedding("sources/seed.md")).status, "finished");
      const mark = EmbeddingIndexStore.prototype.markQuoteStatus;
      t.mock.method(EmbeddingIndexStore.prototype, "markQuoteStatus", function (id, status) {
        mark.call(this, id, status);
        if (status === "executing") require("node:fs").renameSync(path.join(root, from), path.join(root, to));
      });
    }
    await fs.writeFile(path.join(root, from), text);
    await processExistingBasicTextSources(root);
    await maintenance.wake();
    if (timing !== "before") {
      await processExistingBasicTextSources(root);
      const missing = t.mock.method(EmbeddingIndexStore.prototype, "reusableVectorForChunk", () => undefined);
      await maintenance.wake();
      const incomplete = (await readSourceRegistry(root)).sources[to];
      assert.equal(incomplete.versions[incomplete.currentVersion].domains.embedding.status, "failed");
      assert.ok(missing.mock.callCount() > 0);
      missing.mock.restore();
    }
    await maintenance.wake();
    const record = (await readSourceRegistry(root)).sources[to];
    const domain = record.versions[record.currentVersion].domains.embedding;
    assert.equal(domain.status, "finished", domain.note);
    assert.equal((await service.embeddingStatus([to])).indexedSources, 1);
    assert.equal(calls, 1);
    assert.deepEqual(attempts, timing === "before" ? [from, to] : [from]);
  } finally {
    maintenance.dispose();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("a dispatched OCR job with a lost PUT reply resumes by ID and saves before acknowledgement", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "ocr-dispatched-"));
  try {
    const binding = { sourceId: randomUUID(), versionId: "v1", sourceSha256: sha("source") };
    const request = { ...binding, id: randomUUID(), languages: ["eng", "heb"], mode: "ocr",
      requestedAt: new Date().toISOString() };
    const dir = path.join(root, ".editorlm", "ocr-jobs", request.id);
    const journal = path.join(dir, "batch-0000.job.json");
    const result = "batch-0000.result.json", payload = "batch-0000.payload", pages = [6, 7, 12];
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, payload), "synthetic");
    await fs.writeFile(path.join(dir, "request.json"), JSON.stringify({ binding, pages, batches: [
      { index: 0, pages, payload, result, bytes: 9, sha256: sha("synthetic"), contentType: "application/pdf" }
    ] }));
    const resultJson = JSON.stringify({ status: "succeeded", analyzeResult: {
      apiVersion: "2024-11-30", modelId: "prebuilt-read",
      pages: pages.map((_, i) => ({ pageNumber: i + 1, width: 8, height: 11, unit: "inch" }))
    } });
    const calls = [];
    const client = new OcrGatewayClient(session, async (url, init) => {
      const job = JSON.parse(await fs.readFile(journal, "utf8"));
      const endpoint = new URL(String(url)).pathname;
      calls.push(`${init.method} ${endpoint}`);
      if (endpoint.endsWith("/admission")) {
        return calls.length === 1 ? Response.json({ status: "admitted" }) : refused();
      }
      if (init.method === "PUT") throw Error("lost response after dispatch");
      if (init.method === "GET") return calls.length === 4 ? Response.json({ status: "running" })
        : Response.json({ status: "succeeded", resultJson, resultSha256: sha(resultJson) });
      if (job.phase === "saved" && await fs.readFile(path.join(dir, result), "utf8") === resultJson
        && init.body === JSON.stringify({ resultSha256: sha(resultJson) })) return Response.json({ status: "acknowledged" });
      return refused();
    });
    const run = () => advanceAzureOcr(root, request, new AbortController().signal, client, () => true);
    const wake = async phase => {
      await assert.rejects(run(), SourceProcessingDeferred);
      const job = JSON.parse(await fs.readFile(journal, "utf8"));
      assert.equal(job.phase, phase);
      await fs.writeFile(journal, JSON.stringify({ ...job, retryAt: 0 }));
      return job.id;
    };
    const id = await wake("submitting");
    assert.equal(await wake("running"), id);
    await run();
    await run();
    const route = `/v1/jobs/${id}`;
    assert.deepEqual(calls, [`POST ${route}/admission`, `PUT ${route}`, `POST ${route}/admission`,
      `GET ${route}`, `GET ${route}`, `POST ${route}/ack`]);
    assert.equal(JSON.parse(await fs.readFile(journal, "utf8")).phase, "acknowledged");
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("a dispatch racing the PUT admission check recovers the result without repeating the upload", async () => {
  const calls = [];
  const result = { status: "succeeded", resultJson: "{}", resultSha256: sha("{}") };
  const client = new OcrGatewayClient(session, async (_, init) => {
    calls.push(init.method);
    if (init.method === "POST") return Response.json({ status: "admitted" });
    return init.method === "PUT" ? refused() : Response.json(result);
  });
  assert.deepEqual(await client.submit(randomUUID(), Buffer.from("x"), sha("x"), 1, "application/pdf",
    new AbortController().signal), result);
  assert.deepEqual(calls, ["POST", "PUT", "GET"]);
});

test("a truncated successful upload receipt is recovered by ID without a second PUT", async () => {
  const calls = [], id = randomUUID();
  const client = new OcrGatewayClient(session, async (url, init) => {
    calls.push([init.method, new URL(url).pathname]);
    if (init.method === "POST") return Response.json({ status: "admitted" });
    if (init.method === "PUT") return new Response('{"status":"run');
    return Response.json({ status: "running" });
  });
  const result = await client.submit(id, Buffer.from("x"), sha("x"), 1, "application/pdf", new AbortController().signal);
  assert.equal(result.status, "running");
  const route = `/v1/jobs/${id}`;
  assert.deepEqual(calls, [["POST", route + "/admission"], ["PUT", route], ["GET", route]]);
});

test("a broken admission response sends no document and a broken ACK stays retryable", async () => {
  const calls = [];
  const client = new OcrGatewayClient(session, async (url, init) => {
    calls.push([init.method, new URL(url).pathname]);
    return new Response('{"status":');
  });
  const id = randomUUID(), route = `/v1/jobs/${id}`, signal = new AbortController().signal;
  const invalidReply = error => error instanceof OcrGatewayError && error.code === "azure_ocr_response_invalid" && error.retryable;
  await assert.rejects(client.submit(id, Buffer.from("x"), sha("x"), 1, "application/pdf", signal), invalidReply);
  await assert.rejects(client.acknowledge(id, sha("result"), signal), invalidReply);
  assert.deepEqual(calls, [["POST", route + "/admission"], ["POST", route + "/ack"]]);
});

test("only an upload conflict permits a status lookup on rejection and missing jobs preserve the rejection", async () => {
  for (const [status, code, lookup] of [[403, invalid, true], [400, invalid, false], [409, invalid, false],
    [403, "azure_ocr_consent_required", false], [402, "azure_ocr_allowance_required", false]]) {
    const calls = [];
    const client = new OcrGatewayClient(session, async (_, init) => {
      calls.push(init.method);
      return init.method === "GET" ? refused(404, "azure_ocr_request_not_found") : refused(status, code);
    });
    await assert.rejects(client.submit(randomUUID(), Buffer.from("x"), sha("x"), 1, "application/pdf",
      new AbortController().signal), error => error instanceof OcrGatewayError && error.code === code);
    assert.deepEqual(calls, lookup ? ["POST", "GET"] : ["POST"]);
  }
});

test("valid JSON with an unusable upload receipt polls only the original job without accepting coerced fields", async () => {
  for (const value of [null, [], {}, {status:["running"]}, {status:"admitted"}, {status:"succeeded",resultJson:"partial"}]) {
    const id=randomUUID(), calls=[];
    const client=new OcrGatewayClient(session,async(url,init)=>{
      calls.push(init.method);
      assert.equal(new URL(url).pathname,"/v1/jobs/"+id+(init.method==="POST"?"/admission":""));
      if (init.method==="POST") return Response.json({status:"admitted"});
      return Response.json(init.method==="PUT"?value:{status:"running"});
    });
    assert.equal((await client.submit(id,Buffer.from("x"),sha("x"),1,"application/pdf",new AbortController().signal)).status,"running");
    assert.deepEqual(calls,["POST","PUT","GET"]);
  }
});
