import type { CapabilityService } from "./service.js";
import type { InstallationFailure } from "../shared/installationDiagnostics.js";

/** Optional connection diagnostics must never hide cancellation/progress. */
export async function readSetupProgress(service: Pick<CapabilityService, "dispatch" | "hostStatus">, id: string) {
  const current = await service.dispatch({ action: "status", operation_id: id }) as {
    state: string; error?: string; externalEffects?: string[]; failures?: InstallationFailure[];
  };
  let hosts: Awaited<ReturnType<CapabilityService["hostStatus"]>> = [];
  let hostError: unknown;
  if (["awaiting_host_reload", "completed", "failed"].includes(current.state)) {
    try { hosts = await service.hostStatus(id); }
    catch (error) { hostError = error; }
  }
  return { ...current, hosts, hostError };
}
