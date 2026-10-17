import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { currentCapabilityReleases } from "./capabilityReleaseFixture.js";
import { initializeTestProject } from "./projectFixture.js";
import { registerMedicalSource } from "../src/capabilities/medicalSource.js";
import { readProjectCapabilities, writeProjectCapabilities } from "../src/capabilities/projectState.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { readSourceText, getSourceLineMetadata } from "../src/sources/sourceText.js";
import { EditorLmEmbeddingService, type EmbeddingBridge } from "../src/embedding/embeddingService.js";
import { EmbeddingIndexStore } from "../src/embedding/indexStore.js";
import { extractLawProvision } from "../src/impairmentSchedule/sourceExtractor.js";

// This tests the existing retrieval pipeline against the complete real law in a
// disposable project. Deterministic vectors isolate provenance/coverage checks;
// it makes no claim about provider relevance quality and makes no external call.
test("registered full regulations support scoped retrieval, identity comparison and candidate-to-original verification", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-regulation-retrieval-"));
  const exec = promisify(execFile);
  try {
    await initializeTestProject(root);
    const packages = currentCapabilityReleases(root);
    const medicalIndex = packages.releases.findIndex(release => release.id === "medical.il-disability");
    const medical = packages.releases[medicalIndex]!;
    const options = { capabilityCacheRoot: join(root, "cache"), extensionRoot: join(root, "extension") };
    await mkdir(join(options.capabilityCacheRoot, "envelopes"), { recursive: true });
    await mkdir(join(options.extensionRoot, "resources"), { recursive: true });
    await writeFile(join(options.extensionRoot, "resources/capability-trust.json"), JSON.stringify({ schemaVersion: 1,
      keys: [...packages.keys].map(([id, publicKey]) => ({ id, publicKey })) }));
    await writeFile(join(options.capabilityCacheRoot, `envelopes/medical.il-disability@${medical.version}.json`), JSON.stringify(packages.envelopes[medicalIndex]));
    await mkdir(join(root, ".editorlm/law/impairment-schedule"), { recursive: true });
    await copyFile("resources/Law/DisabilityStatue.html", join(root, ".editorlm/law/impairment-schedule/DisabilityStatue.html"));
    const state = await readProjectCapabilities(root);
    state.enabled[medical.id] = { version: medical.version, enabledAt: new Date().toISOString() };
    await writeProjectCapabilities(root, state);
    const managedSource = (await registerMedicalSource(root, options))!;
    assert.equal(managedSource, "sources/regulations/DisabilityStatue.html");
    const source = "sources/regulations/complete-edition.html";
    await copyFile(join(root, managedSource), join(root, source));
    await processBasicTextSource(root, source);
    await exec("python", ["-B", join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    const lawManifest = JSON.parse(await readFile("gateway/skill-service/law/editorlm_manifest.json", "utf8"));
    const read = await readSourceText(root, source, { query: "סוכרת" });
    assert.equal(read.version.sourceSha256, lawManifest.sourceSha256);
    assert.ok(read.lines.some(line => line.text.includes("סוכרת")));
    const calls: string[][] = [];
    const bridge: EmbeddingBridge = {
      accountSnapshot: async () => ({ schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300000).toISOString(),
        accountStatus: "active", allowanceTokens: 1000000, usedTokens: 0, reservedTokens: 0, model: "text-embedding-3-large", pricingVersion: "fixture" }),
      embed: async (_project, request) => {
        calls.push(request.chunks);
        return { embeddings: request.chunks.map(text => text.includes("סוכרת") ? [1, 0] : [0, 1]),
          usage: { totalTokens: request.chunks.length, basis: "measured", chargedTokens: request.chunks.length } };
      },
    };
    const service = new EditorLmEmbeddingService(root, bridge);
    const missing = await service.semanticSearch("סוכרת", [source]);
    assert.equal(missing.status, "no_eligible_candidates");
    assert.equal(calls.length, 0, "Missing index must not send a semantic query");
    await service.projectStatus();
    await assert.rejects(service.quoteEmbedding([managedSource]), /Managed system sources do not require embedding/);
    const quote = await service.quoteEmbedding([source]);
    assert.ok(quote.chunkCount > 10, "Index the complete original, not only a selected provision");
    await service.embedSources(quote.quoteId);
    const search = await service.semanticSearch("סוכרת", [source], 3);
    assert.equal(search.status, "ok");
    assert.deepEqual(search.searchedSourcePaths, [source]);
    assert.deepEqual(search.partialSources ?? [], []);
    const candidate = search.results.find(result => result.excerpt.includes("סוכרת"))!;
    assert.ok(candidate);
    const passage = await readSourceText(root, candidate.sourcePath, { line_start: candidate.lineStart, line_end: candidate.lineEnd });
    assert.equal(passage.version.sourceSha256, lawManifest.sourceSha256);
    const metadata = await getSourceLineMetadata(root, source, { version: passage.version,
      line_ranges: [{ start: candidate.lineStart, end: Math.min(candidate.lineEnd, candidate.lineStart + 20) }] });
    assert.ok(metadata.locations.length);
    const provisionId = "פרק ראשון-4";
    const { stdout } = await exec("python", ["-c", "import json,sys; from pathlib import Path; sys.path.insert(0,str(Path('gateway/skill-service').resolve())); from schedule_store import ScheduleStore; print(json.dumps(ScheduleStore(Path('gateway/skill-service/law')).lookup(provision_id=sys.argv[1],view='both'),ensure_ascii=True))", provisionId]);
    const full = JSON.parse(stdout);
    assert.equal(full.sourceSha256, passage.version.sourceSha256);
    const locators = JSON.parse(await readFile("gateway/skill-service/law/source_locators.json", "utf8"));
    const original = await extractLawProvision(join(root, ".editorlm/law/impairment-schedule/DisabilityStatue.html"), {
      ...locators[provisionId], sourceVersion: full.sourceVersion, sourceSha256: full.sourceSha256,
    });
    assert.match(original.sourceText, /סוכרת/);
    assert.equal(original.sourceLink, `.editorlm/law/impairment-schedule/DisabilityStatue.html#${locators[provisionId].startAnchor}`);

    const index = new EmbeddingIndexStore(root);
    const chunks = index.allVectors([source]); index.close();
    const db = new DatabaseSync(join(root, ".editorlm/index.sqlite"));
    try { db.prepare("DELETE FROM vectors WHERE chunk_id=?").run(chunks.at(-1)!.id); } finally { db.close(); }
    const partial = await service.semanticSearch("סוכרת", [source], 3);
    assert.equal(partial.status, "ok");
    assert.deepEqual(partial.partialSources, [{ sourcePath: source, reasons: ["missing_current_chunks"] }]);

    // A distinct, older/different local copy can remain searchable. Its identity
    // is explicitly different from the managed schedule, so it cannot establish
    // that the built-in structured interpretation was verified against this copy.
    const other = "sources/regulations/different-edition.html";
    await writeFile(join(root, other), "<html><body><p>סוכרת — distinct fixture edition, not the managed schedule.</p></body></html>");
    await processBasicTextSource(root, other);
    await exec("python", ["-B", join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", other]);
    await service.embedSources((await service.quoteEmbedding([other])).quoteId);
    const different = await service.semanticSearch("סוכרת", [other]);
    assert.equal(different.results[0]?.sourcePath, other);
    const otherRead = await readSourceText(root, other);
    assert.notEqual(otherRead.version.sourceSha256, full.sourceSha256);
    assert.deepEqual(await readFile(join(root, source)), await readFile("resources/Law/DisabilityStatue.html"));
    assert.deepEqual(await readFile(join(root, managedSource)), await readFile("resources/Law/DisabilityStatue.html"));
  } finally { await rm(root, { recursive: true, force: true }); }
});
