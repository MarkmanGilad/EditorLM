import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { initializeTestProject } from "./projectFixture.js";
import { ManagedToolService, disposeSourceProcessingQueues } from "../src/tools/managedToolService.js";
import { processBasicTextSource, processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { prepareSourceRestart } from "../src/sources/sourceReprocessing.js";
import { readSourceText } from "../src/sources/sourceText.js";
import { configureAzureOcr } from "../src/sources/azureOcrWork.js";
import { waitForSourceProcessing } from "./sourceProcessingFixtures.js";

async function testFolder(t: import("node:test").TestContext, prefix: string, deep: boolean) {
  const parent = await fs.mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => fs.rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  let root = parent;
  if (deep) {
    while (root.length < 300) root = path.join(root, "מסמכים בעברית ; English #1");
    await fs.mkdir(root, { recursive: true });
  }
  return root;
}

for (const deep of [false, true]) test("actual source worker prepares cloud payload, persists result before acknowledgement and retains source" + (deep ? " in a deep Hebrew project" : ""), async t => {
  const runtime = path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe");
  if (process.platform !== "win32" || !await fs.access(runtime).then(() => true, () => false)) {
    t.skip("Installed document Python required; no download permitted."); return;
  }
  const root = await testFolder(t, "editorlm-cloud-ocr-worker-", deep);
  const source = deep ? "sources/צילום #1 (סרוק).png" : "sources/printed.png";
  const raw = JSON.stringify({ status: "succeeded", analyzeResult: { modelId: "prebuilt-read", apiVersion: "2024-11-30", pages: [{
    pageNumber: 1, width: 1600, height: 800, unit: "pixel", angle: 0,
    lines: [{ content: "Synthetic cloud OCR 123456", polygon: [80,100,900,100,900,160,80,160] }],
    words: [{ content: "Synthetic", confidence: 0.99, polygon: [80,100,250,100,250,160,80,160] }],
  }] } });
  const hash = createHash("sha256").update(raw).digest("hex");
  let sends = 0, acknowledgements = 0, failRestart = false;
  const nativeFs = require("node:fs/promises") as typeof fs;
  const rename = nativeFs.rename;
  const transient = new Set(["batch-0000.job.json", "batch-0000.result.json"]);
  t.mock.method(nativeFs, "rename", async (from: string, to: string) => {
    if (transient.delete(path.basename(to))) throw Object.assign(Error("file is temporarily locked"), {code:"EPERM"});
    return rename(from,to);
  });
  configureAzureOcr({
    async submit(id, data, sha, pages, media) {
      sends++;
      if (failRestart) throw new Error("Synthetic recognition failed");
      assert.equal(pages, 1); assert.equal(media, "image/tiff");
      assert.equal(createHash("sha256").update(data).digest("hex"), sha);
      return { status: "succeeded", resultJson: raw, resultSha256: hash };
    },
    async poll() { throw Error("Synchronous synthetic provider must not be repolled"); },
    async acknowledge(id, sha) {
      assert.equal(sha, hash);
      const jobs = await fs.readdir(path.join(root, ".editorlm/ocr-jobs"));
      const saved = await Promise.all(jobs.map(job => fs.readFile(path.join(root, ".editorlm/ocr-jobs", job, "batch-0000.result.json"), "utf8")));
      assert.ok(saved.includes(raw), "Acknowledge only after the actual result file is durable");
      acknowledgements++; return { status: "acknowledged" };
    },
  });
  try {
    await initializeTestProject(root);
    await promisify(execFile)(runtime, ["-B", "-c", "from PIL import Image;import sys;Image.new('RGB',(1600,800),'white').save(sys.argv[1])", path.join(root, source)]);
    const original = await fs.readFile(path.join(root, source));
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => { throw Error("Agent must not be invoked"); });
    await service.resumeSourceProcessing();
    const finished = await waitForSourceProcessing(root, source);
    assert.equal(finished.versions[finished.currentVersion].domains.extraction.status, "finished", JSON.stringify(finished.lastAttempt));
    assert.match(await fs.readFile(path.join(root, finished.lastProcessed.parsedTextPath), "utf8"), /Synthetic cloud OCR 123456/);
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
    assert.equal(transient.size, 0, "Both the job and result must survive a transient Windows lock");
    assert.deepEqual([sends, acknowledgements], [1,1]);
    await service.resumeSourceProcessing();
    assert.deepEqual([sends, acknowledgements], [1,1]);
    assert.equal((await readSourceRegistry(root)).sources[source]!.sourceId, finished.sourceId);
    const { fingerprint } = await prepareSourceRestart(root, source);
    await service.restartSource(source, fingerprint);
    const fresh = await waitForSourceProcessing(root, source);
    assert.equal(fresh.versions[fresh.currentVersion].domains.extraction.status, "finished", JSON.stringify(fresh.lastAttempt));
    assert.equal(fresh.sourceId, finished.sourceId);
    assert.equal(fresh.versions[fresh.currentVersion].canonicalRevision, finished.versions[finished.currentVersion].canonicalRevision + 1);
    assert.notEqual(fresh.lastProcessed.ocrManifestPath, finished.lastProcessed.ocrManifestPath);
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
    assert.deepEqual([sends, acknowledgements], [2,2], "only the confirmed restart initiates another OCR job");
    await service.startSourceOcr(source, "ocr");
    await waitForSourceProcessing(root, source);
    assert.deepEqual([sends, acknowledgements], [2,2], "an ordinary retry must reuse the fresh result");
    const previous = (await readSourceRegistry(root)).sources[source]!;
    failRestart = true;
    await service.restartSource(source, (await prepareSourceRestart(root, source)).fingerprint);
    const failed = await waitForSourceProcessing(root, source);
    assert.equal(failed.versions[failed.currentVersion].domains.extraction.status, "failed");
    assert.deepEqual(failed.lastProcessed, previous.lastProcessed);
    assert.deepEqual(failed.ocrPending, previous.ocrPending);
    assert.equal(failed.versions[failed.currentVersion].canonicalRevision, previous.versions[previous.currentVersion].canonicalRevision);
    assert.match((await readSourceText(root, source)).text, /Synthetic cloud OCR 123456/);
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  } finally {
    disposeSourceProcessingQueues(); configureAzureOcr(undefined);
  }
});

