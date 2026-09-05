import { AsyncLocalStorage } from "node:async_hooks";

export type ManagedReadOperation = "guidance" | "schedule";
export const MANAGED_READ_TIMEOUT_MS = 150_000;
export const MANAGED_READ_BRIDGE_TIMEOUT_MS = MANAGED_READ_TIMEOUT_MS + 5_000;

/** A non-billable managed read only; never an embedding/settlement error. */
export class ManagedServiceUnavailableError extends Error {
  readonly code: string;
  constructor(readonly operation: ManagedReadOperation) {
    super("EditorLM managed read is temporarily unavailable.");
    this.name = "ManagedServiceUnavailableError";
    this.code = operation === "schedule" ? "managed_schedule_unavailable" : "managed_guidance_unavailable";
  }
}

const scopes = new AsyncLocalStorage<{ signal: AbortSignal }>();

export function managedReadOperation(method: string | undefined): ManagedReadOperation | undefined {
  if (["get_skill", "get_project_workflow", "get_project_tool_guide"].includes(method ?? "")) return "guidance";
  if (["lookup_impairment_schedule", "extract_law_provision"].includes(method ?? "")) return "schedule";
  return undefined;
}

export function managedReadSignal(): AbortSignal | undefined {
  return scopes.getStore()?.signal;
}

/** Covers local preparation, authorization, refresh and body consumption together.
 * Async-local state isolates simultaneous calls, including cached capability clients.
 * Shared account-refresh ownership is not cancelled, but an expired caller cannot
 * issue another HTTP read when that refresh eventually finishes. */
export async function withManagedReadDeadline<T>(operation: ManagedReadOperation, action: () => Promise<T>,
  timeoutMs = MANAGED_READ_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const error = new ManagedServiceUnavailableError(operation);
  let timer: ReturnType<typeof setTimeout>;
  return scopes.run({ signal: controller.signal }, async () => {
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { controller.abort(error); reject(error); }, timeoutMs);
    });
    try {
      return await Promise.race([Promise.resolve().then(action).then(result => {
        controller.signal.throwIfAborted();
        return result;
      }), expired]);
    } finally {
      clearTimeout(timer!);
      // Also stop any late child work after a rejected or completed operation.
      controller.abort(error);
    }
  });
}
