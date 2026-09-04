import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { ClaudeMcpRegistration, removeClaudeMcpConfig, updateClaudeMcpConfig } from "./claudeMcpConfig.js";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";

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

// Never fall back to a non-atomic overwrite if rename fails.
async function write(path: string, content: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await fs.rename(temporary, path);
  } finally {
    await fs.unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; });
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
export async function persistClaudeMcpRegistration(projectRoot: string, registration?: ClaudeMcpRegistration): Promise<{ status: "awaiting-native-connection" | "removed" | "not-owned" }> {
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
      await write(receiptPath, JSON.stringify(receipt));
    }
    let next: string | undefined;
    let ownedHash: string | undefined;
    if (registration) {
      const updated = updateClaudeMcpConfig(original, registration, receipt.ownedHash);
      next = updated.content;
      ownedHash = updated.ownedHash;
    } else {
      if (!receipt.ownedHash) return { status: "not-owned" };
      next = original === undefined ? undefined : removeClaudeMcpConfig(original, receipt.ownedHash);
    }
    await write(receiptPath, JSON.stringify({ ...receipt, pending: { before: hash(original), after: hash(next), ownedHash } }));
    // Detect edits made while preparing the transaction; never adopt them as ours.
    if (await readOptional(configPath) !== original) throw new Error("claude_mcp_concurrent_edit");
    if (next !== undefined && next !== original) await write(configPath, next);
    await write(receiptPath, JSON.stringify({ schemaVersion: 1, ownedHash }));
    return { status: registration ? "awaiting-native-connection" : "removed" };
  } finally {
    await lock.release();
  }
}
