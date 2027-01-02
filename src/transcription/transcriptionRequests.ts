import { randomUUID, createHash } from "node:crypto";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";
import type { TranscriptionProviderId } from "./transcriptModel.js";

type Reply = Record<string, unknown>;
export interface TranscriptionRequestScope {
  projectRoot: string;
  sourcePath: string;
  sourceId: string;
  mediaSha256: string;
  provider: TranscriptionProviderId;
  purpose: "active" | "comparison";
  language?: string;
}

export interface TranscriptionHooks {
  accountRevision?: () => number;
  requestConsent?: (request: Pick<TranscriptionRequestScope, "projectRoot" | "sourcePath" | "sourceId" | "mediaSha256" | "provider">
    & { signal: AbortSignal; authorized?: () => Promise<boolean> }) => Promise<boolean>;
}

export interface RequestControl {
  signal?: AbortSignal;
  authorized?: () => Promise<boolean>;
  resumeId?: unknown;
  cancel?: unknown;
}

/** One decision per logical request, including all later job polls. */
export interface RequestDecisions {
  askedForConsent?: boolean;
  approvedQuote?: string;
  /** Polls resume the same request. Only a fresh request may retry rejected audio. */
  rejectedAudio: Set<number>;
}

interface Operation extends RequestDecisions {
  id: string;
  scope: string;
  key: string;
  pendingIssued?: boolean;
  controller: AbortController;
  revision?: number;
  promise?: Promise<Reply>;
  finished?: Reply;
  retire?: NodeJS.Timeout;
}

// One owner per recording. The id only joins an existing request, never authorizes a new one.
const operations = new Map<string, Operation>();
const cancelled = () => ({ status: "cancelled", complete: false });
const failed = (code: string) => ({ status: "failed", code, complete: false });
const retentionMs = 10 * 60_000;
const maxRetryWaitMs = 60 * 60_000; // The service caps Retry-After at one hour.
function replyLifetime(result: Reply): number {
  const wait = result.status === "pending" ? Date.parse(String(result.retryAt)) - Date.now() : 0;
  // Keep the normal retrieval window after the earliest permitted poll. Never schedule a poll here.
  return retentionMs + (Number.isFinite(wait) ? Math.min(maxRetryWaitMs, Math.max(0, wait)) : 0);
}
// A fresh operation may acquire the recording while a detached failure still awaits its original poll.
// Only retain a closed result for the matching handle, never the exception or a provider response.
const failures = new Map<string, { slot: string; key: string; revision?: number; timer: NodeJS.Timeout }>();
function forgetFailure(id: string) {
  clearTimeout(failures.get(id)?.timer);
  failures.delete(id);
}
const requestWindowMs = 8_000;
let generation = 0;

// A second editor window has a different in-memory queue. Fence even a direct promotion
// there, without holding the shared registry lock over a network or user interaction.
export async function withRecordingLock<T>(source: Pick<TranscriptionRequestScope, "projectRoot" | "sourcePath">, action: () => Promise<T>) {
  const directory = path.join(source.projectRoot, ".editorlm", "state");
  await fs.mkdir(directory, { recursive: true });
  const key = createHash("sha256").update(source.sourcePath.toLowerCase()).digest("hex");
  const lock = await acquireOwnedFileLock(path.join(directory, "transcribe-" + key + ".lock"), "transcribe").catch(error => {
    if (error.message !== "editorlm_registration_busy") throw error;
    return undefined;
  });
  if (!lock) return { status: "transcription_busy", complete: false };
  try { return await action(); } finally { await lock.release(); }
}

export function pinTranscriptionAccess(hooks: TranscriptionHooks, control: RequestControl) {
  const revision = hooks.accountRevision?.();
  const start = generation;
  return async () => (!control.authorized || await control.authorized()) && generation === start
    && !control.signal?.aborted && hooks.accountRevision?.() === revision;
}

function clear(slot: string, op: Operation) {
  if (operations.get(slot) === op) operations.delete(slot);
  clearTimeout(op.retire);
}

export function cancelPendingTranscriptions(): void {
  generation++;
  for (const id of failures.keys()) forgetFailure(id);
  for (const [slot, op] of operations) {
    clear(slot, op);
    op.controller.abort();
  }
}

