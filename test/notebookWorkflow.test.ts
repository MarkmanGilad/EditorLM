import { selectFixtureSummary } from "./summaryFixture.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { waitForSourceProcessing } from "./sourceProcessingFixtures.js";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { renderPython } from "./renderFixtures.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { readSourceRegistry, sourceSummaryDirectory, updateSourceNavigation } from "../src/sources/sourceRegistry.js";
import { loadEmbeddableSources } from "../src/embedding/projectCorpus.js";
import { readSourceText } from "../src/sources/sourceText.js";
import { checkReferences } from "../src/sources/referenceChecker.js";

test("notebook extraction, asset viewing, publication, readiness and embedding use one current evidence version", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-notebook-workflow-"));
  try {
    for (const dir of ["sources", "work", ".editorlm/tools", ".editorlm/state"]) await fs.mkdir(path.join(root, dir), { recursive: true });
    await fs.writeFile(path.join(root, "AGENTS.md"), "Test project");
    await fs.writeFile(path.join(root, ".editorlm/PROJECT_MAP.md"), "Test project");
    await fs.writeFile(path.join(root, ".editorlm/state/project-settings.json"), '{"layoutVersion":2}');
    for (const file of (await fs.readdir("resources/project-shell/tools")).filter(n => n.endsWith(".py"))) {
      await fs.copyFile(path.join("resources/project-shell/tools", file), path.join(root, ".editorlm/tools", file));
    }
    const source = "sources/lesson.ipynb";
    await promisify(execFile)(renderPython, ["-B", "-c", [
      "import sys,json,base64,io; from pathlib import Path; from PIL import Image",
      "b=io.BytesIO(); Image.new('RGB',(100,60),'red').save(b,'PNG')",
      "Path(sys.argv[1]).write_text(json.dumps({'nbformat':4,'cells':[{'cell_type':'code','source':'never_execute()','outputs':[{'output_type':'stream','text':'first\\nsecond\\n'},{'output_type':'display_data','data':{'image/png':base64.b64encode(b.getvalue()).decode()}}]}]}),encoding='utf-8')",
    ].join(";"), path.join(root, source)]);
    const original = await fs.readFile(path.join(root, source));
    const service = new ManagedToolService(root, async () => { throw new Error("No viewer window expected"); });
    await processBasicTextSource(root, source);
    await service.extractSource(source, { max_output_lines: 1 });
    await waitForSourceProcessing(root, source);
    assert.equal((await service.sourceProcessingStatus(source)).sources[0].state, "awaiting_visual_review");
    let queue = await service.getSourceVisualReview(source) as any;
    assert.equal(queue.pendingCount, 1);
    const image = await service.getRenderedPage(source, undefined, { asset_id: queue.items[0].assetId, source_sha256: queue.version.sourceSha256 });
    assert.equal(image.images[0].unitKind, "cell");
    assert.equal((await service.getSourceVisualReview(source) as any).pendingCount, 1);
    await assert.rejects(updateSourceNavigation(root, source, queue.version, { description: "Notebook", complete: true }));
    await service.submitSourceVisualReview(source, { version: queue.version, location_map_sha256: queue.locationMapSha256,
      element_id: queue.items[0].elementId, status: "reviewed", note: "Synthetic image inspected", reviewed_text: "A red rectangle", text_origin: "visual_description" });
    const read = await readSourceText(root, source, { max_lines: 300, max_chars: 40000 });
    assert.ok(read.lines.some(line => line.text.includes("A red rectangle") && (line.locations[0] as any).unitIndex === 1));
    await selectFixtureSummary(root, source);
    const summary = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
    await fs.mkdir(path.dirname(path.join(root, summary)), { recursive: true });
    await fs.writeFile(path.join(root, summary), `Stored code and red rectangle; output 1 truncated in cell 1. [L1-L${read.totalLines}]`);
    await assert.rejects(updateSourceNavigation(root, source, read.version, { description: "Notebook", generalSummaryPath: summary, context: "Test", complete: true }));
    await updateSourceNavigation(root, source, read.version, { description: "Notebook", generalSummaryPath: summary, context: "Test", complete: false });
    assert.equal((await service.sourceProcessingStatus(source)).sources[0].state, "partial");
    assert.equal((await loadEmbeddableSources(root, [source]))[0]!.reviewState?.verification, "not_assessed");
    const before = (await readSourceRegistry(root)).sources[source]!.lastProcessed;
    await service.extractSource(source, { max_output_lines: 1 });
    await waitForSourceProcessing(root, source);
    assert.deepEqual((await readSourceRegistry(root)).sources[source]!.lastProcessed, before);
    assert.equal((await checkReferences(root, [summary])).findings.some(f => f.status !== "valid"), false);
    await service.extractSource(source, { max_output_lines: 10 });
    await waitForSourceProcessing(root, source);
    const expanded = await readSourceText(root, source, { max_lines: 300, max_chars: 40000 });
    assert.ok(expanded.lines.some(line => line.text.includes("second")));
    assert.notEqual(expanded.version.canonicalTextSha256, read.version.canonicalTextSha256);
    const changedQueue = await service.getSourceVisualReview(source) as any;
    assert.equal(changedQueue.pendingCount, 1);
    assert.equal(changedQueue.items[0].previousReview.text, "A red rectangle");
    assert.equal(changedQueue.items[0].previousReview.requiresContextCheck, true);
    await service.submitSourceVisualReview(source, { version: changedQueue.version, location_map_sha256: changedQueue.locationMapSha256,
      element_id: changedQueue.items[0].elementId, status: "reviewed", note: "Rechecked unchanged image context", reviewed_text: "A red rectangle", text_origin: "visual_description" });
    const final = await readSourceText(root, source, { max_lines: 300, max_chars: 40000 });
    await fs.writeFile(path.join(root, summary), `Complete stored code, outputs and red rectangle. [L1-L${final.totalLines}]`);
    await updateSourceNavigation(root, source, final.version, { description: "Notebook", generalSummaryPath: summary, context: "Test", complete: true });
    const embedded = await loadEmbeddableSources(root, [source]);
    assert.match(embedded[0].text, /second/); assert.match(embedded[0].text, /A red rectangle/);
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("real notebook/PPTX extraction and notebook resource fixtures", async () => {
  for (const file of ["notebook_source_test.py", "pptx_source_test.py", "notebook_resources_test.py"]) {
    const result = await promisify(execFile)(renderPython, ["-B", `test/${file}`], { timeout: 60000, maxBuffer: 1000000 });
    assert.match(result.stderr, /OK/);
  }
});
