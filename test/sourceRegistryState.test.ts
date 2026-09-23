import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { processBasicTextSource, processExistingBasicTextSources, removeBasicSourcePath } from "../src/sources/basicProcessing.js";
import { inspectCanonicalTextReadiness } from "../src/sources/canonicalTextReadiness.js";
import { currentSourceVersion, updateSourceNavigation, readSourceRegistry, saveSourceRegistry, withRegistryLock, sourceSummaryDirectory } from "../src/sources/sourceRegistry.js";
import { sourceRevision, createSourceLifecycle, validSourceLifecycle } from "../src/shared/sourceState.js";
import { correctDirectSourceText } from "../src/sources/sourceText.js";
import { currentSummaryRequirement } from "../src/sources/summaryPolicy.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";

async function fixture(t: any, source = "sources/test.txt", text = "First canonical line.\n") {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-registry2-"));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-registry2-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, "sources"));
  await fs.mkdir(path.join(root, ".editorlm/state"), { recursive: true });
  await fs.writeFile(path.join(root, "AGENTS.md"), "Fixture project\n");
  await fs.writeFile(path.join(root, ".editorlm/PROJECT_MAP.md"), "Fixture map\n");
  await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2 });
  await fs.writeFile(path.join(root, source), text);
  assert.equal((await processBasicTextSource(root, source)).outcome, "processed");
  return { root, source, registryPath: path.join(root, ".editorlm/state/source-registry.json") };
}

test("registration allocates stable identities and increasing content versions without treating identical copies as one source", async t => {
  const { root, source } = await fixture(t);
  const first = (await readSourceRegistry(root)).sources[source]!;
  assert.equal(validSourceLifecycle(first), true);
  assert.equal(first.currentVersion, "v1");
  assert.equal(first.versions.v1.canonicalRevision, 1);
  assert.equal(first.versions.v1.domains.extraction.status, "finished");
  assert.equal(first.versions.v1.domains.embedding.status, "pending");
  await fs.copyFile(path.join(root, source), path.join(root, "sources/copy.txt"));
  await processBasicTextSource(root, "sources/copy.txt");
  assert.notEqual((await readSourceRegistry(root)).sources["sources/copy.txt"]!.sourceId, first.sourceId);
  await fs.writeFile(path.join(root, source), "Changed content version.\n");
  await processBasicTextSource(root, source);
  await fs.writeFile(path.join(root, source), "First canonical line.\n");
  await processBasicTextSource(root, source);
  const last = (await readSourceRegistry(root)).sources[source]!;
  assert.equal(last.sourceId, first.sourceId);
  assert.equal(last.currentVersion, "v3");
  assert.deepEqual(Object.keys(last.versions), ["v1", "v2", "v3"]);
  assert.equal(last.versions.v1.sourceSha256, last.versions.v3.sourceSha256);
  assert.equal(last.versions.v1.canonicalRevision, 1);
});

test("canonical correction advances only its revision and status reads do not write the registry", async t => {
  const { root, source, registryPath } = await fixture(t);
  const old = (await readSourceRegistry(root)).sources[source]!;
  const version = await currentSourceVersion(root, source, old);
  await correctDirectSourceText(root, source, version, "Corrected canonical line.\n", "original_verified");
  const record = (await readSourceRegistry(root)).sources[source]!;
  assert.equal(record.sourceId, old.sourceId);
  assert.equal(record.currentVersion, "v1");
  assert.equal(record.versions.v1.canonicalRevision, 2);
  const before = await fs.readFile(registryPath);
  const status = await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source);
  assert.equal(status.sources[0]!.sourceState!.canonicalRevision, 2);
  assert.deepEqual(Object.keys(status.sources[0]!.sourceState!.domains).sort(), ["completion", "embedding", "extraction", "summary"]);
  assert.deepEqual(await fs.readFile(registryPath), before);
  assert.equal(await fs.readFile(path.join(root, source), "utf8"), "First canonical line.\n");
});

test("Python extraction publishes canonical revision and domains into the same registered identity", async t => {
  const { root, source } = await fixture(t, "sources/table.csv", "name,value\nalpha,1\n");
  const before = (await readSourceRegistry(root)).sources[source]!;
  assert.equal(before.versions.v1.canonicalRevision, 0);
  await promisify(execFile)("python", ["-B", "resources/project-shell/tools/extract-source.py", "--project-root", root, "--source", source]);
  const after = (await readSourceRegistry(root)).sources[source]!;
  assert.equal(after.sourceId, before.sourceId);
  assert.equal(after.currentVersion, "v1");
  assert.equal(after.versions.v1.canonicalRevision, 1);
  assert.equal(after.versions.v1.canonicalTextSha256, after.lastProcessed.canonicalTextSha256);
  assert.equal(after.versions.v1.locationMapSha256, after.lastProcessed.locationMapSha256);
  assert.equal(after.versions.v1.domains.extraction.status, "finished");
  assert.equal(after.versions.v1.domains.summary.status, "pending");
  assert.equal(after.versions.v1.domains.embedding.status, "pending");
});

