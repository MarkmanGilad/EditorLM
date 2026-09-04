import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import { editorLmApplicationDataRoot } from "../core/usageConsent.js";
import { atomicReplace } from "../shared/atomicReplace.js";
import { updateOwnedCodexRegistration } from "./codexMcpOwnership.js";
import { persistClaudeMcpRegistration } from "./claudeMcpRegistration.js";

export interface RegistrationEntry {
  host: "codex" | "claude-code";
  owner: string;
  extensionPath: string;
  project: string;
  configPath?: string;
}
interface Inventory { schemaVersion: 1; entries: Record<string, RegistrationEntry> }
export function registrationInventoryRoot(): string {
  return join(editorLmApplicationDataRoot(), "EditorLM", "state", "registrations");
}
const identity = (entry: Pick<RegistrationEntry, "host" | "owner">) => createHash("sha256").update(JSON.stringify([entry.host, entry.owner])).digest("hex");
function validate(entry: RegistrationEntry): void {
  if (!entry || !["codex", "claude-code"].includes(entry.host) || typeof entry.owner !== "string" || !entry.owner || entry.owner.length > 16384 ||
      typeof entry.extensionPath !== "string" || !isAbsolute(entry.extensionPath) || typeof entry.project !== "string" || !isAbsolute(entry.project) ||
      entry.host === "codex" && (typeof entry.configPath !== "string" || !isAbsolute(entry.configPath))) throw Error("registration_inventory_invalid");
}
async function load(root: string): Promise<Inventory> {
  try {
    const file = join(root, "inventory.json");
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error("registration_inventory_unsafe");
    const value = JSON.parse(await fs.readFile(file, "utf8")) as Inventory;
    if (value?.schemaVersion !== 1 || !value.entries || typeof value.entries !== "object" || Array.isArray(value.entries)) throw Error("registration_inventory_invalid");
    for (const [id, entry] of Object.entries(value.entries)) { validate(entry); if (identity(entry) !== id) throw Error("registration_inventory_invalid"); }
    return value;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, entries: {} }; throw error; }
}
async function locked<T>(root: string, action: (state: Inventory) => Promise<T>): Promise<T> {
  await fs.mkdir(root, { recursive: true });
  if ((await fs.lstat(root)).isSymbolicLink()) throw Error("registration_inventory_unsafe");
  const lockPath = join(root, "inventory.lock");
  const lock = await fs.open(lockPath, "wx", 0o600);
  try { return await action(await load(root)); }
  finally { await lock.close(); await fs.unlink(lockPath); }
}
const save = (root: string, state: Inventory) => atomicReplace(join(root, "inventory.json"), JSON.stringify(state));

/** Persist the cleanup intent before touching host configuration; retain failed intents for recovery. */
export async function trackRegistration<T>(entry: RegistrationEntry, apply: () => Promise<T>, root = registrationInventoryRoot()): Promise<T> {
  validate(entry);
  return locked(root, async state => {
    state.entries[identity(entry)] = { ...entry, extensionPath: resolve(entry.extensionPath) };
    await save(root, state);
    return apply();
  });
}
async function removeEntry(state: Inventory, id: string): Promise<void> {
  const entry = state.entries[id];
  if (entry.host === "codex") await updateOwnedCodexRegistration(entry.configPath!, entry.owner);
  else if (!Object.entries(state.entries).some(([otherId, other]) => otherId !== id && other.host === entry.host && resolve(other.project) === resolve(entry.project))) {
    // A missing project needs no cleanup; never recreate it during uninstall.
    try { await fs.lstat(entry.project); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") { delete state.entries[id]; return; } throw error; }
    await persistClaudeMcpRegistration(entry.project);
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
      if (resolve(entry.extensionPath) !== resolve(extensionPath)) continue;
      try { await removeEntry(state, id); await save(root, state); result.removed++; }
      catch (error) { result.failures.push({ id, error: error instanceof Error ? error.message : String(error) }); }
    }
    await atomicReplace(join(root, "cleanup-result.json"), JSON.stringify({ ...result, extensionPath, checkedAt: new Date().toISOString(), retry: "Run the retained uninstall helper with --extension-root and this exact extensionPath after resolving ownership or lock conflicts." }));
    return result;
  });
}
