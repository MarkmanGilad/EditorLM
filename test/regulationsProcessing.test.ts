import { validCoverage } from "../src/shared/sourceCoverage.js";
import { submitSourceCoverage } from "../src/sources/sourceCoverage.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { initializeTestProject as initializeProject } from "./projectFixture.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { applyManagedSummaryRequirement } from "../src/sources/summaryPolicy.js";
import { currentSourceVersion, readSourceRegistry, saveSourceRegistry } from "../src/sources/sourceRegistry.js";
import { loadEmbeddableSources } from "../src/embedding/projectCorpus.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";

test("managed regulations reconcile Python conversion lazily, without skipping location validation", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-managed-regulations-"));
  const source = "sources/regulations.html";
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await writeFile(join(root, source), "<html><body><h1>Regulations</h1><p>Section 1</p></body></html>");
    await processBasicTextSource(root, source);
    const registry = await readSourceRegistry(root);
    const record = registry.sources[source]!;
    applyManagedSummaryRequirement(record, { packageId: "medical.il-disability", packageVersion: "1.0.0", sourceVersion: "1.0.0", sha256: record.sourceSha256! });
    await saveSourceRegistry(root, registry);
    await assert.rejects(loadEmbeddableSources(root, [source]), /Canonical text is unavailable/);
    await processBasicTextSource(root, source);
    await promisify(execFile)("python", [join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    const before = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(before.navigation!.complete, false);
    assert.equal(before.navigation!.version.canonicalTextSha256, null);
    const unscoped = await new ManagedToolService(root, async () => {}).sourceProcessingStatus();
    assert.match(unscoped.sources[0]!.nextAction!, /submit_source_coverage/);
    assert.match((await loadEmbeddableSources(root, [source]))[0]!.text, /Section 1/);
    await submitSourceCoverage(root, source, {
      submission_id: "inspect-law", version: await currentSourceVersion(root, source, before),
      location_map_sha256: before.lastProcessed.locationMapSha256,
      scope: { kind: "whole", context: "Regulations", description: "Entire simple HTML fixture" }, tool: { name: "Fixture inspection", version: "1" }, results: [],
      domains: before.lastProcessed.coverage.domains.map((d: any) => ({ ...d, status: "reviewed", scanned: true,
        presence: d.id === "text" ? "present" : "absent",
        ...(d.id === "text" ? { canonicalRanges: [[1, before.lastProcessed.lineCount]] } : {}),
        basis: d.id === "text" ? "Compared the entire fixture: h1 Regulations and p Section 1 are both retained; no other text-bearing elements or attributes"
          : "Fixture contains only h1 and p; no styles, scripts or external objects" }))
    });
    const beforeEmbedding = await readFile(join(root, '.editorlm/state/source-registry.json'), 'utf8');
    const embedded = await loadEmbeddableSources(root, [source]);
    assert.match(embedded[0]!.text, /Section 1/);
    assert.equal(await readFile(join(root, '.editorlm/state/source-registry.json'), 'utf8'), beforeEmbedding);
    await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source, { refresh: true });
    const current = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(current.navigation!.version.canonicalTextSha256, current.lastProcessed.canonicalTextSha256);
    assert.equal(current.navigation!.generalSummaryPath, undefined);
    await writeFile(join(root, current.lastProcessed.locationMapPath), "{}");
    await assert.rejects(loadEmbeddableSources(root, [source]), /Location map does not match/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("approved retained regulations use ordinary HTML source processing without altering the retained law", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-regulations-source-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const retained = join(root, ".editorlm/law/impairment-schedule/DisabilityStatue.html");
    // Simulate a retained original; core setup no longer provisions law.
    await mkdir(join(root, ".editorlm/law/impairment-schedule"), { recursive: true });
    await copyFile(join("resources", "Law", "DisabilityStatue.html"), retained);
    const original = await readFile(retained);
    const source = "sources/regulations/DisabilityStatue.html";
    await mkdir(join(root, "sources/regulations"));
    await copyFile(retained, join(root, source));
    await processBasicTextSource(root, source);
    await promisify(execFile)("python", [join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    const registry = JSON.parse(await readFile(join(root, ".editorlm/state/source-registry.json"), "utf8"));
    const processed = registry.sources[source].lastProcessed;
    const text = await readFile(join(root, processed.parsedTextPath), "utf8");
    assert.ok(text.length > 10000, "the regulations must produce usable canonical text");
    const locations = await readFile(join(root, processed.locationMapPath), "utf8");
    assert.ok(locations.includes(source), "locations refer to the approved registered copy");
    const coverage = processed.coverage;
    assert.equal(validCoverage(coverage, "html"), true);
    assert.ok(coverage.domains.length < 20, "real statute coverage must remain bounded");
    assert.ok(Buffer.byteLength(JSON.stringify(coverage)) < 16_000);
    assert.ok(Buffer.byteLength(JSON.stringify(registry)) < 64_000);
    const map = JSON.parse(locations);
    const summary = map.htmlInventory.summaries.presentation;
    assert.ok(summary.count > 14_000);
    assert.ok(summary.uniqueCount < 400);
    assert.ok(summary.items.every((item: any) => item.examples.length <= 3));
    assert.ok(!JSON.stringify(coverage).includes('"items"'), "inventory detail belongs only in the map");
    const pythonValidity = await promisify(execFile)("python", ["-B", "-c", "import json,sys;sys.path.insert(0,sys.argv[1]);from source_coverage import valid_coverage;r=json.load(open(sys.argv[2],encoding='utf-8'));print(valid_coverage(r['sources'][sys.argv[3]]['lastProcessed']['coverage'],'html'))", join(root, ".editorlm/tools"), join(root, ".editorlm/state/source-registry.json"), source]);
    assert.equal(pythonValidity.stdout.trim(), "True");
    const status = await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source);
    assert.ok(Buffer.byteLength(JSON.stringify(status)) < 64_000);
    const current = (await readSourceRegistry(root)).sources[source]!;
    assert.notEqual(current.lastProcessed.coverage.invalidated, true);
    // Round-trip unresolved decisions without interpreting the real law: this
    // proves the report is publishable, not that the statute was reviewed.
    const published = await submitSourceCoverage(root, source, {
      submission_id: "statute-pending-roundtrip",
      version: await currentSourceVersion(root, source, current),
      location_map_sha256: current.lastProcessed.locationMapSha256,
      scope: { kind: "whole", context: "Contract acceptance", description: "Real statute fixture; pending reviews retained" },
      tool: { name: "Contract test", version: "1" }, domains: coverage.domains, results: [],
    });
    assert.equal(published.coverageComplete, false);
    assert.equal(validCoverage((await readSourceRegistry(root)).sources[source]!.lastProcessed.coverage, "html"), true);
    assert.deepEqual(await readFile(retained), original);
    assert.deepEqual(await readFile(join(root, source)), original);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