test("a late Python processor cannot overwrite a new version or resurrect a deleted source", async t => {
  const { root, source, registryPath } = await fixture(t);
  const stale = await readSourceRegistry(root);
  await fs.writeFile(path.join(root, source), "A longer replacement original.\n");
  await processBasicTextSource(root, source);
  const script = `import sys,json
from pathlib import Path
sys.path.insert(0,'resources/project-shell/tools')
from registry_state import save_registry_state
root=Path(sys.argv[1]);supplied=json.loads(sys.argv[2]);source=sys.argv[3]
try: save_registry_state(root,supplied,dict(at='2026-09-19T12:00:00Z',relativePath=source,outcome='failed'))
except ValueError as error: print(str(error))
else: raise AssertionError('stale publication accepted')`;
  const run = () => promisify(execFile)("python", ["-B", "-c", script, root, JSON.stringify(stale), source]);
  let before = await fs.readFile(registryPath);
  assert.match((await run()).stdout, /publication rejected/);
  assert.deepEqual(await fs.readFile(registryPath), before);
  await fs.unlink(path.join(root, source));
  await removeBasicSourcePath(root, source);
  const deleted = await readSourceRegistry(root);
  assert.equal(deleted.sources[source], undefined);
  assert.equal(deleted.deletedSources[stale.sources[source]!.sourceId]!.lastPath, source);
  assert.equal(deleted.deletedSources[stale.sources[source]!.sourceId]!.record.currentVersion, "v2");
  await fs.writeFile(path.join(root, source), "First canonical line.\n");
  before = await fs.readFile(registryPath);
  assert.match((await run()).stdout, /no longer registered/);
  assert.deepEqual(await fs.readFile(registryPath), before);
});

test("source-wide user summary waivers survive content changes but version-bound decisions do not", async t => {
  const { root, source } = await fixture(t);
  const installPolicy = async (scope: "source" | "version") => withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root), record = registry.sources[source]!;
    record.navigation = { version: await currentSourceVersion(root, source, record), summaryRequirement: {
      status: "waived", decidedBy: "user", reason: "user_decision", sourceSha256: record.sourceSha256!,
      decidedAt: "2026-09-19T12:00:00.000Z", explanation: "Explicit fixture decision", userRequestQuote: "No summary for this source.", scope,
    } };
    await saveSourceRegistry(root, registry);
    return record.sourceSha256;
  });
  const decidedHash = await installPolicy("source");
  await fs.writeFile(path.join(root, source), "New source content subject to the same user waiver.\n");
  await processBasicTextSource(root, source);
  let record = (await readSourceRegistry(root)).sources[source]!;
  assert.equal(currentSummaryRequirement(record)!.sourceSha256, decidedHash, "decision provenance is preserved");
  assert.equal(record.versions.v2.domains.summary.status, "not_required");
  await installPolicy("version");
  await fs.writeFile(path.join(root, source), "Another replacement no longer covered by a version-only waiver.\n");
  await processBasicTextSource(root, source);
  record = (await readSourceRegistry(root)).sources[source]!;
  assert.equal(currentSummaryRequirement(record), undefined);
  assert.equal(record.versions.v3.domains.summary.status, "pending");
  assert.equal(sourceRevision(record as any).canonicalRevision, 1);
});


test("unsupported registries are rejected by both writers without changing the registry or backup", async t => {
  const { root, source, registryPath } = await fixture(t);
  const snapshot = await readSourceRegistry(root);
  const before = JSON.stringify({ schemaVersion: 1, sources: { [source]: { sourceSha256: snapshot.sources[source]!.sourceSha256 } } });
  const backupPath = registryPath + ".bak";
  await fs.writeFile(registryPath, before);
  await fs.writeFile(backupPath, "previous valid backup bytes");
  await assert.rejects(readSourceRegistry(root), /No migration is available/);
  await assert.rejects(withRegistryLock(root, () => saveSourceRegistry(root, snapshot)), /No migration is available/);
  const script = `import sys,json
from pathlib import Path
sys.path.insert(0,'resources/project-shell/tools')
from registry_state import save_registry_state
save_registry_state(Path(sys.argv[1]),json.loads(sys.argv[2]),dict(at='2026-09-19T12:00:00Z',relativePath=sys.argv[3],outcome='failed'))`;
  await assert.rejects(promisify(execFile)("python", ["-B", "-c", script, root, JSON.stringify(snapshot), source]), /No migration is available/);
  assert.equal(await fs.readFile(registryPath, "utf8"), before);
  assert.equal(await fs.readFile(backupPath, "utf8"), "previous valid backup bytes");
});


test("agent corrections and navigation reject an obsolete identity or canonical revision even when hashes match", async t => {
  const { root, source, registryPath } = await fixture(t);
  const original = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
  const changed: any = await correctDirectSourceText(root, source, original, "Changed canonical text.\n", "original_verified");
  const returned: any = await correctDirectSourceText(root, source, changed.version, "First canonical line.\n", "original_verified");
  assert.equal(returned.version.canonicalTextSha256, original.canonicalTextSha256);
  assert.equal(returned.version.canonicalRevision, 3);
  const rejectBoth = async (version: typeof original) => {
    const before = await fs.readFile(registryPath);
    await assert.rejects(correctDirectSourceText(root, source, version, "Obsolete correction", "original_verified"), /version changed/);
    await assert.rejects(updateSourceNavigation(root, source, version, { description: "Obsolete description" }), /version changed/);
    assert.deepEqual(await fs.readFile(registryPath), before);
  };
  await rejectBoth(original);
  await withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root), record = registry.sources[source]!;
    Object.assign(record, createSourceLifecycle(record.sourceSha256!));
    await saveSourceRegistry(root, registry);
  });
  const replacement = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
  assert.notEqual(replacement.sourceId, original.sourceId);
  assert.equal(replacement.canonicalRevision, original.canonicalRevision);
  assert.equal(replacement.canonicalTextSha256, original.canonicalTextSha256);
  await rejectBoth(original);
  await rejectBoth({ sourceSha256: replacement.sourceSha256, canonicalTextSha256: replacement.canonicalTextSha256 });
  await updateSourceNavigation(root, source, replacement, { description: "Current identity and canonical revision" });
});


