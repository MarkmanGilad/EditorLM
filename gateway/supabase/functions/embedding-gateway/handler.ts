import { editorLmEmbeddingModel, parseEmbeddingInput, parseCreditUnits } from "./generated/embeddingInput.js";
import { countTokens } from "./generated/tokenizer.js";
import { createIncidentNotifier } from "./incidentMail.ts";

type RecordValue = Record<string, unknown>;
type Environment = (name: string) => string | undefined;
type Dependencies = { env: Environment; fetch?: typeof fetch; log?: (entry: RecordValue) => void;
  background?: (task: Promise<void>) => void };
class Failure extends Error {
  constructor(readonly code: string, readonly status = 503) { super(code); }
}
const businessErrors = new Set(["account_inactive", "account_unverified", "account_not_found", "account_configuration_invalid",
  "embedding_request_conflict", "embedding_recovery_unavailable", "embedding_recovery_already_used", "embedding_attempt_stale"]);
const terminal = new Set(["completed", "anomaly"]);

export function createEmbeddingHandler(dependencies: Dependencies) {
  const transport = dependencies.fetch ?? fetch;
  const log = dependencies.log ?? ((entry: RecordValue) => console.error(JSON.stringify(entry)));
  const notify = createIncidentNotifier({ ...dependencies, log });
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return response({ error: "method_not_allowed" }, 405);
    let stage = "authentication";
    let requestId: string | undefined;
    let attempt: RecordValue | undefined;
    let rpc: ((name: string, args: RecordValue) => Promise<unknown>) | undefined;
    let providerStarted = false;
    let providerStatus: number | undefined;
    let incidentScope: RecordValue | undefined;
    try {
      const authorization = request.headers.get("Authorization");
      if (!authorization?.startsWith("Bearer ")) throw new Failure("unauthenticated", 401);
      const url = required(dependencies.env, "SUPABASE_URL").replace(/\/$/, "");
      if (new URL(url).protocol !== "https:") throw new Failure("service_configuration_invalid");
      const publishable = dependencies.env("SUPABASE_ANON_KEY") ?? defaultKey(dependencies.env, "SUPABASE_PUBLISHABLE_KEYS");
      const userHeaders = { apikey: publishable, Authorization: authorization, "Content-Type": "application/json" };
      const userResponse = await transport(`${url}/auth/v1/user`, { headers: userHeaders, redirect: "error", signal: AbortSignal.timeout(10_000) });
      if (!userResponse.ok) {
        await userResponse.body?.cancel();
        throw new Failure(userResponse.status === 401 || userResponse.status === 403 ? "unauthenticated" : "account_service_unavailable", userResponse.status === 401 || userResponse.status === 403 ? 401 : 503);
      }
      const user = record(await readJson(userResponse, 64_000));
      if (typeof user.id !== "string" || !user.email_confirmed_at) throw new Failure("account_unverified", 403);
      const userRpc = makeRpc(transport, url, userHeaders);
      const accounts = await userRpc("get_current_editorlm_account", {});
      const account = record(Array.isArray(accounts) ? accounts[0] : accounts);
      if (account.status !== "active") throw new Failure("account_inactive", 403);
      // The seven-field account RPC verifies id = auth.uid() and the current
      // Auth link. The identity comes from getUser(), never from request JSON.
      const accountId = user.id;
      stage = "input_validation";
      const payload = parseEmbeddingInput(await readJson(request, 4_000_000), countTokens);
      requestId = payload.requestId;
      stage = "provider_configuration";
      const openAiKey = required(dependencies.env, "OPENAI_API_KEY");
      const workerKey = required(dependencies.env, "SUPABASE_SERVICE_ROLE_KEY");
      rpc = makeRpc(transport, url, { apikey: workerKey, Authorization: `Bearer ${workerKey}`, "Content-Type": "application/json" });
      const scope = { p_account_id: accountId, p_request_id: payload.requestId };
      incidentScope = scope;
      stage = "reservation";
      const previous = record(await rpc("get_embedding_request_state", scope));
      const original = payload.recoveryOfRequestId
        ? record(await rpc("get_embedding_request_state", { ...scope, p_request_id: payload.recoveryOfRequestId })) : {};
      const activeKey = required(dependencies.env, "EDITORLM_INPUT_HMAC_ACTIVE_KEY");
      const keyId = previous.fingerprint_key_id ?? original.fingerprint_key_id ?? activeKey;
      const keyRing = record(JSON.parse(required(dependencies.env, "EDITORLM_INPUT_HMAC_KEYS")));
      if (typeof keyId !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(keyId) || typeof keyRing[keyId] !== "string"
        || !/^[a-fA-F0-9]{64}$/.test(keyRing[keyId] as string)) throw new Failure("service_configuration_invalid");
      const fingerprint = await fingerprintInput(keyRing[keyId] as string, accountId, payload.chunks);
      const reservation = record(await rpc("reserve_embedding_request", { ...scope, p_input_tokens: payload.inputTokens,
        p_chunk_count: payload.chunks.length, p_input_fingerprint: fingerprint, p_fingerprint_key_id: keyId,
        p_recovery_of_request_id: payload.recoveryOfRequestId ?? null }));
      if (reservation.error) {
        if (reservation.error === "entitlement_required") throw new Failure("entitlement_required", 403);
        const code = reservation.error === "rate_limited" ? "rate_limit_exceeded" : reservation.error === "allowance_exhausted" ? "allowance_exhausted" : "embedding_paused";
        throw new Failure(code, code === "rate_limit_exceeded" ? 429 : code === "allowance_exhausted" ? 402 : 503);
      }
      if (!reservation.should_execute) {
        const code = reservation.state === "completed" ? "request_already_completed"
          : reservation.state === "anomaly" ? "request_completed_without_charge" : "request_in_progress";
        throw new Failure(code, 409);
      }
      if (typeof reservation.attempt_id !== "string") throw new Failure("account_service_unavailable");
      attempt = { ...scope, p_attempt_id: reservation.attempt_id };
      const creditMode = Object.hasOwn(reservation, "remaining_credit_units");
      if (creditMode) parseCreditUnits(reservation.remaining_credit_units);
      stage = "dispatch";
      if (await rpc("begin_embedding_dispatch", attempt) !== true) throw new Failure("embedding_paused");
      providerStarted = true;
      stage = "provider_request";
      const providerResponse = await transport("https://api.openai.com/v1/embeddings", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000),
        headers: { Authorization: `Bearer ${openAiKey}`, "Content-Type": "application/json", "X-Client-Request-Id": payload.requestId },
        body: JSON.stringify({ model: editorLmEmbeddingModel, input: payload.chunks, encoding_format: "float" }),
      });
      providerStatus = providerResponse.status;
      if (!providerResponse.ok) {
        await providerResponse.body?.cancel();
        if ([400, 401, 403, 404, 413, 422, 429].includes(providerResponse.status)) {
          await rpc("reject_embedding_dispatch", { ...attempt, p_http_status: providerResponse.status });
        }
        throw new Failure("embedding_unavailable", 502);
      }
      stage = "provider_response";
      const provider = record(await readJson(providerResponse, 24 * 1024 * 1024));
      const embeddings = orderedVectors(provider, payload.chunks.length);
      const reported = record(provider.usage).total_tokens;
      const actual = typeof reported === "number" && Number.isSafeInteger(reported) && reported >= 0 && reported <= 2_147_483_647 ? reported : null;
      const basis = actual === null ? "unknown" : "measured";
      stage = "usage_settlement";
      let settled: RecordValue;
      try {
        settled = record(await rpc("complete_embedding_request", { ...attempt, p_actual_tokens: actual, p_usage_basis: basis, p_result_valid: embeddings !== null }));
      } catch {
        // A timeout may hide a committed debit. Query the same attempt; neither
        // re-dispatch nor release a possibly committed provider operation.
        settled = record(await rpc("get_embedding_request_state", scope));
        if (settled.attempt_id !== reservation.attempt_id || settled.actual_tokens !== actual || settled.usage_basis !== basis) throw new Failure("settlement_pending", 503);
      }
      if (!terminal.has(String(settled.state)) || !Number.isSafeInteger(settled.charged_tokens)) throw new Failure("settlement_pending");
      let chargedCreditUnits: string | undefined;
      if (creditMode) {
        try {
          chargedCreditUnits = parseCreditUnits(settled.charged_credit_units);
          if (settled.charged_tokens === 0 && chargedCreditUnits !== "0") throw new Error();
        } catch { throw new Failure("settlement_pending"); }
      } else if (Object.hasOwn(settled, "charged_credit_units")) {
        throw new Failure("settlement_pending");
      }
      if (!embeddings) throw new Failure("invalid_provider_response", 502);
      return response({ model: editorLmEmbeddingModel, embeddings,
        usage: { totalTokens: actual, basis, chargedTokens: settled.charged_tokens,
          ...(chargedCreditUnits === undefined ? {} : { chargedCreditUnits }) },
        ...(settled.state === "anomaly" ? { warning: "provider_usage_anomaly_no_charge" } : {}) });
    } catch (error) {
      if (attempt && rpc) {
        try {
          await rpc(providerStarted ? "mark_embedding_uncertain" : "release_embedding_request", attempt);
        } catch { log({ event: "embedding_gateway_reconciliation_required", requestId, stage }); }
      }
      // Do not log arbitrary exceptions, URLs, provider bodies, user text or keys.
      const failure = error instanceof Failure ? error : new Failure(stage === "input_validation" ? "invalid_request" : "embedding_unavailable", stage === "input_validation" ? 400 : 503);
      log({ event: "embedding_gateway_failure", requestId, stage, code: failure.code });
      const diagnostic = { stage, ...(providerStatus !== undefined ? { providerStatus } : {}) };
      return response({ error: failure.code, diagnostic }, failure.status);
    } finally {
      if (incidentScope && rpc) {
        // Settlement/reconciliation has already committed. The host retains this
        // bounded background attempt; tests await it without a hosted runtime.
        const pending = notify(incidentScope, rpc);
        if (dependencies.background) {
          try { dependencies.background(pending); } catch { await pending; }
        } else await pending;
      }
    }
  };
}

