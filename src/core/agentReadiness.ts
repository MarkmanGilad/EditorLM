import { isAgentHost, type AgentHost } from "./agentHosts.js";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { atomicReplace } from "../shared/atomicReplace.js";

type Host = AgentHost;
interface Observation { skillLoadedAt: string; name: string; operationId: string }
function filename(root: string, project: string, host: Host): string {
  if (!isAgentHost(host)) throw Error("capability_host_invalid");
  return join(root, createHash("sha256").update(project).digest("hex"), `${host}.json`);
}
export async function readAgentReadiness(root: string, project: string, host: Host): Promise<Observation | undefined> {
  try {
    const value = JSON.parse(await fs.readFile(filename(root, project, host), "utf8"));
    if (!value || typeof value.name !== "string" || typeof value.operationId !== "string" || !value.operationId || !Number.isFinite(Date.parse(value.skillLoadedAt))) return undefined;
    return value;
  } catch { return undefined; }
}
export async function recordAgentReadiness(root: string, project: string, host: Host, name: string, operationId: string): Promise<void> {
  if (!operationId) throw Error("capability_operation_invalid");
  const directory = join(root, createHash("sha256").update(project).digest("hex"));
  await fs.mkdir(directory, { recursive: true });
  // Independent files prevent simultaneous hosts from overwriting one another.
  await atomicReplace(filename(root, project, host), JSON.stringify({ skillLoadedAt: new Date().toISOString(), name, operationId }));
}