test("unchanged Python publication preserves the agent navigation bound to the shared revision", async t => {
  const { root, source } = await fixture(t);
  const version = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
  await updateSourceNavigation(root, source, version, { description: "Current reading" });
  const before = (await readSourceRegistry(root)).sources[source]!.navigation;
  const script = `import sys,json
from pathlib import Path
sys.path.insert(0,'resources/project-shell/tools')
from registry_state import read_registry_file,save_registry_state
root=Path(sys.argv[1]);source=sys.argv[2];registry=read_registry_file(root/'.editorlm/state/source-registry.json')
save_registry_state(root,registry,dict(at='2026-09-19T12:00:00Z',relativePath=source,outcome='processed'))`;
  await promisify(execFile)("python", ["-B", "-c", script, root, source]);
  assert.deepEqual((await readSourceRegistry(root)).sources[source]!.navigation, before);
});

test("a checked combined summary finishes independently of mandatory visual completion and survives Python publication", async t => {
  const { root, source, registryPath } = await fixture(t, "sources/test.md", "Report text.\n![Chart](chart.png)\n");
  const version = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
  const summaryPath = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
  await fs.mkdir(path.dirname(path.join(root, summaryPath)), { recursive: true });
  await fs.writeFile(path.join(root, summaryPath), "Report text [L1]. Image has not been reviewed [L2].\n");
  const fields = { generalSummaryPath: summaryPath, description: "A report with an unreviewed image", context: "General" };
  await assert.rejects(updateSourceNavigation(root, source, version, { ...fields, complete: true }), /Completion requires/);
  await updateSourceNavigation(root, source, version, { ...fields, summaryComplete: true });
  const registered = (await readSourceRegistry(root)).sources[source]!;
  assert.equal(registered.versions.v1.domains.summary.status, "finished");
  assert.equal(registered.versions.v1.domains.completion.status, "pending");
  assert.notEqual(registered.navigation?.complete, true);
  assert.deepEqual(registered.maintenance.approvalRefs, {});
  const script = `import sys
from pathlib import Path
sys.path.insert(0,'resources/project-shell/tools')
from registry_state import read_registry_file,save_registry_state
root=Path(sys.argv[1]);source=sys.argv[2];registry=read_registry_file(root/'.editorlm/state/source-registry.json')
save_registry_state(root,registry,dict(at='2026-09-19T12:00:00Z',relativePath=source,outcome='processed'))`;
  await promisify(execFile)("python", ["-B", "-c", script, root, source]);
  assert.equal((await readSourceRegistry(root)).sources[source]!.versions.v1.domains.summary.status, "finished");
  const before = await fs.readFile(registryPath);
  const service = new ManagedToolService(root, async () => {});
  assert.equal((await service.sourceProcessingStatus(source)).sources[0]!.sourceState!.domains.summary.status, "finished");
  await fs.writeFile(path.join(root, summaryPath), "Unreported edit [L1].\n");
  assert.equal((await service.sourceProcessingStatus(source)).sources[0]!.sourceState!.domains.summary.status, "pending");
  assert.deepEqual(await fs.readFile(registryPath), before);
  await updateSourceNavigation(root, source, version, { ...fields, summaryComplete: true });
  await correctDirectSourceText(root, source, version, "Changed report text.\n![Chart](chart.png)\n", "original_verified");
  const changed = (await readSourceRegistry(root)).sources[source]!;
  assert.equal(changed.versions.v1.domains.summary.status, "pending");
  await assert.rejects(updateSourceNavigation(root, source, version, { summaryComplete: true }), /version changed/);
});

test("summary-only publication validates references and supports an explicit retraction", async t => {
  const { root, source, registryPath } = await fixture(t);
  const version = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
  const summaryPath = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
  await fs.mkdir(path.dirname(path.join(root, summaryPath)), { recursive: true });
  const fields = { generalSummaryPath: summaryPath, description: "Report", context: "General", summaryComplete: true };
  const before = await fs.readFile(registryPath);
  for (const text of ["No references.", "Outside source [L99].", "<!-- editorlm-summary-progress: pending -->\nReport [L1]."]) {
    await fs.writeFile(path.join(root, summaryPath), text);
    await assert.rejects(updateSourceNavigation(root, source, version, fields), /Summary line/);
    assert.deepEqual(await fs.readFile(registryPath), before);
  }
  await fs.writeFile(path.join(root, summaryPath), "Report [L1].");
  await updateSourceNavigation(root, source, version, fields);
  assert.equal((await readSourceRegistry(root)).sources[source]!.versions.v1.domains.summary.status, "finished");
  await updateSourceNavigation(root, source, version, { summaryComplete: false });
  assert.equal((await readSourceRegistry(root)).sources[source]!.versions.v1.domains.summary.status, "pending");
});

