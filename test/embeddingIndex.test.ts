import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";

import { chunkSource } from "../src/embedding/chunker.js";
import { EmbeddingIndexStore } from "../src/embedding/indexStore.js";
import type { AccountAllowanceSnapshot, EmbeddableSource, EmbeddingQuote } from "../src/embedding/models.js";
import { deserializeVector, rankByCosine, serializeVector } from "../src/embedding/semanticRanker.js";

const source: EmbeddableSource = {
  relativePath: "sources/hebrew.md",
  format: "markdown",
  canonicalTextPath: "sources/hebrew.md",
  text: "# פתיחה\n\nפסקה ראשונה בעברית.\n\nSecond paragraph in English.",
  sourceFingerprint: "source-fingerprint",
  modifiedAtMs: 1,
  sizeBytes: 100,
  locations: [{ sourceLocation: "paragraph[1]", parsedTextLineStart: 3, parsedTextLineEnd: 3 }],
};

test("Stage 8 chunking is deterministic, multilingual, and location preserving", () => {
  const first = chunkSource(source, { targetCharacters: 256, maximumCharacters: 300, overlapCharacters: 40 });
  const second = chunkSource(source, { targetCharacters: 256, maximumCharacters: 300, overlapCharacters: 40 });
  assert.deepEqual(first, second);
  assert.equal(first.length, 1);
  assert.deepEqual(first[0]?.sourceLocations, ["paragraph[1]"]);
  assert.ok((first[0]?.estimatedTokens ?? 0) > first[0]!.text.length / 4);
});

test("Stage 8 splits a long source into bounded deterministic chunks without creating a trailing overlap-only chunk", () => {
  const longSource = { ...source, text: Array.from({ length: 30 }, (_, index) => `Paragraph ${index} ${"x".repeat(90)}`).join("\n\n") };
  const chunks = chunkSource(longSource, { targetCharacters: 500, maximumCharacters: 650, overlapCharacters: 120 });
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.text.length <= 650));
  assert.notEqual(chunks.at(-1)?.text, chunks.at(-2)?.text);
  assert.deepEqual(chunks, chunkSource(longSource, { targetCharacters: 500, maximumCharacters: 650, overlapCharacters: 120 }));
});

test("Stage 8 vector serialization and exact cosine ranking are stable", () => {
  const vector = [0.25, -0.5, 1];
  const restored = deserializeVector(serializeVector(vector));
  restored.forEach((value, index) => assert.ok(Math.abs(value - vector[index]!) < 1e-6));
  const ranked = rankByCosine([1, 0], [
    { item: "best", vector: [1, 0] },
    { item: "other", vector: [0, 1] },
  ], 2);
  assert.deepEqual(ranked.map((item) => item.item), ["best", "other"]);
});

test("Stage 8 SQLite index stores only local rebuildable chunks, vectors, and quotes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-index-"));
  const store = new EmbeddingIndexStore(root);
  try {
    const chunks = chunkSource(source, { targetCharacters: 256, maximumCharacters: 300, overlapCharacters: 40 });
    const snapshot: AccountAllowanceSnapshot = {
      schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      accountStatus: "active", allowanceTokens: 10_000, usedTokens: 0, reservedTokens: 0,
      model: "text-embedding-3-large", pricingVersion: "test-v1",
    };
    const quote: EmbeddingQuote = {
      quoteId: "d56c7d8f-9982-45f4-b988-4811f49e2dd8", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourcePaths: [source.relativePath], sourceSetFingerprint: "set", chunkCount: 1, changedChunkCount: 1,
      reusedChunkCount: 0, estimatedTokens: chunks[0]!.estimatedTokens, allowanceRemainingBefore: 10_000,
      allowanceRemainingAfterMaximum: 9_000, model: "text-embedding-3-large", pricingVersion: "test-v1",
    };
    store.saveQuote(quote, chunks, snapshot);
    assert.equal(store.loadQuote(quote.quoteId)?.chunks.length, 1);
    store.replaceSourceVectors(source.relativePath, source.sourceFingerprint, chunks, [[1, 0, 0]]);
    assert.deepEqual(store.vectorForChunk(chunks[0]!.id), [1, 0, 0]);
    assert.equal(store.counts().chunks, 1);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 8 readiness cache is signature-bound and shared safely across SQLite connections", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-readiness-"));
  const first = new EmbeddingIndexStore(root);
  const second = new EmbeddingIndexStore(root);
  try {
    first.cacheReadiness({ sourcePath: "sources/alpha.md", inputSignature: "signature-1", ready: true });
    assert.equal(second.cachedReadiness("sources/alpha.md", "signature-1"), true);
    assert.equal(second.cachedReadiness("sources/alpha.md", "signature-2"), undefined);

    second.cacheReadiness({ sourcePath: "sources/alpha.md", inputSignature: "signature-2", ready: false });
    assert.equal(first.cachedReadiness("sources/alpha.md", "signature-1"), undefined);
    assert.equal(first.cachedReadiness("sources/alpha.md", "signature-2"), false);
  } finally {
    second.close();
    first.close();
    await rm(root, { recursive: true, force: true });
  }
});
