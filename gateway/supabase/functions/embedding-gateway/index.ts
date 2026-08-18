import { createClient } from "npm:@supabase/supabase-js@2";

const model = "text-embedding-3-large";
const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maxChunks = 128;
const maxCharactersPerChunk = 32_000;
const maxCharactersPerRequest = 500_000;

type EmbeddingRequest = { requestId: string; model: typeof model; chunks: string[]; estimatedTokens: number };
type OpenAiEmbeddingResponse = { data?: Array<{ embedding?: number[] }>; usage?: { total_tokens?: number } };

Deno.serve(async (request) => {
  if (request.method !== "POST") return response({ error: "method_not_allowed" }, 405);

  const authorization = request.headers.get("Authorization");
  if (!authorization) return response({ error: "unauthenticated" }, 401);

  const url = requiredEnvironment("SUPABASE_URL");
  const accountClient = createClient(url, publishableKey(), { global: { headers: { Authorization: authorization } } });
  const { data: userData, error: userError } = await accountClient.auth.getUser();
  if (userError || !userData.user) return response({ error: "unauthenticated" }, 401);

  let payload: EmbeddingRequest;
  try {
    payload = parseRequest(await request.json());
  } catch (error) {
    return response({ error: "invalid_request", message: messageOf(error) }, 400);
  }

  const { data: reservation, error: reservationError } = await accountClient.rpc("reserve_embedding_request", {
    p_request_id: payload.requestId,
    p_estimated_tokens: payload.estimatedTokens,
    p_chunk_count: payload.chunks.length,
  });
  if (reservationError) return response({ error: "account_or_allowance_unavailable" }, 403);
  if (reservation?.state === "completed") return response({ error: "request_already_completed" }, 409);

  try {
    const providerResponse = await fetch("https://api.openai.com/v1/embeddings", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${requiredEnvironment("OPENAI_API_KEY")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ model, input: payload.chunks }),
    });
    if (!providerResponse.ok) throw new Error("Embedding provider request failed.");

    const provider = await providerResponse.json() as OpenAiEmbeddingResponse;
    const embeddings = provider.data?.map((item) => item.embedding);
    if (!embeddings || embeddings.length !== payload.chunks.length || embeddings.some((item) => !Array.isArray(item))) {
      throw new Error("Embedding provider returned an invalid response.");
    }

    const actualTokens = provider.usage?.total_tokens ?? payload.estimatedTokens;
    const { error: completionError } = await accountClient.rpc("complete_embedding_request", {
      p_request_id: payload.requestId,
      p_actual_tokens: actualTokens,
    });
    if (completionError) throw new Error("Could not record embedding usage.");

    return response({ model, embeddings, usage: { totalTokens: actualTokens } });
  } catch {
    await accountClient.rpc("release_embedding_request", { p_request_id: payload.requestId });
    return response({ error: "embedding_unavailable" }, 502);
  }
});

function parseRequest(value: unknown): EmbeddingRequest {
  if (!isRecord(value) || Object.keys(value).some((key) => !["requestId", "model", "chunks"].includes(key))) {
    throw new Error("Request may contain only requestId, model, and chunks.");
  }
  if (typeof value.requestId !== "string" || !requestIdPattern.test(value.requestId)) throw new Error("requestId must be a UUID.");
  if (value.model !== model) throw new Error(`Only ${model} is available.`);
  if (!Array.isArray(value.chunks) || value.chunks.length === 0 || value.chunks.length > maxChunks) throw new Error("Invalid chunk count.");
  const chunks = value.chunks.map((chunk) => typeof chunk === "string" ? chunk.trim() : "");
  if (chunks.some((chunk) => !chunk || chunk.length > maxCharactersPerChunk)) throw new Error("Invalid chunk.");
  const characterCount = chunks.reduce((total, chunk) => total + chunk.length, 0);
  if (characterCount > maxCharactersPerRequest) throw new Error("Request is too large.");
  return { requestId: value.requestId, model, chunks, estimatedTokens: Math.max(1, Math.ceil(characterCount / 4)) };
}

function requiredEnvironment(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not configured.`);
  return value;
}

function publishableKey(): string {
  // Supabase currently injects new publishable keys as a JSON dictionary in
  // Edge Functions. SUPABASE_ANON_KEY remains a safe compatibility fallback
  // for older projects.
  const legacyKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (legacyKey) return legacyKey;
  const values = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
  if (!values) throw new Error("No Supabase publishable key is configured.");
  const key = (JSON.parse(values) as Record<string, unknown>).default;
  if (typeof key !== "string" || !key) throw new Error("No default Supabase publishable key is configured.");
  return key;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Invalid request.";
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
