import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { normalizeEmbeddingText, parseEmbeddingInput, type EmbeddingRequest } from "./embeddingInput.js";
export { editorLmEmbeddingModel, maximumEmbeddingInputTokens } from "./embeddingInput.js";
export type { EmbeddingRequest } from "./embeddingInput.js";

// VSIX excludes node_modules; the standalone MCP runtime installs this same
// bundled dependency under its own node_modules instead.
let encoder: ReturnType<typeof import("@dqbd/tiktoken").get_encoding> | undefined;

export class EditorLmEmbeddingGatewayError extends Error {
  constructor(readonly code: "invalid_request" | "account_inactive" | "allowance_exhausted" | "upstream_failure", message: string) {
    super(message);
    this.name = "EditorLmEmbeddingGatewayError";
  }
}

export function countEmbeddingInputTokens(chunks: readonly string[]): number {
  if (!encoder) {
    const bundled = resolve(__dirname, "../../../resources/runtime-dependencies/tiktoken/tiktoken.cjs");
    const tokenizer = require(existsSync(bundled) ? bundled : "@dqbd/tiktoken") as typeof import("@dqbd/tiktoken");
    encoder = tokenizer.get_encoding("cl100k_base");
  }
  // Special-token spellings in documents are ordinary text, not control tokens.
  // No byte estimate, percentage margin or per-chunk padding.
  return chunks.reduce((sum, chunk) => sum + encoder!.encode_ordinary(normalizeEmbeddingText(chunk)).length, 0);
}

export function parseEmbeddingRequest(value: unknown): EmbeddingRequest {
  try {
    return parseEmbeddingInput(value, text => countEmbeddingInputTokens([text]));
  } catch (error) {
    throw new EditorLmEmbeddingGatewayError("invalid_request", error instanceof Error ? error.message : "Invalid embedding request.");
  }
}