function makeRpc(transport: typeof fetch, url: string, headers: Record<string, string>) {
  return async (name: string, args: RecordValue): Promise<unknown> => {
    const result = await transport(`${url}/rest/v1/rpc/${name}`, { method: "POST", headers, body: JSON.stringify(args), redirect: "error", signal: AbortSignal.timeout(10_000) });
    const value = await readJson(result, 64_000);
    if (!result.ok) {
      const code = String(record(value).message);
      throw new Failure(businessErrors.has(code) ? code : "account_service_unavailable", businessErrors.has(code) ? 403 : 503);
    }
    return value;
  };
}

async function fingerprintInput(hex: string, accountId: string, chunks: readonly string[]): Promise<string> {
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(hex.match(/../g)!, byte => parseInt(byte, 16)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(JSON.stringify(["editorlm-embedding-v1", accountId, editorLmEmbeddingModel, chunks])));
  return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, "0")).join("");
}

function orderedVectors(provider: RecordValue, count: number): number[][] | null {
  if (provider.model !== editorLmEmbeddingModel || !Array.isArray(provider.data) || provider.data.length !== count) return null;
  const vectors: number[][] = new Array(count);
  for (const value of provider.data) {
    const item = record(value);
    if (typeof item.index !== "number" || !Number.isInteger(item.index) || item.index < 0 || item.index >= count || vectors[item.index]) return null;
    if (!Array.isArray(item.embedding) || item.embedding.length !== 3072 || item.embedding.some(value => typeof value !== "number" || !Number.isFinite(value))) return null;
    vectors[item.index] = item.embedding;
  }
  return vectors;
}

async function readJson(message: Request | Response, limit: number): Promise<unknown> {
  const length = Number(message.headers.get("Content-Length"));
  if (length > limit) { await message.body?.cancel(); throw new Error("Body too large"); }
  const reader = message.body?.getReader();
  if (!reader) throw new Error("Missing body");
  const pieces: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error("Body too large"); }
      pieces.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const piece of pieces) { bytes.set(piece, offset); offset += piece.byteLength; }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
function record(value: unknown): RecordValue { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as RecordValue : {}; }
function required(env: Environment, key: string): string { const value = env(key); if (!value) throw new Failure("service_configuration_invalid"); return value; }
function defaultKey(env: Environment, key: string): string { const value = record(JSON.parse(required(env, key))).default; if (typeof value !== "string" || !value) throw new Failure("service_configuration_invalid"); return value; }
function response(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }); }
