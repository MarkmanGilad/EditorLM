// Canonical runtime-independent contract, mechanically transpiled for Edge.
// Never maintain a second parser or accept a count supplied by the caller.
export const editorLmEmbeddingModel = "text-embedding-3-large" as const;
// Keep exact WASM counting within the hosted Edge CPU budget. The client sends
// the entire approved scope as more, smaller requests; no text is discarded.
export const maximumEmbeddingChunks = 16;
export const maximumEmbeddingInputTokens = 8_192;
export const maximumEmbeddingRequestTokens = 300_000;
export const maximumEmbeddingChunkCharacters = 8_000;
export const maximumEmbeddingRequestCharacters = 24_000;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface EmbeddingRequest {
  requestId: string;
  recoveryOfRequestId?: string;
  model: typeof editorLmEmbeddingModel;
  chunks: readonly string[];
  inputTokens: number;
}

export interface EmbeddingUsage {
  totalTokens: number | null;
  basis: "measured" | "unknown";
  chargedTokens: number;
  /** Exact microcredits from the account ledger; token counts remain usage measurements. */
  chargedCreditUnits?: string;
}

export function parseCreditUnits(value: unknown): string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(value)
    || BigInt(value) > 9223372036854775807n) throw new Error("Invalid credit units.");
  return value;
}

export function normalizeEmbeddingText(text: string): string {
  // Lone surrogates are valid JSON but not valid UTF-8. Never count different
  // text from what is ultimately transmitted to the provider.
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text)) {
    throw new Error("Embedding input contains invalid Unicode.");
  }
  return text.replace(/\r\n?/g, "\n").trim();
}

export function parseEmbeddingInput(value: unknown, countTokens: (text: string) => number): EmbeddingRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Embedding request must be an object.");
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some(key => !["requestId", "recoveryOfRequestId", "model", "chunks"].includes(key))) {
    throw new Error("Embedding requests may contain only requestId, recoveryOfRequestId, model, and chunks.");
  }
  if (typeof data.requestId !== "string" || !uuidPattern.test(data.requestId)) throw new Error("requestId must be a UUID.");
  const requestId = data.requestId.toLowerCase();
  if (data.recoveryOfRequestId !== undefined && (typeof data.recoveryOfRequestId !== "string"
    || !uuidPattern.test(data.recoveryOfRequestId) || data.recoveryOfRequestId.toLowerCase() === requestId)) {
    throw new Error("recoveryOfRequestId must be a different UUID when provided.");
  }
  if (data.model !== editorLmEmbeddingModel) throw new Error(`Only the fixed EditorLM embedding model ${editorLmEmbeddingModel} is allowed.`);
  if (!Array.isArray(data.chunks) || !data.chunks.length || data.chunks.length > maximumEmbeddingChunks) throw new Error("Invalid embedding chunk count.");
  const chunks = data.chunks.map((chunk: unknown) => {
    if (typeof chunk !== "string") throw new Error("Every embedding chunk must be text.");
    const normalized = normalizeEmbeddingText(chunk);
    if (!normalized || normalized.length > maximumEmbeddingChunkCharacters) throw new Error("Invalid embedding chunk length.");
    return normalized;
  });
  if (chunks.reduce((sum, chunk) => sum + chunk.length, 0) > maximumEmbeddingRequestCharacters) throw new Error("Embedding request is too large.");
  let inputTokens = 0;
  for (const chunk of chunks) {
    const count = countTokens(chunk);
    if (!Number.isSafeInteger(count) || count < 1 || count > maximumEmbeddingInputTokens) throw new Error("Embedding chunk exceeds the token limit.");
    inputTokens += count;
    if (inputTokens > maximumEmbeddingRequestTokens) throw new Error("Embedding request exceeds the token limit.");
  }
  return { requestId, recoveryOfRequestId: (data.recoveryOfRequestId as string | undefined)?.toLowerCase(), model: editorLmEmbeddingModel, chunks, inputTokens };
}
