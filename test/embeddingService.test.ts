import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";

import { EmbeddingBridgeError, EditorLmEmbeddingService, type EmbeddingBridge } from "../src/embedding/embeddingService.js";
import { EmbeddingIndexStore } from "../src/embedding/indexStore.js";
import type { AccountAllowanceSnapshot } from "../src/embedding/models.js";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { collectUsage } from "../src/usage/usageCollector.js";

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

    await assert.rejects(
      () => service.semanticSearch("must remain local", ["sources/not-indexed.md"]),
      (error: unknown) => (error as { code?: string }).code === "no_indexed_sources",
    );
    assert.equal(bridge.calls.length, 1, "an invalid local search scope is rejected before a provider call");

    const results = await service.semanticSearch("alpha question", undefined, 2);
    assert.equal(bridge.calls.length, 2);
    assert.equal(results[0]?.sourcePath, "sources/alpha.md");
    assert.ok((results[0]?.lineStart ?? 0) >= 1);
    assert.equal(results[0]?.stale, false);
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

test("semantic search remains successful and caches results when usage recording cannot write", async () => {
  const root = await createProject(), bridge = new FakeBridge(), service = new EditorLmEmbeddingService(root, bridge);
  try {
    await service.projectStatus();const quote = await service.quoteEmbedding();await service.embedSources(quote.quoteId);
    await mkdir(path.join(root, ".editorlm", "query-usage.jsonl"));
    const results = await service.semanticSearch("alpha private search");
    assert.equal(results[0].sourcePath, "sources/alpha.md");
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
    assert.equal(results[0].sourcePath, "sources/alpha.md");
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
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await writeFile(
      path.join(root, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md"),
      "# Corpus Map\n\n- sources/alpha.md\n",
    );

    const status = await service.projectStatus();
    assert.equal(status.registeredSources, 2);
    assert.equal(status.processedSources, 1, "the legacy field remains a mapped-source count");
    assert.equal(status.corpusMappedSources, 1);
    assert.equal(status.sourceProcessingComplete, false);
    assert.equal(status.embeddableSources, 0, "a map mention is not a per-source completion record");
    assert.equal(status.embedding.indexedSources, 0);
    assert.equal(status.embedding.indexedChunks, 0);
    await assert.rejects(
      () => service.quoteEmbedding(["sources/alpha.md"]),
      /Source Processing is not complete for the selected source/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("partial per-source embedding requires explicit scope and grows incrementally", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  const corpusMapPath = path.join(root, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md");
  try {
    await writeFile(
      corpusMapPath,
      "# Corpus Map\n\n- sources/alpha.md\neditorlm_source_processed: sources/alpha.md\n",
    );

    let status = await service.projectStatus();
    assert.equal(status.registeredSources, 2);
    assert.equal(status.corpusMappedSources, 1);
    assert.equal(status.sourceProcessingComplete, false);
    assert.equal(status.embeddableSources, 1);
    await assert.rejects(
      () => service.quoteEmbedding(),
      /Name an explicit processed-source scope/,
    );
    await assert.rejects(
      () => service.quoteEmbedding(["sources/beta.md"]),
      /no completed corpus-map entry/,
    );

    const firstQuote = await service.quoteEmbedding(["sources/alpha.md"]);
    assert.equal(firstQuote.changedChunkCount, 1);
    await service.embedSources(firstQuote.quoteId);
    assert.equal(bridge.calls.length, 1);
    const partialResults = await service.semanticSearch("alpha evidence", ["sources/alpha.md"], 2);
    assert.equal(partialResults[0]?.sourcePath, "sources/alpha.md");
    assert.equal(bridge.calls.length, 2);

    await writeFile(
      corpusMapPath,
      "# Corpus Map\n\n- sources/alpha.md\neditorlm_source_processed: sources/alpha.md\n- sources/beta.md\neditorlm_source_processed: sources/beta.md\n",
    );
    status = await service.projectStatus();
    assert.equal(status.corpusMappedSources, 2);
    assert.equal(status.sourceProcessingComplete, false);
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

    await service.projectStatus();
    const quote = await service.quoteEmbedding(["sources/alpha.md"]);
    await service.embedSources(quote.quoteId);
    const result = (await service.semanticSearch("alpha", ["sources/alpha.md"], 1))[0];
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

test("legacy Processed Sources sections remain eligible during incomplete processing", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await writeFile(
      path.join(root, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md"),
      "# Corpus Map\n\n## Processed Sources\n\n1. [Alpha](../../sources/alpha.md)\n\n## Unprocessed Scope\n\nBeta remains unprocessed.\n",
    );
    const status = await service.projectStatus();
    assert.equal(status.corpusMappedSources, 1);
    assert.equal(status.sourceProcessingComplete, false);
    assert.equal(status.embeddableSources, 1);
    const quote = await service.quoteEmbedding(["sources/alpha.md"]);
    assert.equal(quote.sourcePaths[0], "sources/alpha.md");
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
      /Source has no readable text to embed/,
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
    await assert.rejects(() => service.quoteEmbedding(["sources/alpha.md"]), SyntaxError);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("status readiness cache invalidates when registry, source, canonical text, or location map inputs change", async () => {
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
    assert.equal((await service.projectStatus()).embeddableSources, 2, "the revised registry paths are validated and cached");

    await writeFile(locationMapPath, "{invalid location map", "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "the location-map stat invalidates readiness");
    await writeFile(locationMapPath, JSON.stringify({ schemaVersion: 1, entries: [] }), "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 2);

    await writeFile(parsedTextPath, "  \n\t\n", "utf8");
    assert.equal((await service.projectStatus()).embeddableSources, 1, "the canonical-text stat invalidates readiness");
    await assert.rejects(
      () => service.quoteEmbedding(["sources/alpha.md"]),
      /Source has no readable text to embed/,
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
    const info = await stat(target);
    const registryPath = path.join(root, ".editorlm", "state", "source-registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as { sources: Record<string, unknown> };
    delete registry.sources["sources/alpha.md"];
    registry.sources[relativePath] = {
      format: "code",
      lastProcessed: {
        sourceModifiedAtMs: info.mtimeMs,
        sourceSizeBytes: info.size,
        processedAt: new Date().toISOString(),
        processorVersion: 1,
        kind: "text-validated",
      },
      lastAttempt: { at: new Date().toISOString(), outcome: "processed" },
    };
    await writeFile(registryPath, JSON.stringify(registry, null, 2), "utf8");
    await writeFile(
      path.join(root, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md"),
      "---\neditorlm_source_processing: complete\n---\n- sources/analysis.py\n- sources/beta.md\n",
    );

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

async function createProject(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-service-"));
  await mkdir(path.join(root, ".editorlm", "state"), { recursive: true });
  await mkdir(path.join(root, ".editorlm", "knowledge", "corpus"), { recursive: true });
  await mkdir(path.join(root, "sources"), { recursive: true });
  await writeFile(path.join(root, "AGENTS.md"), "EditorLM\n");
  await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2 });
  await writeFile(path.join(root, ".editorlm", "PROJECT_MAP.md"), "# Project Map\n");
  await writeFile(path.join(root, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md"), "---\neditorlm_source_processing: complete\n---\n- sources/alpha.md\n- sources/beta.md\n");
  const records: Record<string, unknown> = {};
  for (const [relative, text] of [["sources/alpha.md", "Alpha evidence passage."], ["sources/beta.md", "Beta evidence passage."]] as const) {
    const target = path.join(root, ...relative.split("/"));
    await writeFile(target, text);
    const info = await stat(target);
    records[relative] = {
      format: "markdown",
      lastProcessed: { sourceModifiedAtMs: info.mtimeMs, sourceSizeBytes: info.size, processedAt: new Date().toISOString(), processorVersion: 1, kind: "text-validated" },
      lastAttempt: { at: new Date().toISOString(), outcome: "processed" },
    };
  }
  await writeFile(path.join(root, ".editorlm", "state", "source-registry.json"), JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), sources: records }, null, 2));
  return root;
}

async function updateRegisteredSource(root: string, relative: string, text: string): Promise<void> {
  const target = path.join(root, ...relative.split("/"));
  await writeFile(target, text);
  const info = await stat(target);
  const registryPath = path.join(root, ".editorlm", "state", "source-registry.json");
  const registry = JSON.parse(await readFile(registryPath, "utf8")) as { sources: Record<string, { lastProcessed: Record<string, unknown>; lastAttempt: Record<string, unknown> }> };
  registry.sources[relative]!.lastProcessed.sourceModifiedAtMs = info.mtimeMs;
  registry.sources[relative]!.lastProcessed.sourceSizeBytes = info.size;
  registry.sources[relative]!.lastAttempt = { at: new Date().toISOString(), outcome: "processed" };
  await writeFile(registryPath, JSON.stringify(registry, null, 2));
}
