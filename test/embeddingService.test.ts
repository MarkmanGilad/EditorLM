import { publishFixtureCoverage } from "./coverageFixture.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { readSourceRegistry, currentSourceVersion, sourceSummaryDirectory, updateSourceNavigation, fileSha256 } from "../src/sources/sourceRegistry.js";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, stat, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";

import { EmbeddingBridgeError, EditorLmEmbeddingService, embeddingQuoteRequest, type EmbeddingBridge } from "../src/embedding/embeddingService.js";
import { EmbeddingIndexStore } from "../src/embedding/indexStore.js";
import type { AccountAllowanceSnapshot } from "../src/embedding/models.js";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { collectUsage } from "../src/usage/usageCollector.js";
import { loadEmbeddableSources } from "../src/embedding/projectCorpus.js";
import { chunkSource } from "../src/embedding/chunker.js";
import { readSourceText } from "../src/sources/sourceText.js";
import { initializeTestProject } from "./projectFixture.js";
import { coverageAdapter } from "../src/shared/sourceCoverage.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

class FakeBridge implements EmbeddingBridge {
  calls: Array<{ requestId: string; chunks: string[]; recoveryOfRequestId?: string }> = [];
  readonly snapshot: AccountAllowanceSnapshot = {
    schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    accountStatus: "active", allowanceTokens: 100_000, usedTokens: 0, reservedTokens: 0,
    model: "text-embedding-3-large", pricingVersion: "test-v1", inputMicrousdPerMillionTokens: 130_000,
  };
  async accountSnapshot(): Promise<AccountAllowanceSnapshot> { return this.snapshot; }
  async embed(_root: string, request: { requestId: string; chunks: string[]; recoveryOfRequestId?: string }): Promise<{ embeddings: number[][]; usage: { totalTokens: number | null; basis: "measured" | "unknown"; chargedTokens: number } }> {
    this.calls.push(request);
    return {
      embeddings: request.chunks.map((text) => text.toLowerCase().includes("alpha") ? [1, 0] : [0, 1]),
      usage: { totalTokens: request.chunks.length * 10, basis: "measured", chargedTokens: request.recoveryOfRequestId ? 0 : request.chunks.length * 10 },
    };
  }
}

test("unified estimate preserves explicit scope and never constructs an index or requests an account", async t => {
  const root = await createProject(false);
  const indexModule = require("../src/embedding/indexStore.js");
  const indexSpy = t.mock.method(indexModule, "EmbeddingIndexStore", function () { throw new Error("estimate must not construct an index"); });
  const managed = new ManagedToolService(root, async () => { throw new Error("no tool process required"); });
  const quote = t.mock.fn(async (): Promise<never> => { throw new Error("estimate must not enter account/quote path"); });
  const estimate = (sources?: string[]) => embeddingQuoteRequest("estimate", {
    estimate: () => managed.estimateEmbeddingTokens(sources), quote,
  });
  try {
    await reportFixtureSource(root, "sources/alpha.md");
    await assert.rejects(estimate(), /Name an explicit processed-source scope/);
    await assert.rejects(estimate(["sources/alpha.md", "sources/beta.md"]), /not complete or current/);
    const ready = await estimate(["sources/alpha.md"]);
    assert.equal(ready.mode, "estimate");
    assert.equal(ready.tokenBasis, "total");
    assert.ok(ready.inputTokens > 0);
    assert.deepEqual(ready.sourcePaths, ["sources/alpha.md"]);
    assert.equal("quoteId" in ready, false);
    assert.equal(indexSpy.mock.callCount(), 0);
    assert.equal(quote.mock.callCount(), 0);
    assert.equal((await readdir(path.join(root, ".editorlm"))).some(name => name.startsWith("index.sqlite")), false);
    await assert.rejects(embeddingQuoteRequest("unknown", { estimate: () => managed.estimateEmbeddingTokens(), quote }), /estimate or quote/);
    assert.equal(quote.mock.callCount(), 0);
  } finally { t.mock.restoreAll(); await rm(root, { recursive: true, force: true }); }
});

