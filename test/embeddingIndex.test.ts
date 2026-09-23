import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { chunkSource } from "../src/embedding/chunker.js";
import { EmbeddingIndexStore } from "../src/embedding/indexStore.js";
import type { AccountAllowanceSnapshot, EmbeddableSource, EmbeddingQuote } from "../src/embedding/models.js";
import { deserializeVector, rankByCosine, serializeVector } from "../src/embedding/semanticRanker.js";

const source: EmbeddableSource = {
  sourceRevision: { sourceId: "source-fixture", versionId: "v1", sourceSha256: "a".repeat(64), canonicalRevision: 1 },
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
  assert.ok((first[0]?.inputTokens ?? 0) > first[0]!.text.length / 4);
});

test("Stage 8 keeps each page separate with exact absolute page spans", () => {
  const paginated: EmbeddableSource = {
    ...source,
    relativePath: "sources/report.pdf",
    format: "pdf",
    canonicalTextPath: ".editorlm/processed/report/parsed-text.txt",
    text: "A finding begins on the first page.\n\nThe same finding continues on the second page.",
    locations: [
      { sourcePath: "sources/report.pdf", pageNumber: 1, sourceLocation: "page[1]", parsedTextLineStart: 1, parsedTextLineEnd: 1 },
      { sourcePath: "sources/report.pdf", pageNumber: 2, sourceLocation: "page[2]", parsedTextLineStart: 3, parsedTextLineEnd: 3 },
    ],
  };

  const chunks = chunkSource(paginated, { targetCharacters: 256, maximumCharacters: 300, overlapCharacters: 40 });
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0]?.pageStart, 1);
  assert.equal(chunks[0]?.pageEnd, 1);
  assert.deepEqual(chunks.map(c => c.pages), [[1], [2]]);
  assert.deepEqual(chunks.flatMap(c => c.pageSpans ?? []), [
    { pageNumber: 1, lineStart: 1, lineEnd: 1 },
    { pageNumber: 2, lineStart: 3, lineEnd: 3 },
  ]);
  assert.deepEqual(chunks.flatMap(c => c.sourceLocations), ["page[1]", "page[2]"]);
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
      reusedChunkCount: 0, inputTokens: chunks[0]!.inputTokens, allowanceRemainingBefore: 10_000,
      allowanceRemainingAfterMaximum: 9_000, model: "text-embedding-3-large", pricingVersion: "test-v1",
    };
    store.saveQuote(quote, chunks, snapshot);
    assert.equal(store.loadQuote(quote.quoteId)?.chunks.length, 1);
    store.replaceSourceVectors(source.relativePath, source.sourceFingerprint, chunks, [[1, 0, 0]], source.sourceRevision!);
    assert.deepEqual(store.vectorForChunk(chunks[0]!.id), [1, 0, 0]);
    assert.equal(store.counts().chunks, 1);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("vector reuse matches exact text and model independently of occurrence, version and coordinates", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-vector-input-"));
  const store = new EmbeddingIndexStore(root);
  try {
    const chunk = chunkSource(source)[0]!;
    store.replaceSourceVectors(source.relativePath, source.sourceFingerprint, [chunk], [[1, 0, 0]], source.sourceRevision!);
    const moved = { ...chunk, id: "different-occurrence", sourcePath: "sources/copy.pdf", ordinal: 9,
      sourceFingerprint: "new-version", lineStart: 100, lineEnd: 103, pages: [7], sourceLocations: ["page[7]"] };
    assert.deepEqual(store.reusableVectorForChunk(moved), [1, 0, 0]);
    assert.equal(store.reusableVectorForChunk(moved, "different-model"), undefined);
    assert.equal(store.reusableVectorForChunk({ ...moved, text: "Changed input with a forged matching hash" }), undefined);
    assert.equal(store.reusableVectorForChunk({ ...moved, textFingerprint: "wrong-hash" }), undefined);
    assert.equal(store.allVectors()[0]!.lineStart, chunk.lineStart, "lookup must not publish new locations");
    assert.throws(() => store.replaceSourceVectors(source.relativePath, source.sourceFingerprint, [chunk], [[0, 1, 0]],
      { ...source.sourceRevision!, sourceId: "another-identity" }), /different source identity/);
    assert.deepEqual(store.vectorForChunk(chunk.id), [1, 0, 0], "a rejected occurrence reassignment must preserve the committed vector");
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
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

test("Stage 8 SQLite round-trips typed page provenance for quotes and indexed vectors", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-page-index-"));
  const store = new EmbeddingIndexStore(root);
  try {
    const paginated: EmbeddableSource = {
      ...source,
      relativePath: "sources/report.pdf",
      format: "pdf",
      canonicalTextPath: ".editorlm/processed/report/parsed-text.txt",
      text: "A finding begins here.\n\nThe same finding continues here.",
      locations: [
        { sourcePath: "sources/report.pdf", pageNumber: 3, sourceLocation: "page[3]", parsedTextLineStart: 1, parsedTextLineEnd: 1 },
        { sourcePath: "sources/report.pdf", pageNumber: 4, sourceLocation: "page[4]", parsedTextLineStart: 3, parsedTextLineEnd: 3 },
      ],
    };
    const chunks = chunkSource(paginated, { targetCharacters: 256, maximumCharacters: 300, overlapCharacters: 40 });
    const snapshot: AccountAllowanceSnapshot = {
      schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      accountStatus: "active", allowanceTokens: 10_000, usedTokens: 0, reservedTokens: 0,
      model: "text-embedding-3-large", pricingVersion: "test-v1",
    };
    const quote: EmbeddingQuote = {
      quoteId: "c6654682-755f-43df-af87-dcae696b0937", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourcePaths: [paginated.relativePath], sourceSetFingerprint: "page-set", chunkCount: 1, changedChunkCount: 1,
      reusedChunkCount: 0, inputTokens: chunks[0]!.inputTokens, allowanceRemainingBefore: 10_000,
      allowanceRemainingAfterMaximum: 9_000, model: "text-embedding-3-large", pricingVersion: "test-v1",
    };

    store.saveQuote(quote, chunks, snapshot);
    assert.deepEqual(store.loadQuote(quote.quoteId)?.chunks.map(c => c.pages), [[3], [4]]);
    store.replaceSourceVectors(paginated.relativePath, paginated.sourceFingerprint, chunks, chunks.map(() => [1, 0]), paginated.sourceRevision!);
    assert.deepEqual(store.allVectors().sort((a,b) => a.ordinal-b.ordinal).flatMap(c => c.pageSpans ?? []), [
      { pageNumber: 3, lineStart: 1, lineEnd: 1 },
      { pageNumber: 4, lineStart: 3, lineEnd: 3 },
    ]);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("pre-release indexes are rejected without overwriting their data", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-old-index-"));
  await mkdir(path.join(root, ".editorlm"));
  const database = new DatabaseSync(path.join(root, ".editorlm", "index.sqlite"));
  database.exec("CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO metadata VALUES ('schema_version', '4')");
  database.close();
  try {
    assert.throws(() => new EmbeddingIndexStore(root), /Use a new test project/);
    const unchanged = new DatabaseSync(path.join(root, ".editorlm", "index.sqlite"));
    assert.equal((unchanged.prepare("SELECT value FROM metadata WHERE key='schema_version'").get() as { value: string }).value, "4");
    unchanged.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("bounded quote and indexed source scopes survive reopening without becoming whole-source", async () => {
  const { chunkApprovedScope } = await import("../src/embedding/scopedChunks.js");
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-index-scope-"));
  let store = new EmbeddingIndexStore(root);
  try {
    const scope = { kind: "source_locations" as const, versionId: "v1", locations: ["paragraph[1]"] };
    const chunks = chunkApprovedScope(source, scope);
    const snapshot: AccountAllowanceSnapshot = { schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
      accountStatus: "active", allowanceTokens: 10000, usedTokens: 0, reservedTokens: 0, model: "text-embedding-3-large", pricingVersion: "test-v1" };
    const quote: EmbeddingQuote = { quoteId: "bounded-scope", createdAt: snapshot.fetchedAt, expiresAt: snapshot.expiresAt,
      sourcePaths: [source.relativePath], sourceScopes: { [source.relativePath]: scope }, sourceSetFingerprint: "set", chunkCount: chunks.length,
      changedChunkCount: chunks.length, reusedChunkCount: 0, inputTokens: chunks.reduce((n, chunk) => n + chunk.inputTokens, 0),
      allowanceRemainingBefore: 10000, allowanceRemainingAfterMaximum: 9000, model: snapshot.model, pricingVersion: snapshot.pricingVersion };
    store.saveQuote(quote, chunks, snapshot);
    store.replaceSourceVectors(source.relativePath, source.sourceFingerprint, chunks, chunks.map(() => [1, 0]), source.sourceRevision!, scope);
    store.close(); store = new EmbeddingIndexStore(root);
    assert.deepEqual(store.loadQuote(quote.quoteId)!.quote.sourceScopes, quote.sourceScopes);
    assert.deepEqual(store.allVectors()[0]!.embeddingScope, scope);
    assert.equal(store.allVectors()[0]!.lineStart, 3);
    assert.doesNotMatch(store.allVectors()[0]!.text, /Second paragraph/);
    assert.throws(() => store.saveQuote({ ...quote, quoteId: "bad", sourceScopes: { "sources/other.md": scope } }, chunks, snapshot), /source scopes/);
    assert.equal(store.loadQuote("bad"), undefined);
    assert.throws(() => store.replaceSourceVectors(source.relativePath, source.sourceFingerprint, chunks, [[1, 0]], source.sourceRevision!,
      { ...scope, locations: [] }), /Invalid stored embedding scope/);
    assert.deepEqual(store.allVectors()[0]!.embeddingScope, scope);
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});
