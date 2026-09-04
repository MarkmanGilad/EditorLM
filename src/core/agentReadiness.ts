import * as fs from "node:fs/promises";
import { join } from "node:path";
import { atomicReplace } from "../shared/atomicReplace.js";

type Host = "codex" | "claude-code";
interface Observation { skillLoadedAt: string; name: string }
function filename(project: string, host: Host): string {
  if (host !== "codex" && host !== "claude-code") throw Error("capability_host_invalid");
  return join(project, ".editorlm", "state", `agent-readiness-${host}.json`);
}
export async function readAgentReadiness(project: string, host: Host): Promise<Observation | undefined> {
  try {
    const value = JSON.parse(await fs.readFile(filename(project, host), "utf8"));
    if (!value || typeof value.name !== "string" || !Number.isFinite(Date.parse(value.skillLoadedAt))) throw Error("agent_readiness_invalid");
    return value;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
export async function recordAgentReadiness(project: string, host: Host, name: string): Promise<void> {
  const directory = join(project, ".editorlm", "state");
  await fs.mkdir(directory, { recursive: true });
  // Independent files prevent simultaneous hosts from overwriting one another.
  await atomicReplace(filename(project, host), JSON.stringify({ skillLoadedAt: new Date().toISOString(), name }));
}
