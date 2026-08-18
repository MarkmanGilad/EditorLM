import assert from "node:assert/strict";
import test from "node:test";

import {
  assessEmbeddingAllowance,
  EditorLmEmbeddingGatewayError,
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
