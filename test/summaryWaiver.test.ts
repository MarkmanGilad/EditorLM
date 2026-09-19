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
import { currentSummaryRequirement, applyManagedSummaryRequirement, type SummaryRequirement } from "../src/sources/summaryPolicy.js";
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
function policy(version: SourceVersion, user = false, status: "required" | "waived" = "waived"): Omit<SummaryRequirement, "sourceSha256" | "decidedAt"> {
  return { status, decidedBy: user ? "user" : "agent", reason: user ? "user_decision" : "law_default",
    explanation: "Text of a law",
    ...(user ? { userRequestQuote: status === "required" ? "Please summarize this law." : "Waive the summary for this law." }
      : { classification: { version, lineRanges: ["[L1-L2]"] } }) };
}
async function waive(root: string, version: SourceVersion, user = false) {
  return updateSourceNavigation(root, source, version, { description: "Test law", summaryRequirement: policy(version, user), complete: true });
}

test("waiver reports policy and completion atomically; original gates and canonical-only vectors survive", async () => {
  const { root, version } = await fixture();
  try {
    await assert.rejects(updateSourceNavigation(root, source, version, { description: "Law", complete: true }), /combined summary/);
    assert.equal((await waive(root, version) as any).complete, true);
    const stamped = (await readSourceRegistry(root)).sources[source]!.navigation!.summaryRequirement!;
    assert.equal(stamped.sourceSha256, version.sourceSha256);
    assert.equal(new Date(stamped.decidedAt).toISOString(), stamped.decidedAt);
    assert.ok(Math.abs(Date.now() - Date.parse(stamped.decidedAt)) < 10_000);
    for (const protectedField of [{ decidedAt: "2026-09-10T10:00:00Z" }, { sourceSha256: "0".repeat(64) }]) {
      await assert.rejects(updateSourceNavigation(root, source, version, { summaryRequirement: { ...policy(version), ...protectedField } }), /Omit.*stamps/);
    }
    const embedded = await loadEmbeddableSources(root);
    assert.equal(embedded[0]!.text, "Test law\nSection 1\n");
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 1);
    const service = new ManagedToolService(root, async () => {});
    assert.deepEqual((await service.getSourceRecord(source) as any).summaryPaths, {});
    await waive(root, version, true);
    assert.equal((await loadEmbeddableSources(root))[0]!.sourceFingerprint, embedded[0]!.sourceFingerprint);
    for (const fields of [{ generalSummaryPath: "GENERAL_SUMMARY.md" }, { contextSummary: {} }, { context: "new" }]) {
      await assert.rejects(updateSourceNavigation(root, source, version, fields), /Revoke the waiver/);
    }
    const registry = await readSourceRegistry(root);
    registry.sources[source]!.lastProcessed.ocrUnresolvedCount = 1;
    await saveSourceRegistry(root, registry);
    assert.equal((await loadEmbeddableSources(root, [source]))[0]!.reviewState?.unresolvedOcrPages, 1);
    await assert.rejects(waive(root, version), /precedence/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("policy validation, precedence, revocation and source-bound user decisions", async () => {
  const { root, version } = await fixture();
  try {
    for (const invalid of [{ ...policy(version, true), userRequestQuote: "" }, { ...policy(version), decidedBy: "editorlm" },
      { ...policy(version), classification: { version, lineRanges: ["[L1-L999]"] } }]) {
      await assert.rejects(updateSourceNavigation(root, source, version, { summaryRequirement: invalid }));
    }
    await waive(root, version, true);
    await updateSourceNavigation(root, source, version, { summaryRequirement: policy(version, true, "required") });
    assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
    await assert.rejects(waive(root, version), /precedence/);
    await writeFile(join(root, source), "A different judgment\n");
    await processBasicTextSource(root, source);
    assert.equal(currentSummaryRequirement((await readSourceRegistry(root)).sources[source]!)?.status, "required");
    const next = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
    await waive(root, next, true);
    await rm(join(root, source));
    await removeBasicSourcePath(root, source);
    assert.equal((await readSourceRegistry(root)).sources[source], undefined);
    await writeFile(join(root, source), "A different judgment\n");
    await processBasicTextSource(root, source);
    assert.equal(currentSummaryRequirement((await readSourceRegistry(root)).sources[source]!)?.status, "waived");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("retired summaries keep original versions and bytes, without implicit reference attribution", async () => {
  const { root, version } = await fixture();
  try {
    const summary = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
    await mkdir(join(root, sourceSummaryDirectory(source)), { recursive: true });
    await writeFile(join(root, summary), "Law [L1-L2]");
    await updateSourceNavigation(root, source, version, { description: "Law", generalSummaryPath: summary, context: "general", complete: true });
    await waive(root, version);
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.navigation!.generalSummaryPath, undefined);
    assert.deepEqual(record.navigation!.retiredSummaries![0]!.version, version);
    assert.equal(await readFile(join(root, summary), "utf8"), "Law [L1-L2]");
    assert.ok(!renderCorpus(await readSourceRegistry(root)).includes("GENERAL_SUMMARY.md"));
    const checked = await checkReferences(root, [summary]);
    assert.ok(checked.findings.some(f => f.status === "unverifiable" && /No unambiguous registered source/.test(f.reason)));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Python snapshots preserve current decisions and reject unregistered changed bytes", async () => {
  const { root, version } = await fixture();
  try {
    await waive(root, version, true);
    const script = `import sys,json\nfrom pathlib import Path\nsys.path.insert(0,sys.argv[2])\nfrom registry_state import save_registry_state,render_corpus\nr=Path(sys.argv[1])\nd=json.loads((r/'${registryRelative}').read_text())\ns='${source}'\nd['sources'][s]['navigation']={'description':'old'}\nsave_registry_state(r,d,{'relativePath':s,'at':'test','outcome':'failed'})\n`;
    await promisify(execFile)("python", ["-c", script, root, resolve("resources/project-shell/tools")]);
    let registry = await readSourceRegistry(root);
    assert.equal(currentSummaryRequirement(registry.sources[source]!)!.decidedBy, "user");
    assert.equal(await readFile(join(root, ".editorlm/knowledge/corpus/CORPUS_MAP.md"), "utf8"), renderCorpus(registry));
    await writeFile(join(root, source), "replacement bytes");
    const before = await readFile(join(root, registryRelative), "utf8");
    await assert.rejects(promisify(execFile)("python", ["-c", script, root, resolve("resources/project-shell/tools")]), /Source changed during processing/);
    assert.equal(await readFile(join(root, registryRelative), "utf8"), before);
    await processBasicTextSource(root, source);
    registry = await readSourceRegistry(root);
    assert.equal(currentSummaryRequirement(registry.sources[source]!)?.status, "waived");
    assert.equal(registry.sources[source]!.navigation!.complete, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("managed lazy readiness and unscoped status avoid summaries and preserve user overrides", async () => {
  const { root, version } = await fixture();
  try {
    const registry = await readSourceRegistry(root);
    applyManagedSummaryRequirement(registry.sources[source]!, { packageId: "medical.il-disability", packageVersion: "1.0.0", sourceVersion: "1.0.0", sha256: version.sourceSha256 });
    registry.sources[source]!.lastProcessed.parsedTextPath = source;
    registry.sources[source]!.navigation!.version.canonicalTextSha256 = null;
    publishFixtureCoverage(registry.sources[source]!);
    await saveSourceRegistry(root, registry);
    assert.ok((await new ManagedToolService(root, async () => {}).estimateEmbeddingTokens([source])).inputTokens > 0);
    const status = await new ManagedToolService(root, async () => {}).sourceProcessingStatus();
    assert.equal(status.sources[0]!.state, "complete");
    assert.equal(status.sources[0]!.nextAction, "editorlm_embed_sources");
    assert.equal((await loadEmbeddableSources(root))[0]!.text, "Test law\nSection 1\n");
    const before = await readFile(join(root, registryRelative), "utf8");
    assert.equal(await readFile(join(root, registryRelative), "utf8"), before, "embedding reads preserve the saved navigation");
    assert.equal(await sourceComplete(root, source, (await readSourceRegistry(root)).sources[source]!), true);
    const refreshed = await readFile(join(root, registryRelative), "utf8");
    assert.equal(await sourceComplete(root, source, (await readSourceRegistry(root)).sources[source]!), true);
    assert.equal(await readFile(join(root, registryRelative), "utf8"), refreshed);
    await updateSourceNavigation(root, source, version, { summaryRequirement: policy(version, true, "required") });
    assert.equal(await sourceComplete(root, source, registry.sources[source]!), false, "a stale managed snapshot must not overwrite a newer user decision");
    assert.equal(await sourceComplete(root, source, (await readSourceRegistry(root)).sources[source]!), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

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
    assert.equal(currentSummaryRequirement((await readSourceRegistry(root)).sources[html]!), undefined);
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
    assert.equal(currentSummaryRequirement((await readSourceRegistry(root)).sources[html]!)!.reason, "managed_source");
    await removeBasicSourcePath(root, html);
    await processBasicSourcePath(root, html, options);
    assert.equal(currentSummaryRequirement((await readSourceRegistry(root)).sources[html]!)!.reason, "managed_source");
    assert.equal(await readFile(envelopePath, "utf8"), JSON.stringify(envelope));
    await writeFile(envelopePath, JSON.stringify({ ...envelope, signatureBase64: Buffer.alloc(64).toString("base64") }));
    assert.deepEqual(await readManagedSourceIdentities(root, options), []);
    await writeProjectCapabilities(root, { schemaVersion: 1, hosts: ["codex"], enabled: {}, pendingReload: false });
    await processBasicSourcePath(root, html, options);
    assert.equal(currentSummaryRequirement((await readSourceRegistry(root)).sources[html]!)!.reason, "managed_source");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("managed status checks automatically extracted bytes without mutating registry or acquiring its lock", async t => {
  const { root, version } = await fixture();
  try {
    const registry = await readSourceRegistry(root);
    applyManagedSummaryRequirement(registry.sources[source]!, { packageId: "medical.il-disability", packageVersion: "1.0.0", sourceVersion: "1.0.0", sha256: version.sourceSha256 });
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

test("managed default retains an agent description while upgrading law_default identity", async () => {
  const { root, version } = await fixture();
  try {
    await waive(root, version);
    const record = (await readSourceRegistry(root)).sources[source]!;
    const description = record.navigation!.description;
    assert.equal(applyManagedSummaryRequirement(record, { packageId: "medical.il-disability", packageVersion: "1.0.0", sourceVersion: "1.0.0", sha256: version.sourceSha256 }), true);
    assert.equal(record.navigation!.description, description);
    assert.equal(record.navigation!.summaryRequirement!.reason, "managed_source");
  } finally { await rm(root, { recursive: true, force: true }); }
});
