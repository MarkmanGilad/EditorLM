import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { countEmbeddingInputTokens, parseEmbeddingRequest } from "../src/gateway/embeddingContract.js";
import { chunkSource } from "../src/embedding/chunker.js";

const input = { requestId: "77000000-0000-4000-8000-000000000001", model: "text-embedding-3-large", chunks: ["a"] };

test("generated Edge contract is current and exact counts match desktop multilingual fixtures", async () => {
  execFileSync(process.execPath, ["scripts/build-embedding-edge.cjs", "--check"], { windowsHide: true });
  const edge = await import(pathToFileURL(resolve("gateway/supabase/functions/embedding-gateway/generated/tokenizer.js")).href);
  const contract = await import(pathToFileURL(resolve("gateway/supabase/functions/embedding-gateway/generated/embeddingInput.js")).href);
  for (const chunks of [[" a "], ["שלום\r\nעולם", "Bonjour, élève et français"], ["e\u0301", "é", "👩🏽‍⚕️ 😀"], ["<|endoftext|>", "<|fim_prefix|>"], ["😀".repeat(4000)]]) {
    const local = parseEmbeddingRequest({ ...input, chunks });
    assert.deepEqual(contract.parseEmbeddingInput({ ...input, chunks }, edge.countTokens), local);
  }
  assert.equal(countEmbeddingInputTokens([]), 0);
});

test("input and aggregate limits are token based, not character estimates", () => {
  assert.equal(parseEmbeddingRequest({ ...input, chunks: ["😀".repeat(4000)] }).inputTokens, 8000);
  assert.throws(() => parseEmbeddingRequest({ ...input, chunks: ["\u0800".repeat(4100)] }), /chunk exceeds the token limit/);
  assert.throws(() => parseEmbeddingRequest({ ...input, chunks: new Array(4).fill("😀".repeat(4000)) }), /request is too large/);
  assert.equal(parseEmbeddingRequest({ ...input, chunks: new Array(16).fill("a") }).chunks.length, 16);
  assert.throws(() => parseEmbeddingRequest({ ...input, chunks: new Array(17).fill("a") }), /chunk count/);
  assert.throws(() => parseEmbeddingRequest({ ...input, recoveryOfRequestId: input.requestId.toUpperCase() }), /different UUID/);
  assert.throws(() => parseEmbeddingRequest({ ...input, chunks: ["\udc00"] }), /invalid Unicode/);
});

test("token-aware splitting preserves Unicode and exact line provenance", () => {
  const text = "😀".repeat(5001) + "\n" + "שלום ".repeat(2500);
  const chunks = chunkSource({ relativePath: "sources/test.md", canonicalTextPath: "sources/test.md", text, format: "markdown",
    sourceFingerprint: "test", sizeBytes: text.length, modifiedAtMs: 1,
    locations: [{ sourceLocation: "line1", parsedTextLineStart: 1, parsedTextLineEnd: 1 }, { sourceLocation: "line2", parsedTextLineStart: 2, parsedTextLineEnd: 2 }] },
    { overlapCharacters: 0 });
  assert.ok(chunks.length > 2);
  for (const chunk of chunks) {
    assert.ok(chunk.inputTokens <= 8192);
    assert.equal(parseEmbeddingRequest({ ...input, chunks: [chunk.text] }).inputTokens, chunk.inputTokens);
    if (!chunk.text.includes("שלום")) assert.deepEqual(chunk.sourceLocations, ["line1"]);
    if (!chunk.text.includes("😀")) assert.deepEqual(chunk.sourceLocations, ["line2"]);
  }
  assert.equal(chunks.map(chunk => chunk.text).join("").replace(/\s/g, ""), text.replace(/\s/g, ""));
});
