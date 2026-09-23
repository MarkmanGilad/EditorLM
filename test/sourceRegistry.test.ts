import { selectFixtureSummary } from "./summaryFixture.js";
import { publishFixtureCoverage } from "./coverageFixture.js";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm, stat, utimes, rename, link, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createHash } from "node:crypto";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { ManagedToolService, sourceProcessingDiagnostic } from "../src/tools/managedToolService.js";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { readCorpusProcessingStatus, loadEmbeddableSources } from "../src/embedding/projectCorpus.js";
import { corpusRelative, registryRelative, readSourceRegistry, currentSourceVersion, updateSourceNavigation, fileSha256, renderCorpus, saveSourceRegistry, withRegistryLock, sourceSummaryDirectory, inspectSourceReadiness, refreshSourceReadiness } from "../src/sources/sourceRegistry.js";
import { readSourceText, correctDirectSourceText } from "../src/sources/sourceText.js";

const source = "sources/a.md";

test("approval field errors, per-source IDs and canonical-only republication are actionable", async t => {
  const root = await fixture(); t.after(() => rm(root, { recursive: true, force: true }));
  const record = (await readSourceRegistry(root)).sources[source]!;
  const version = await currentSourceVersion(root, source, record);
  const approval = { id: "request-a", domains: ["summary"], scope: { kind: "whole_source" }, contexts: [], maintainOnUpdate: true, requestQuote: "Summarize both sources." };
  for (const [field, value] of Object.entries({ id: "request.pdf", domains: [], scope: {}, requestQuote: "", contexts: "label", maintainOnUpdate: "yes", replacesApprovalIds: [] })) {
    await assert.rejects(updateSourceNavigation(root, source, version, { approval: { ...approval, [field]: value } }), new RegExp(`approval\\.${field}`));
  }
  await assert.rejects(updateSourceNavigation(root, source, version, { approval: { ...approval, contexts: ["Medical evidence classification"] } }), /no separate context summaries; use \[\]/);
  await updateSourceNavigation(root, source, version, { approval });
  assert.equal((await updateSourceNavigation(root, source, version, { approval }) as any).alreadyRecorded, true);
  const second = "sources/b.md"; await writeFile(path.join(root, second), "Another source\n"); await processBasicTextSource(root, second);
  const secondVersion = await currentSourceVersion(root, second, (await readSourceRegistry(root)).sources[second]!);
  await assert.rejects(updateSourceNavigation(root, second, secondVersion, { approval }), /unique per project.*own ID/);
  await Promise.all([updateSourceNavigation(root, source, version, { approval: { ...approval, id: "distinct-a" } }), updateSourceNavigation(root, second, secondVersion, { approval: { ...approval, id: "distinct-b" } })]);
  await correctDirectSourceText(root, source, version, "New canonical transcription\n", "original_verified");
  await assert.rejects(updateSourceNavigation(root, source, version, { approval: { ...approval, id: "later" } }), /Canonical text was republished.*copy the current version/);
  const fresh = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
  await updateSourceNavigation(root, source, fresh, { approval: { ...approval, id: "later" } });
  const missing = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
  await assert.rejects(updateSourceNavigation(root, source, fresh, { generalSummaryPath: missing, context: "general", complete: false }), { code: "source_registry_rejected", message: /Summary file not found.*Write the summary before registering/ });
});

