import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { EmbeddingUsage } from "../gateway/embeddingInput.js";
import { embeddingModel } from "./models.js";

/** Observation only. A recording failure must never turn a successful search into a failure. */
export async function recordQueryUsage(projectRoot: string, requestId: string, usage: EmbeddingUsage): Promise<boolean> {
  try {
    const dir = path.join(projectRoot, ".editorlm"), file = path.join(dir, "query-usage.jsonl");
    const directory = await fs.lstat(dir);
    if (!directory.isDirectory() || directory.isSymbolicLink()) return false;
    const existing = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) return false;
    const tokens = usage.basis === "measured" && Number.isSafeInteger(usage.totalTokens) && usage.totalTokens! >= 0 ? usage.totalTokens : null;
    // Use the original request ID even on recovery. Never record the query, vector, account or a price.
    const record = { type: "embedding-query-usage", request: createHash("sha256").update(requestId).digest("hex"),
      timestamp: new Date().toISOString(), model: embeddingModel, tokens };
    await fs.appendFile(file, JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
    return true;
  } catch { return false; }
}
