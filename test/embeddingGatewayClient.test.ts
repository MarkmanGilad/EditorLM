import assert from "node:assert/strict";
import test from "node:test";

import { EditorLmEmbeddingGatewayClient } from "../src/gateway/embeddingGatewayClient.js";

const validRequest = {
  requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff",
  model: "text-embedding-3-large",
  chunks: ["First normalized chunk", "Second normalized chunk"],
};

test("Stage 7 client sends only validated chunks to the fixed embedding endpoint", async () => {
  let requestedUrl = "";
  let requestedInit: RequestInit | undefined;
  const client = new EditorLmEmbeddingGatewayClient({
    gatewayUrl: "https://editorlm.example/",
    publishableKey: "public-key",
    sessionProvider: { getActiveAccessToken: async () => "session-token" },
    fetchImplementation: async (url, init) => {
      requestedUrl = String(url);
      requestedInit = init;
      return new Response(JSON.stringify({
        model: "text-embedding-3-large",
        embeddings: [[0.1, 0.2], [0.3, 0.4]],
        usage: { totalTokens: 12 },
      }), { status: 200 });
    },
  });

  const result = await client.embed(validRequest);

  assert.equal(requestedUrl, "https://editorlm.example/functions/v1/embedding-gateway");
  assert.equal(requestedInit?.headers && (requestedInit.headers as Record<string, string>).Authorization, "Bearer session-token");
  assert.deepEqual(JSON.parse(String(requestedInit?.body)), validRequest);
  assert.deepEqual(result.usage, { totalTokens: 12 });
});

test("Stage 7 client refuses malformed gateway output and local unsafe requests", async () => {
  const client = new EditorLmEmbeddingGatewayClient({
    gatewayUrl: "https://editorlm.example",
    publishableKey: "public-key",
    sessionProvider: { getActiveAccessToken: async () => "session-token" },
    fetchImplementation: async () => new Response(JSON.stringify({ model: "text-embedding-3-large", embeddings: [["not-a-number"]], usage: { totalTokens: 1 } }), { status: 200 }),
  });

  await assert.rejects(() => client.embed({ ...validRequest, sourcePath: "sources/private.pdf" }), /may contain only/);
  await assert.rejects(() => client.embed({ ...validRequest, chunks: ["Only one"] }), /invalid shape/);
});