test("registration publication errors retry outside the lock without marking valid source content failed", async t => {
  for (const permanent of [false, true]) {
    const root = await fixture();
    const registryModule = require("../src/sources/sourceRegistry.js");
    const originalSave = registryModule.saveSourceRegistry;
    let attempts = 0;
    try {
      const before = (await readSourceRegistry(root)).sources[source]!;
      const target = path.join(root, source), info = await stat(target);
      await utimes(target, info.atime, new Date(info.mtimeMs + 2000));
      const mocked = t.mock.method(registryModule, "saveSourceRegistry", async (...args: any[]) => {
        if (args[0] === root && args[1].sources[source]?.lastProcessed?.sourceModifiedAtMs !== before.lastProcessed.sourceModifiedAtMs) {
          attempts++;
          if (permanent || attempts === 1) throw Object.assign(new Error("Registry replace denied"), { code: "EPERM" });
        }
        return originalSave(...args);
      });
      try {
        if (permanent) await assert.rejects(processBasicTextSource(root, source), /Could not save source registration/);
        else assert.equal((await processBasicTextSource(root, source)).outcome, "processed");
      } finally { mocked.mock.restore(); }
      assert.equal(attempts, permanent ? 4 : 2);
      const after = (await readSourceRegistry(root)).sources[source]!;
      assert.equal(after.lastAttempt.outcome, "processed");
      assert.equal(after.versions[after.currentVersion].domains.extraction.status, "finished");
      assert.equal(after.currentVersion, before.currentVersion);
      if (permanent) assert.deepEqual(after, before);
      await withRegistryLock(root, async () => {});
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test("a journal failure after registration commit reports I/O failure without undoing canonical success", async t => {
  const root = await fixture();
  try {
    const io = require("node:fs/promises"), original = io.appendFile;
    await writeFile(path.join(root, source), "Updated valid canonical source.\n");
    const mocked = t.mock.method(io, "appendFile", async (...args: any[]) => {
      if (args[0] === path.join(root, ".editorlm/state/processing-log.jsonl")) {
        throw Object.assign(new Error("Journal access denied"), { code: "EPERM" });
      }
      return original(...args);
    });
    try { await assert.rejects(processBasicTextSource(root, source), /Could not save source registration: Journal access denied/); }
    finally { mocked.mock.restore(); }
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.lastAttempt.outcome, "processed");
    assert.equal(record.versions[record.currentVersion].domains.extraction.status, "finished");
    assert.equal(record.lastProcessed.canonicalTextSha256, await fileSha256(path.join(root, source)));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("readiness inspection projects invalidation without changing registry, backup, map or caller record", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const original = (await readSourceRegistry(root)).sources[source]!;
    const originalJson = JSON.stringify(original);
    const tracked = [registryRelative, `${registryRelative}.bak`, corpusRelative];
    const snapshot = () => Promise.all(tracked.map(async relative => ({
      bytes: await readFile(path.join(root, relative), "utf8"),
      modified: (await stat(path.join(root, relative))).mtimeMs,
    })));
    const before = await snapshot();
    await writeFile(path.join(root, source), "changed source\n");
    const result = await inspectSourceReadiness(root, source, original);
    assert.equal(result.complete, false);
    assert.equal(result.changed, true);
    assert.equal(result.record.navigation?.stale, true);
    assert.equal(result.record.lastProcessed.coverage.invalidated, true);
    assert.equal(JSON.stringify(original), originalJson);
    assert.deepEqual(await snapshot(), before);
    const service = new ManagedToolService(root, async () => {});
    for (const detail of ["summary", "record"]) {
      const status = await service.sourceProcessingStatus(source, { detail });
      assert.equal(status.sources[0]!.state, "stale");
      assert.equal(Boolean(status.sources[0]!.record), detail === "record");
      assert.deepEqual(await snapshot(), before);
    }
    const refreshed = await refreshSourceReadiness(root, source, original);
    assert.equal(refreshed.complete, false);
    assert.equal(refreshed.changed, true);
    const committed = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(committed.sourceId, result.record.sourceId);
    assert.equal(committed.currentVersion, "v2");
    assert.deepEqual(committed.versions.v1, result.record.versions.v1);
    assert.equal(committed.sourceSha256, result.record.observedSourceSha256);
    assert.equal(committed.observedSourceSha256, undefined);
    assert.equal((await refreshSourceReadiness(root, source, result.record)).changed, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("status record validates optional and primary summaries without writes and reports refresh failure", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const contextPath = `${sourceSummaryDirectory(source)}/contexts/later.md`;
    await mkdir(path.dirname(path.join(root, contextPath)), { recursive: true });
    await writeFile(path.join(root, contextPath), "Later context [L1]");
    const version = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
    await selectFixtureSummary(root, source, ["later"]);
    await updateSourceNavigation(root, source, version, { contextSummary: { id: "later", path: contextPath, context: "Later", complete: true } });
    await writeFile(path.join(root, contextPath), "changed optional summary");
    const service = new ManagedToolService(root, async () => {});
    const before = await readFile(path.join(root, registryRelative), "utf8");
    const record = (await service.sourceProcessingStatus(source, { detail: "record" })).sources[0]!;
    assert.equal(record.state, "complete", "optional context does not gate primary readiness");
    assert.equal(record.record!.navigation!.contextSummaries!.later.complete, false);
    assert.equal(await readFile(path.join(root, registryRelative), "utf8"), before);
    await writeFile(path.join(root, record.summaryPaths!.combined!), "changed primary summary");
    assert.notEqual((await service.sourceProcessingStatus(source)).sources[0]!.state, "complete");
    assert.equal(await readFile(path.join(root, registryRelative), "utf8"), before);
    const mapDir = path.dirname(path.join(root, corpusRelative));
    await rename(mapDir, `${mapDir}-saved`);
    await writeFile(mapDir, "block map refresh");
    const refreshed = (await service.sourceProcessingStatus(source, { detail: "record", refresh: true })).sources[0]!;
    assert.match(refreshed.refreshError!, /Corpus refresh failed/);
    assert.equal(refreshed.record!.navigation!.complete, false);
    assert.ok(refreshed.refreshChanges!.includes("navigation"));
    await assert.rejects(service.sourceProcessingStatus(undefined, { detail: "record" }), /requires one source/);
    await assert.rejects(service.sourceProcessingStatus(source, { refresh: "true" }), /boolean refresh/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("readiness stats stay linear and scoped embedding never inspects unrelated summaries", async t => {
  const root = await fixture();
  try {
    const selected = [source];
    await complete(root);
    for (let i = 1; i < 8; i++) {
      const item = `sources/item-${i}.md`;
      selected.push(item);
      await writeFile(path.join(root, item), "one\ntwo\n");
      await processBasicTextSource(root, item);
      const summary = `${sourceSummaryDirectory(item)}/GENERAL_SUMMARY.md`;
      await mkdir(path.dirname(path.join(root, summary)), {recursive: true});
      await writeFile(path.join(root, summary), "Summary [L1-L2]");
      const version = await currentSourceVersion(root, item, (await readSourceRegistry(root)).sources[item]!);
      await selectFixtureSummary(root, item);
      await updateSourceNavigation(root, item, version, {description: "Item", context: "general", generalSummaryPath: summary, complete: true});
    }
    const nodeFs = require("node:fs/promises");
    const original = nodeFs.stat;
    const inspected: string[] = [];
    t.mock.method(nodeFs, "stat", (...args: any[]) => {
      if (String(args[0]).endsWith("GENERAL_SUMMARY.md")) inspected.push(path.resolve(String(args[0])));
      return original(...args);
    });
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, selected.length);
    assert.ok(inspected.length <= 2 * selected.length, `Expected linear summary stats, got ${inspected.length}`);
    inspected.length = 0;
    assert.equal((await loadEmbeddableSources(root, [source])).length, 1);
    assert.equal(inspected.length, 0, "explicit text eligibility does not inspect any summary");
    assert.ok(inspected.every(item => item === path.join(root, sourceSummaryDirectory(source), "GENERAL_SUMMARY.md")));
  } finally { await rm(root, {recursive: true, force: true}); }
});

test("correction, Python publication and readiness persist stale context records without a record read", async () => {
  for (const route of ["correction", "python", "readiness"]) {
    const root = await fixture();
    try {
      await complete(root);
      const version = (await readSourceRegistry(root)).sources[source]!.navigation!.version;
      for (const [id, completed] of [["finished", true], ["partial", false]] as const) {
        const target = `${sourceSummaryDirectory(source)}/contexts/${id}.md`;
        await mkdir(path.dirname(path.join(root, target)), {recursive: true});
        await writeFile(path.join(root, target), "[L1-L2]");
        await selectFixtureSummary(root, source, [id]);
        await updateSourceNavigation(root, source, version, {contextSummary: {id, path: target, context: id, complete: completed}});
      }
      if (route === "correction") {
        await correctDirectSourceText(root, source, version, "one\ncorrected\n", "original_verified");
      } else {
        await writeFile(path.join(root, source), "one\nchanged\n");
        if (route === "readiness") {
          assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
          assert.equal((await readSourceRegistry(root)).sources[source]!.navigation!.complete, true, "inspection is read-only");
          await refreshSourceReadiness(root, source, (await readSourceRegistry(root)).sources[source]!, true);
        } else {
          await processBasicTextSource(root, source);
          const script = "import sys,json;from pathlib import Path;sys.path.insert(0,sys.argv[2]);from registry_state import save_registry_state,file_fingerprint;r=Path(sys.argv[1]);d=json.loads((r/'.editorlm/state/source-registry.json').read_text());d['sources']['sources/a.md']['lastProcessed']['sourceSha256']=file_fingerprint(r/'sources/a.md');d['sources']['sources/a.md']['lastProcessed']['parsedTextPath']='sources/a.md';save_registry_state(r,d,{'relativePath':'sources/a.md','at':'test','outcome':'processed'})";
          await promisify(execFile)("python", ["-c", script, root, path.resolve("resources/project-shell/tools")]);
        }
      }
      const nav = (await readSourceRegistry(root)).sources[source]!.navigation!;
      for (const state of [nav, ...Object.values(nav.contextSummaries!)]) {
        assert.equal(state.complete, false, route);
        assert.equal(state.stale, true, route);
        assert.deepEqual(state.version, version, "Historical versions are retained");
      }
    } finally { await rm(root, {recursive: true, force: true}); }
  }
});

test("summary completion validates every reserved reference and reports its location without changing the registry", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const summary = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
    const version = (await readSourceRegistry(root)).sources[source]!.navigation!.version;
    for (const invalid of ["[L0]", "[L2-L1]", "[L3]", "[L1–L2]", "[L1—L2]", "[L-1]", "[L–1]", "[L—1]", "[L1", "[L1x]", "[L1-L99999999999999999999]"]) {
      await writeFile(path.join(root, summary), `# Summary\n[L1]\n${invalid}`);
      const before = await readFile(path.join(root, registryRelative));
      await assert.rejects(updateSourceNavigation(root, source, version, {complete: true}), /Summary line 3, column 1:/, invalid);
      assert.deepEqual(await readFile(path.join(root, registryRelative)), before);
    }
    for (const text of ["No references", "[LOGO] [Left blank] [Link] [Labc]"]) {
      await writeFile(path.join(root, summary), text);
      await assert.rejects(updateSourceNavigation(root, source, version, {complete: true}), /At least one/);
    }
    await writeFile(path.join(root, summary), "[LOGO] [Left blank] [Link] [Labc]\n[L1] [L2] [L1-L2]");
    await updateSourceNavigation(root, source, version, {complete: true});
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 1);
    await writeFile(path.join(root, summary), "[L1-L2]\n<!-- editorlm-summary-progress: L2 -->");
    await updateSourceNavigation(root, source, version, {complete: false});
    await assert.rejects(updateSourceNavigation(root, source, version, {complete: true}), /Remove the progress marker/);
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("general processing needs a description and complete summary, but no subject or medical artifact", async () => {
  const root = await fixture();
  try {
    const version = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
    const summary = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
    await mkdir(path.dirname(path.join(root, summary)), {recursive: true});
    await writeFile(path.join(root, summary), "# General summary\n[L1-L2]");
    await updateSourceNavigation(root, source, version, {generalSummaryPath: summary, context: "general", complete: false});
    await assert.rejects(updateSourceNavigation(root, source, version, {complete: true}), /description/);
    await updateSourceNavigation(root, source, version, {description: "General source description", complete: true});
    const service = new ManagedToolService(root, async () => {});
    assert.equal((await service.sourceProcessingStatus(source)).sources[0]!.state, "complete");
    const registry = await readSourceRegistry(root);
    for (const unresolved of [0, 1]) {
      registry.sources[source]!.lastProcessed.ocrUnresolvedCount = unresolved;
      await writeFile(path.join(root, registryRelative), JSON.stringify(registry));
      const status = await readCorpusProcessingStatus(root);
      assert.equal(status.processedSources, unresolved ? 0 : 1);
      assert.equal(status.embeddableSources, 1, "unresolved review does not revoke current canonical text");
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("summary paths reject work, other sources and hard-link aliases across primary and contextual summaries", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const primary = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
    const other = "sources/b.md";
    await writeFile(path.join(root, other), "one\ntwo\n");
    await processBasicTextSource(root, other);
    const version = await currentSourceVersion(root, other, (await readSourceRegistry(root)).sources[other]!);
    await selectFixtureSummary(root, other);
    const report = (summary: string) => updateSourceNavigation(root, other, version, {description: "Other", context: "general", generalSummaryPath: summary, complete: true});
    for (const bad of ["work/summary.md", primary, ".editorlm/knowledge/summary.md"]) await assert.rejects(report(bad), /source-specific path/);
    const target = `${sourceSummaryDirectory(other)}/GENERAL_SUMMARY.md`;
    await mkdir(path.dirname(path.join(root, target)), {recursive: true});
    await link(path.join(root, primary), path.join(root, target));
    await assert.rejects(report(target), /shared across sources/);
    await unlink(path.join(root, target));
    await writeFile(path.join(root, target), "[L1-L2]");
    await report(target);
    const context = `${sourceSummaryDirectory(other)}/contexts/medical.md`;
    await mkdir(path.dirname(path.join(root, context)), {recursive: true});
    await link(path.join(root, primary), path.join(root, context));
    await selectFixtureSummary(root, other, ["medical"]);
    await assert.rejects(updateSourceNavigation(root, other, version, {contextSummary: {id: "medical", path: context, context: "Medical", complete: true}}), /shared across sources/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a corrected canonical version can revalidate the same files independently without rewriting or re-embedding unchanged text", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const primary = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
    const context = `${sourceSummaryDirectory(source)}/contexts/later.md`;
    const old = (await readSourceRegistry(root)).sources[source]!.navigation!.version;
    await mkdir(path.dirname(path.join(root, context)), {recursive: true});
    await writeFile(path.join(root, context), "# Later topic\n[L2]");
    await selectFixtureSummary(root, source, ["later"]);
    const report = (version: typeof old, completed: boolean) => updateSourceNavigation(root, source, version, {contextSummary: {id: "later", path: context, context: "Later topic", complete: completed}});
    await report(old, true);
    const before = await readFile(path.join(root, primary));
    const corrected = await correctDirectSourceText(root, source, old, "first\nsecond corrected\n", "original_verified");
    const stale = (await readSourceRegistry(root)).sources[source]!.navigation!;
    assert.equal(stale.stale, true);
    assert.equal(stale.contextSummaries!.later!.stale, true);
    await report(corrected.version, true);
    assert.equal((await readSourceRegistry(root)).sources[source]!.navigation!.stale, true, "Refreshing a context does not complete the primary summary.");
    await selectFixtureSummary(root, source, ["new-topic"]);
    await assert.rejects(updateSourceNavigation(root, source, corrected.version, { contextSummary: { id: "new-topic", path: `${sourceSummaryDirectory(source)}/contexts/new-topic.md`, context: "New topic", complete: true } }), /Finish initial processing/);
    await updateSourceNavigation(root, source, corrected.version, {complete: true});
    assert.deepEqual(await readFile(path.join(root, primary)), before);
    assert.equal((await readSourceRegistry(root)).sources[source]!.navigation!.contextSummaries!.later!.stale, false);
    assert.equal((await readCorpusProcessingStatus(root)).embeddableSources, 1);
    await writeFile(path.join(root, context), "[L3]");
    await assert.rejects(report(corrected.version, true), /bounds/);
    await writeFile(path.join(root, context), "[L2]\n<!-- editorlm-summary-progress: L2 -->");
    await report(corrected.version, false);
    await assert.rejects(report(corrected.version, true), /progress marker/);
    assert.equal((await readCorpusProcessingStatus(root)).embeddableSources, 1);
    await writeFile(path.join(root, context), "# Later topic\n[L2]");
    await report(corrected.version, true);
    assert.equal((await readSourceRegistry(root)).sources[source]!.navigation!.contextSummaries!.later!.stale, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a combined summary resumes across witness ranges and requires an explicit completion report", async () => {
  const root = await fixture();
  try {
    const text = Array.from({length: 220}, (_, i) => `${i + 1}: witness account ${i < 100 ? "background" : "disputed chronology"}`).join("\n");
    await writeFile(path.join(root, source), text);
    await processBasicTextSource(root, source);
    const first = await readSourceText(root, source, {line_start: 1, line_end: 110, max_lines: 110, max_chars: 40000});
    const summary = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
    await mkdir(path.dirname(path.join(root, summary)), {recursive: true});
    await writeFile(path.join(root, summary), "# Source summary\n\n## Witness background\n[L1-L99].\n\n## Disputed chronology\n[L100-L110]; continues.\n\n<!-- editorlm-summary-progress: L110 -->\n");
    await updateSourceNavigation(root, source, first.version, {description: "Witness chronology", generalSummaryPath: summary, context: "Chronology", complete: false});
    await selectFixtureSummary(root, source, ["second"]);
    await assert.rejects(updateSourceNavigation(root, source, first.version, {contextSummary: {id: "second", path: `${sourceSummaryDirectory(source)}/contexts/second.md`, context: "Another initial context", complete: false}}), /all initially known contexts together/);
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
    assert.equal((await readCorpusProcessingStatus(root)).embeddableSources, 1);
    const second = await readSourceText(root, source, {line_start: 100, line_end: 220, max_lines: 121, max_chars: 40000, version: first.version});
    assert.equal(second.lines[0]!.line, 100, "resume includes the witness boundary");
    await writeFile(path.join(root, summary), "# Source summary\n\n## Witness background\n[L1-L99].\n\n## Disputed chronology\n[L100-L220]. Account changes after line 100.\n");
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0, "file content alone is not a completion report");
    assert.equal((await readCorpusProcessingStatus(root)).embeddableSources, 1);
    await updateSourceNavigation(root, source, second.version, {complete: true});
    assert.equal((await loadEmbeddableSources(root, [source])).length, 1);
    assert.deepEqual(await (await import("node:fs/promises")).readdir(path.dirname(path.join(root, summary))), ["GENERAL_SUMMARY.md"]);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test("additional contexts preserve primary readiness, prior topics and files, and Python map parity", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const registry = await readSourceRegistry(root);
    const version = registry.sources[source]!.navigation!.version;
    const primary = await readFile(path.join(root, `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`));
    const initialFingerprint = (await loadEmbeddableSources(root, [source]))[0]!.sourceFingerprint;
    const report = async (id: string, context: string, completed = false) => {
      const target = `${sourceSummaryDirectory(source)}/contexts/${id}.md`;
      await mkdir(path.dirname(path.join(root, target)), {recursive: true});
      await writeFile(path.join(root, target), `# ${context}\n\n## Dates\n[L1-L2].\n`);
      await selectFixtureSummary(root, source, [id]);
      await updateSourceNavigation(root, source, version, {contextSummary: {id, path: target, context, complete: completed}});
      return target;
    };
    const one = await report("appeal", "Approved appeal topic", true);
    const first = await readFile(path.join(root, one));
    await report("comparison", "Approved comparison topic");
    assert.deepEqual(await readFile(path.join(root, one)), first);
    assert.deepEqual(await readFile(path.join(root, `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`)), primary);
    assert.equal((await readCorpusProcessingStatus(root)).embeddableSources, 1);
    assert.equal((await loadEmbeddableSources(root, [source]))[0]!.sourceFingerprint, initialFingerprint);
    await selectFixtureSummary(root, source, ["appeal"]);
    await assert.rejects(updateSourceNavigation(root, source, version, {contextSummary: {id: "appeal", path: one, context: "Different topic", complete: true}}), /new ID/);
    await selectFixtureSummary(root, source, ["overwrite"]);
    await assert.rejects(updateSourceNavigation(root, source, version, {contextSummary: {id: "overwrite", path: `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`, context: "Other", complete: true}}), /separate/);
    await assert.rejects(updateSourceNavigation(root, source, version, {contextSummaryPath: one}), /Unsupported/);
    const current = await readSourceRegistry(root);
    const script = "import sys,json;sys.path.insert(0,sys.argv[1]);from registry_state import render_corpus;sys.stdout.buffer.write(render_corpus(json.loads(sys.argv[2])).encode('utf-8'))";
    const result = await promisify(execFile)("python", ["-c", script, path.resolve("resources/project-shell/tools"), JSON.stringify(current)]);
    assert.equal(result.stdout, renderCorpus(current));
    assert.match(result.stdout, /Additional context comparison \(incomplete\)/);
    const comparison = `${sourceSummaryDirectory(source)}/contexts/comparison.md`;
    await writeFile(path.join(root, comparison), "# Comparison\n\n## Dates\n[L1-L2]; completed comparison.\n");
    await selectFixtureSummary(root, source, ["comparison"]);
    await updateSourceNavigation(root, source, version, {contextSummary: {id: "comparison", path: comparison, context: "Approved comparison topic", complete: true}});
    assert.equal((await readSourceRegistry(root)).sources[source]!.navigation!.contextSummaries!.comparison!.complete, true);
    await writeFile(path.join(root, one), "# Edited context\n");
    assert.equal((await readCorpusProcessingStatus(root)).embeddableSources, 1);
    await refreshSourceReadiness(root, source, (await readSourceRegistry(root)).sources[source]!);
    assert.match(await readFile(path.join(root, corpusRelative), "utf8"), /Additional context appeal \(stale\)/);
    await writeFile(path.join(root, source), "Changed original source\n");
    await processBasicTextSource(root, source);
    assert.match(await readFile(path.join(root, corpusRelative), "utf8"), /Additional context comparison \(stale\)/);
    await assert.rejects(updateSourceNavigation(root, source, version, {contextSummary: {id: "appeal", path: one, context: "Approved appeal topic", complete: true}}), /version changed/);
    assert.deepEqual(await readFile(path.join(root, `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`)), primary);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test("changed primary and additional summaries both lose completion in one readiness check", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const version = (await readSourceRegistry(root)).sources[source]!.navigation!.version;
    const target = `${sourceSummaryDirectory(source)}/contexts/later.md`;
    await mkdir(path.dirname(path.join(root, target)), {recursive: true});
    await writeFile(path.join(root, target), "# Later context\n\n## Findings\n[L1-L2].\n");
    await selectFixtureSummary(root, source, ["later"]);
    await updateSourceNavigation(root, source, version, {contextSummary: {id: "later", path: target, context: "Later topic", complete: true}});
    await writeFile(path.join(root, target), "# Changed additional summary\n");
    await writeFile(path.join(root, `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`), "# Changed combined summary\n");
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
    assert.equal((await readCorpusProcessingStatus(root)).embeddableSources, 1);
    await refreshSourceReadiness(root, source, (await readSourceRegistry(root)).sources[source]!);
    const nav = (await readSourceRegistry(root)).sources[source]!.navigation!;
    assert.equal(nav.complete, false);
    assert.equal(nav.contextSummaries!.later!.complete, false);
    assert.equal(nav.stale, true);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test("routine registration skips source hashing, and a metadata-only change is checked just once", async t => {
  const root = await fixture();
  try {
    const target = path.join(root, source);
    const nodeFs = require("node:fs");
    const original = nodeFs.createReadStream;
    let reads = 0;
    t.mock.method(nodeFs, "createReadStream", (...args: any[]) => {
      if (path.resolve(String(args[0])) === target) reads++;
      return original(...args);
    });
    const before = await readFile(path.join(root, registryRelative));
    await processBasicTextSource(root, source);
    await processBasicTextSource(root, source);
    assert.equal(reads, 0);
    assert.deepEqual(await readFile(path.join(root, registryRelative)), before);
    const info = await stat(target);
    await utimes(target, info.atime, new Date(info.mtimeMs + 2000));
    await processBasicTextSource(root, source);
    assert.equal(reads, 1);
    await processBasicTextSource(root, source);
    assert.equal(reads, 1, "the verified metadata is retained for subsequent registration");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("full read, update and embedding checks invalidate metadata-hidden changes and allow reconciliation", async () => {
  for (const boundary of ["read", "update", "embedding"]) {
    const root = await fixture();
    try {
      await complete(root);
      const target = path.join(root, source);
      const info = await stat(target);
      const before = await readSourceRegistry(root);
      const old = before.sources[source]!.navigation!.version;
      await writeFile(target, "FIRST\nsecond\n");
      await utimes(target, info.atime, info.mtime);
      await processBasicTextSource(root, source);
      assert.equal((await readSourceRegistry(root)).sources[source]!.sourceSha256, old.sourceSha256,
        "routine registration may defer a change hidden by matching metadata");
      if (boundary === "read") {
        const service = new ManagedToolService(root, async () => {});
        assert.equal((await service.sourceProcessingStatus(source)).sources[0]!.state, "stale");
        assert.equal((await readSourceRegistry(root)).sources[source]!.sourceSha256, old.sourceSha256);
        const refreshed = (await service.sourceProcessingStatus(source, { refresh: true })).sources[0]!;
        assert.equal(refreshed.state, "stale");
        assert.ok(refreshed.refreshChanges!.includes("sourceSha256"));
      } else if (boundary === "update") {
        await assert.rejects(updateSourceNavigation(root, source, old, { description: "old reading" }), /version changed/);
      } else {
        await assert.rejects(loadEmbeddableSources(root, [source]), /Source text version changed/);
        assert.equal((await readSourceRegistry(root)).sources[source]!.sourceSha256, old.sourceSha256, "embedding reads do not publish invalidation");
        await refreshSourceReadiness(root, source, (await readSourceRegistry(root)).sources[source]!, true);
      }
      const stale = (await readSourceRegistry(root)).sources[source]!;
      assert.equal(stale.sourceSha256, await fileSha256(target));
      assert.equal(stale.lastProcessed.sourceSha256, old.sourceSha256, "old products must not adopt the new source hash");
      assert.equal(stale.navigation!.complete, false);
      assert.match(await readFile(path.join(root, corpusRelative), "utf8"), /Status: stale/);
      await processBasicTextSource(root, source);
      const registered = (await readSourceRegistry(root)).sources[source]!;
      assert.equal(registered.lastProcessed.sourceSha256, stale.sourceSha256, "known stale registration bypasses the metadata shortcut");
      assert.equal(registered.navigation!.complete, false);
      assert.equal(registered.navigation!.generalSummaryPath, before.sources[source]!.navigation!.generalSummaryPath);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test("both writers rotate the exact previous registry and preserve the backup on corruption", async () => {
  for (const writer of ["typescript", "python"]) {
    const root = await fixture();
    try {
      const target = path.join(root, registryRelative);
      const supplied = await readSourceRegistry(root);
      const commit = async () => {
        if (writer === "typescript") return withRegistryLock(root, () => saveSourceRegistry(root, supplied));
        const script = "import sys,json;from pathlib import Path;sys.path.insert(0,sys.argv[2]);from registry_state import save_registry_state;save_registry_state(Path(sys.argv[1]),json.loads(sys.argv[3]),{'relativePath':'sources/a.md','at':'test','outcome':'failed'})";
        return promisify(execFile)("python", ["-c", script, root, path.resolve("resources/project-shell/tools"), JSON.stringify(supplied)]);
      };
      // Include CRLF to check that backup preserves the original bytes in both runtimes.
      await writeFile(target, JSON.stringify(supplied, null, 2).replace(/\n/g, "\r\n"));
      const original = await readFile(target);
      await commit();
      assert.deepEqual(await readFile(target + ".bak"), original);
      const next = await readFile(target);
      await commit();
      assert.deepEqual(await readFile(target + ".bak"), next);
      for (const broken of ["{broken", '{"schemaVersion":99,"sources":{}}']) {
        await writeFile(target, broken);
        await assert.rejects(commit(), /source-registry\.json\.bak/);
        assert.equal(await readFile(target, "utf8"), broken);
        assert.deepEqual(await readFile(target + ".bak"), next);
      }
      await writeFile(target, next);
      await rename(target + ".bak", target + ".bak-saved");
      await mkdir(target + ".bak");
      await assert.rejects(commit());
      assert.deepEqual(await readFile(target), next, "backup failure must stop registry replacement");
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test("OCR status distinguishes unresolved published text and points to the resolution tool", async () => {
  const root = await fixture();
  try {
    const registry = await readSourceRegistry(root);
    const processed = registry.sources[source]!.lastProcessed;
    const service = new ManagedToolService(root, async () => {});
    for (const count of [2, undefined, 0]) {
      processed.ocrReviewStatus = count === 0 ? "complete" : "complete-with-limitations";
      processed.ocrUnresolvedCount = count;
      await writeFile(path.join(root, registryRelative), JSON.stringify(registry));
      for (const scope of [undefined, source]) {
        const item = (await service.sourceProcessingStatus(scope)).sources[0]!;
        assert.equal(item.state, "canonically_complete");
        assert.equal(item.unresolvedPages, count ?? null);
        assert.equal(item.nextAction, count === 0 ? "Read the canonical text and complete the selected summary scope and source description; report with editorlm_update_source_record." : "editorlm_get_source_review_queue");
      }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("changed-source diagnostics are actionable and do not disclose arbitrary stderr", () => {
  assert.equal(sourceProcessingDiagnostic("EditorLM extraction failed: No selectable text was extracted from this PDF. It may require OCR.")?.code, "source_ocr_required");
  assert.equal(sourceProcessingDiagnostic("EditorLM extraction failed: Source changed during processing; canonical output was not registered as current.")?.code, "source_changed_during_processing");
  assert.equal(sourceProcessingDiagnostic("OCR artifacts are stale because the source changed; rerun OCR.")?.code, "source_changed_during_processing");
  assert.equal(sourceProcessingDiagnostic("Source is not registered at this content version; wait for local registration before extraction.")?.code, "source_registration_pending");
  assert.equal(sourceProcessingDiagnostic("Unsupported source registry schema. Use a new test project.")?.code, "source_registry_rejected");
  assert.equal(sourceProcessingDiagnostic("unrelated private source text"), undefined);
});

test("queued OCR passes its owner token and records a bounded failure without a job file", async t => {
  const root = await fixture();
  try {
    await mkdir(path.join(root, ".editorlm/tools"), { recursive: true });
    await writeFile(path.join(root, ".editorlm/tools/ocr-source.py"), "fixture; never executed");
    const mapDir = path.join(root, ".editorlm/knowledge/corpus");
    await rename(mapDir, mapDir + "-saved");
    await writeFile(mapDir, "block publication");
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), pid: undefined });
    let token: any;
    t.mock.method(require("node:child_process"), "spawn", (_program: unknown, _args: unknown, options: any) => {
      token = JSON.parse(options.env.EDITORLM_SOURCE_OPERATION);
      assert.equal(options.env.OMP_THREAD_LIMIT, "1");
      queueMicrotask(() => {
        child.stderr.end("x".repeat(70_000) + "\nSource changed during processing");
        child.emit("close", 1);
      });
      return child;
    });
    const service = new ManagedToolService(root, async () => {});
    const response = await service.startSourceOcr(source, "ocr") as { status: string };
    assert.equal(response.status, "started");
    let record: Awaited<ReturnType<typeof readSourceRegistry>>["sources"][string];
    const deadline = Date.now() + 10000;
    do {
      await new Promise(resolve => setTimeout(resolve, 15));
      record = (await readSourceRegistry(root)).sources[source]!;
    } while (record.activeOperations && Date.now() < deadline);
    assert.ok(token.operation.operationId);
    assert.equal(token.domain, "extraction");
    assert.equal(record.activeOperations, undefined);
    assert.equal(record.extractionRequest, undefined);
    const state = record.versions[record.currentVersion].domains.extraction;
    assert.equal(state.status, "failed");
    assert.match(state.note, /source.*changed/i);
    assert.ok(state.note.length < 4000);
    assert.equal(state.note.includes("x".repeat(100)), false);
    await assert.rejects(stat(path.join(root, ".editorlm/state/ocr-jobs")), { code: "ENOENT" });
    const status = await service.sourceProcessingStatus();
    assert.ok(status.sources[0]!.errorCode);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("queued worker timeout waits for process close, releases ownership and permits retry", async t => {
  const root = await fixture();
  const realSpawn = spawn;
  let child: ReturnType<typeof spawn> | undefined;
  try {
    await mkdir(path.join(root, ".editorlm/tools"), { recursive: true });
    await writeFile(path.join(root, ".editorlm/tools/ocr-source.py"), "fixture; never executed");
    t.mock.method(require("node:child_process"), "spawn", (_program: unknown, _args: unknown, options: any) => {
      assert.equal(options.timeout, 15 * 60_000);
      assert.equal(options.killSignal, "SIGKILL");
      child = realSpawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { ...options, timeout: 100 });
      return child;
    });
    const service = new ManagedToolService(root, async () => {});
    for (let attempt = 0; attempt < 2; attempt++) {
      await service.startSourceOcr(source, "ocr");
      let record = (await readSourceRegistry(root)).sources[source]!;
      const deadline = Date.now() + 10000;
      while ((record.activeOperations || record.extractionRequest) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
        record = (await readSourceRegistry(root)).sources[source]!;
      }
      assert.ok(child?.killed);
      assert.ok(child?.exitCode !== null || child?.signalCode !== null);
      assert.equal(record.activeOperations, undefined);
      assert.equal(record.extractionRequest, undefined);
      const state = record.versions[record.currentVersion].domains.extraction;
      assert.equal(state.status, "failed");
      assert.match(state.note, /terminated.*time limit/i);
    }
  } finally {
    child?.kill("SIGKILL");
    await rm(root, { recursive: true, force: true });
  }
});

test("damaged registry is retained and reports recovery instructions", async () => {
  const root = await fixture();
  try {
    for (const damaged of ["{broken", '{"schemaVersion":99,"sources":{}}']) {
      await writeFile(path.join(root, registryRelative), damaged);
      await assert.rejects(readSourceRegistry(root), /source-registry\.json\.bak/);
      assert.equal(await readFile(path.join(root, registryRelative), "utf8"), damaged);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("literal extraction coverage detects changed content in both ordinary and scoped status without writing", async () => {
  const root = await fixture();
  try {
    const service = new ManagedToolService(root, async () => {});
    const before = await service.sourceProcessingStatus();
    await writeFile(path.join(root, source), "changed while polling");
    const registryBefore = await readFile(path.join(root, registryRelative), "utf8");
    const ordinary = (await service.sourceProcessingStatus()).sources[0]!;
    assert.equal(ordinary.state, "stale");
    assert.notEqual(ordinary.version!.sourceSha256, before.sources[0]!.version!.sourceSha256);
    assert.equal(await readFile(path.join(root, registryRelative), "utf8"), registryBefore);
    const scoped = await service.sourceProcessingStatus(source);
    assert.equal(scoped.sources.length, 1);
    assert.equal(scoped.sources[0]!.state, "stale");
    assert.notEqual(scoped.sources[0]!.version!.sourceSha256, before.sources[0]!.version!.sourceSha256);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Python and TypeScript corpus formatting agree on escaped paths and multiline descriptions", async () => {
  const registry = { schemaVersion: 1 as const, sources: {
    "sources/עדות #1 (א)'[x].pdf": { sourceSha256: "a", navigation: { version: { sourceSha256: "a", canonicalTextSha256: null }, description: "first\r\n\nsecond <line>", stale: true } },
  } };
  const script = "import sys,json;sys.path.insert(0,sys.argv[1]);from registry_state import render_corpus;sys.stdout.buffer.write(render_corpus(json.loads(sys.argv[2])).encode('utf-8'))";
  const result = await promisify(execFile)("python", ["-c", script, path.resolve("resources/project-shell/tools"), JSON.stringify(registry)]);
  assert.equal(result.stdout, renderCorpus(registry));
});

test("PDF metadata registration is not canonical completion and failed text extraction directs OCR", async () => {
  const root = await fixture();
  const pdf = "sources/scan.pdf";
  try {
    await writeFile(path.join(root, pdf), "%PDF-1.4 synthetic scanned source");
    await processBasicTextSource(root, pdf);
    const service = new ManagedToolService(root, async () => {});
    for (const scope of [undefined, pdf]) {
      const item = (await service.sourceProcessingStatus(scope)).sources.find(item => item.path === pdf)!;
      assert.equal(item.state, "extractable_or_ocr_required");
      assert.equal(item.nextAction, "editorlm_extract_source");
    }
    const registry = await readSourceRegistry(root);
    registry.sources[pdf]!.lastAttempt = { at: new Date().toISOString(), outcome: "failed",
      error: "No selectable text was extracted from this PDF. It may require the later OCR or image-vision workflow." };
    await saveSourceRegistry(root, registry);
    for (const scope of [undefined, pdf]) {
      const item = (await service.sourceProcessingStatus(scope)).sources.find(item => item.path === pdf)!;
      assert.equal(item.state, "failed");
      assert.equal(item.errorCode, "source_ocr_required");
      assert.equal(item.nextAction, "editorlm_start_source_ocr");
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("corpus writers agree on code-point ordering and exact duplicate paths without changing records", async () => {
  const current = (hash: string) => ({sourceSha256: hash, lastAttempt: {outcome: "processed"}, lastProcessed: {sourceSha256: hash}});
  const hash = "a".repeat(64);
  const special = "sources/a visit [1]#copy.pdf";
  const tick = "sources/b`note`.pdf";
  const bmp = "sources/\uE000.pdf", supplementary = "sources/\u{10000}.pdf";
  const sources = {
    [supplementary]: current("c".repeat(64)), [bmp]: current("c".repeat(64)),
    "sources/z-copy.pdf": {...current(hash), lastProcessed: {...current(hash).lastProcessed, canonicalTextSha256: "1".repeat(64)}},
    [special]: {...current(hash), lastProcessed: {...current(hash).lastProcessed, canonicalTextSha256: "2".repeat(64)}},
    "sources/y-copy.pdf": current("b".repeat(64)), [tick]: current("b".repeat(64)),
    "sources/0-stale.pdf": {...current(hash), lastProcessed: {sourceSha256: "d".repeat(64)}},
    "sources/0-failed.pdf": {...current("f".repeat(64)), lastAttempt: {outcome: "failed"}},
    "sources/0-missing.pdf": {}, "sources/0-short.pdf": current("a"),
    "sources/0-uppercase.pdf": current("A".repeat(64)), "sources/0-malformed.pdf": current("g".repeat(64)),
    "sources/0-no-baseline.pdf": {sourceSha256: "9".repeat(64)},
    "sources/e\u0301.pdf": current("e".repeat(64)), "sources/\u0100-normalized-copy.pdf": current("e".repeat(64)),
  };
  const registry = {schemaVersion: 1 as const, sources};
  const before = JSON.stringify(registry);
  const script = "import sys,json;sys.path.insert(0,sys.argv[1]);from registry_state import render_corpus;r=json.loads(sys.argv[2]);before=json.dumps(r);result=render_corpus(r);assert json.dumps(r)==before;sys.stdout.buffer.write(result.encode('utf-8'))";
  const renderPython = async (data: typeof registry) => (await promisify(execFile)("python", ["-c", script, path.resolve("resources/project-shell/tools"), JSON.stringify(data)])).stdout;
  const output = renderCorpus(registry);
  assert.equal(await renderPython(registry), output);
  assert.equal(JSON.stringify(registry), before);
  assert.ok(output.indexOf(`## ${bmp}`) < output.indexOf(`## ${supplementary}`));
  assert.deepEqual(output.split("\n").filter(line => line.startsWith("- Duplicate of:")), [
    '- Duplicate of: ``sources/b`note`.pdf``',
    `- Duplicate of: \`${special}\``,
    '- Duplicate of: `sources/é.pdf`',
    `- Duplicate of: \`${bmp}\``,
  ]);
  const reversed = {schemaVersion: 1 as const, sources: Object.fromEntries(Object.entries(sources).reverse())} as typeof registry;
  assert.equal(renderCorpus(reversed), output);
  assert.equal(await renderPython(reversed), output);
  const distinct = {schemaVersion: 1 as const, sources: {[supplementary]: current("a".repeat(64)), [bmp]: current("b".repeat(64))}} as typeof registry;
  assert.equal(await renderPython(distinct), renderCorpus(distinct));
  assert.ok(renderCorpus(distinct).indexOf(`## ${bmp}`) < renderCorpus(distinct).indexOf(`## ${supplementary}`));
  assert.doesNotMatch(renderCorpus(distinct), /^- Duplicate of:/m);
});
test("duplicate hints include failed conversion and OCR-pending sources but exclude conflicting hashes", async () => {
  const hash = "a".repeat(64);
  const registry = {schemaVersion: 1 as const, sources: {
    "sources/a.pdf": {sourceSha256: hash, lastAttempt: {outcome: "failed"}},
    "sources/b.pdf": {sourceSha256: hash, ocrPending: {sourceFingerprint: hash}},
    "sources/c.pdf": {sourceSha256: hash, lastAttempt: {outcome: "failed"}, lastProcessed: {sourceSha256: hash}},
    "sources/d.pdf": {sourceSha256: hash, lastProcessed: {sourceSha256: "b".repeat(64)}},
    "sources/e.pdf": {sourceSha256: hash, lastProcessed: {sourceSha256: null}},
    "sources/f.pdf": {sourceSha256: "bad", lastAttempt: {outcome: "failed"}},
  }};
  const output = renderCorpus(registry);
  assert.deepEqual(output.split("\n").filter(line => line.startsWith("- Duplicate of:")), [
    '- Duplicate of: `sources/a.pdf`', '- Duplicate of: `sources/a.pdf`',
  ]);
  const script = "import sys,json;sys.path.insert(0,sys.argv[1]);from registry_state import render_corpus;sys.stdout.buffer.write(render_corpus(json.loads(sys.argv[2])).encode('utf-8'))";
  assert.equal((await promisify(execFile)("python", ["-c", script, path.resolve("resources/project-shell/tools"), JSON.stringify(registry)])).stdout, output);
});

test("failed text validation retains the observed fingerprint without relabeling old products", async () => {
  const root = await fixture();
  try {
    const invalid = "invalid\u0000text";
    for (const name of ["sources/b.md", "sources/c.md"]) {
      await writeFile(path.join(root, name), invalid);
      assert.equal((await processBasicTextSource(root, name)).outcome, "failed");
    }
    let registry = await readSourceRegistry(root);
    const hash = await fileSha256(path.join(root, "sources/b.md"));
    assert.equal(registry.sources["sources/b.md"]!.sourceSha256, hash);
    assert.equal(registry.sources["sources/b.md"]!.lastProcessed, undefined);
    assert.ok(renderCorpus(registry).includes('- Duplicate of: `sources/b.md`'));
    await complete(root);
    const old = (await readSourceRegistry(root)).sources[source]!;
    await writeFile(path.join(root, source), invalid);
    assert.equal((await processBasicTextSource(root, source)).outcome, "failed");
    registry = await readSourceRegistry(root);
    assert.equal(registry.sources[source]!.sourceSha256, hash);
    assert.deepEqual(registry.sources[source]!.lastProcessed, old.lastProcessed);
    assert.equal(registry.sources[source]!.navigation!.stale, true);
    assert.ok(!renderCorpus(registry).includes('- Duplicate of: `sources/a.md`'));
    await unlink(path.join(root, "sources/b.md"));
    assert.equal((await processBasicTextSource(root, "sources/b.md")).outcome, "failed");
    registry = await readSourceRegistry(root);
    assert.equal(registry.sources["sources/b.md"], undefined);
    assert.equal(Object.values(registry.deletedSources).find(item => item.lastPath === "sources/b.md")?.record.sourceSha256, hash);
    assert.ok(!renderCorpus(registry).includes('- Duplicate of: `sources/b.md`'));
  } finally { await rm(root, {recursive: true, force: true}); }
});

test("transient stat or hash failure preserves summary completion and successful registration restores status", async t => {
  for (const operation of ["stat", "hash"] as const) {
    const root = await fixture();
    try {
      await complete(root);
      const before = (await readSourceRegistry(root)).sources[source]!;
      const target = path.join(root, source);
      const info = await stat(target);
      // Force a hash on the next registration without changing source bytes.
      await utimes(target, info.atime, new Date(info.mtimeMs + 2000));
      const module = operation === "stat" ? require("node:fs/promises") : require("../src/sources/sourceRegistry.js");
      const method = operation === "stat" ? "stat" : "fileSha256";
      const original = module[method];
      const mock = t.mock.method(module, method, async (...args: any[]) => {
        if (args[0] === target) throw Object.assign(new Error("Temporary sharing violation"), {code: "EBUSY"});
        return original(...args);
      });
      try {
        assert.equal((await processBasicTextSource(root, source)).outcome, "failed");
      } finally { mock.mock.restore(); }
      const failed = (await readSourceRegistry(root)).sources[source]!;
      assert.equal(failed.sourceSha256, before.sourceSha256);
      assert.deepEqual(failed.navigation, before.navigation);
      assert.deepEqual(failed.lastProcessed, before.lastProcessed);
      assert.equal(failed.navigation!.complete, true);
      assert.match(renderCorpus(await readSourceRegistry(root)), /Status: failed/);
      assert.equal((await processBasicTextSource(root, source)).outcome, "processed");
      const recovered = await readSourceRegistry(root);
      assert.deepEqual(recovered.sources[source]!.navigation, before.navigation);
      assert.match(renderCorpus(recovered), /Status: complete/);
    } finally { await rm(root, {recursive: true, force: true}); }
  }
});

test("PDF recovery preserves published OCR products after stat or hash failure", async t => {
  for (const operation of ["stat", "hash"] as const) {
    const root = await fixture();
    const pdf = "sources/scanned.pdf";
    try {
      const target = path.join(root, pdf);
      await writeFile(target, "synthetic PDF bytes");
      await processBasicTextSource(root, pdf);
      const registry = await readSourceRegistry(root);
      const record = registry.sources[pdf]!;
      const canonical = ".editorlm/ocr-text.txt", locations = ".editorlm/ocr-map.json";
      await writeFile(path.join(root, canonical), "reviewed OCR text\n");
      const canonicalHash = await fileSha256(path.join(root, canonical));
      await writeFile(path.join(root, locations), JSON.stringify({ sourcePath: pdf, sourceSha256: record.sourceSha256, canonicalTextSha256: canonicalHash, entries: [{ pageNumber: 1, lineStart: 1, lineEnd: 1 }] }));
      Object.assign(record.lastProcessed, {
        kind: "ocr", parsedTextPath: canonical, locationMapPath: locations,
        canonicalTextSha256: canonicalHash, locationMapSha256: await fileSha256(path.join(root, locations)),
        ocrReviewStatus: "complete", ocrUnresolvedCount: 0,
        pdfInventoryVersion: 3,
        visualCoverage: { sourceSha256: record.sourceSha256, canonicalTextSha256: canonicalHash,
          locationMapSha256: await fileSha256(path.join(root, locations)),
          occurrenceCount: 1, resolvedCount: 1, pendingCount: 0, unresolvedCount: 0 },
      });
      const summary = `${sourceSummaryDirectory(pdf)}/GENERAL_SUMMARY.md`;
      await mkdir(path.dirname(path.join(root, summary)), {recursive: true});
      await writeFile(path.join(root, summary), "Reviewed OCR [L1]");
      await saveSourceRegistry(root, registry);
      record.navigation = {version: {sourceSha256: record.sourceSha256!, canonicalTextSha256: canonicalHash},
        summaryKind: "combined", complete: true, description: "Scanned evidence", context: "general",
        generalSummaryPath: summary, summaryHashes: {[summary]: await fileSha256(path.join(root, summary))}};
      await saveSourceRegistry(root, registry);
      publishFixtureCoverage(record);
      await saveSourceRegistry(root, registry);
      const before = structuredClone(record);
      const info = await stat(target);
      // Bypass the metadata shortcut to exercise an actual hashing failure.
      if (operation === "hash") await utimes(target, info.atime, new Date(info.mtimeMs + 2000));
      const module = operation === "stat" ? require("node:fs/promises") : require("../src/sources/sourceRegistry.js");
      const method = operation === "stat" ? "stat" : "fileSha256", original = module[method];
      const mock = t.mock.method(module, method, async (...args: any[]) => {
        if (args[0] === target) throw Object.assign(new Error("Temporary sharing violation"), {code: "EBUSY"});
        return original(...args);
      });
      try { assert.equal((await processBasicTextSource(root, pdf)).outcome, "failed"); }
      finally { mock.mock.restore(); }
      await utimes(target, info.atime, info.mtime);
      // Match the filesystem's timestamp precision; product fields remain untouched.
      before.lastProcessed.sourceModifiedAtMs = (await stat(target)).mtimeMs;
      assert.equal((await processBasicTextSource(root, pdf)).outcome, "processed");
      const recovered = await readSourceRegistry(root);
      assert.deepEqual(recovered.sources[pdf]!.lastProcessed, before.lastProcessed);
      assert.deepEqual(recovered.sources[pdf]!.navigation, before.navigation);
      assert.equal(recovered.sources[pdf]!.lastAttempt.outcome, "processed");
      const map = renderCorpus(recovered).split("## sources/scanned.pdf")[1]!;
      assert.match(map, /Status: complete/);
      assert.ok(map.includes(canonical) && map.includes(locations));
      // A real byte change still invalidates the old canonical products.
      await writeFile(target, "different synthetic PDF bytes");
      await processBasicTextSource(root, pdf);
      const changed = (await readSourceRegistry(root)).sources[pdf]!;
      assert.notEqual(changed.sourceSha256, before.sourceSha256);
      assert.equal(changed.navigation!.stale, true);
      assert.equal(changed.lastProcessed.canonicalTextSha256, null);
    } finally { await rm(root, {recursive: true, force: true}); }
  }
});

test("context summary IDs reject non-ASCII identifiers before publication", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const record = (await readSourceRegistry(root)).sources[source]!;
    for (const id of ["é", "\uE000", "\u{10000}", "Uppercase"]) {
      await assert.rejects(updateSourceNavigation(root, source, record.navigation!.version, {
        contextSummary: {id, path: `${sourceSummaryDirectory(source)}/contexts/${id}.md`, context: "Later", complete: false},
      }));
    }
    assert.equal((await readSourceRegistry(root)).sources[source]!.navigation!.contextSummaries, undefined);
  } finally { await rm(root, {recursive: true, force: true}); }
});

async function fixture(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-registry-"));
  await mkdir(path.join(root, "sources"));
  await mkdir(path.join(root, ".editorlm/state"), { recursive: true });
  await mkdir(path.join(root, ".editorlm/knowledge/corpus"), { recursive: true });
  await mkdir(path.join(root, "work"));
  await writeFile(path.join(root, "AGENTS.md"), "Project");
  await writeFile(path.join(root, ".editorlm/PROJECT_MAP.md"), "Project");
  await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2 });
  await writeFile(path.join(root, source), "first\nsecond\n");
  await processBasicTextSource(root, source);
  await selectFixtureSummary(root, source);
  return root;
}
async function complete(root: string): Promise<void> {
  await mkdir(path.join(root, sourceSummaryDirectory(source)), { recursive: true });
  await writeFile(path.join(root, `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`), "General evidence summary. [L1-L2]");
  const record = (await readSourceRegistry(root)).sources[source]!;
  await updateSourceNavigation(root, source, await currentSourceVersion(root, source, record), {
    description: "A short source description", generalSummaryPath: `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`, context: "Project question", complete: true,
  });
}

test("registration maps incomplete sources, status supplies version, and validated reporting completes one combined summary", async () => {
  const root = await fixture();
  try {
    const service = new ManagedToolService(root, async () => {});
    const status = await service.sourceProcessingStatus();
    assert.match(status.sources[0]!.version!.sourceSha256, /^[a-f0-9]{64}$/);
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
    assert.equal((await readCorpusProcessingStatus(root)).corpusMappedSources, 1);
    await complete(root);
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 1);
    const map = await readFile(path.join(root, corpusRelative), "utf8");
    assert.match(map, /A short source description/);
    assert.ok(map.includes(`${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`));
    assert.equal((await loadEmbeddableSources(root, [source])).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("updates reject protected fields, traversal, wrong versions and premature completion", async () => {
  const root = await fixture();
  try {
    const version = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
    await assert.rejects(updateSourceNavigation(root, source, version, { sourceSha256: "bad" }), /Unsupported/);
    await assert.rejects(updateSourceNavigation(root, source, { ...version, sourceSha256: "0".repeat(64) }, { description: "bad" }), /version changed/);
    await assert.rejects(updateSourceNavigation(root, source, version, { complete: true }), /current combined summary/);
    await assert.rejects(updateSourceNavigation(root, source, version, { generalSummaryPath: "work/../sources/a.md" }), /source-specific path/);
    assert.equal((await readSourceRegistry(root)).sources[source]!.navigation, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("content changes with identical size and timestamp invalidate readiness and cannot relabel stale summaries", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const info = await stat(path.join(root, source));
    const old = (await readSourceRegistry(root)).sources[source]!.navigation!.version;
    await writeFile(path.join(root, source), "FIRST\nsecond\n");
    await utimes(path.join(root, source), info.atime, info.mtime);
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
    await assert.rejects(updateSourceNavigation(root, source, old, { description: "stale" }), /version changed/);
    await processBasicTextSource(root, source);
    const record = (await readSourceRegistry(root)).sources[source]!;
    await updateSourceNavigation(root, source, await currentSourceVersion(root, source, record), { description: "new" });
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
    assert.equal((await readSourceRegistry(root)).sources[source]!.navigation!.generalSummaryPath, `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("concurrent per-field updates preserve each other and unrelated processor fields", async () => {
  const root = await fixture();
  try {
    const version = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
    await Promise.all([
      updateSourceNavigation(root, source, version, { description: "Description" }),
      updateSourceNavigation(root, source, version, { context: "Context" }),
    ]);
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.navigation!.description, "Description");
    assert.equal(record.navigation!.context, "Context");
    assert.equal(record.lastProcessed.kind, "text-validated");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("map refresh failure preserves registry completion and last map; readiness ignores stale Markdown", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const mapDir = path.join(root, ".editorlm/knowledge/corpus");
    await rename(mapDir, mapDir + "-saved");
    await writeFile(mapDir, "block publication");
    const record = (await readSourceRegistry(root)).sources[source]!;
    const result = await updateSourceNavigation(root, source, record.navigation!.version, { description: "Updated" }) as { refreshError?: string };
    assert.match(result.refreshError!, /refresh failed/);
    assert.equal((await readCorpusProcessingStatus(root)).embeddableSources, 1);
    assert.match(await readFile(path.join(mapDir + "-saved", "CORPUS_MAP.md"), "utf8"), /A short source description/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Python commit preserves concurrent navigation and refreshes the same generated map", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const script = `import sys,json\nfrom pathlib import Path\nsys.path.insert(0,sys.argv[2])\nfrom registry_state import save_registry_state\nr=Path(sys.argv[1])\nd=json.loads((r/'${registryRelative}').read_text())\ns='${source}'\nd['sources'][s]['navigation']={'description':'stale snapshot'}\nd['sources'][s]['lastAttempt']={'outcome':'failed'}\nsave_registry_state(r,d,{'relativePath':s,'at':'test','outcome':'failed'})`;
    await promisify(execFile)("python", ["-c", script, root, path.resolve("resources/project-shell/tools")]);
    const registry = await readSourceRegistry(root);
    assert.equal(registry.sources[source]!.navigation!.description, "A short source description");
    assert.equal(registry.sources[source]!.lastAttempt.outcome, "failed");
    assert.equal(await readFile(path.join(root, corpusRelative), "utf8"), renderCorpus(registry));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("summary edits invalidate completion while keeping original fingerprint", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const original = await fileSha256(path.join(root, source));
    await writeFile(path.join(root, `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`), "changed findings");
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
    assert.equal(await fileSha256(path.join(root, source)), original);
    await refreshSourceReadiness(root, source, (await readSourceRegistry(root)).sources[source]!);
    assert.match(await readFile(path.join(root, corpusRelative), "utf8"), /Status: stale/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a canonical-only edit changes the status version and rejects old navigation updates", async () => {
  const root = await fixture();
  try {
    await complete(root);
    const registry = await readSourceRegistry(root);
    const record = registry.sources[source]!;
    const before = record.navigation!.version;
    const canonical = ".editorlm/knowledge/parsed-text.txt";
    await writeFile(path.join(root, canonical), await readFile(path.join(root, source)));
    record.lastProcessed.parsedTextPath = canonical;
    await saveSourceRegistry(root, registry);
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 1);
    await writeFile(path.join(root, canonical), "corrected transcription\n");
    const status = await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source);
    assert.equal(status.sources[0]!.version!.sourceSha256, before.sourceSha256);
    assert.notEqual(status.sources[0]!.version!.canonicalTextSha256, before.canonicalTextSha256);
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
    await assert.rejects(updateSourceNavigation(root, source, before, { description: "obsolete reading" }), /version changed/);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("direct correction cannot publish over an active canonical writer and succeeds after release", async () => {
  const { acquireRegisteredSourceOperation, finishRegisteredSourceOperation } = await import("../src/sources/sourceOperationRegistry.js");
  const { sourceRevision } = await import("../src/shared/sourceState.js");
  const root = await fixture();
  try {
    const initial = await readSourceText(root, source);
    for (const domain of ["extraction", "completion"] as const) {
      const record = (await readSourceRegistry(root)).sources[source]!;
      const operation = (await acquireRegisteredSourceOperation(root, source, sourceRevision(record as any), domain,
        { ownerId: "active-canonical-writer", ownerPid: process.pid }))!;
      const before = await readFile(path.join(root, registryRelative), "utf8");
      await assert.rejects(correctDirectSourceText(root, source, initial.version, "corrected text", "original_verified"), /canonical writer is active/);
      assert.equal(await readFile(path.join(root, registryRelative), "utf8"), before);
      assert.equal((await readSourceText(root, source)).version.canonicalRevision, initial.version.canonicalRevision);
      await finishRegisteredSourceOperation(root, domain, operation);
    }
    await correctDirectSourceText(root, source, initial.version, "corrected text", "original_verified");
    const updated = await readSourceText(root, source);
    assert.ok(updated.version.canonicalRevision! > initial.version.canonicalRevision!);
    assert.match(updated.lines.map(item => item.text).join("\n"), /corrected text/);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("unrelated registry saves cannot finish queued or active work from a previously published canonical pointer", async () => {
  const { enqueueSourceProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  const { acquireRegisteredSourceOperation, finishRegisteredSourceOperation } = await import("../src/sources/sourceOperationRegistry.js");
  const { sourceRevision } = await import("../src/shared/sourceState.js");
  const root = await fixture();
  try {
    const request = await enqueueSourceProcessingRequest(root, source, { processor: "extract", mode: "ocr", languages: [] });
    const saveUnrelated = async () => {
      await withRegistryLock(root, async () => {
        const registry = await readSourceRegistry(root);
        await saveSourceRegistry(root, registry);
      });
      return (await readSourceRegistry(root)).sources[source]!;
    };
    let record = await saveUnrelated();
    assert.equal(record.versions[record.currentVersion].domains.extraction.status, "pending");
    const operation = (await acquireRegisteredSourceOperation(root, source, sourceRevision(record as any), "extraction",
      { ownerId: "rerun-current-canonical", ownerPid: process.pid }, request.id))!;
    record = await saveUnrelated();
    assert.equal(record.versions[record.currentVersion].domains.extraction.status, "processing");
    assert.equal(record.activeOperations.extraction.operationId, operation.operationId);
    await finishRegisteredSourceOperation(root, "extraction", operation, "The replacement worker failed.");
    record = await saveUnrelated();
    assert.equal(record.versions[record.currentVersion].domains.extraction.status, "failed");
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("ordinary status exposes maintained summary work and exact approval lookup without registry writes", async () => {
  const root = await fixture();
  try {
    await withRegistryLock(root, async () => {
      const registry = await readSourceRegistry(root);
      const record = registry.sources[source]!;
      registry.approvals["keep-summary"] = { sourceId: record.sourceId, domains: ["summary"], scope: { kind: "whole_source" },
        contexts: [], maintainOnUpdate: true, approvedAt: "2026-09-19T12:00:00Z", requestQuote: "Keep this summary current." };
      record.maintenance.approvalRefs.summary = ["keep-summary"];
      await saveSourceRegistry(root, registry);
    });
    const before = await readFile(path.join(root, registryRelative), "utf8");
    const service = new ManagedToolService(root, async () => {});
    const status = await service.sourceProcessingStatus(source);
    assert.deepEqual(status.sources[0]!.agentMaintenance, { canonicalTextUsable: true, tasks: [
      { domain: "summary", approvalId: "keep-summary", nextAction: "read_approved_scope" },
    ] });
    const detail = await service.sourceProcessingStatus(source, { detail: "record" });
    assert.equal(detail.sources[0]!.approvals!["keep-summary"]!.scope.kind, "whole_source");
    assert.equal(await readFile(path.join(root, registryRelative), "utf8"), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("expanded continuing embedding approval reopens a finished domain but duplicates do not", async () => {
  const root = await fixture();
  try {
    const approve = async (id: string, locations: string[]) => {
      const record = (await readSourceRegistry(root)).sources[source]!;
      return updateSourceNavigation(root, source, await currentSourceVersion(root, source, record), {
        approval: { id, domains: ["embedding"], scope: { kind: "source_locations", versionId: record.currentVersion, locations },
          contexts: [], maintainOnUpdate: true, requestQuote: "Keep the selected locations indexed." },
      });
    };
    await approve("first", ["block[1]"]);
    let registry = await readSourceRegistry(root), record = registry.sources[source]!;
    record.versions[record.currentVersion]!.domains.embedding = { status: "finished", note: "Selected scope indexed." };
    await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    await approve("same-scope", ["block[1]"]);
    record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.versions[record.currentVersion]!.domains.embedding.status, "finished");
    await approve("expanded", ["block[1]", "block[2]"]);
    record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.versions[record.currentVersion]!.domains.embedding.status, "pending");
    registry = await readSourceRegistry(root);
    registry.sources[source]!.versions[record.currentVersion]!.domains.embedding = { status: "finished", note: "Expanded scope indexed." };
    await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    await approve("expanded", ["block[1]", "block[2]"]);
    record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.versions[record.currentVersion]!.domains.embedding.status, "finished");
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("current combined summary does not hide approved stale context maintenance", async () => {
  const root = await fixture();
  try {
    await complete(root);
    let record = (await readSourceRegistry(root)).sources[source]!;
    let version = await currentSourceVersion(root, source, record);
    const target = `${sourceSummaryDirectory(source)}/contexts/appeal.md`;
    await mkdir(path.dirname(path.join(root, target)), { recursive: true });
    await writeFile(path.join(root, target), "# Appeal\n[L1-L2]\n");
    const contextSummary = { id: "appeal", path: target, context: "Appeal context", complete: true };
    await updateSourceNavigation(root, source, version, { approval: { id: "maintain-context", domains: ["summary"], scope: { kind: "whole_source" }, contexts: ["appeal"], maintainOnUpdate: true, requestQuote: "Keep the appeal source summary current." } });
    await updateSourceNavigation(root, source, version, { contextSummary });
    await writeFile(path.join(root, source), "Changed first line.\nChanged second line.\n");
    await processBasicTextSource(root, source);
    record = (await readSourceRegistry(root)).sources[source]!;
    version = await currentSourceVersion(root, source, record);
    await updateSourceNavigation(root, source, version, { summaryComplete: true });
    const before = await readFile(path.join(root, registryRelative));
    const service = new ManagedToolService(root, async () => {});
    const status = (await service.sourceProcessingStatus(source)).sources[0]!;
    assert.equal(status.sourceState!.domains.summary.status, "finished");
    assert.deepEqual(status.agentMaintenance!.tasks, [{ domain: "summary", approvalId: "maintain-context", contextIds: ["appeal"], nextAction: "read_approved_scope" }]);
    assert.deepEqual(await readFile(path.join(root, registryRelative)), before);
    await updateSourceNavigation(root, source, version, { contextSummary });
    assert.equal((await service.sourceProcessingStatus(source)).sources[0]!.agentMaintenance, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});
