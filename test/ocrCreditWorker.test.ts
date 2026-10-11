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
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { configureAzureOcr } from "../src/sources/azureOcrWork.js";
import { waitForSourceProcessing } from "./sourceProcessingFixtures.js";

test("actual source worker prepares cloud payload, persists result before acknowledgement and retains source", async t => {
  const runtime = path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe");
  if (process.platform !== "win32" || !await fs.access(runtime).then(() => true, () => false)) {
    t.skip("Installed document Python required; no download permitted."); return;
  }
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-cloud-ocr-worker-"));
  const source = "sources/printed.png";
  const raw = JSON.stringify({ status: "succeeded", analyzeResult: { modelId: "prebuilt-read", apiVersion: "2024-11-30", pages: [{
    pageNumber: 1, width: 1600, height: 800, unit: "pixel", angle: 0,
    lines: [{ content: "Synthetic cloud OCR 123456", polygon: [80,100,900,100,900,160,80,160] }],
    words: [{ content: "Synthetic", confidence: 0.99, polygon: [80,100,250,100,250,160,80,160] }],
  }] } });
  const hash = createHash("sha256").update(raw).digest("hex");
  let sends = 0, acknowledgements = 0;
  configureAzureOcr({
    async submit(id, data, sha, pages, media) {
      sends++;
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
    assert.deepEqual([sends, acknowledgements], [1,1]);
    await service.resumeSourceProcessing();
    assert.deepEqual([sends, acknowledgements], [1,1]);
    assert.equal((await readSourceRegistry(root)).sources[source]!.sourceId, finished.sourceId);
  } finally {
    disposeSourceProcessingQueues(); configureAzureOcr(undefined);
    await fs.rm(root, { recursive: true, force: true });
  }
});