test("explicit approvals retain exact scopes, immutable retries and mapping requirements across versions", async t => {
  const { root, source, registryPath } = await fixture(t);
  const version = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
  const approval = { id: "review-1", domains: ["completion"], scope: { kind: "source_locations", versionId: "v1", locations: ["L1"] }, contexts: [], maintainOnUpdate: true, requestQuote: "Review the first line and maintain that scope." };
  await updateSourceNavigation(root, source, version, { approval });
  const beforeRetry = await fs.readFile(registryPath);
  await updateSourceNavigation(root, source, version, { approval: { ...approval, scope: { locations: ["L1"], versionId: "v1", kind: "source_locations" } } });
  assert.deepEqual(await fs.readFile(registryPath), beforeRetry);
  await assert.rejects(updateSourceNavigation(root, source, version, { approval: { ...approval, scope: { kind: "whole_source" } } }), /unique per project/);
  await assert.rejects(updateSourceNavigation(root, source, version, { approval: { ...approval, id: "review-2", requestQuote: "" } }), /approval.requestQuote/);
  await assert.rejects(updateSourceNavigation(root, source, version, { approval, complete: true }), /separately/);
  await assert.rejects(updateSourceNavigation(root, source, version, { approval: { ...approval, id: "review-2", approvedAt: "2000-01-01" } }), /approval contains an unsupported key/);
  assert.deepEqual(await fs.readFile(registryPath), beforeRetry);
  await updateSourceNavigation(root, source, version, { approval: { ...approval, id: "summary-1", domains: ["summary"], scope: { kind: "whole_source" }, requestQuote: "Summarize this source and maintain it." } });
  await updateSourceNavigation(root, source, version, { approval: { ...approval, id: "once-1", maintainOnUpdate: false } });
  await fs.writeFile(path.join(root, source), "New source content.\n");
  await processBasicTextSource(root, source);
  const registered = (await readSourceRegistry(root)).sources[source]!;
  const current = await currentSourceVersion(root, source, registered);
  await assert.rejects(updateSourceNavigation(root, source, current, { approval: { ...approval, id: "review-3" } }), /current content version/);
  const service = new ManagedToolService(root, async () => {});
  const beforeStatus = await fs.readFile(registryPath);
  const item = (await service.sourceProcessingStatus(source, { detail: "record" })).sources[0]!;
  assert.equal(Object.keys(item.approvals!).length, 3);
  assert.equal(item.maintenanceScopes!.completion!.length, 1);
  assert.equal(item.maintenanceScopes!.completion![0]!.requiresScopeMapping, true);
  assert.equal(item.maintenanceScopes!.summary![0]!.requiresScopeMapping, false);
  assert.equal(item.sourceState!.domains.summary.status, "pending");
  assert.deepEqual(await fs.readFile(registryPath), beforeStatus);
});

test("rename and later restore preserve identity, content revision, approvals and the registered summary folder", async t => {
  const { root, source } = await fixture(t);
  const before = (await readSourceRegistry(root)).sources[source]!;
  const version = await currentSourceVersion(root, source, before);
  const summaryPath = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
  await fs.mkdir(path.dirname(path.join(root, summaryPath)), { recursive: true });
  await fs.writeFile(path.join(root, summaryPath), "Original report [L1].\n");
  await updateSourceNavigation(root, source, version, { generalSummaryPath: summaryPath, description: "Report", context: "General", complete: true });
  await updateSourceNavigation(root, source, version, { approval: { id: "maintain", domains: ["summary"], scope: { kind: "whole_source" }, contexts: [], maintainOnUpdate: true, requestQuote: "Summarize and maintain this source." } });
  const moved = "sources/renamed.txt";
  await fs.rename(path.join(root, source), path.join(root, moved));
  await processExistingBasicTextSources(root);
  let registry = await readSourceRegistry(root);
  assert.equal(registry.sources[source], undefined);
  assert.equal(registry.sources[moved]!.sourceId, before.sourceId);
  assert.equal(registry.sources[moved]!.currentVersion, "v1");
  assert.equal(registry.sources[moved]!.versions.v1.canonicalRevision, 1);
  assert.equal(registry.sources[moved]!.versions.v1.domains.summary.status, "finished");
  assert.deepEqual(registry.sources[moved]!.maintenance.approvalRefs.summary, ["maintain"]);
  const service = new ManagedToolService(root, async () => {});
  assert.equal((await service.sourceProcessingStatus(moved, { detail: "record" })).sources[0]!.summaryPaths!.combined, summaryPath);
  await updateSourceNavigation(root, moved, version, { generalSummaryPath: summaryPath, summaryComplete: true });
  const bytes = await fs.readFile(path.join(root, moved));
  await fs.unlink(path.join(root, moved));
  await processExistingBasicTextSources(root);
  registry = await readSourceRegistry(root);
  assert.equal(registry.sources[moved], undefined);
  assert.equal(registry.deletedSources[before.sourceId]!.record.navigation!.generalSummaryPath, summaryPath);
  await fs.writeFile(path.join(root, moved), bytes);
  await processExistingBasicTextSources(root);
  registry = await readSourceRegistry(root);
  assert.equal(registry.sources[moved]!.sourceId, before.sourceId);
  assert.equal(registry.deletedSources[before.sourceId], undefined);
  assert.equal(registry.sources[moved]!.versions.v1.domains.summary.status, "finished");
});

