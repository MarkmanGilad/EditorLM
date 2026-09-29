import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { ClaudeMcpRegistration, hasClaudeMcpRegistration, removeClaudeMcpConfig, updateClaudeMcpConfig } from "./claudeMcpConfig.js";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";
import { atomicReplace } from "../shared/atomicReplace.js";
import { writeLocalError, localErrorLogNotice } from "../shared/localErrorLog.js";

interface Receipt {
  schemaVersion: 1;
  ownedHash?: string;
  pending?: { before: string; after: string; ownedHash?: string };
}

const hash = (value: string | undefined): string => createHash("sha256").update(value === undefined ? "absent" : `present:${value}`).digest("hex");

async function readOptional(path: string): Promise<string | undefined> {
  try {
    const stat = await fs.lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("claude_mcp_unsafe_file");
    return await fs.readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function parseReceipt(content: string | undefined): Receipt {
  if (content === undefined) return { schemaVersion: 1 };
  const value = JSON.parse(content) as Receipt;
  const validHash = (v: unknown): boolean => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  if (!value || value.schemaVersion !== 1 ||
      (value.ownedHash !== undefined && !validHash(value.ownedHash)) ||
      (value.pending !== undefined && (!value.pending || !validHash(value.pending.before) || !validHash(value.pending.after) ||
        (value.pending.ownedHash !== undefined && !validHash(value.pending.ownedHash))))) {
    throw new Error("claude_mcp_receipt_invalid");
  }
  return value;
}

/** Call only after explicit project/provider approval. This does not certify host connectivity. */
async function persistRegistration(projectRoot: string, registration?: ClaudeMcpRegistration): Promise<{ status: "awaiting-native-connection" | "removed" | "not-owned" }> {
  if (!isAbsolute(projectRoot)) throw new Error("claude_mcp_path_invalid");
  const state = join(projectRoot, ".editorlm", "state");
  // Refuse linked managed directories rather than writing through them.
  for (const directory of [projectRoot, join(projectRoot, ".editorlm"), state]) {
    await fs.mkdir(directory, { recursive: true });
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("claude_mcp_unsafe_directory");
  }
  const lockPath = join(state, "claude-mcp.lock");
  const lock = await acquireOwnedFileLock(lockPath, "claude-mcp-registration");
  try {
    const configPath = join(projectRoot, ".mcp.json");
    const receiptPath = join(state, "claude-mcp.json");
    const original = await readOptional(configPath);
    let receipt = parseReceipt(await readOptional(receiptPath));
    if (receipt.pending) {
      const current = hash(original);
      if (current === receipt.pending.after) receipt = { schemaVersion: 1, ownedHash: receipt.pending.ownedHash };
      else if (current === receipt.pending.before) receipt = { schemaVersion: 1, ownedHash: receipt.ownedHash };
      else throw new Error("claude_mcp_recovery_conflict");
      await atomicReplace(receiptPath, JSON.stringify(receipt));
    }
    let next: string | undefined;
    let ownedHash: string | undefined;
    if (registration) {
      const updated = updateClaudeMcpConfig(original, registration, receipt.ownedHash);
      next = updated.content;
      ownedHash = updated.ownedHash;
    } else {
      // An interrupted setup may have tracked its cleanup intent before writing
      // any MCP entry. Likewise, a previous cleanup may already have removed it.
      // Preserve a present unowned entry, but do not block recovery on absence.
      if (!receipt.ownedHash) return { status: hasClaudeMcpRegistration(original) ? "not-owned" : "removed" };
      next = original === undefined ? undefined : removeClaudeMcpConfig(original, receipt.ownedHash);
    }
    // A reload with unchanged owned registration needs no receipt/config replacement.
    if (next === original && ownedHash === receipt.ownedHash) {
      return { status: registration ? "awaiting-native-connection" : "removed" };
    }
    await atomicReplace(receiptPath, JSON.stringify({ ...receipt, pending: { before: hash(original), after: hash(next), ownedHash } }));
    // Detect edits made while preparing the transaction; never adopt them as ours.
    if (await readOptional(configPath) !== original) throw new Error("claude_mcp_concurrent_edit");
    if (next !== undefined && next !== original) await atomicReplace(configPath, next);
    await atomicReplace(receiptPath, JSON.stringify({ schemaVersion: 1, ownedHash }));
    return { status: registration ? "awaiting-native-connection" : "removed" };
  } finally {
    await lock.release();
  }
}


export async function persistClaudeMcpRegistration(projectRoot: string, registration?: ClaudeMcpRegistration): Promise<{ status: "awaiting-native-connection" | "removed" | "not-owned" }> {
  if (!isAbsolute(projectRoot)) throw new Error("claude_mcp_path_invalid");
  try { return await persistRegistration(projectRoot, registration); }
  catch (error) {
    const diagnostic = await writeLocalError(projectRoot, { operation: "claude_mcp_registration", phase: "persist_registration" }, error);
    const failure = new Error(`Claude Code registration: ${error instanceof Error ? error.message : String(error)}${localErrorLogNotice(diagnostic)}`, { cause: error });
    if (typeof error === "object" && error !== null && "code" in error) Object.assign(failure, { code: error.code });
    throw failure;
  }
}
