import { existsSync } from "node:fs";
import { resolve } from "node:path";

// The VSIX ships this dependency separately; the development checkout has it
// in node_modules. Keep this resolution aligned with embeddingContract.ts.
let encoder: ReturnType<typeof import("@dqbd/tiktoken").get_encoding> | null | undefined;

/** Maximum output the host may receive from a managed MCP tool. */
export const FULL_RESPONSE_TOKEN_BUDGET = 9_500;
/** Static MCP envelope fields not represented by the serialized result. */
export const MCP_RESPONSE_KEYS_RESERVE = 64;

export function estimateResponseTokens(value: string): number {
  const byteEstimate = Math.ceil(Buffer.byteLength(value, "utf8") / 4);
  if (encoder === undefined) {
    const bundled = resolve(__dirname, "../../../resources/runtime-dependencies/tiktoken/tiktoken.cjs");
    try {
      const tokenizer = require(existsSync(bundled) ? bundled : "@dqbd/tiktoken") as typeof import("@dqbd/tiktoken");
      encoder = tokenizer.get_encoding("o200k_base");
    } catch { encoder = null; }
  }
  if (!encoder) return byteEstimate;
  return Math.max(encoder.encode_ordinary(value).length, byteEstimate);
}

/**
 * MCP returns JSON text inside a content block, so the result is serialized
 * once by the tool and once again by the transport envelope.
 */
export function responseFitsBudget(result: unknown): boolean {
  const displayed = JSON.stringify(JSON.stringify(result));
  return estimateResponseTokens(displayed) + MCP_RESPONSE_KEYS_RESERVE <= FULL_RESPONSE_TOKEN_BUDGET;
}