test("ambiguous restorations stay unregistered without inherited approvals and resolve only on a unique snapshot", async t => {
  const { root, source } = await fixture(t);
  const before = (await readSourceRegistry(root)).sources[source]!;
  await fs.rename(path.join(root, source), path.join(root, "sources/first.txt"));
  await fs.copyFile(path.join(root, "sources/first.txt"), path.join(root, "sources/second.txt"));
  const results = await processExistingBasicTextSources(root);
  assert.ok(results.every(result => result.outcome === "identity-unresolved"));
  let registry = await readSourceRegistry(root);
  assert.deepEqual(Object.keys(registry.sources), []);
  assert.equal(Object.keys(registry.unresolvedIdentities).length, 2);
  assert.deepEqual(registry.unresolvedIdentities["sources/first.txt"]!.candidateSourceIds, [before.sourceId]);
  assert.equal((await new ManagedToolService(root, async () => {}).sourceProcessingStatus("sources/first.txt", { detail: "record" })).sources[0]!.state, "identity_unresolved");
  await fs.unlink(path.join(root, "sources/second.txt"));
  await processExistingBasicTextSources(root);
  registry = await readSourceRegistry(root);
  assert.equal(registry.sources["sources/first.txt"]!.sourceId, before.sourceId);
  assert.deepEqual(registry.unresolvedIdentities, {});
  await fs.copyFile(path.join(root, "sources/first.txt"), path.join(root, "sources/active-copy.txt"));
  await processExistingBasicTextSources(root);
  assert.notEqual((await readSourceRegistry(root)).sources["sources/active-copy.txt"]!.sourceId, before.sourceId);
});

test("renaming extracted content publishes a new bound map without changing text, locations or the old map", async t => {
  const { root, source } = await fixture(t, "sources/table.csv", "name,value\nalpha,1\n");
  await promisify(execFile)("python", ["-B", "resources/project-shell/tools/extract-source.py", "--project-root", root, "--source", source]);
  const before = (await readSourceRegistry(root)).sources[source]!;
  const oldMap = await fs.readFile(path.join(root, before.lastProcessed.locationMapPath));
  const moved = "sources/renamed.csv";
  await fs.rename(path.join(root, source), path.join(root, moved));
  await processExistingBasicTextSources(root);
  const after = (await readSourceRegistry(root)).sources[moved]!;
  assert.equal(after.sourceId, before.sourceId);
  assert.equal(after.versions.v1.canonicalRevision, before.versions.v1.canonicalRevision);
  assert.equal(after.versions.v1.locationsSha256, before.versions.v1.locationsSha256);
  assert.equal(after.lastProcessed.parsedTextPath, before.lastProcessed.parsedTextPath);
  assert.notEqual(after.lastProcessed.locationMapPath, before.lastProcessed.locationMapPath);
  assert.deepEqual(await fs.readFile(path.join(root, before.lastProcessed.locationMapPath)), oldMap);
  assert.equal((await inspectCanonicalTextReadiness(root, moved)).usableText, true);
  const map = JSON.parse(await fs.readFile(path.join(root, after.lastProcessed.locationMapPath), "utf8"));
  assert.equal(map.sourcePath, moved);
});

test("multiple deleted identities remain ambiguous and excluded copies cannot restore a source", async t => {
  const { root, source } = await fixture(t);
  await fs.copyFile(path.join(root, source), path.join(root, "sources/copy.txt"));
  await processExistingBasicTextSources(root);
  const identities = Object.values((await readSourceRegistry(root)).sources).map(record => record.sourceId).sort();
  await fs.mkdir(path.join(root, "sources/examples"));
  await fs.copyFile(path.join(root, source), path.join(root, "sources/examples/excluded.txt"));
  await fs.unlink(path.join(root, source));
  await fs.unlink(path.join(root, "sources/copy.txt"));
  await processExistingBasicTextSources(root);
  let registry = await readSourceRegistry(root);
  assert.deepEqual(Object.keys(registry.sources), []);
  assert.equal(Object.keys(registry.deletedSources).length, 2);
  assert.deepEqual(registry.unresolvedIdentities, {});
  await fs.copyFile(path.join(root, "sources/examples/excluded.txt"), path.join(root, "sources/restored.txt"));
  await processExistingBasicTextSources(root);
  registry = await readSourceRegistry(root);
  assert.deepEqual(registry.unresolvedIdentities["sources/restored.txt"]!.candidateSourceIds, identities);
  assert.equal(registry.sources["sources/restored.txt"], undefined);
});

