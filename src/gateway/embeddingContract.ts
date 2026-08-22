export const editorLmEmbeddingModel = "text-embedding-3-large" as const;

const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maximumChunksPerRequest = 128;
const maximumCharactersPerChunk = 32_000;
const maximumCharactersPerRequest = 500_000;
const reservationPaddingTokensPerChunk = 8;

export interface EmbeddingRequest {
  requestId: string;
  recoveryOfRequestId?: string;
  model: typeof editorLmEmbeddingModel;
  chunks: readonly string[];
  estimatedTokens: number;
}

export class EditorLmEmbeddingGatewayError extends Error {
  constructor(
    readonly code: "invalid_request" | "account_inactive" | "allowance_exhausted" | "upstream_failure",
    message: string,
  ) {
    super(message);
    this.name = "EditorLmEmbeddingGatewayError";
  }
}

export interface EmbeddingAllowance {
  accountStatus: "invited" | "active" | "suspended" | "deleted";
  allowanceTokens: number;
  usedTokens: number;
  reservedTokens: number;
}

export interface EmbeddingAllowanceDecision {
  remainingTokens: number;
}

/** Pure policy shared by gateway adapters; it never sees source metadata. */
export function assessEmbeddingAllowance(
  allowance: EmbeddingAllowance,
  estimatedTokens: number,
): EmbeddingAllowanceDecision {
  if (allowance.accountStatus !== "active") {
    throw new EditorLmEmbeddingGatewayError("account_inactive", "This EditorLM account is not active.");
  }
  if (!Number.isSafeInteger(estimatedTokens) || estimatedTokens < 1) {
    throw invalidRequest("estimatedTokens must be a positive integer.");
  }
  const available = allowance.allowanceTokens - allowance.usedTokens - allowance.reservedTokens;
  if (available < estimatedTokens) {
    throw new EditorLmEmbeddingGatewayError("allowance_exhausted", "The EditorLM embedding allowance is exhausted.");
  }
  return { remainingTokens: available - estimatedTokens };
}

/**
 * Parse the intentionally narrow gateway request. The request has no project,
 * source, summary, path, or agent fields: only user-approved normalized chunks.
 */
export function parseEmbeddingRequest(value: unknown): EmbeddingRequest {
  if (!isRecord(value)) {
    throw invalidRequest("Embedding request must be an object.");
  }
  const allowedKeys = new Set(["requestId", "recoveryOfRequestId", "model", "chunks"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    throw invalidRequest("Embedding requests may contain only requestId, model, and chunks.");
  }
  if (typeof value.requestId !== "string" || !requestIdPattern.test(value.requestId)) {
    throw invalidRequest("requestId must be a UUID.");
  }
  if (value.recoveryOfRequestId !== undefined
    && (typeof value.recoveryOfRequestId !== "string" || !requestIdPattern.test(value.recoveryOfRequestId)
      || value.recoveryOfRequestId === value.requestId)) {
    throw invalidRequest("recoveryOfRequestId must be a different UUID when provided.");
  }
  if (value.model !== editorLmEmbeddingModel) {
    throw invalidRequest(`Only the fixed EditorLM embedding model ${editorLmEmbeddingModel} is allowed.`);
  }
  if (!Array.isArray(value.chunks) || value.chunks.length === 0 || value.chunks.length > maximumChunksPerRequest) {
    throw invalidRequest(`chunks must contain between 1 and ${maximumChunksPerRequest} items.`);
  }
  if (value.chunks.some((chunk) => typeof chunk !== "string" || chunk.trim().length === 0)) {
    throw invalidRequest("Every chunk must be non-empty normalized text.");
  }
  const chunks = value.chunks.map((chunk) => chunk.trim());
  if (chunks.some((chunk) => chunk.length > maximumCharactersPerChunk)) {
    throw invalidRequest(`Each chunk must contain at most ${maximumCharactersPerChunk} characters.`);
  }
  const characterCount = chunks.reduce((total, chunk) => total + chunk.length, 0);
  if (characterCount > maximumCharactersPerRequest) {
    throw invalidRequest(`An embedding request must contain at most ${maximumCharactersPerRequest} characters.`);
  }
  return {
    requestId: value.requestId,
    recoveryOfRequestId: value.recoveryOfRequestId as string | undefined,
    model: editorLmEmbeddingModel,
    chunks,
    // Reserve the full UTF-8 byte count plus bounded per-input padding. The
    // byte count is conservative for multilingual text, including Hebrew, and
    // padding protects settlement if provider accounting adds input overhead.
    estimatedTokens: estimateEmbeddingReservationTokens(chunks),
  };
}

export function estimateEmbeddingReservationTokens(chunks: readonly string[]): number {
  const encoder = new TextEncoder();
  const byteCount = chunks.reduce((total, chunk) => total + encoder.encode(chunk).byteLength, 0);
  return Math.max(1, byteCount + (chunks.length * reservationPaddingTokensPerChunk));
}

function invalidRequest(message: string): EditorLmEmbeddingGatewayError {
  return new EditorLmEmbeddingGatewayError("invalid_request", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
