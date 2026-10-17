import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { acquireOwnedFileLock } from "./ownedFileLock.js";

export const localErrorLogPath = ".editorlm/.logs/errors.log";
export type LocalErrorLogResult = { saved: true; id: string; path: string } | { saved: false };
export interface LocalErrorContext {
  operation: string;
  phase: string;
  capture?: { maxBufferBytes: number; outputMayBeTruncated: boolean };
}

// Explicit fields only: never enumerate arbitrary request objects, argv or environment.
function errorDetails(error: unknown, seen = new Set<object>()): unknown {
  if (typeof error !== "object" || error === null) return { message: String(error) };
  if (seen.has(error)) return { message: "[circular error cause]" };
  seen.add(error);
  const value = error as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of ["name", "message", "stack", "code", "errno", "syscall", "signal", "killed", "stdout", "stderr"]) {
    const field = value[key];
    if (typeof field === "string" || typeof field === "number" || typeof field === "boolean" || field === null) result[key] = field;
    else if (Buffer.isBuffer(field)) result[key] = field.toString("utf8");
  }
  if (value.cause !== undefined) result.cause = errorDetails(value.cause, seen);
  return result;
}

async function rejectLinkedFile(file: string): Promise<void> {
  const stat = await fs.lstat(file).catch(error => { if (error.code !== "ENOENT") throw error; return undefined; });
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)) throw Error("unsafe_log_path");
}

/** Local append-only diagnostics. Failure to log must never replace the original failure. */
async function appendLocalError(projectRoot: string, context: LocalErrorContext, error: unknown): Promise<LocalErrorLogResult> {
  try {
    let directory = await fs.realpath(projectRoot);
    for (const part of [".editorlm", ".logs"]) {
      directory = path.join(directory, part);
      await fs.mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
      const stat = await fs.lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("unsafe_log_directory");
    }
    const file = path.join(directory, "errors.log"), lockPath = path.join(directory, "errors.lock");
    await rejectLinkedFile(lockPath);
    await rejectLinkedFile(`${lockPath}.recovery`);
    let lock: Awaited<ReturnType<typeof acquireOwnedFileLock>> | undefined;
    for (let attempt = 0; attempt < 80; attempt++) {
      try { lock = await acquireOwnedFileLock(lockPath, "append_local_error"); break; }
      catch (failure) {
        const contention = failure instanceof Error && (failure.message === "editorlm_registration_busy" || ["ENOENT", "EACCES", "EPERM"].includes((failure as NodeJS.ErrnoException).code ?? ""));
        if (!contention || attempt === 79) throw failure;
        await delay(25);
      }
    }
    if (!lock) return { saved: false };
    try {
      await rejectLinkedFile(file);
      const id = randomUUID();
      const record = { schemaVersion: 1, id, timestamp: new Date().toISOString(), pid: process.pid,
        operation: context.operation, phase: context.phase, ...(context.capture ? { capture: context.capture } : {}), error: errorDetails(error) };
      await fs.appendFile(file, JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
      return { saved: true, id, path: localErrorLogPath };
    } finally { await lock.release(); }
  } catch { return { saved: false }; }
}

// Serialize this process before taking the cross-process lock; simultaneous Windows
// opens/deletes of the same lock file can otherwise fail with sharing violations.
const pendingWrites = new Map<string, Promise<LocalErrorLogResult>>();
export async function writeLocalError(projectRoot: string, context: LocalErrorContext, error: unknown): Promise<LocalErrorLogResult> {
  let key = path.resolve(projectRoot);
  if (process.platform === "win32") key = key.toLowerCase();
  const previous = pendingWrites.get(key);
  const current = (previous ?? Promise.resolve()).then(() => appendLocalError(projectRoot, context, error));
  pendingWrites.set(key, current);
  try { return await current; }
  finally { if (pendingWrites.get(key) === current) pendingWrites.delete(key); }
}

export function localErrorLogNotice(result: LocalErrorLogResult): string {
  return result.saved ? ` Local diagnostic: ${result.path} (error ID ${result.id}).`
    : " The local error log could not be written; diagnostic details were not saved.";
}