test("explicit identity selection preserves only the chosen source's approvals and rejects stale decisions", async t => {
  const { root, source, registryPath } = await fixture(t);
  await fs.copyFile(path.join(root, source), path.join(root, "sources/copy.txt"));
  await processExistingBasicTextSources(root);
  let registry = await readSourceRegistry(root);
  const selected = registry.sources[source]!;
  const otherId = registry.sources["sources/copy.txt"]!.sourceId;
  await updateSourceNavigation(root, source, await currentSourceVersion(root, source, selected), { approval: { id: "selected-review", domains: ["completion"], scope: { kind: "whole_source" }, contexts: [], maintainOnUpdate: true, requestQuote: "Review and maintain the original source." } });
  await fs.rename(path.join(root, source), path.join(root, "sources/restored.txt"));
  await fs.unlink(path.join(root, "sources/copy.txt"));
  await processExistingBasicTextSources(root);
  const service = new ManagedToolService(root, async () => {});
  const item: any = (await service.sourceProcessingStatus("sources/restored.txt", { detail: "record" })).sources[0];
  const resolution = { inquiryRevision: item.identityInquiry.revision, selectedSourceId: selected.sourceId, requestQuote: "This is the original source, not its copy." };
  const before = await fs.readFile(registryPath);
  await assert.rejects(service.updateSourceRecord("sources/restored.txt", undefined, { identityResolution: { ...resolution, inquiryRevision: "0".repeat(64) } }), /inquiry changed/);
  await assert.rejects(service.updateSourceRecord("sources/restored.txt", undefined, { identityResolution: { ...resolution, selectedSourceId: "unknown" } }), /available candidate/);
  await assert.rejects(service.updateSourceRecord("sources/restored.txt", undefined, { identityResolution: resolution, description: "Cannot mix a decision with processing results" }), /alone/);
  assert.deepEqual(await fs.readFile(registryPath), before);
  await service.updateSourceRecord("sources/restored.txt", undefined, { identityResolution: resolution });
  registry = await readSourceRegistry(root);
  assert.equal(registry.sources["sources/restored.txt"]!.sourceId, selected.sourceId);
  assert.deepEqual(registry.sources["sources/restored.txt"]!.maintenance.approvalRefs.completion, ["selected-review"]);
  assert.equal(registry.deletedSources[otherId]!.record.sourceId, otherId);
  assert.equal(registry.sources["sources/restored.txt"]!.identityDecision.requestQuote, resolution.requestQuote);
  const after = await fs.readFile(registryPath);
  assert.equal((await service.updateSourceRecord("sources/restored.txt", undefined, { identityResolution: resolution }) as any).alreadyRecorded, true);
  assert.deepEqual(await fs.readFile(registryPath), after);
  await assert.rejects(service.updateSourceRecord("sources/restored.txt", undefined, { identityResolution: { ...resolution, selectedSourceId: null } }), /already resolved/);
});

test("a separate-source decision allocates a new identity without candidate permissions", async t => {
  const { root, source } = await fixture(t);
  const original = (await readSourceRegistry(root)).sources[source]!;
  await fs.rename(path.join(root, source), path.join(root, "sources/first.txt"));
  await fs.copyFile(path.join(root, "sources/first.txt"), path.join(root, "sources/second.txt"));
  await processExistingBasicTextSources(root);
  const service = new ManagedToolService(root, async () => {});
  const item: any = (await service.sourceProcessingStatus("sources/first.txt")).sources[0];
  await service.updateSourceRecord("sources/first.txt", undefined, { identityResolution: { inquiryRevision: item.identityInquiry.revision, selectedSourceId: null, requestQuote: "The first file is a separate source." } });
  const record = (await readSourceRegistry(root)).sources["sources/first.txt"]!;
  assert.notEqual(record.sourceId, original.sourceId);
  assert.deepEqual(record.maintenance.approvalRefs, {});
  assert.equal((await inspectCanonicalTextReadiness(root, "sources/first.txt")).usableText, true);
  await assert.rejects(service.updateSourceRecord("sources/first.txt", undefined, { description: "Missing source version" }), /complete source version/);
});

test("changed content after committed deletion requires a decision and advances the selected identity once", async t => {
  const { root, source, registryPath } = await fixture(t);
  const original = (await readSourceRegistry(root)).sources[source]!;
  await fs.unlink(path.join(root, source));
  await processExistingBasicTextSources(root);
  await fs.writeFile(path.join(root, source), "New version after deletion.\n");
  await processExistingBasicTextSources(root);
  let registry = await readSourceRegistry(root);
  assert.equal(registry.sources[source], undefined);
  assert.equal(registry.unresolvedIdentities[source]!.reason, "changed_content_after_deletion");
  const service = new ManagedToolService(root, async () => {});
  const item: any = (await service.sourceProcessingStatus(source)).sources[0];
  const resolution = { inquiryRevision: item.identityInquiry.revision, selectedSourceId: original.sourceId, requestQuote: "This is a new version of the deleted source." };
  const before = await fs.readFile(registryPath);
  await fs.writeFile(path.join(root, source), "Changed again before decision.\n");
  await assert.rejects(service.updateSourceRecord(source, undefined, { identityResolution: resolution }), /inquiry changed/);
  assert.deepEqual(await fs.readFile(registryPath), before);
  await fs.writeFile(path.join(root, source), "New version after deletion.\n");
  await service.updateSourceRecord(source, undefined, { identityResolution: resolution });
  registry = await readSourceRegistry(root);
  assert.equal(registry.sources[source]!.sourceId, original.sourceId);
  assert.equal(registry.sources[source]!.currentVersion, "v2");
  assert.deepEqual(registry.sources[source]!.versions.v1, original.versions.v1);
  await service.updateSourceRecord(source, undefined, { identityResolution: resolution });
  assert.equal((await readSourceRegistry(root)).sources[source]!.currentVersion, "v2");
});

