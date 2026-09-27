import { agentHosts, isAgentHost } from "../core/agentHosts.js";
/** Navigation only: VS Code's native UI owns workspace enablement and reload. */
export async function openProjectAgentExtension(host: unknown, project: string | undefined,
  currentProject: string | undefined, open: (extensionId: string) => PromiseLike<unknown>): Promise<void> {
  if (!project || project !== currentProject) throw new Error("capability_local_folder_required");
  const extensionId = isAgentHost(host) ? agentHosts[host].extensionId : undefined;
  if (!extensionId) throw new Error("capability_request_invalid");
  await open(extensionId);
}
