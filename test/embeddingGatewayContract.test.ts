import assert from "node:assert/strict";
import test from "node:test";

import {
  assessEmbeddingAllowance,
  EditorLmEmbeddingGatewayError,
  estimateEmbeddingReservationTokens,
  parseEmbeddingRequest,
} from "../src/gateway/embeddingContract.js";

test("Stage 7 accepts only the fixed embedding model and chunk-only request shape", () => {
  const request = parseEmbeddingRequest({
    requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff",
    model: "text-embedding-3-large",
    chunks: ["First normalized chunk", "Second normalized chunk"],
  });

  assert.equal(request.model, "text-embedding-3-large");
  assert.equal(request.chunks.length, 2);
  assert.ok(request.estimatedTokens > 0);
});

test("Stage 7 permits an active free-beta allowance and rejects inactive or exhausted accounts", () => {
  const permitted = assessEmbeddingAllowance({
    accountStatus: "active",
    allowanceTokens: 10_000,
    usedTokens: 1_000,
    reservedTokens: 100,
  }, 500);
  assert.equal(permitted.remainingTokens, 8_400);

  assert.throws(
    () => assessEmbeddingAllowance({
      accountStatus: "invited",
      allowanceTokens: 10_000,
      usedTokens: 0,
      reservedTokens: 0,
    }, 500),
    (error: unknown) => error instanceof EditorLmEmbeddingGatewayError && error.code === "account_inactive",
  );
  assert.throws(
    () => assessEmbeddingAllowance({
      accountStatus: "active",
      allowanceTokens: 1_000,
      usedTokens: 800,
      reservedTokens: 100,
    }, 500),
    (error: unknown) => error instanceof EditorLmEmbeddingGatewayError && error.code === "allowance_exhausted",
  );
});

test("Stage 7 reserves a safe UTF-8 upper bound for multilingual chunks", () => {
  const chunks = ["English text", "טקסט בעברית"];
  const request = parseEmbeddingRequest({
    requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff",
    model: "text-embedding-3-large",
    chunks,
  });

  const expectedBytes = chunks.reduce((total, chunk) => total + new TextEncoder().encode(chunk).byteLength, 0);
  const expectedReservation = expectedBytes + (chunks.length * 8);
  assert.equal(request.estimatedTokens, expectedReservation);
  assert.equal(estimateEmbeddingReservationTokens(chunks), expectedReservation);
  assert.ok(request.estimatedTokens > Math.ceil(chunks.join("").length / 4));
});

test("Stage 7 adds bounded reservation padding for very short embedding inputs", () => {
  assert.equal(estimateEmbeddingReservationTokens(["a"]), 9);
  assert.equal(estimateEmbeddingReservationTokens(["a", "ב"]), 19);
});

test("Stage 7 rejects source identifiers, paths, arbitrary models, and unsafe batches", () => {
  assert.throws(
    () => parseEmbeddingRequest({
      requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff",
      model: "text-embedding-3-large",
      chunks: ["Chunk"],
      sourcePath: "sources/private-case.pdf",
    }),
    (error: unknown) => error instanceof EditorLmEmbeddingGatewayError && error.code === "invalid_request",
  );
  assert.throws(
    () => parseEmbeddingRequest({
      requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff",
      model: "text-embedding-3-small",
      chunks: ["Chunk"],
    }),
    /fixed EditorLM embedding model/,
  );
  assert.throws(
    () => parseEmbeddingRequest({
      requestId: "not-a-uuid",
      model: "text-embedding-3-large",
      chunks: [],
    }),
    /requestId must be a UUID/,
  );
});

test("Stage 8 permits only a bounded request-UUID recovery reference, not project metadata", () => {
  const request = parseEmbeddingRequest({
    requestId: "b6b12785-96b8-4ddd-82f4-019968ea8487",
    recoveryOfRequestId: "bf4a8763-f4f0-4c5c-b93b-f53570a4862b",
    model: "text-embedding-3-large",
    chunks: ["Approved recovery chunk"],
  });
  assert.equal(request.recoveryOfRequestId, "bf4a8763-f4f0-4c5c-b93b-f53570a4862b");
  assert.throws(() => parseEmbeddingRequest({
    requestId: "b6b12785-96b8-4ddd-82f4-019968ea8487",
    recoveryOfRequestId: "b6b12785-96b8-4ddd-82f4-019968ea8487",
    model: "text-embedding-3-large",
    chunks: ["Chunk"],
  }), /different UUID/);
});