test("missing or changed canonical artifacts do not prevent identity restoration and recover through the normal extractor", async t => {
  for (const damage of ["missing-map", "changed-map", "missing-text"] as const) {
    const { root, source } = await fixture(t, "sources/table.csv", "name,value\nalpha,1\n");
    const extract = (target: string) => promisify(execFile)("python", ["-B", "resources/project-shell/tools/extract-source.py", "--project-root", root, "--source", target]);
    await extract(source);
    const before = (await readSourceRegistry(root)).sources[source]!;
    const text = await fs.readFile(path.join(root, before.lastProcessed.parsedTextPath));
    if (damage === "missing-text") await fs.unlink(path.join(root, before.lastProcessed.parsedTextPath));
    else if (damage === "missing-map") await fs.unlink(path.join(root, before.lastProcessed.locationMapPath));
    else await fs.writeFile(path.join(root, before.lastProcessed.locationMapPath), "Changed untrusted map");
    const moved = "sources/restored.csv";
    await fs.rename(path.join(root, source), path.join(root, moved));
    await processExistingBasicTextSources(root);
    let record = (await readSourceRegistry(root)).sources[moved]!;
    assert.equal(record.sourceId, before.sourceId);
    assert.equal(record.currentVersion, before.currentVersion);
    assert.equal(record.relocationRecovery.canonical, true);
    assert.equal(record.versions.v1.domains.extraction.status, "pending");
    await assert.rejects(inspectCanonicalTextReadiness(root, moved), /artifacts need recovery/);
    const status = (await new ManagedToolService(root, async () => {}).sourceProcessingStatus(moved)).sources[0]!;
    assert.equal(status.state, "processing_recovery_needed");
    assert.equal(status.nextAction, "editorlm_extract_source");
    if (damage !== "missing-text") assert.deepEqual(await fs.readFile(path.join(root, before.lastProcessed.parsedTextPath)), text);
    await extract(moved);
    record = (await readSourceRegistry(root)).sources[moved]!;
    assert.equal(record.sourceId, before.sourceId);
    assert.equal(record.currentVersion, before.currentVersion);
    assert.equal(record.relocationRecovery, undefined);
    assert.equal((await inspectCanonicalTextReadiness(root, moved)).usableText, true);
  }
});


test("approved scope mapping replaces stale maintenance references while retaining immutable history", async t => {
  const { root, source, registryPath } = await fixture(t);
  let record = (await readSourceRegistry(root)).sources[source]!;
  const original = { id: "old-scope", domains: ["completion", "embedding"], scope: { kind: "source_locations", versionId: record.currentVersion, locations: ["L1"] }, contexts: [], maintainOnUpdate: true, requestQuote: "Maintain the first passage." };
  await updateSourceNavigation(root, source, await currentSourceVersion(root, source, record), { approval: original });
  await fs.writeFile(path.join(root, source), "New heading.\nFirst passage moved.\n");
  await processBasicTextSource(root, source);
  record = (await readSourceRegistry(root)).sources[source]!;
  const version = await currentSourceVersion(root, source, record);
  const mapped = { ...original, id: "mapped-scope", scope: { kind: "source_locations", versionId: record.currentVersion, locations: ["L2"] }, replacesApprovalIds: ["old-scope"], requestQuote: "Approve the mapped passage at line two for those maintained domains." };
  await assert.rejects(updateSourceNavigation(root, source, version, { approval: { ...mapped, domains: ["completion"] } }), /retaining their domains/);
  await assert.rejects(updateSourceNavigation(root, source, version, { approval: { ...mapped, replacesApprovalIds: ["unknown"] } }), /active earlier-version/);
  await updateSourceNavigation(root, source, version, { approval: mapped });
  const registry = await readSourceRegistry(root);
  assert.equal(registry.approvals["old-scope"]!.scope.kind, "source_locations");
  assert.deepEqual(registry.sources[source]!.maintenance.approvalRefs.embedding, ["mapped-scope"]);
  assert.deepEqual(registry.sources[source]!.maintenance.approvalRefs.completion, ["mapped-scope"]);
  const beforeRetry = await fs.readFile(registryPath);
  await updateSourceNavigation(root, source, version, { approval: mapped });
  assert.deepEqual(await fs.readFile(registryPath), beforeRetry);
  const service = new ManagedToolService(root, async () => {});
  const status = (await service.sourceProcessingStatus(source, { detail: "record" })).sources[0]!;
  assert.equal(status.maintenanceScopes!.embedding![0]!.requiresScopeMapping, false);
  const script = "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from source_state import valid_source_approval;value=json.loads(sys.argv[1]);assert valid_source_approval(value);value['replacesApprovalIds']=['old-scope','old-scope'];assert not valid_source_approval(value)";
  await promisify(execFile)("python", ["-B", "-c", script, JSON.stringify(registry.approvals["mapped-scope"])]);

});