for (const deep of [false, true]) test("mixed PDF retry after denied OCR journal rename recognizes only the eleven scans" + (deep ? " in a deep Hebrew project" : ""), async t => {
  const runtime = path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe");
  if (process.platform !== "win32" || !await fs.access(runtime).then(() => true, () => false)) {
    return t.skip("Installed document Python required");
  }
  const root = await testFolder(t, "editorlm-ocr-retry-", deep);
  const source = "sources/article.pdf";
  const native = "sources/text-layer.pdf";
  const fsModule: typeof fs = require("node:fs/promises");
  const rename = fsModule.rename;
  let locked = true, denied = 0;
  t.mock.method(fsModule, "rename", async (from: string, to: string) => {
    if (locked && path.basename(to) === "batch-0000.job.json") {
      denied++;
      throw Object.assign(Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: "EPERM" });
    }
    return rename(from, to);
  });
  const submitted: number[] = [];
  configureAzureOcr({
    async submit(_id, _data, _sha, pages, media) {
      assert.equal(media, "application/pdf");
      submitted.push(pages);
      const results = Array.from({length: pages}, (_, i) => ({
        pageNumber: i + 1, width: 8, height: 10, unit: "inch", lines: [{
          content: `Recognized body page ${i + 2}`, polygon: [1,1,7,1,7,1.2,1,1.2],
        }], words: [],
      }));
      const raw = JSON.stringify({status: "succeeded", analyzeResult: {modelId: "prebuilt-read", apiVersion: "2024-11-30", pages: results}});
      return { status: "succeeded", resultJson: raw, resultSha256: createHash("sha256").update(raw).digest("hex") };
    },
    async poll() { throw Error("Unexpected poll"); },
    async acknowledge() { return { status: "acknowledged" }; },
  });
  try {
    await initializeTestProject(root);
    await promisify(execFile)(runtime, ["-B", "-c", `import sys
from pathlib import Path
from pypdf import PdfReader,PdfWriter
sys.path.insert(0,'test')
from pdf_targeted_review_test import fixture
root=Path(sys.argv[1])
cover=PdfReader(fixture(root,b'BT /F1 12 Tf 40 100 Td (Cover with enough native text to pass the selectable text check.) Tj ET'))
scan=PdfReader(fixture(root,b'q 600 0 0 800 0 0 cm /I Do Q',crop=(0,0,600,800)))
for filename,body in [('article.pdf',scan),('text-layer.pdf',cover)]:
    writer=PdfWriter()
    writer.add_page(cover.pages[0])
    for _ in range(11): writer.add_page(body.pages[0])
    writer.write(root/'sources'/filename)
    writer.close()`, root]);
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => {});
    await service.extractSource(source);
    await waitForSourceProcessing(root, source);
    const partial = (await service.sourceProcessingStatus(source)).sources[0]!;
    assert.equal(partial.canonicalText?.reviewState?.scansWithoutText, 11);
    assert.equal(partial.state, "partial");
    assert.equal((partial.coverage as { complete: boolean }).complete, false);
    assert.equal(partial.nextAction, "editorlm_start_source_ocr");
    await service.extractSource(native);
    await waitForSourceProcessing(root, native);
    assert.notEqual((await service.sourceProcessingStatus(native)).sources[0]?.nextAction, "editorlm_start_source_ocr");
    await service.startSourceOcr(source, "ocr", undefined, ["eng"]);
    const failed = await waitForSourceProcessing(root, source);
    locked = false;
    assert.ok(denied > 1 && denied <= 21); assert.deepEqual(submitted, []);
    assert.match(failed.lastAttempt.error, /EPERM/);
    await processBasicTextSource(root, source);
    const retry = (await service.sourceProcessingStatus(source)).sources[0]!;
    assert.equal(retry.state, "failed"); assert.equal(retry.nextAction, "editorlm_start_source_ocr");
    assert.deepEqual(retry.nextActionArgs, {source, mode: "ocr", languages: ["eng"]});
    await assert.rejects(service.extractSource(source), {code: "source_ocr_retry_required"});
    await service.startSourceOcr(source, "ocr", undefined, retry.nextActionArgs!.languages);
    const finished = await waitForSourceProcessing(root, source);
    assert.deepEqual(submitted, [11]);
    assert.equal(finished.lastProcessed.ocrPageCount, 11, JSON.stringify(finished.lastAttempt));
    const manifest = JSON.parse(await fs.readFile(path.join(root, finished.lastProcessed.ocrManifestPath), "utf8"));
    assert.deepEqual(manifest.pages.map((p: {mode: string}) => p.mode), ["selectable", ...Array(11).fill("ocr")]);
    const text = await fs.readFile(path.join(root, finished.lastProcessed.parsedTextPath), "utf8");
    assert.match(text, /Cover with enough native text/);
    const map = JSON.parse(await fs.readFile(path.join(root, finished.lastProcessed.locationMapPath), "utf8"));
    const lines = text.split("\n");
    for (let page = 2; page <= 12; page++) {
      const entry = map.entries.find((e: {sourceLocation: string}) => e.sourceLocation === `page[${page}]`);
      assert.ok(entry, `Missing canonical location for page ${page}`);
      assert.ok(lines.slice(entry.parsedTextLineStart - 1, entry.parsedTextLineEnd).join("\n").includes(`Recognized body page ${page}`));
    }
    assert.equal(finished.lastAttempt.ocrRetry, undefined);
  } finally {
    disposeSourceProcessingQueues(); configureAzureOcr(undefined);
  }
});
