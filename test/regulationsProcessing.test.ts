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
import { readSourceRegistry, saveSourceRegistry } from "../src/sources/sourceRegistry.js";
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
    await assert.rejects(loadEmbeddableSources(root, [source]), /not complete/);
    await promisify(execFile)("python", [join(root, ".editorlm/tools/extract-html.py"), "--project-root", root, "--source", source]);
    const before = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(before.navigation!.complete, false);
    assert.equal(before.navigation!.version.canonicalTextSha256, null);
    const unscoped = await new ManagedToolService(root, async () => {}).sourceProcessingStatus();
    assert.match(unscoped.sources[0]!.nextAction!, /no summary is required/);
    const embedded = await loadEmbeddableSources(root, [source]);
    assert.match(embedded[0]!.text, /Section 1/);
    const current = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(current.navigation!.version.canonicalTextSha256, current.lastProcessed.canonicalTextSha256);
    assert.equal(current.navigation!.generalSummaryPath, undefined);
    await writeFile(join(root, current.lastProcessed.locationMapPath), "{}");
    await assert.rejects(loadEmbeddableSources(root, [source]), /not complete/);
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
    await promisify(execFile)("python", [join(root, ".editorlm/tools/extract-html.py"), "--project-root", root, "--source", source]);
    const registry = JSON.parse(await readFile(join(root, ".editorlm/state/source-registry.json"), "utf8"));
    const processed = registry.sources[source].lastProcessed;
    const text = await readFile(join(root, processed.parsedTextPath), "utf8");
    assert.ok(text.length > 10000, "the regulations must produce usable canonical text");
    const locations = await readFile(join(root, processed.locationMapPath), "utf8");
    assert.ok(locations.includes(source), "locations refer to the approved registered copy");
    assert.deepEqual(await readFile(retained), original);
    assert.deepEqual(await readFile(join(root, source)), original);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
