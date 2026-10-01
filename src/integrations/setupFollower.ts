import type { AgentHost } from "../capabilities/projectState.js";

export type FollowedState = { state: string; hosts: { host: AgentHost; ready: boolean; pending?: boolean }[] };
export type FollowResult = "completed" | "attention" | "handed-over" | "timeout";
export const activeSetupStates = ["downloading", "verifying", "applying", "awaiting_host_reload"];

/**
 * Finish a setup whose page was closed while it was running: run the one
 * automatic local check, then complete the agent hand-off or ask for
 * attention. A reopened setup page takes over its own observation.
 */
export async function followSetupInBackground(deps: {
  read: () => Promise<FollowedState>;
  verify: () => Promise<void>;
  panelOpen: () => boolean;
  onCompleted: (hosts: AgentHost[]) => Promise<void>;
  onAttention: (hosts?: AgentHost[]) => void;
  wait: (ms: number) => Promise<void>;
  intervalMs?: number;
  maxPolls?: number;
}): Promise<FollowResult> {
  let verified = false;
  for (let poll = 0; poll < (deps.maxPolls ?? 1200); poll++) {
    if (deps.panelOpen()) return "handed-over";
    let current: FollowedState;
    try { current = await deps.read(); }
    catch { await deps.wait(deps.intervalMs ?? 1500); continue; } // Transient status reads are retried.
    if (current.state === "completed") {
      await deps.onCompleted(current.hosts.filter(host => host.ready).map(host => host.host));
      return "completed";
    }
    if ((current.state === "awaiting_host_reload" || current.state === "failed" && current.hosts.some(host => host.pending)) && !verified) {
      verified = true;
      try { await deps.verify(); } catch { /* The next status read reports the outcome. */ }
      continue;
    }
    if (!activeSetupStates.includes(current.state) || current.state === "awaiting_host_reload") {
      deps.onAttention(current.hosts.filter(host => host.ready).map(host => host.host));
      return "attention";
    }
    await deps.wait(deps.intervalMs ?? 1500);
  }
  deps.onAttention();
  return "timeout";
}

/**
 * The automatic local check runs at most once per operation, whether the setup
 * page or the background follower reaches it first; the second caller awaits
 * the same run. An explicit "Check setup again" is a separate, user-initiated run.
 */
export function createOncePerOperation(): (operationId: string, run: () => Promise<void>) => Promise<void> {
  const runs = new Map<string, Promise<void>>();
  return (operationId, run) => {
    const existing = runs.get(operationId);
    if (existing) return existing;
    const started = Promise.resolve().then(run);
    runs.set(operationId, started);
    return started;
  };
}