export async function runTranscriptionRequest(request: TranscriptionRequestScope, confirmed: boolean,
  control: RequestControl, hooks: TranscriptionHooks, action: (signal: AbortSignal, check: () => Promise<void>, decisions: RequestDecisions) => Promise<Reply>): Promise<Reply> {
  const slot = path.resolve(request.projectRoot, request.sourcePath);
  const scope = JSON.stringify([request.sourceId, request.mediaSha256, request.provider]);
  const key = JSON.stringify([scope, request.purpose, request.language, confirmed]);
  const revision = hooks.accountRevision?.();
  if (control.resumeId !== undefined || control.cancel !== undefined) {
    if (typeof control.resumeId !== "string" || (control.cancel !== undefined && control.cancel !== true))
      return failed("transcription_request_invalid");
    if ((control.authorized && !await control.authorized().catch(() => false)) || control.signal?.aborted
        || hooks.accountRevision?.() !== revision) return failed("transcription_request_not_found");
    const failure = failures.get(control.resumeId);
    if (failure && failure.revision === revision && failure.slot === slot && failure.key === key) {
      forgetFailure(control.resumeId);
      return failed("transcription_failed");
    }
  }
  let op = operations.get(slot);
  if (op && op.revision !== revision) {
    clear(slot, op);
    op.controller.abort();
    op = undefined;
  }
  if (control.signal?.aborted) return cancelled();
  if (control.resumeId !== undefined) {
    if (!op || op.id !== control.resumeId || op.scope !== scope) return failed("transcription_request_not_found");
    // Stopping a live request only needs its handle, account, source and provider. Continuing it
    // requires the original language, purpose and comparison decision as well.
    if (control.cancel === true) {
      if (op.finished && op.finished.status !== "pending") return failed("transcription_request_finished");
      op.controller.abort();
      clear(slot, op);
      return cancelled();
    }
    if (op.key !== key) return failed("transcription_request_mismatch");
  }
  if (op && op.key !== key) {
    if (!op.finished || op.finished.status === "pending") return { status: "transcription_busy", complete: false };
    clear(slot, op);
    op = undefined;
  }
  if (!op) {
    op = { scope, key, rejectedAudio: new Set(), id: randomUUID(), controller: new AbortController(), revision };
    operations.set(slot, op);
  }
  const current = op;
  const abort = () => current.controller.abort();
  const signal = current.controller.signal;
  control.signal?.addEventListener("abort", abort, { once: true });
  const check = async () => {
    signal.throwIfAborted();
    if ((control.authorized && !await control.authorized().catch(() => false)) || hooks.accountRevision?.() !== revision) abort();
    signal.throwIfAborted();
  };
  // Deferred gateway jobs only advance on an explicit poll after retryAt. Concurrent polls share one advance.
  if (!current.promise
      || current.finished?.status === "pending" && Date.parse(String(current.finished.retryAt)) <= Date.now()) {
    clearTimeout(current.retire);
    current.finished = undefined;
    current.promise = Promise.resolve().then(async () => {
      await check();
      return withRecordingLock(request, () => action(signal, check, current));
    }).catch(error => {
      if (signal.aborted) return cancelled();
      if (!current.pendingIssued) throw error;
      const timer = setTimeout(() => forgetFailure(current.id), retentionMs).unref();
      failures.set(current.id, { slot, key, revision, timer });
      clear(slot, current);
      return failed("transcription_failed");
    });
    // Observe both branches even if the foreground call has already returned pending.
    current.promise.then(result => {
      current.finished = result;
      if (operations.get(slot) === current) current.retire = setTimeout(() => clear(slot, current), replyLifetime(result)).unref();
    }, () => clear(slot, current));
  }
  let timer: NodeJS.Timeout | undefined;
  let onAbort: () => void = () => {};
  try {
    const reply = await Promise.race([current.promise, new Promise<Reply>(resolve => {
      onAbort = () => resolve(cancelled());
      signal.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => resolve({ status: "pending", retryAt: new Date(Date.now() + 2_000).toISOString() }), requestWindowMs);
    })]);
    if (signal.aborted || hooks.accountRevision?.() !== revision) {
      abort();
      clear(slot, current);
      return cancelled();
    }
    if (reply.status !== "pending") {
      forgetFailure(current.id);
      clear(slot, current);
      return reply;
    }
    current.pendingIssued = true;
    return { ...reply, provider: request.provider, complete: false, resumeId: current.id };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    control.signal?.removeEventListener("abort", abort);
  }
}
