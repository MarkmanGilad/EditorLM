import { registerClaudeGuidance, removeOwnedClaudeEnvelopes } from "./claudeGuidanceRegistration.js";
import { removeOwnedCopilotImageTransport } from "./copilotImageCleanup.js";
import { copilotAgentHost } from "../core/agentHosts.js";
import { isAgentHost, unhandledAgentHost, type AgentHost } from "../core/agentHosts.js";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, isAbsolute, join, resolve } from "node:path";
import { editorLmApplicationDataRoot } from "../core/usageConsent.js";
import { atomicReplace } from "../shared/atomicReplace.js";
import { updateOwnedCodexRegistration } from "./codexMcpOwnership.js";
import { persistClaudeMcpRegistration } from "./claudeMcpRegistration.js";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";

export interface RegistrationEntry {
  host: AgentHost;
  owner: string;
  extensionPath: string;
  project: string;
  configPath?: string;
  installationId?: string;
}
interface Inventory { schemaVersion: 2; entries: Record<string, RegistrationEntry> }
export function registrationInventoryRoot(): string {
  return join(editorLmApplicationDataRoot(), "EditorLM", "state", "registrations");
}
const identity = (entry: Pick<RegistrationEntry, "host" | "owner">) => createHash("sha256").update(JSON.stringify([entry.host, entry.owner])).digest("hex");
const installationId = (root: string, extensionPath: string) => createHash("sha256")
  .update(JSON.stringify([resolve(root), basename(resolve(extensionPath)).replace(/-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u, "").toLowerCase()])).digest("hex");
function validate(entry: RegistrationEntry, stored = true): void {
  if (!entry || !isAgentHost(entry.host) || typeof entry.owner !== "string" || !entry.owner || entry.owner.length > 16384 ||
      typeof entry.extensionPath !== "string" || !isAbsolute(entry.extensionPath) || typeof entry.project !== "string" || !isAbsolute(entry.project) ||
      stored && (typeof entry.installationId !== "string" || !/^[a-f0-9]{64}$/.test(entry.installationId)) ||
      entry.host === "codex" && (typeof entry.configPath !== "string" || !isAbsolute(entry.configPath))) throw Error("registration_inventory_invalid");
}
async function load(root: string): Promise<Inventory> {
  try {
    const file = join(root, "inventory.json");
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error("registration_inventory_unsafe");
    const value = JSON.parse(await fs.readFile(file, "utf8")) as { schemaVersion: number; entries: Record<string, RegistrationEntry> };
    if (![1, 2].includes(value?.schemaVersion) || !value.entries || typeof value.entries !== "object" || Array.isArray(value.entries)) throw Error("registration_inventory_invalid");
    // 1.4.0 stored the same ownership identities without installationId. Validate
    // every legacy entry before deriving the added field. Reads stay read-only;
    // the next successful inventory save persists v2 without dropping any lease.
    for (const [id, entry] of Object.entries(value.entries)) {
      validate(entry, value.schemaVersion === 2);
      if (identity(entry) !== id) throw Error("registration_inventory_invalid");
    }
    return { schemaVersion: 2, entries: Object.fromEntries(Object.entries(value.entries).map(([id, entry]) =>
      [id, value.schemaVersion === 1 ? { ...entry, installationId: installationId(root, entry.extensionPath) } : entry])) };
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 2, entries: {} }; throw error; }
}
async function locked<T>(root: string, action: (state: Inventory) => Promise<T>): Promise<T> {
  await fs.mkdir(root, { recursive: true });
  if ((await fs.lstat(root)).isSymbolicLink()) throw Error("registration_inventory_unsafe");
  const lockPath = join(root, "inventory.lock");
  const lock = await acquireOwnedFileLock(lockPath, "registration-inventory");
  try { return await action(await load(root)); }
  finally { await lock.release(); }
}
const save = (root: string, state: Inventory) => atomicReplace(join(root, "inventory.json"), JSON.stringify(state));

/** Read validated cleanup intents for conservative runtime retention. */
export async function listTrackedRegistrations(root = registrationInventoryRoot()): Promise<RegistrationEntry[]> {
  return locked(root, async state => Object.values(state.entries).map(entry => ({ ...entry })));
}

/** Persist the cleanup intent before touching host configuration; retain failed intents for recovery. */
export async function trackRegistration<T>(entry: RegistrationEntry, apply: () => Promise<T>, root = registrationInventoryRoot()): Promise<T> {
  validate(entry, false);
  return locked(root, async state => {
    state.entries[identity(entry)] = { ...entry, extensionPath: resolve(entry.extensionPath), installationId: installationId(root, entry.extensionPath) };
    await save(root, state);
    return apply();
  });
}
async function removeEntry(state: Inventory, id: string, uninstall = false): Promise<void> {
  const entry = state.entries[id];
  switch (entry.host) {
  case "codex": await updateOwnedCodexRegistration(entry.configPath!, entry.owner); break;
  case "claude-code": if (!Object.entries(state.entries).some(([otherId, other]) => otherId !== id && other.host === entry.host && resolve(other.project) === resolve(entry.project))) {
    // A missing project needs no cleanup; never recreate it during uninstall.
    try { await fs.lstat(entry.project); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") { delete state.entries[id]; return; } throw error; }
    await registerClaudeGuidance(entry.project);
    await removeOwnedClaudeEnvelopes(entry.project);
    const result = await persistClaudeMcpRegistration(entry.project);
    if (result.status === "not-owned") throw Error("claude_mcp_not_owned");
  }
    break;
  case copilotAgentHost:
    // Native provider stops with the extension; its project setting needs explicit cleanup.
    if (uninstall && !Object.entries(state.entries).some(([otherId, other]) => otherId !== id
      && other.host === entry.host && resolve(other.project) === resolve(entry.project))) {
      await removeOwnedCopilotImageTransport(entry.project);
    }
    break;
  default: unhandledAgentHost(entry.host);
  }
  delete state.entries[id];
}
export async function removeTrackedRegistration(host: RegistrationEntry["host"], owner: string, root = registrationInventoryRoot()): Promise<void> {
  await locked(root, async state => {
    const id = identity({ host, owner });
    if (state.entries[id]) { await removeEntry(state, id); await save(root, state); }
  });
}

/** Runs without VS Code, account, bridge, provider login or server access. */
export async function cleanupInstallation(extensionPath: string, root = registrationInventoryRoot()): Promise<{ removed: number; failures: { id: string; error: string }[] }> {
  if (!isAbsolute(extensionPath)) throw Error("registration_installation_path_invalid");
  return locked(root, async state => {
    const result = { removed: 0, failures: [] as { id: string; error: string }[] };
    for (const [id, entry] of Object.entries(state.entries)) {
      if (entry.installationId !== installationId(root, extensionPath)) continue;
      try { await removeEntry(state, id, true); await save(root, state); result.removed++; }
      catch (error) { result.failures.push({ id, error: error instanceof Error ? error.message : String(error) }); }
    }
    await atomicReplace(join(root, "cleanup-result.json"), JSON.stringify({ ...result, extensionPath, checkedAt: new Date().toISOString(), retry: "Run the retained uninstall helper with --extension-root and this exact extensionPath after resolving ownership or lock conflicts." }));
    return result;
  });
}

/** Shared path selection; keep native formats in their existing adapters. */
export function hostMcpConfigPath(host: AgentHost, project: string, codexConfigPath: string): string {
  switch (host) {
    case "codex": return codexConfigPath;
    case "claude-code": return join(project, ".mcp.json");
    case copilotAgentHost: return join(project, ".editorlm", "state", "capabilities.json");
    default: return unhandledAgentHost(host);
  }
}
