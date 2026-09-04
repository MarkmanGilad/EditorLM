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
      }), { status: 200, headers: { "Content-Type": "application/json" } });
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
    fetchImplementation: async () => new Response(JSON.stringify({ model: "text-embedding-3-large", embeddings: [["not-a-number"]], usage: { totalTokens: 1 } }), { status: 200, headers: { "Content-Type": "application/json" } }),
  });

  await assert.rejects(() => client.embed({ ...validRequest, sourcePath: "sources/private.pdf" }), /may contain only/);
  await assert.rejects(() => client.embed({ ...validRequest, chunks: ["Only one"] }), /invalid shape/);
});

test("Gateway surfaces only the safe server diagnostic on an unavailable embedding request", async () => {
  const client = new EditorLmEmbeddingGatewayClient({
    gatewayUrl: "https://editorlm.example",
    publishableKey: "public-key",
    sessionProvider: { getActiveAccessToken: async () => "session-token" },
    fetchImplementation: async () => new Response(JSON.stringify({
      error: "embedding_unavailable",
      diagnostic: { stage: "provider_request", providerStatus: 401, providerCode: "invalid_api_key", providerType: "invalid_request_error" },
    }), { status: 502 }),
  });

  await assert.rejects(
    () => client.embed(validRequest),
    /stage=provider_request, provider_status=401, provider_code=invalid_api_key, provider_type=invalid_request_error/,
  );
});

test("Stage 7 client refreshes and retries exactly once after an unauthorized gateway response", async () => {
  const refreshRequests: (boolean | undefined)[] = [];
  const authorizationHeaders: string[] = [];
  let attempt = 0;
  const client = new EditorLmEmbeddingGatewayClient({
    gatewayUrl: "https://editorlm.example",
    publishableKey: "public-key",
    sessionProvider: {
      getActiveAccessToken: async (forceRefresh) => {
        refreshRequests.push(forceRefresh);
        return forceRefresh ? "refreshed-token" : "initial-token";
      },
    },
    fetchImplementation: async (_url, init) => {
      authorizationHeaders.push((init?.headers as Record<string, string>).Authorization);
      attempt += 1;
      if (attempt === 1) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      return new Response(JSON.stringify({
        model: "text-embedding-3-large",
        embeddings: [[0.1, 0.2], [0.3, 0.4]],
        usage: { totalTokens: 12 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });

  await client.embed(validRequest);

  assert.deepEqual(refreshRequests, [undefined, true]);
  assert.deepEqual(authorizationHeaders, ["Bearer initial-token", "Bearer refreshed-token"]);
});
