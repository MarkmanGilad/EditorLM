import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { loadEmbeddableSources } from "../src/embedding/projectCorpus.js";
import { sourceDomains, validSourceLifecycle } from "../src/shared/sourceState.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { checkReferences } from "../src/sources/referenceChecker.js";
import { currentSourceVersion, readSourceRegistry, registeredComplete, renderCorpus, updateSourceNavigation } from "../src/sources/sourceRegistry.js";
import { correctDirectSourceText } from "../src/sources/sourceText.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";

const source = "sources/report.md";
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-processing-contract-"));
  await mkdir(path.join(root, "sources"));
  await mkdir(path.join(root, "work"));
  await writeProjectSettings(root, { layoutVersion: 2, conversation: "English", artifact: "English" });
  await writeFile(path.join(root, "AGENTS.md"), "Test project\n");
  await writeFile(path.join(root, ".editorlm/PROJECT_MAP.md"), "Test project\n");
  await mkdir(path.join(root, ".editorlm/state"), { recursive: true });
  await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify({ schemaVersion: 2, sources: {}, deletedSources: {}, approvals: {}, unresolvedIdentities: {} }));
  await writeFile(path.join(root, source), "First finding.\nSecond finding.\n");
  await processBasicTextSource(root, source);
  return root;
}

test("source completion requires a nonblank description in both corpus renderers", async t => {
  const root = await fixture(); t.after(() => rm(root, { recursive: true, force: true }));
  const registry = await readSourceRegistry(root), record = registry.sources[source]!;
  const version = await currentSourceVersion(root, source, record);
  await assert.rejects(updateSourceNavigation(root, source, version, { complete: true }), /description/);
  await assert.rejects(updateSourceNavigation(root, source, version, { description: " \n\t", complete: true }), /description/);
  await updateSourceNavigation(root, source, version, { description: "Two recorded findings.", complete: true });
  const complete = await readSourceRegistry(root);
  const variants = [undefined, "", " \n\t", "Two recorded findings."].map(description => {
    const variant = structuredClone(complete);
    variant.sources[source]!.navigation!.description = description;
    return variant;
  });
  const script = "import sys,json\nsys.path.insert(0,'resources/project-shell/tools')\nfrom registry_state import render_corpus\nprint(json.dumps([render_corpus(r) for r in json.loads(sys.argv[1])]))";
  const python = await promisify(execFile)("python", ["-B", "-c", script, JSON.stringify(variants)]);
  const maps: string[] = JSON.parse(python.stdout);
  for (const [index, variant] of variants.entries()) {
    assert.equal(registeredComplete(variant.sources[source]!, source), index === 3);
    assert.equal(maps[index], renderCorpus(variant));
    assert.match(maps[index]!, index === 3 ? /Status: complete/ : /Status: incomplete/);
  }
});

test("processing exposes only the three source domains and rejects removed publication fields", async t => {
  const root = await fixture(); t.after(() => rm(root, { recursive: true, force: true }));
  const record = (await readSourceRegistry(root)).sources[source]!;
  const version = await currentSourceVersion(root, source, record);
  assert.deepEqual(sourceDomains, ["extraction", "completion", "embedding"]);
  assert.deepEqual(Object.keys(record.versions[record.currentVersion].domains), sourceDomains);
  assert.equal(validSourceLifecycle(record), true);
  for (const field of ["generalSummaryPath", "contextSummary", "summaryComplete", "summaryDirectory"]) {
    await assert.rejects(updateSourceNavigation(root, source, version, { [field]: "work/requested.md" }), /unsupported|not allowed/i);
  }
  await assert.rejects(updateSourceNavigation(root, source, version, { approval: {
    id: "removed-domain", domains: ["summary"], scope: { kind: "whole_source" },
    maintainOnUpdate: false, requestQuote: "Write a document.",
  } }), /approval.domains/);
  const status = await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source);
  for (const field of ["summaryPaths", "summarySelection"]) assert.equal(Object.hasOwn(status.sources[0]!, field), false);
  assert.deepEqual((await readSourceRegistry(root)).approvals, {});
  assert.deepEqual(await readdir(path.join(root, ".editorlm", "knowledge")), ["corpus"]);
  assert.deepEqual(await readdir(path.join(root, "work")), []);
});

test("requested work documents use ordinary references, stay outside retrieval and are never maintained with source text", async t => {
  const root = await fixture(); t.after(() => rm(root, { recursive: true, force: true }));
  const record = (await readSourceRegistry(root)).sources[source]!;
  const version = await currentSourceVersion(root, source, record);
  await updateSourceNavigation(root, source, version, { description: "Two recorded findings.", complete: true });
  const document = "work/requested.md";
  const body = `<!-- editorlm-source-versions: ${JSON.stringify({ schemaVersion: 1, sources: { [source]: version } })} -->\nFirst finding. [${source}#L1]\n`;
  await writeFile(path.join(root, document), body);
  assert.ok((await checkReferences(root, [document])).findings.every(item => item.status === "valid"));
  const before = await loadEmbeddableSources(root, [source]);
  await writeFile(path.join(root, document), body + "\nUser-authored addition.\n");
  assert.deepEqual(await loadEmbeddableSources(root, [source]), before);
  await assert.rejects(loadEmbeddableSources(root, [document]), /source|evidence/i);
  const saved = await readFile(path.join(root, document), "utf8");
  await correctDirectSourceText(root, source, version, "Corrected finding.\nSecond finding.\n", "original_verified");
  assert.equal(await readFile(path.join(root, document), "utf8"), saved);
  assert.equal((await checkReferences(root, [document])).findings[0]!.status, "stale");
  assert.deepEqual(await readdir(path.join(root, ".editorlm", "knowledge")), ["corpus"]);
  assert.deepEqual(await readdir(path.join(root, "work")), ["requested.md"]);
});