test("optional proposals retain declines by version context and finding without waiving mandatory work", async t => {
  const { root, source, registryPath } = await fixture(t);
  const service = new ManagedToolService(root, async () => {});
  let record = (await readSourceRegistry(root)).sources[source]!;
  const version = await currentSourceVersion(root, source, record);
  const before = JSON.stringify(record.versions);
  const suggestion = { item_type: "proposal", status: "suggested", version, context_id: "general", location: "L1", finding: "Consider another interpretation of this passage." };
  const created = await service.submitSourceReview(source, suggestion) as any;
  assert.equal((await service.getSourceReviewQueue(source, "pending", { item_type: "proposal" })).items.length, 1);
  await assert.rejects(service.submitSourceReview(source, { ...suggestion, location: "L1-L999" }), /location is not/);
  await assert.rejects(service.submitSourceReview(source, { item_type: "proposal", status: "declined", version, item_id: "page-0001", request_quote: "Skip this." }), /mandatory items cannot/);
  await service.submitSourceReview(source, { item_type: "proposal", status: "declined", version, item_id: created.item.itemId, request_quote: "Do not pursue this optional interpretation." });
  const afterDecline = await fs.readFile(registryPath);
  const nextConversation = new ManagedToolService(root, async () => {});
  assert.equal((await nextConversation.getSourceReviewQueue(source, "pending", { item_type: "proposal" })).items.length, 0);
  const history = await nextConversation.getSourceReviewQueue(source, "all", { item_type: "proposal", view: "history" });
  assert.equal(history.items[0].proposalDecision.status, "declined");
  await nextConversation.submitSourceReview(source, suggestion);
  assert.deepEqual(await fs.readFile(registryPath), afterDecline);
  await nextConversation.submitSourceReview(source, { ...suggestion, finding: "New evidence warrants a different interpretation." });
  assert.equal((await nextConversation.getSourceReviewQueue(source, "pending", { item_type: "proposal" })).items.length, 1);
  await nextConversation.submitSourceReview(source, { ...suggestion, context_id: "later-context" });
  assert.equal((await nextConversation.getSourceReviewQueue(source, "pending", { item_type: "proposal", context_id: "later-context" })).items.length, 1);
  record = (await readSourceRegistry(root)).sources[source]!;
  assert.equal(JSON.stringify(record.versions), before);
  await fs.writeFile(path.join(root, source), "Changed passage.\n");
  await processBasicTextSource(root, source);
  record = (await readSourceRegistry(root)).sources[source]!;
  const updated = await currentSourceVersion(root, source, record);
  await assert.rejects(nextConversation.submitSourceReview(source, suggestion), /Source changed/);
  await nextConversation.submitSourceReview(source, { ...suggestion, version: updated });
  assert.equal((await nextConversation.getSourceReviewQueue(source, "pending", { item_type: "proposal" })).items.length, 1);
});


test("proposal pagination survives Python publication and rejects stale filters or corrupted decisions", async t => {
  const { root, source, registryPath } = await fixture(t);
  const service = new ManagedToolService(root, async () => {});
  const record = (await readSourceRegistry(root)).sources[source]!;
  const version = await currentSourceVersion(root, source, record);
  const propose = (finding: string) => service.submitSourceReview(source, { item_type: "proposal", status: "suggested", version, context_id: "general", location: "L1", finding });
  await propose("First optional finding");
  await propose("Second optional finding");
  const first = await service.getSourceReviewQueue(source, "pending", { item_type: "proposal", limit: 1 });
  assert.ok(first.nextCursor);
  const before = (await readSourceRegistry(root)).sources[source]!.optionalReviewItems;
  const script = `import sys
from pathlib import Path
sys.path.insert(0,'resources/project-shell/tools')
from registry_state import read_registry_file,save_registry_state
root=Path(sys.argv[1]);registry=read_registry_file(root/'.editorlm/state/source-registry.json')
save_registry_state(root,registry,dict(at='2026-09-19T12:00:00Z',relativePath=sys.argv[2],outcome='processed'))`;
  await promisify(execFile)("python", ["-B", "-c", script, root, source]);
  assert.deepEqual((await readSourceRegistry(root)).sources[source]!.optionalReviewItems, before);
  const second = await service.getSourceReviewQueue(source, "pending", { item_type: "proposal", limit: 1, cursor: first.nextCursor });
  assert.notEqual(first.items[0].itemId, second.items[0].itemId);
  assert.equal(second.nextCursor, null);
  await service.submitSourceReview(source, { item_type: "proposal", status: "declined", version, item_id: first.items[0].itemId, request_quote: "Decline the first proposal." });
  const declined = (await readSourceRegistry(root)).sources[source]!.optionalReviewItems;
  await promisify(execFile)("python", ["-B", "-c", script, root, source]);
  assert.deepEqual((await readSourceRegistry(root)).sources[source]!.optionalReviewItems, declined);
  assert.equal((await service.getSourceReviewQueue(source, "pending", { item_type: "proposal" })).items.length, 1);
  assert.equal((await service.getSourceReviewQueue(source, "all", { item_type: "proposal", view: "history" })).items[0].proposalDecision.requestQuote, "Decline the first proposal.");

  assert.deepEqual((await service.getSourceReviewQueue(source, "unresolved", { item_type: "proposal" })).items, []);
  await assert.rejects(service.getSourceReviewQueue(source, "pending", { item_type: "proposal", context_id: "different", cursor: first.nextCursor }), /queue changed/);
  await propose("A later optional finding");
  await assert.rejects(service.getSourceReviewQueue(source, "pending", { item_type: "proposal", cursor: first.nextCursor }), /queue changed/);
  const valid = await fs.readFile(registryPath, "utf8");
  for (const corrupt of [null, [{ ...before[0], proposalDecision: false }], [{ ...before[0], finding: "tampered" }], [before[0], before[0]]]) {
    const damaged = JSON.parse(valid); damaged.sources[source].optionalReviewItems = corrupt;
    const bytes = JSON.stringify(damaged);
    await fs.writeFile(registryPath, bytes);
    await assert.rejects(service.getSourceReviewQueue(source, "pending", { item_type: "proposal" }), /optional review item/);
    assert.equal(await fs.readFile(registryPath, "utf8"), bytes);
  }
  await fs.writeFile(registryPath, valid);
});
