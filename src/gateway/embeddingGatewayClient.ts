import { editorLmEmbeddingModel, parseEmbeddingRequest } from "./embeddingContract.js";

export interface EditorLmGatewaySessionProvider {
  getActiveAccessToken(): Promise<string>;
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
  usage: { totalTokens: number };
}

/**
 * The extension-side adapter for the one allowed hosted operation. It has no
 * project/source fields and does not retain chunks or vectors after returning.
 */
export class EditorLmEmbeddingGatewayClient {
  private readonly endpoint: string;
  private readonly fetchImplementation: typeof fetch;

  constructor(private readonly options: EditorLmEmbeddingGatewayClientOptions) {
    this.endpoint = `${options.gatewayUrl.replace(/\/$/, "")}/functions/v1/embedding-gateway`;
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  async embed(value: unknown): Promise<EditorLmEmbeddingGatewayResult> {
    const request = parseEmbeddingRequest(value);
    const accessToken = await this.options.sessionProvider.getActiveAccessToken();
    const response = await this.fetchImplementation(this.endpoint, {
      method: "POST",
      headers: {
        apikey: this.options.publishableKey,
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ requestId: request.requestId, model: request.model, chunks: request.chunks }),
    });
    const payload = await response.json().catch(() => ({})) as unknown;
    if (!response.ok) {
      throw new Error(`EditorLM embedding request failed (${response.status}: ${errorMessage(payload)}).`);
    }
    return parseEmbeddingResponse(payload, request.chunks.length);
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
  if (!Number.isSafeInteger(totalTokens) || typeof totalTokens !== "number" || totalTokens < 0) {
    throw new Error("EditorLM received invalid embedding usage.");
  }
  return {
    model: editorLmEmbeddingModel,
    embeddings: value.embeddings,
    usage: { totalTokens },
  };
}

function errorMessage(value: unknown): string {
  return isRecord(value) && typeof value.error === "string" ? value.error : "unknown error";
}

function isEmbedding(value: unknown): value is readonly number[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "number" && Number.isFinite(entry));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