test("unified quote defaults to changed tokens while estimate retains total input after embedding", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const managed = new ManagedToolService(root, async () => {});
  const operations = { estimate: () => managed.estimateEmbeddingTokens(), quote: () => service.quoteEmbedding() };
  try {
    await service.projectStatus();
    const initial = await embeddingQuoteRequest(undefined, operations);
    assert.equal(initial.mode, "quote");
    assert.equal(initial.tokenBasis, "changed");
    if (initial.mode !== "quote") throw new Error("expected quote");
    assert.equal(initial.changedInputTokens, initial.inputTokens);
    await service.embedSources(initial.quoteId);
    const next = await embeddingQuoteRequest("quote", operations);
    const total = await embeddingQuoteRequest("estimate", operations);
    assert.equal(next.inputTokens, 0);
    assert.ok(total.inputTokens > 0);
    if (total.mode !== "estimate") throw new Error("expected estimate");
    assert.equal(total.totalInputTokens, total.inputTokens);
    assert.equal(bridge.calls.length, 1, "only the explicit embed calls the provider mock");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("estimate refresh cannot invent missing or stale coverage approval", async () => {
  const root = await createProject();
  const managed = new ManagedToolService(root, async () => {});
  const registryPath = path.join(root, ".editorlm/state/source-registry.json");
  try {
    const registry = await readSourceRegistry(root);
    const processed = registry.sources["sources/alpha.md"].lastProcessed!;
    const coverage = processed.coverage!;
    delete processed.coverage;
    await writeFile(registryPath, JSON.stringify(registry));
    await assert.rejects(managed.estimateEmbeddingTokens(["sources/alpha.md"]), /not complete or current/);
    assert.equal((await readSourceRegistry(root)).sources["sources/alpha.md"].lastProcessed?.coverage, undefined);
    processed.coverage = { ...coverage, sourceSha256: "0".repeat(64) };
    await writeFile(registryPath, JSON.stringify(registry));
    await assert.rejects(managed.estimateEmbeddingTokens(["sources/alpha.md"]), /not complete or current/);
    assert.equal((await readSourceRegistry(root)).sources["sources/alpha.md"].lastProcessed?.coverage?.sourceSha256, "0".repeat(64));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Stage 8 quote is local, execution is quote-bound, unchanged vectors are reused, and search needs no timed authorization", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await assert.rejects(() => service.quoteEmbedding(), (error: unknown) => (error as { code?: string }).code === "account_snapshot_required");
    const status = await service.projectStatus();
    assert.equal(status.registeredSources, 2);
    assert.equal(status.processedSources, 2);
    assert.equal(status.corpusMappedSources, 2);
    assert.equal(status.sourceProcessingComplete, true);
    assert.equal(status.embeddableSources, 2);
    await assert.rejects(
      () => service.quoteEmbedding(["sources/examples/model.md"]),
      /must contain only relative paths beneath sources/,
    );
    const quote = await service.quoteEmbedding();
    assert.equal(bridge.calls.length, 0);
    assert.equal(quote.changedChunkCount, 2);
    const completed = await service.embedSources(quote.quoteId);
    assert.equal(completed.embeddedChunks, 2);
    assert.equal(bridge.calls.length, 1);

    const repeated = await service.quoteEmbedding();
    assert.equal(repeated.changedChunkCount, 0);
    const repeatedResult = await service.embedSources(repeated.quoteId);
    assert.equal(repeatedResult.reusedChunks, 2);
    assert.equal(bridge.calls.length, 1);

    const absent = await service.semanticSearch("must remain local", ["sources/not-indexed.md"]);
    assert.equal(absent.status, "no_eligible_candidates");
    assert.deepEqual(absent.excludedSources, [{ sourcePath: "sources/not-indexed.md", reason: "unregistered" }]);
    assert.equal(bridge.calls.length, 1, "an invalid local search scope is rejected before a provider call");

    const results = await service.semanticSearch("alpha question", undefined, 2);
    assert.equal(bridge.calls.length, 2);
    assert.equal(results.results[0]?.sourcePath, "sources/alpha.md");
    assert.ok((results.results[0]?.lineStart ?? 0) >= 1);
    assert.equal(results.results[0]?.stale, false);
    await service.semanticSearch("alpha question", undefined, 2);
    assert.equal(bridge.calls.length, 2, "identical normalized query reuses its local cached vector");
    const journal = await readFile(path.join(root, ".editorlm", "query-usage.jsonl"), "utf8");
    assert.equal(journal.trim().split("\n").length, 1, "A cached query adds no token record");
    assert.doesNotMatch(journal, /alpha question|chunks|vector|chargedTokens/);
    assert.equal(collectUsage({ projectRoot: root, codexRoots: [], claudeRoots: [], timeZone: "UTC" }).totals[0].total, 30,
      "Source batches and the one measured query are combined without new provider calls");

    await updateRegisteredSource(root, "sources/beta.md", "Beta evidence passage changed.");
    const incremental = await service.quoteEmbedding();
    assert.equal(incremental.changedChunkCount, 1);
    assert.equal(incremental.reusedChunkCount, 1);
    assert.equal(bridge.calls.length, 2, "incremental quote makes no provider call");
    await service.semanticSearch("alpha again");
    assert.equal(bridge.calls.length, 3, "a new semantic query proceeds without a timed authorization prompt");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("semantic search excludes an indexed source changed behind matching registration metadata", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding();
    await service.embedSources(quote.quoteId);
    const source = "sources/alpha.md", target = path.join(root, source);
    const text = await readFile(target, "utf8"), info = await stat(target);
    await writeFile(target, text.replace("Alpha", "ALPHA"));
    await utimes(target, info.atime, info.mtime);
    await processBasicTextSource(root, source);
    const calls = bridge.calls.length;
    assert.equal((await service.semanticSearch("alpha", [source])).status, "no_eligible_candidates");
    assert.equal(bridge.calls.length, calls, "no provider call is made for an invalid source");
    assert.match(await readFile(path.join(root, ".editorlm/knowledge/corpus/CORPUS_MAP.md"), "utf8"), /Status: stale/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("DOCX legacy coverage and inventory cannot reuse indexed evidence or delete old vectors", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-docx-retrieval-"));
  const source = "sources/alpha.docx", bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const exec = promisify(execFile);
  try {
    await initializeTestProject(root);
    await exec("python", ["-B", "-c", "import sys;from docx import Document;d=Document();d.add_paragraph('Alpha original DOCX evidence.');d.save(sys.argv[1])", path.join(root, source)]);
    const original = await readFile(path.join(root, source));
    await exec("python", [path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    // Every fixture unit is supplied above; explicit synthetic coverage is not
    // an agent review of a user document.
    await reportFixtureSource(root, source);
    await updateRegisteredSource(root, "sources/beta.md", "Beta current evidence.");
    await service.projectStatus();
    const quote = await service.quoteEmbedding([source, "sources/beta.md"]);
    await service.embedSources(quote.quoteId);
    assert.equal((await service.semanticSearch("alpha", [source], 1)).results[0]?.sourcePath, source);
    const baseline = await readSourceRegistry(root);
    const vectors = () => {
      const store = new EmbeddingIndexStore(root);
      try { return store.allVectors(); } finally { store.close(); }
    };
    const indexed = vectors();
    for (const invalidate of [
      (r: any) => { delete r.lastProcessed.docxInventoryBinding; },
      (r: any) => { r.lastProcessed.coverage.adapter = "docx:1"; },
      (r: any) => { r.lastProcessed.visualCoverage.pendingCount = 1; r.lastProcessed.visualCoverage.resolvedCount = 0; },
    ]) {
      const registry = structuredClone(baseline);
      invalidate(registry.sources[source]);
      await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify(registry));
      const mixed = await service.semanticSearch("alpha", [source, "sources/beta.md"], 1);
      assert.equal(mixed.results[0]?.sourcePath, "sources/beta.md");
      assert.deepEqual(mixed.excludedSources, [{ sourcePath: source, reason: "not_ready" }]);
      const calls = bridge.calls.length;
      const only = await service.semanticSearch("DOCX only", [source]);
      assert.equal(only.status, "no_eligible_candidates");
      assert.deepEqual(only.results, []);
      assert.equal(bridge.calls.length, calls, "empty eligible scope makes no query-provider call");
      await assert.rejects(service.quoteEmbedding([source]), /not complete or current/);
      assert.match(JSON.stringify(await readSourceText(root, source)), /Alpha original DOCX evidence/);
      assert.deepEqual(vectors(), indexed, "readiness failures preserve stored vectors");
      assert.deepEqual(await readFile(path.join(root, source)), original);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("search excludes stale high scores before top-k and preserves explicit scope and vectors", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(); await service.embedSources(quote.quoteId);
    await updateRegisteredSource(root, "sources/alpha.md", "Alpha changed and reprocessed; old vector remains.");
    const result = await service.semanticSearch("alpha", undefined, 1);
    assert.equal(result.results[0]?.sourcePath, "sources/beta.md");
    assert.deepEqual(result.excludedSources, [{ sourcePath: "sources/alpha.md", reason: "stale_index" }]);
    const calls = bridge.calls.length;
    const only = await service.semanticSearch("new query", ["sources/alpha.md"], 1);
    assert.equal(only.status, "no_eligible_candidates");
    assert.deepEqual(only.results, []);
    assert.equal(bridge.calls.length, calls);
    const store = new EmbeddingIndexStore(root);
    try { assert.equal(store.allVectors().length, 2); } finally { store.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("search tolerates incomplete sources but keeps embedding gates and returns usable local passages", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(); await service.embedSources(quote.quoteId);
    const registry = await readSourceRegistry(root);
    registry.sources["sources/alpha.md"]!.navigation!.complete = false;
    await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify(registry));
    const result = await service.semanticSearch("alpha", ["sources/alpha.md", "sources/beta.md"], 1);
    assert.equal(result.results[0]?.sourcePath, "sources/beta.md");
    assert.deepEqual(result.excludedSources, [{ sourcePath: "sources/alpha.md", reason: "not_ready" }]);
    assert.match(JSON.stringify(await readSourceText(root, "sources/alpha.md")), /Alpha/);
    await assert.rejects(service.quoteEmbedding(["sources/alpha.md"]), /not complete or current/);
    await assert.rejects(new ManagedToolService(root, async () => {}).estimateEmbeddingTokens(["sources/alpha.md"]), /not complete or current/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("source changes during query are excluded and remaining candidates fill the limit", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(); await service.embedSources(quote.quoteId);
    const original = bridge.embed.bind(bridge);
    bridge.embed = async (projectRoot, request) => {
      await writeFile(path.join(root, "sources/alpha.md"), "Changed while query was in flight.");
      return original(projectRoot, request);
    };
    const result = await service.semanticSearch("alpha", undefined, 1);
    assert.equal(result.results[0]?.sourcePath, "sources/beta.md");
    assert.equal(result.excludedSources[0]?.sourcePath, "sources/alpha.md");
    assert.equal(result.results[0]?.stale, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("search propagates I/O failures and validates limits before provider calls", async t => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(); await service.embedSources(quote.quoteId);
    const calls = bridge.calls.length;
    await assert.rejects(service.semanticSearch("alpha", undefined, 0), /limit/);
    const nodeFs = require("node:fs/promises"), read = nodeFs.readFile;
    t.mock.method(nodeFs, "readFile", async (...args: any[]) => {
      if (String(args[0]).endsWith("alpha.md")) throw Object.assign(new Error("synthetic storage denied"), { code: "EACCES" });
      return read(...args);
    });
    await assert.rejects(service.semanticSearch("alpha"), /synthetic storage denied/);
    assert.equal(bridge.calls.length, calls);
  } finally { t.mock.restoreAll(); await rm(root, { recursive: true, force: true }); }
});

test("search rejects outdated logical locations and surfaces corrupt maps without charging", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(); await service.embedSources(quote.quoteId);
    const registry = await readSourceRegistry(root);
    const mapPath = ".editorlm/changed-locations.json";
    await writeFile(path.join(root, mapPath), JSON.stringify({ schemaVersion: 4, sourcePath: "sources/alpha.md", entries: [
      { sourceLocation: "section[new]", parsedTextLineStart: 1, parsedTextLineEnd: 1 },
    ] }));
    registry.sources["sources/alpha.md"]!.lastProcessed.locationMapPath = mapPath;
    await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify(registry));
    await reportFixtureSource(root, "sources/alpha.md");
    const calls = bridge.calls.length;
    const result = await service.semanticSearch("alpha new location", ["sources/alpha.md"]);
    assert.equal(result.status, "no_eligible_candidates");
    assert.equal(result.excludedSources[0]?.reason, "stale_index");
    await writeFile(path.join(root, mapPath), "{broken");
    await assert.rejects(service.semanticSearch("alpha corrupt map", ["sources/alpha.md"]), SyntaxError);
    assert.equal(bridge.calls.length, calls);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("semantic search remains successful and caches results when usage recording cannot write", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();const quote = await service.quoteEmbedding();await service.embedSources(quote.quoteId);
    await mkdir(path.join(root, ".editorlm", "query-usage.jsonl"));
    const results = await service.semanticSearch("alpha private search");
    assert.equal(results.results[0].sourcePath, "sources/alpha.md");
    const count = bridge.calls.length;
    assert.deepEqual(await service.semanticSearch("alpha private search"), results);
    assert.equal(bridge.calls.length, count, "Recording failure does not cause another provider request");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("query recovery records one original request, failed requests add nothing and cached retry stays free of new records", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();const quote = await service.quoteEmbedding();await service.embedSources(quote.quoteId);
    const original = bridge.embed.bind(bridge);let attempts = 0;
    bridge.embed = async (project, request) => {
      attempts++;
      if (attempts === 1) throw Error("temporary failure");
      if (!request.recoveryOfRequestId) throw new EmbeddingBridgeError("request_already_completed", "Lost response");
      return original(project, request);
    };
    const file = path.join(root, ".editorlm", "query-usage.jsonl");
    await assert.rejects(service.semanticSearch("alpha private recovery"), /temporary failure/);
    await assert.rejects(readFile(file), { code: "ENOENT" });
    const results = await service.semanticSearch("alpha private recovery");
    assert.equal(results.results[0].sourcePath, "sources/alpha.md");
    const record = JSON.parse((await readFile(file, "utf8")).trim());
    assert.equal(record.tokens, 10); assert.match(record.request, /^[0-9a-f]{64}$/);
    await service.semanticSearch("alpha private recovery");
    assert.equal((await readFile(file, "utf8")).trim().split("\n").length, 1);
    const summary = collectUsage({ projectRoot: root, codexRoots: [], claudeRoots: [], timeZone: "UTC" });
    assert.equal(summary.totals[0].total, 30);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("local checkpoints preserve unknown usage without inventing a zero measurement", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  bridge.embed = async (_root, request) => ({ embeddings: request.chunks.map(() => [1, 0]), usage: { totalTokens: null, basis: "unknown", chargedTokens: 0 } });
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding();
    const result = await service.embedSources(quote.quoteId);
    assert.equal(result.totalTokens, null);
    assert.equal(result.chargedTokens, 0);
    const store = new EmbeddingIndexStore(root);
    try {
      assert.equal(store.loadJobBatch(quote.quoteId, 0)?.usageBasis, "unknown");
      assert.equal(store.completedJobSummary(quote.quoteId).actualTokens, null);
      assert.equal(store.allVectors().length, 2);
    } finally { store.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a corpus-map mention alone does not qualify an incomplete source for embedding", async () => {
  const root = await createProject(false);
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await writeFile(
      path.join(root, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md"),
      "# Corpus Map\n\n- sources/alpha.md\n",
    );

    const status = await service.projectStatus();
    assert.equal(status.registeredSources, 2);
    assert.equal(status.processedSources, 0, "map presence is not completion");
    assert.equal(status.corpusMappedSources, 1, "status reads the generated map without an implicit migration refresh");
    assert.equal(status.sourceProcessingComplete, false);
    assert.equal(status.embeddableSources, 0, "a map mention is not a per-source completion record");
    assert.equal(status.embedding.indexedSources, 0);
    assert.equal(status.embedding.indexedChunks, 0);
    await assert.rejects(
      () => service.quoteEmbedding(["sources/alpha.md"]),
      /not complete or current/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("partial per-source embedding requires explicit scope and grows incrementally", async () => {
  const root = await createProject(false);
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const corpusMapPath = path.join(root, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md");
  try {
    await reportFixtureSource(root, "sources/alpha.md");

    let status = await service.projectStatus();
    assert.equal(status.registeredSources, 2);
    assert.equal(status.corpusMappedSources, 2);
    assert.equal(status.sourceProcessingComplete, false);
    assert.equal(status.embeddableSources, 1);
    await assert.rejects(
      () => service.quoteEmbedding(),
      /Name an explicit processed-source scope/,
    );
    await assert.rejects(
      () => service.quoteEmbedding(["sources/beta.md"]),
      /not complete or current/,
    );

    const firstQuote = await service.quoteEmbedding(["sources/alpha.md"]);
    assert.equal(firstQuote.changedChunkCount, 1);
    await service.embedSources(firstQuote.quoteId);
    assert.equal(bridge.calls.length, 1);
    const partialResults = await service.semanticSearch("alpha evidence", ["sources/alpha.md"], 2);
    assert.equal(partialResults.results[0]?.sourcePath, "sources/alpha.md");
    assert.equal(bridge.calls.length, 2);

    await reportFixtureSource(root, "sources/beta.md");
    status = await service.projectStatus();
    assert.equal(status.corpusMappedSources, 2);
    assert.equal(status.sourceProcessingComplete, true);
    assert.equal(status.embeddableSources, 2);
    const expandedQuote = await service.quoteEmbedding(["sources/alpha.md", "sources/beta.md"]);
    assert.equal(expandedQuote.changedChunkCount, 1);
    assert.equal(expandedQuote.reusedChunkCount, 1);
    await service.embedSources(expandedQuote.quoteId);
    assert.equal(bridge.calls.length, 3, "only the newly processed source is sent for embedding");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 8 semantic retrieval returns exact ordered page provenance", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    const processedDirectory = path.join(root, ".editorlm", "processed", "alpha");
    await mkdir(processedDirectory, { recursive: true });
    await writeFile(path.join(processedDirectory, "parsed-text.txt"), "Alpha begins on page one.\n\nAlpha continues on page two.\n", "utf8");
    await writeFile(path.join(processedDirectory, "location-map.json"), JSON.stringify({
      schemaVersion: 3,
      sourcePath: "sources/alpha.md",
      entries: [
        { sourcePath: "sources/alpha.md", pageNumber: 1, sourceLocation: "page[1]", parsedTextLineStart: 1, parsedTextLineEnd: 1 },
        { sourcePath: "sources/alpha.md", pageNumber: 2, sourceLocation: "page[2]", parsedTextLineStart: 3, parsedTextLineEnd: 3 },
      ],
    }, null, 2), "utf8");
    const registryPath = path.join(root, ".editorlm", "state", "source-registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as {
      sources: Record<string, { lastProcessed: Record<string, unknown> }>;
    };
    Object.assign(registry.sources["sources/alpha.md"]!.lastProcessed, {
      parsedTextPath: ".editorlm/processed/alpha/parsed-text.txt",
      locationMapPath: ".editorlm/processed/alpha/location-map.json",
    });
    await writeFile(registryPath, JSON.stringify(registry, null, 2), "utf8");

    await reportFixtureSource(root, "sources/alpha.md");
    await service.projectStatus();
    const quote = await service.quoteEmbedding(["sources/alpha.md"]);
    await service.embedSources(quote.quoteId);
    const result = (await service.semanticSearch("alpha", ["sources/alpha.md"], 1)).results[0];
    assert.equal(result?.pageStart, 1);
    assert.equal(result?.pageEnd, 2);
    assert.deepEqual(result?.pages, [1, 2]);
    assert.deepEqual(result?.pageSpans, [
      { pageNumber: 1, lineStart: 1, lineEnd: 1 },
      { pageNumber: 2, lineStart: 3, lineEnd: 3 },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("project status and quotes use the same trimmed-text readiness validation", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await updateRegisteredSource(root, "sources/alpha.md", "  \n\t\n");
    const status = await service.projectStatus();
    assert.equal(status.corpusMappedSources, 2);
    assert.equal(status.embeddableSources, 1);
    await assert.rejects(
      () => service.quoteEmbedding(["sources/alpha.md"]),
      /not complete or current/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("project status and quotes use the same parsed location-map validation", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    const processedDirectory = path.join(root, ".editorlm", "processed", "alpha");
    await mkdir(processedDirectory, { recursive: true });
    await writeFile(path.join(processedDirectory, "parsed-text.txt"), "Parsed alpha evidence.\n", "utf8");
    await writeFile(path.join(processedDirectory, "location-map.json"), "{not valid json", "utf8");
    const registryPath = path.join(root, ".editorlm", "state", "source-registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as {
      sources: Record<string, { lastProcessed: Record<string, unknown> }>;
    };
    Object.assign(registry.sources["sources/alpha.md"]!.lastProcessed, {
      parsedTextPath: ".editorlm/processed/alpha/parsed-text.txt",
      locationMapPath: ".editorlm/processed/alpha/location-map.json",
    });
    await writeFile(registryPath, JSON.stringify(registry, null, 2), "utf8");

    const status = await service.projectStatus();
    assert.equal(status.corpusMappedSources, 2);
    assert.equal(status.embeddableSources, 1);
    await assert.rejects(() => service.quoteEmbedding(["sources/alpha.md"]), /not complete or current/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("readiness uses content versions and publication state rather than metadata-only cache", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const registryPath = path.join(root, ".editorlm", "state", "source-registry.json");
  const processedDirectory = path.join(root, ".editorlm", "processed", "alpha");
  const parsedTextPath = path.join(processedDirectory, "parsed-text.txt");
  const locationMapPath = path.join(processedDirectory, "location-map.json");
  try {
    assert.equal((await service.projectStatus()).embeddableSources, 2);

    const sourcePath = path.join(root, "sources", "alpha.md");
    await writeFile(sourcePath, "Alpha changed without registry reconciliation.", "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "the original source stat invalidates readiness");
    await updateRegisteredSource(root, "sources/alpha.md", "Alpha reconciled evidence.");
    assert.equal((await service.projectStatus()).embeddableSources, 2, "updated registry metadata restores readiness");

    let registry = JSON.parse(await readFile(registryPath, "utf8")) as {
      sources: Record<string, { lastProcessed: Record<string, unknown>; lastAttempt: Record<string, unknown> }>;
    };
    registry.sources["sources/alpha.md"]!.lastAttempt = { outcome: "failed" };
    await writeFile(registryPath, JSON.stringify(registry, null, 2), "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "the processing outcome invalidates readiness");

    await mkdir(processedDirectory, { recursive: true });
    await writeFile(parsedTextPath, "Parsed alpha evidence.\n", "utf8");
    await writeFile(locationMapPath, JSON.stringify({ schemaVersion: 1, entries: [] }), "utf8");
    registry = JSON.parse(await readFile(registryPath, "utf8")) as typeof registry;
    registry.sources["sources/alpha.md"]!.lastAttempt = { outcome: "processed" };
    Object.assign(registry.sources["sources/alpha.md"]!.lastProcessed, {
      parsedTextPath: ".editorlm/processed/alpha/parsed-text.txt",
      locationMapPath: ".editorlm/processed/alpha/location-map.json",
    });
    await writeFile(registryPath, JSON.stringify(registry, null, 2), "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "new paths alone cannot establish a published version");
    await reportFixtureSource(root, "sources/alpha.md");
    assert.equal((await service.projectStatus()).embeddableSources, 2);

    await writeFile(locationMapPath, "{invalid location map", "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "the location-map stat invalidates readiness");
    await writeFile(locationMapPath, JSON.stringify({ schemaVersion: 1, entries: [] }), "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "repair requires a fresh completion report");
    await reportFixtureSource(root, "sources/alpha.md");
    assert.equal((await service.projectStatus()).embeddableSources, 2);

    await writeFile(parsedTextPath, "  \n\t\n", "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "the canonical-text stat invalidates readiness");
    await assert.rejects(
      () => service.quoteEmbedding(["sources/alpha.md"]),
      /not complete or current/,
      "quote creation remains authoritative and does not trust the status cache",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("registered code sources are directly embeddable after Source Processing", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    const relativePath = "sources/analysis.py";
    const target = path.join(root, "sources", "analysis.py");
    await writeFile(target, "def evidence():\n    return 'alpha'\n", "utf8");
    const registryPath = path.join(root, ".editorlm/state/source-registry.json");
    const registry = await readSourceRegistry(root);
    delete registry.sources["sources/alpha.md"];
    await writeFile(registryPath, JSON.stringify(registry));
    await processBasicTextSource(root, relativePath);
    await reportFixtureSource(root, relativePath);

    const status = await service.projectStatus();
    assert.equal(status.embeddableSources, 2);
    const quote = await service.quoteEmbedding([relativePath]);
    assert.equal(quote.sourcePaths[0], relativePath);
    assert.equal(quote.changedChunkCount, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 8 retries keep a stable request ID and use one EditorLM-funded recovery after a lost completed response", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();
    const quote = await service.quoteEmbedding(["sources/alpha.md"]);
    const originalEmbed = bridge.embed.bind(bridge);
    let attempt = 0;
    bridge.embed = async (projectRoot, request) => {
      attempt += 1;
      bridge.calls.push(request);
      if (attempt === 1) throw new Error("temporary local connection loss");
      if (attempt === 2) throw new EmbeddingBridgeError("request_already_completed", "The original response was lost.");
      return originalEmbed(projectRoot, request);
    };
    await assert.rejects(() => service.embedSources(quote.quoteId), /temporary local connection loss/);
    const firstRequestId = bridge.calls[0]?.requestId;
    const completed = await service.embedSources(quote.quoteId);
    assert.equal(completed.embeddedChunks, 1);
    assert.equal(bridge.calls[1]?.requestId, firstRequestId);
    assert.equal(bridge.calls[2]?.recoveryOfRequestId, firstRequestId);
    assert.notEqual(bridge.calls[2]?.requestId, firstRequestId);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 8 checkpoints each successful batch before a later local interruption", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  bridge.snapshot.allowanceTokens = 1_000_000;
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    const longText = Array.from({ length: 40 }, (_, index) => `Alpha paragraph ${index} ${"x".repeat(5_900)}`).join("\n\n");
    await updateRegisteredSource(root, "sources/alpha.md", longText);
    await service.projectStatus();
    const quote = await service.quoteEmbedding(["sources/alpha.md"]);
    assert.ok(quote.changedChunkCount > 32);

    const normalEmbed = bridge.embed.bind(bridge);
    let attempt = 0;
    bridge.embed = async (projectRoot, request) => {
      attempt += 1;
      if (attempt === 2) {
        bridge.calls.push(request);
        throw new Error("simulated interruption after the first durable batch");
      }
      return normalEmbed(projectRoot, request);
    };
    await assert.rejects(() => service.embedSources(quote.quoteId), /simulated interruption/);
    const firstRequestId = bridge.calls[0]?.requestId;
    const interruptedStore = new EmbeddingIndexStore(root);
    try {
      assert.equal(interruptedStore.counts().chunks, bridge.calls[0]!.chunks.length);
      assert.ok(bridge.calls[0]!.chunks.length <= 8);
    } finally {
      interruptedStore.close();
    }

    const completed = await service.embedSources(quote.quoteId);
    assert.equal(completed.embeddedChunks, quote.changedChunkCount);
    assert.ok(bridge.calls.every(call => call.chunks.length <= 8 && call.chunks.reduce((sum, text) => sum + text.length, 0) <= 24_000));
    assert.equal(bridge.calls.filter((call) => call.requestId === firstRequestId).length, 1, "the durable first batch is not submitted again");
    const completedStore = new EmbeddingIndexStore(root);
    try {
      assert.equal(completedStore.counts().chunks, quote.chunkCount);
    } finally {
      completedStore.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("embedding preserves canonical line numbers and invalidates line-shifting whitespace edits", async () => {
  const root = await createProject();
  try {
    const source = "sources/alpha.md";
    await updateRegisteredSource(root, source, "\r\n\r\nAlpha evidence.\r\n\r\nBeta evidence.\r\n");
    const first = (await loadEmbeddableSources(root, [source]))[0]!;
    assert.equal(first.text, "\n\nAlpha evidence.\n\nBeta evidence.\n");
    const chunk = chunkSource(first)[0]!;
    assert.equal(chunk.lineStart, 3);
    assert.equal(chunk.lineEnd, 5);
    const read = await readSourceText(root, source, {line_start: chunk.lineStart, line_end: chunk.lineEnd, numbered: false});
    assert.equal(read.lines[0]!.text, "Alpha evidence.");
    assert.equal(read.lines.at(-1)!.text, "Beta evidence.");
    await updateRegisteredSource(root, source, "\n\n\nAlpha evidence.\n\nBeta evidence.\n");
    const second = (await loadEmbeddableSources(root, [source]))[0]!;
    assert.notEqual(second.sourceFingerprint, first.sourceFingerprint);
    assert.equal(chunkSource(second)[0]!.lineStart, 4);
  } finally { await rm(root, { recursive: true, force: true }); }
});

async function createProject(completed = true): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-service-"));
  await mkdir(path.join(root, ".editorlm", "state"), { recursive: true });
  await mkdir(path.join(root, ".editorlm", "knowledge", "corpus"), { recursive: true });
  await mkdir(path.join(root, "sources"), { recursive: true });
  await writeFile(path.join(root, "AGENTS.md"), "EditorLM\n");
  await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2 });
  await writeFile(path.join(root, ".editorlm", "PROJECT_MAP.md"), "# Project Map\n");
  for (const [relative, text] of [["sources/alpha.md", "Alpha evidence passage."], ["sources/beta.md", "Beta evidence passage."]] as const) {
    await writeFile(path.join(root, relative), text);
    await processBasicTextSource(root, relative);
    if (completed) await reportFixtureSource(root, relative);
  }
  return root;
}

async function updateRegisteredSource(root: string, relative: string, text: string): Promise<void> {
  const target = path.join(root, ...relative.split("/"));
  await writeFile(target, text);
  await processBasicTextSource(root, relative);
  if (text.trim()) await reportFixtureSource(root, relative);
}

async function reportFixtureSource(root: string, relative: string): Promise<void> {
  const registry = await readSourceRegistry(root);
  const record = registry.sources[relative]!;
  const version = await currentSourceVersion(root, relative, record);
  record.sourceSha256 = version.sourceSha256;
  record.lastProcessed.sourceSha256 = version.sourceSha256;
  record.lastProcessed.canonicalTextSha256 = version.canonicalTextSha256;
  if (record.lastProcessed.locationMapPath) record.lastProcessed.locationMapSha256 = await fileSha256(path.join(root, record.lastProcessed.locationMapPath));
  publishFixtureCoverage(record);
  record.lastProcessed.coverage.adapter = coverageAdapter(record.format);
  await writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify(registry));
  await mkdir(path.join(root, "work"), { recursive: true });
  const generalSummaryPath = `${sourceSummaryDirectory(relative)}/GENERAL_SUMMARY.md`;
  await mkdir(path.dirname(path.join(root, generalSummaryPath)), { recursive: true });
  await writeFile(path.join(root, generalSummaryPath), "General fixture summary. [L1]");
  await updateSourceNavigation(root, relative, version, { description: "Fixture source", generalSummaryPath, context: "fixture context", complete: true });
}

test("both MCP status services expose physical NFC collisions, including scoped requests", async (t) => {
  const root = await createProject();
  try {
    const nfc = "sources/é.md", nfd = nfc.normalize("NFD");
    await writeFile(path.join(root, nfc), "first physical file");
    await writeFile(path.join(root, nfd), "second physical file");
    const names = await readdir(path.join(root, "sources"));
    if (!names.includes("é.md") || !names.includes("é.md".normalize("NFD"))) {
      t.skip("Filesystem cannot store distinct NFC/NFD spellings"); return;
    }
    const managed = new ManagedToolService(root, async () => {});
    const service = new EditorLmEmbeddingService(root, new FakeBridge());
    const project = await service.projectStatus();
    assert.equal(project.sourceProcessingComplete, false, "unregistered collisions prevent an all-complete claim");
    assert.equal(project.pathCollisions.length, 1);
    const collision = project.pathCollisions[0]!;
    assert.equal(collision.state, "path_collision");
    assert.deepEqual(collision.physicalPaths.sort(), [nfc, nfd].sort());
    assert.match(collision.nextAction, /user.*rename/i);
    for (const scope of [undefined, nfc, nfd]) {
      const status = await managed.sourceProcessingStatus(scope);
      assert.deepEqual(status.sources.filter(item => item.path === nfc), [collision]);
    }
    assert.equal((await managed.sourceProcessingStatus("sources/alpha.md")).sources.some(item => item.state === "path_collision"), false);
    await rename(path.join(root, nfd), path.join(root, "sources/renamed.md"));
    assert.deepEqual((await service.projectStatus()).pathCollisions, []);
    assert.equal((await managed.sourceProcessingStatus(nfc)).sources[0]!.state, "automatic_processing_pending");
  } finally { await rm(root, {recursive: true, force: true}); }
});
