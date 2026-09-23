import { publishFixtureCoverage } from "./coverageFixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { processBasicTextSource, processBasicSourcePath, processExistingBasicTextSources, removeBasicSourcePath } from "../src/sources/basicProcessing.js";
import { readManagedSourceIdentities } from "../src/capabilities/managedSourceIdentities.js";
import { writeProjectCapabilities } from "../src/capabilities/projectState.js";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { readSourceRegistry, currentSourceVersion, updateSourceNavigation, saveSourceRegistry, sourceComplete, sourceSummaryDirectory, renderCorpus, registryRelative, fileSha256, type SourceVersion } from "../src/sources/sourceRegistry.js";
import { applyManagedSourceDescription } from "../src/sources/summaryPolicy.js";
import { loadEmbeddableSources, readCorpusProcessingStatus } from "../src/embedding/projectCorpus.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { checkReferences } from "../src/sources/referenceChecker.js";

const source = "sources/law.md";
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "editorlm-waiver-"));
  for (const dir of ["sources", "work", ".editorlm/state", ".editorlm/knowledge/corpus"]) await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, "AGENTS.md"), "Test project");
  await writeFile(join(root, ".editorlm/PROJECT_MAP.md"), "Test project");
  await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2 });
  await writeFile(join(root, source), "Test law\nSection 1\n");
  await processBasicTextSource(root, source);
  const version = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
  return { root, version };
}
test("signed identity is read without service, installed asset or writes and is injected through both registration routes", async t => {
  const { root } = await fixture();
  try {
    const options = { capabilityCacheRoot: join(root, "cache"), extensionRoot: join(root, "extension") };
    await mkdir(join(options.capabilityCacheRoot, "envelopes"), { recursive: true });
    await mkdir(join(options.extensionRoot, "resources"), { recursive: true });
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    await writeFile(join(options.extensionRoot, "resources/capability-trust.json"), JSON.stringify({ schemaVersion: 1, keys: [{ id: "test", publicKey: publicKey.export({ format: "pem", type: "spki" }) }] }));
    const html = "sources/regulations.html";
    await writeFile(join(root, html), "<html><body>Regulations</body></html>");
    const digest = await fileSha256(join(root, html));
    const release = { schemaVersion: 1, keyId: "test", id: "medical.il-disability", version: "1.0.0", category: "expertise", minimumClientVersion: "1.0.0", defaultLocale: "en",
      locales: { en: { title: "Regulations", description: "Test" } }, targets: [{ os: "win32", arch: "x64" }], dependencies: [],
      components: [{ type: "project-assets", handlerVersion: 1, config: { asset: "law.html", destination: "law/impairment-schedule/DisabilityStatue.html" } }], assets: [{ path: "law.html", size: 44, sha256: digest }] };
    const bytes = Buffer.from(JSON.stringify(release));
    const envelope = { schemaVersion: 1, keyId: "test", payloadBase64: bytes.toString("base64"), sha256: createHash("sha256").update(bytes).digest("hex"), signatureBase64: sign(null, bytes, privateKey).toString("base64") };
    const envelopePath = join(options.capabilityCacheRoot, "envelopes/medical.il-disability@1.0.0.json");
    await writeFile(envelopePath, JSON.stringify(envelope));
    assert.deepEqual(await readManagedSourceIdentities(root, options), []);
    await processBasicSourcePath(root, html, options);
    assert.equal((await readSourceRegistry(root)).sources[html]!.managedSourceIdentity, undefined);
    await writeProjectCapabilities(root, { schemaVersion: 1, hosts: ["codex"], enabled: { "medical.il-disability": { version: "1.0.0", enabledAt: new Date().toISOString() } }, pendingReload: false });
    assert.equal((await readManagedSourceIdentities(root, options)).length, 1);
    const signatures = require("../src/capabilities/signatures.js");
    const verify = signatures.verifyCapabilityRelease;
    const signatureChecks = t.mock.method(signatures, "verifyCapabilityRelease", (...args: any[]) => verify(...args));
    const nodeFs = require("node:fs/promises");
    const originalRead = nodeFs.readFile;
    let identityReads = 0;
    t.mock.method(nodeFs, "readFile", (...args: any[]) => {
      if ([envelopePath, join(options.extensionRoot, "resources/capability-trust.json"), join(root, ".editorlm/state/capabilities.json")].includes(String(args[0]))) identityReads++;
      return originalRead(...args);
    });
    await processExistingBasicTextSources(root, options);
    assert.equal(signatureChecks.mock.callCount(), 1);
    assert.equal(identityReads, 3);
    await processExistingBasicTextSources(root, options); // Every record now takes the metadata fast path.
    assert.equal(signatureChecks.mock.callCount(), 2);
    assert.equal(identityReads, 6);
    await processBasicSourcePath(root, "sources", options);
    assert.equal(signatureChecks.mock.callCount(), 3);
    assert.equal((await readSourceRegistry(root)).sources[html]!.managedSourceIdentity!.packageId, "medical.il-disability");
    await removeBasicSourcePath(root, html);
    await processBasicSourcePath(root, html, options);
    assert.equal((await readSourceRegistry(root)).sources[html]!.managedSourceIdentity!.packageId, "medical.il-disability");
    assert.equal(await readFile(envelopePath, "utf8"), JSON.stringify(envelope));
    await writeFile(envelopePath, JSON.stringify({ ...envelope, signatureBase64: Buffer.alloc(64).toString("base64") }));
    assert.deepEqual(await readManagedSourceIdentities(root, options), []);
    await writeProjectCapabilities(root, { schemaVersion: 1, hosts: ["codex"], enabled: {}, pendingReload: false });
    await processBasicSourcePath(root, html, options);
    assert.equal((await readSourceRegistry(root)).sources[html]!.managedSourceIdentity!.packageId, "medical.il-disability");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("managed status checks automatically extracted bytes without mutating registry or acquiring its lock", async t => {
  const { root, version } = await fixture();
  try {
    const registry = await readSourceRegistry(root);
    applyManagedSourceDescription(registry.sources[source]!, { packageId: "medical.il-disability", packageVersion: "1.0.0", sourceVersion: "1.0.0", sha256: version.sourceSha256 });
    await saveSourceRegistry(root, registry);
    const before = await readFile(join(root, registryRelative), "utf8");
    const nodeFs = require("node:fs/promises");
    const mkdirOriginal = nodeFs.mkdir;
    let locks = 0;
    t.mock.method(nodeFs, "mkdir", (...args: any[]) => {
      if (String(args[0]).endsWith("source-registry.lock")) locks++;
      return mkdirOriginal(...args);
    });
    const streams = require("node:fs");
    const createStream = streams.createReadStream;
    let hashes = 0;
    t.mock.method(streams, "createReadStream", (...args: any[]) => { hashes++; return createStream(...args); });
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
    assert.equal(locks, 0);
    assert.ok(hashes > 0, "Automatic extraction is verified even before source completion.");
    assert.equal(await readFile(join(root, registryRelative), "utf8"), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("managed identity preserves an existing description without selecting a summary", async () => {
  const { root, version } = await fixture();
  try {
    await updateSourceNavigation(root, source, version, { description: "Agent description", complete: true });
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(applyManagedSourceDescription(record, { packageId: "medical.il-disability", packageVersion: "1.0.0", sourceVersion: "1.0.0", sha256: version.sourceSha256 }), true);
    assert.equal(record.navigation!.description, "Agent description");
    assert.equal(record.navigation!.summaryRequirement, undefined);
    assert.equal(record.versions.v1.domains.summary.status, "not_required");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("unselected summaries do not block completion; retired waiver reports are rejected", async () => {
  const { root, version } = await fixture();
  try {
    await assert.rejects(updateSourceNavigation(root, source, version, { complete: true }), /description/);
    await assert.rejects(updateSourceNavigation(root, source, version, { summaryRequirement: { status: "waived" } }), /Unsupported/);
    await assert.rejects(updateSourceNavigation(root, source, version, { context: "Law" }), /summary-domain approval/);
    assert.equal((await updateSourceNavigation(root, source, version, { description: "Test law", complete: true }) as any).complete, true);
    const status = await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source);
    assert.equal(status.sources[0]!.summarySelection!.selected, false);
    assert.equal(status.sources[0]!.sourceState!.domains.summary.status, "not_required");
    assert.equal((await loadEmbeddableSources(root))[0]!.text, "Test law\nSection 1\n");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("selected summary publication is approval-bound and cannot satisfy a newly widened scope", async () => {
  const { root, version } = await fixture();
  try {
    const select = (id: string, scope: object) => updateSourceNavigation(root, source, version, { approval: {
      id, domains: ["summary"], scope, contexts: [], maintainOnUpdate: false, requestQuote: "Summarize the selected source scope."
    } });
    await select("part", { kind: "source_locations", versionId: "v1", locations: ["[L1]"] });
    let registry = await readSourceRegistry(root), record = registry.sources[source]!;
    assert.equal(record.versions.v1.domains.summary.status, "pending");
    const summaryPath = sourceSummaryDirectory(source, record) + "/GENERAL_SUMMARY.md";
    await mkdir(join(root, summaryPath, ".."), { recursive: true });
    await writeFile(join(root, summaryPath), "Test law [L1]\n");
    await updateSourceNavigation(root, source, version, { description: "Law", generalSummaryPath: summaryPath, context: "Selected law", summaryComplete: true, complete: true });
    registry = await readSourceRegistry(root);
    assert.equal(registry.sources[source]!.versions.v1.domains.summary.status, "finished");
    await saveSourceRegistry(root, registry);
    assert.equal(await sourceComplete(root, source, (await readSourceRegistry(root)).sources[source]!), true);
    await select("whole", { kind: "whole_source" });
    record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.versions.v1.domains.summary.status, "pending");
    assert.equal(await sourceComplete(root, source, record), false);
    assert.equal(await readFile(join(root, summaryPath), "utf8"), "Test law [L1]\n");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("unselected prior summaries are retained and cannot block a newly described source version", async () => {
  const { root, version } = await fixture();
  try {
    await updateSourceNavigation(root, source, version, { approval: { id: "once", domains: ["summary"],
      scope: { kind: "whole_source" }, contexts: [], maintainOnUpdate: false, requestQuote: "Summarize this version." } });
    const record = (await readSourceRegistry(root)).sources[source]!;
    const summaryPath = sourceSummaryDirectory(source, record) + "/GENERAL_SUMMARY.md";
    await mkdir(join(root, summaryPath, ".."), { recursive: true });
    await writeFile(join(root, summaryPath), "Original evidence [L1].\n");
    await updateSourceNavigation(root, source, version, { description: "Original source", generalSummaryPath: summaryPath, context: "General", complete: true });
    const before = await readFile(join(root, summaryPath));
    await writeFile(join(root, source), "Updated original evidence.\n");
    await processBasicTextSource(root, source);
    const next = (await readSourceRegistry(root)).sources[source]!;
    const current = await currentSourceVersion(root, source, next);
    assert.equal(next.versions[next.currentVersion].domains.summary.status, "not_required");
    assert.equal((await updateSourceNavigation(root, source, current, { description: "Updated source", complete: true }) as any).complete, true);
    assert.deepEqual(await readFile(join(root, summaryPath)), before);
    const retained = (await readSourceRegistry(root)).sources[source]!.navigation!;
    assert.equal(retained.generalSummaryPath, summaryPath);
    assert.equal(retained.summaryPublication!.version.versionId, "v1");
    assert.equal(retained.summaryVersion!.versionId, "v1");
    assert.equal((await checkReferences(root, [summaryPath])).findings[0]!.status, "stale");
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("maintained bounded summary awaits explicit mapping and Python derives the same selection", async () => {
  const { root, version } = await fixture();
  try {
    await updateSourceNavigation(root, source, version, { approval: { id: "bounded", domains: ["summary"],
      scope: { kind: "source_locations", versionId: "v1", locations: ["[L1]"] }, contexts: [], maintainOnUpdate: true, requestQuote: "Maintain a summary of this selected passage." } });
    await writeFile(join(root, source), "A new first line.\nPrior passage moved.\n");
    await processBasicTextSource(root, source);
    let status = (await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source)).sources[0]!;
    assert.equal(status.summarySelection!.selected, false);
    assert.equal(status.summarySelection!.requiresScopeMapping, true);
    assert.deepEqual(status.agentMaintenance!.tasks, [{ domain: "summary", approvalId: "bounded", nextAction: "propose_scope_mapping" }]);
    const registry = await readSourceRegistry(root), record = registry.sources[source]!;
    const script = `import sys,json
sys.path.insert(0,sys.argv[1])
from source_state import selected_summary_approvals,summary_approvals,valid_source_approval
r=json.loads(sys.argv[2]);source=sys.argv[3]
assert valid_source_approval(r['approvals']['bounded'])
assert not valid_source_approval(dict(r['approvals']['bounded'],approvedVersionId='invalid'))
print(json.dumps(dict(selected=selected_summary_approvals(r['sources'][source],r['approvals']),mapped=summary_approvals(r['sources'][source],r['approvals'])[0]['requiresScopeMapping'])))`;
    const result = await promisify(execFile)("python", ["-B", "-c", script, resolve("resources/project-shell/tools"), JSON.stringify(registry), source]);
    assert.deepEqual(JSON.parse(result.stdout), { selected: [], mapped: true });
    await updateSourceNavigation(root, source, await currentSourceVersion(root, source, record), { approval: { id: "mapped", domains: ["summary"],
      scope: { kind: "source_locations", versionId: "v2", locations: ["[L2]"] }, contexts: [], maintainOnUpdate: true,
      replacesApprovalIds: ["bounded"], requestQuote: "Maintain the corresponding passage now on line 2." } });
    status = (await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source)).sources[0]!;
    assert.equal(status.summarySelection!.selected, true);
    assert.equal(status.summarySelection!.requiresScopeMapping, false);
    assert.equal(status.sourceState!.domains.summary.status, "pending");
    assert.deepEqual(status.summarySelection!.approvalIds, ["mapped"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
