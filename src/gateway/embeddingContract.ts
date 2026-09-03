import { existsSync } from "node:fs";
import { resolve } from "node:path";

// VSIX excludes node_modules; the standalone MCP runtime installs this same
// bundled dependency under its own node_modules instead.
const bundledTokenizer = resolve(__dirname, "../../../resources/runtime-dependencies/tiktoken/tiktoken.cjs");
const { get_encoding } = require(existsSync(bundledTokenizer) ? bundledTokenizer : "@dqbd/tiktoken") as typeof import("@dqbd/tiktoken");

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
  const encoder = get_encoding("cl100k_base");
  try {
    const tokenCount = chunks.reduce((total, chunk) => total + encoder.encode(chunk).length, 0);
    return Math.max(1, tokenCount + (chunks.length * reservationPaddingTokensPerChunk));
  } finally {
    encoder.free();
  }
}

function invalidRequest(message: string): EditorLmEmbeddingGatewayError {
  return new EditorLmEmbeddingGatewayError("invalid_request", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
