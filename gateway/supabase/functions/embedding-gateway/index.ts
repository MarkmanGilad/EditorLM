import { createClient } from "npm:@supabase/supabase-js@2";

const model = "text-embedding-3-large";
const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maxChunks = 128;
const maxCharactersPerChunk = 32_000;
const maxCharactersPerRequest = 500_000;
const reservationPaddingTokensPerChunk = 8;

type EmbeddingRequest = { requestId: string; recoveryOfRequestId?: string; model: typeof model; chunks: string[]; estimatedTokens: number };
type OpenAiEmbeddingResponse = { data?: Array<{ embedding?: number[] }>; usage?: { total_tokens?: number } };
type ReservationResult = { state?: "reserved" | "completed" | "released"; should_execute?: boolean };
type ProviderError = { error?: { code?: string | null; type?: string | null } };
type FailureStage = "provider_configuration" | "provider_request" | "provider_response" | "usage_settlement";

class GatewayFailure extends Error {
  constructor(
    readonly stage: FailureStage,
    readonly providerStatus?: number,
    readonly providerCode?: string,
    readonly providerType?: string,
    readonly settlementCode?: string,
  ) {
    super(stage);
  }
}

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

  const { error: rateLimitError } = await accountClient.rpc("consume_embedding_rate_limit", {});
  if (rateLimitError) return response({ error: "rate_limit_exceeded" }, 429);

  const reservationRpc = payload.recoveryOfRequestId ? "reserve_embedding_recovery" : "reserve_embedding_request";
  const reservationArguments = payload.recoveryOfRequestId ? {
    p_original_request_id: payload.recoveryOfRequestId,
    p_recovery_request_id: payload.requestId,
    p_estimated_tokens: payload.estimatedTokens,
    p_chunk_count: payload.chunks.length,
  } : {
    p_request_id: payload.requestId,
    p_estimated_tokens: payload.estimatedTokens,
    p_chunk_count: payload.chunks.length,
  };
  const { data: reservation, error: reservationError } = await accountClient.rpc(reservationRpc, reservationArguments);
  if (reservationError) return response({ error: "account_or_allowance_unavailable" }, 403);
  const reservationRow = (Array.isArray(reservation) ? reservation[0] : reservation) as ReservationResult | null;
  if (!reservationRow?.should_execute) {
    if (reservationRow?.state === "completed") return response({ error: "request_already_completed" }, 409);
    if (reservationRow?.state === "reserved") return response({ error: "request_in_progress" }, 409);
    return response({ error: "request_unavailable" }, 409);
  }

  let stage: FailureStage = "provider_configuration";
  try {
    const openAiKey = requiredEnvironment("OPENAI_API_KEY");
    stage = "provider_request";
    const providerResponse = await fetch("https://api.openai.com/v1/embeddings", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${openAiKey}`,
        "Content-Type": "application/json",
        "X-Client-Request-Id": payload.requestId,
      },
      body: JSON.stringify({ model, input: payload.chunks }),
    });
    if (!providerResponse.ok) {
      const providerError = await providerErrorDetails(providerResponse);
      throw new GatewayFailure("provider_request", providerResponse.status, providerError.code, providerError.type);
    }

    stage = "provider_response";
    const provider = await providerResponse.json() as OpenAiEmbeddingResponse;
    const embeddings = provider.data?.map((item) => item.embedding);
    if (!embeddings || embeddings.length !== payload.chunks.length || embeddings.some((item) => !Array.isArray(item))) {
      throw new GatewayFailure("provider_response");
    }

    const actualTokens = provider.usage?.total_tokens ?? payload.estimatedTokens;
    stage = "usage_settlement";
    const { error: completionError } = await accountClient.rpc("complete_embedding_request", {
      p_request_id: payload.requestId,
      p_actual_tokens: actualTokens,
    });
    if (completionError) throw new GatewayFailure("usage_settlement", undefined, undefined, undefined, completionError.code);

    return response({ model, embeddings, usage: { totalTokens: actualTokens } });
  } catch (error) {
    const failure = error instanceof GatewayFailure ? error : new GatewayFailure(stage);
    // Never log source chunks, authorization headers, provider response bodies, or keys.
    console.error(JSON.stringify({
      event: "embedding_gateway_failure",
      requestId: payload.requestId,
      stage: failure.stage,
      providerStatus: failure.providerStatus,
      providerCode: failure.providerCode,
      providerType: failure.providerType,
      settlementCode: failure.settlementCode,
    }));
    const { error: releaseError } = await accountClient.rpc("release_embedding_request", { p_request_id: payload.requestId });
    if (releaseError) console.error(JSON.stringify({
      event: "embedding_gateway_release_failure",
      requestId: payload.requestId,
      releaseCode: releaseError.code,
    }));
    return response({
      error: "embedding_unavailable",
      diagnostic: {
        stage: failure.stage,
        providerStatus: failure.providerStatus,
        providerCode: failure.providerCode,
        providerType: failure.providerType,
        settlementCode: failure.settlementCode,
      },
    }, 502);
  }
});

async function providerErrorDetails(providerResponse: Response): Promise<{ code?: string; type?: string }> {
  try {
    const provider = await providerResponse.json() as ProviderError;
    const code = typeof provider.error?.code === "string" ? provider.error.code : undefined;
    const type = typeof provider.error?.type === "string" ? provider.error.type : undefined;
    return { code, type };
  } catch {
    return {};
  }
}

function parseRequest(value: unknown): EmbeddingRequest {
  if (!isRecord(value) || Object.keys(value).some((key) => !["requestId", "recoveryOfRequestId", "model", "chunks"].includes(key))) {
    throw new Error("Request contains an unsupported field.");
  }
  if (typeof value.requestId !== "string" || !requestIdPattern.test(value.requestId)) throw new Error("requestId must be a UUID.");
  if (value.recoveryOfRequestId !== undefined
    && (typeof value.recoveryOfRequestId !== "string" || !requestIdPattern.test(value.recoveryOfRequestId)
      || value.recoveryOfRequestId === value.requestId)) throw new Error("recoveryOfRequestId must be a different UUID.");
  if (value.model !== model) throw new Error(`Only ${model} is available.`);
  if (!Array.isArray(value.chunks) || value.chunks.length === 0 || value.chunks.length > maxChunks) throw new Error("Invalid chunk count.");
  const chunks = value.chunks.map((chunk) => typeof chunk === "string" ? chunk.trim() : "");
  if (chunks.some((chunk) => !chunk || chunk.length > maxCharactersPerChunk)) throw new Error("Invalid chunk.");
  const characterCount = chunks.reduce((total, chunk) => total + chunk.length, 0);
  if (characterCount > maxCharactersPerRequest) throw new Error("Request is too large.");
  const encoder = new TextEncoder();
  const byteCount = chunks.reduce((total, chunk) => total + encoder.encode(chunk).byteLength, 0);
  const estimatedTokens = Math.max(1, byteCount + (chunks.length * reservationPaddingTokensPerChunk));
  return { requestId: value.requestId, recoveryOfRequestId: value.recoveryOfRequestId as string | undefined, model, chunks, estimatedTokens };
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
