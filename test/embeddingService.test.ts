import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";

import { EmbeddingBridgeError, EditorLmEmbeddingService, type EmbeddingBridge } from "../src/embedding/embeddingService.js";
import { EmbeddingIndexStore } from "../src/embedding/indexStore.js";
import type { AccountAllowanceSnapshot } from "../src/embedding/models.js";

class FakeBridge implements EmbeddingBridge {
  calls: Array<{ requestId: string; chunks: string[]; recoveryOfRequestId?: string }> = [];
  readonly snapshot: AccountAllowanceSnapshot = {
    schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    accountStatus: "active", allowanceTokens: 100_000, usedTokens: 0, reservedTokens: 0,
    model: "text-embedding-3-large", pricingVersion: "test-v1", inputMicrousdPerMillionTokens: 130_000,
  };
  async accountSnapshot(): Promise<AccountAllowanceSnapshot> { return this.snapshot; }
  async embed(_root: string, request: { requestId: string; chunks: string[]; recoveryOfRequestId?: string }): Promise<{ embeddings: number[][]; usage: { totalTokens: number } }> {
    this.calls.push(request);
    return {
      embeddings: request.chunks.map((text) => text.toLowerCase().includes("alpha") ? [1, 0] : [0, 1]),
      usage: { totalTokens: request.chunks.length * 10 },
    };
  }
}

test("Stage 8 quote is local, execution is approval-bound, unchanged vectors are reused, and search returns pointers", async () => {
  const root = await createProject();
  const bridge = new FakeBridge();
  const service = new EditorLmEmbeddingService(root, bridge);
  try {
    await assert.rejects(() => service.quoteEmbedding(), (error: unknown) => (error as { code?: string }).code === "account_snapshot_required");
    const status = await service.projectStatus();
    assert.equal(status.registeredSources, 2);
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

    await updateRegisteredSource(root, "sources/beta.md", "Beta evidence passage changed.");
    const incremental = await service.quoteEmbedding();
    assert.equal(incremental.changedChunkCount, 1);
    assert.equal(incremental.reusedChunkCount, 1);
    assert.equal(bridge.calls.length, 2, "incremental quote makes no provider call");
    service.revokeQueryAuthorization();
    await assert.rejects(() => service.semanticSearch("alpha again"), (error: unknown) => (error as { code?: string }).code === "query_authorization_required");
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
      assert.equal(interruptedStore.counts().chunks, 32);
    } finally {
      interruptedStore.close();
    }

    const completed = await service.embedSources(quote.quoteId);
    assert.equal(completed.embeddedChunks, quote.changedChunkCount);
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
