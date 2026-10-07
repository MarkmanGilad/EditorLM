import { safeEmbeddingGatewayDiagnostic, type EmbeddingGatewayDiagnostic } from "../embedding/embeddingFailure.js";
import { trustedServiceUrl, transportOptions, boundedJson } from "./transportPolicy.js";
import { editorLmEmbeddingModel, parseEmbeddingRequest } from "./embeddingContract.js";
import type { EmbeddingUsage } from "./embeddingInput.js";

export interface EditorLmGatewaySessionProvider {
  getActiveAccessToken(forceRefresh?: boolean): Promise<string>;
}

export interface EditorLmEmbeddingGatewayClientOptions {
  gatewayUrl: string;
  publishableKey: string;
  sessionProvider: EditorLmGatewaySessionProvider;
  fetchImplementation?: typeof fetch;
}

export interface EditorLmEmbeddingGatewayResult {
  model: typeof editorLmEmbeddingModel;
  embeddings: readonly (readonly number[])[];
  usage: EmbeddingUsage;
}

export class EditorLmEmbeddingGatewayHttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly diagnostic: EmbeddingGatewayDiagnostic = {}) {
    super(message);
    this.name = "EditorLmEmbeddingGatewayHttpError";
  }
}

/**
 * The extension-side adapter for the one allowed hosted operation. It has no
 * project/source fields and does not retain chunks or vectors after returning.
 */
export class EditorLmEmbeddingGatewayClient {
  private readonly endpoint: string;
  private readonly fetchImplementation: typeof fetch;

  constructor(private readonly options: EditorLmEmbeddingGatewayClientOptions) {
    this.endpoint = `${trustedServiceUrl(options.gatewayUrl, "account", Boolean(options.fetchImplementation)).origin}/functions/v1/embedding-gateway`;
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  async embed(value: unknown): Promise<EditorLmEmbeddingGatewayResult> {
    const request = parseEmbeddingRequest(value);
    let accessToken = await this.options.sessionProvider.getActiveAccessToken();
    let response = await this.send(request, accessToken);
    if (response.status === 401) {
      await response.body?.cancel();
      accessToken = await this.options.sessionProvider.getActiveAccessToken(true);
      response = await this.send(request, accessToken);
    }
    const contentType = response.headers.get("content-type") ?? "";
    const payload = await boundedJson(response, 16 * 1024 * 1024).catch(error => { if (response.ok) throw error; return {}; }) as unknown;
    if (!response.ok) {
      const code = errorCode(payload);
      const diagnostic = safeEmbeddingGatewayDiagnostic(isRecord(payload) ? payload.diagnostic : undefined);
      const details = errorDiagnostic(diagnostic);
      throw new EditorLmEmbeddingGatewayHttpError(
        response.status,
        code,
        `EditorLM embedding request failed (${response.status}: ${code}${details ? `; ${details}` : ""}).`,
        diagnostic,
      );
    }
    if (!contentType.toLowerCase().startsWith("application/json")) throw new Error("EditorLM received an invalid embedding response type.");
    return parseEmbeddingResponse(payload, request.chunks.length);
  }

  private send(request: ReturnType<typeof parseEmbeddingRequest>, accessToken: string): Promise<Response> {
    return this.fetchImplementation(this.endpoint, {
      method: "POST", ...transportOptions(),
      headers: {
        apikey: this.options.publishableKey,
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requestId: request.requestId,
        model: request.model,
        chunks: request.chunks,
        ...(request.recoveryOfRequestId ? { recoveryOfRequestId: request.recoveryOfRequestId } : {}),
      }),
    });
  }
}

function parseEmbeddingResponse(value: unknown, expectedCount: number): EditorLmEmbeddingGatewayResult {
  if (!isRecord(value) || value.model !== editorLmEmbeddingModel || !Array.isArray(value.embeddings) || !isRecord(value.usage)) {
    throw new Error("EditorLM received an invalid embedding response.");
  }
  if (value.embeddings.length !== expectedCount || value.embeddings.some((embedding) => !isEmbedding(embedding))) {
    throw new Error("EditorLM received embeddings with an invalid shape.");
  }
  const totalTokens = value.usage.totalTokens;
  const basis = value.usage.basis;
  const chargedTokens = value.usage.chargedTokens;
  if (basis !== "measured" && basis !== "unknown"
    || basis === "unknown" && (totalTokens !== null || chargedTokens !== 0)
    || basis === "measured" && (typeof totalTokens !== "number" || !Number.isSafeInteger(totalTokens) || totalTokens < 0)
    || typeof chargedTokens !== "number" || !Number.isSafeInteger(chargedTokens) || chargedTokens < 0
    || typeof totalTokens === "number" && chargedTokens > totalTokens) {
    throw new Error("EditorLM received invalid embedding usage.");
  }
  return {
    model: editorLmEmbeddingModel,
    embeddings: value.embeddings,
    usage: { totalTokens: totalTokens as number | null, basis, chargedTokens },
  };
}

function errorCode(value: unknown): string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "gateway_error";
  const error = (value as Record<string, unknown>).error;
  return typeof error === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(error) ? error : "gateway_error";
}

function errorDiagnostic(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.stage !== "string") return undefined;
  const diagnostic = value;
  const details = [
    `stage=${diagnostic.stage}`,
    typeof diagnostic.providerStatus === "number" ? `provider_status=${diagnostic.providerStatus}` : undefined,
    typeof diagnostic.providerCode === "string" ? `provider_code=${diagnostic.providerCode}` : undefined,
    typeof diagnostic.providerType === "string" ? `provider_type=${diagnostic.providerType}` : undefined,
    typeof diagnostic.settlementCode === "string" ? `settlement_code=${diagnostic.settlementCode}` : undefined,
  ].filter((detail): detail is string => Boolean(detail));
  return details.join(", ");
}

function isEmbedding(value: unknown): value is readonly number[] {
  return Array.isArray(value) && value.length === 3072 && value.every((entry) => typeof entry === "number" && Number.isFinite(entry));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
