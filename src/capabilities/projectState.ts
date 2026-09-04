import * as fs from "node:fs/promises";
import { join } from "node:path";
import { isCapabilityId, requireContract, versionParts } from "./contracts.js";
import { atomicReplace } from "../shared/atomicReplace.js";

export type AgentHost = "codex" | "claude-code";
export interface ProjectCapabilities {
  schemaVersion: 1;
  hosts: AgentHost[];
  enabled: Record<string, { version: string; enabledAt: string; operationId?: string; skills?: { name: string; description: string }[] }>;
  pendingReload: boolean;
  lastOperationId?: string;
}
export const medicalCapabilityId = "medical.il-disability";
export function validateProjectCapabilities(value: unknown): ProjectCapabilities {
  const state = value as ProjectCapabilities;
  requireContract(state?.schemaVersion === 1, "capability_project_schema_unsupported");
  requireContract(Array.isArray(state.hosts) && (state.hosts.length > 0 || state.pendingReload === true) && state.hosts.length <= 2 &&
    state.hosts.every(host => host === "codex" || host === "claude-code") && new Set(state.hosts).size === state.hosts.length, "capability_provider_required");
  requireContract(state.enabled && typeof state.enabled === "object" && !Array.isArray(state.enabled));
  for (const [id, release] of Object.entries(state.enabled)) {
    requireContract(isCapabilityId(id));
    versionParts(release.version);
    requireContract(typeof release.enabledAt === "string" && Number.isFinite(Date.parse(release.enabledAt)));
    requireContract(release.operationId === undefined || /^[a-f0-9]{64}$/.test(release.operationId));
    if (release.skills) requireContract(Array.isArray(release.skills) && release.skills.every(skill => /^editorlm-[a-z0-9-]{1,54}$/.test(skill.name) && typeof skill.description === "string" && skill.description.length <= 2000));
  }
  requireContract(typeof state.pendingReload === "boolean");
  requireContract(state.lastOperationId === undefined || /^[a-f0-9]{64}$/.test(state.lastOperationId));
  return state;
}
export async function readProjectCapabilities(root: string): Promise<ProjectCapabilities> {
  const state = await readProjectCapabilitiesOptional(root);
  requireContract(state, "capability_project_not_configured");
  return state;
}
export async function readProjectCapabilitiesOptional(root: string): Promise<ProjectCapabilities | undefined> {
  try { return validateProjectCapabilities(JSON.parse(await fs.readFile(join(root, ".editorlm", "state", "capabilities.json"), "utf8"))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
export async function writeProjectCapabilities(root: string, state: ProjectCapabilities): Promise<void> {
  validateProjectCapabilities(state);
  const directory = join(root, ".editorlm", "state");
  await fs.mkdir(directory, { recursive: true });
  await atomicReplace(join(directory, "capabilities.json"), JSON.stringify(state, null, 2) + "\n");
}
export async function requireProjectCapability(root: string, id: string): Promise<{ version: string }> {
  const state = await readProjectCapabilities(root);
  requireContract(state.enabled[id], "capability_not_enabled");
  return state.enabled[id];
}
export function capabilityMapSection(state: ProjectCapabilities): string {
  return `\n<!-- editorlm-capabilities:start -->\n## Installed project capabilities\n\nHosts: ${state.hosts.join(", ")}.\nEnabled: ${Object.entries(state.enabled).map(([id, release]) => `${id}@${release.version}`).join(", ") || "core only"}.\nHost reload pending: ${state.pendingReload ? "yes" : "no"}.\nThis local record is not proof of current service entitlement.\n<!-- editorlm-capabilities:end -->\n`;
}
