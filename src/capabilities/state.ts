import { isAgentHostList, type AgentHost } from "../core/agentHosts.js";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { record, requireContract, validateRelease, type CapabilityRelease } from "./contracts.js";
import { atomicReplace } from "../shared/atomicReplace.js";

export interface InstalledCapabilityState {
  schemaVersion: 1;
  profiles: Record<string, { releases: CapabilityRelease[]; pendingReload: boolean; lastOperationId?: string; pendingProviders?: AgentHost[] }>;
}

export async function readInstalledState(root: string): Promise<InstalledCapabilityState> {
  let value: unknown;
  try { value = JSON.parse(await readFile(join(root, "installed.json"), "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, profiles: {} };
    throw error;
  }
  record(value);
  requireContract(value.schemaVersion === 1, "capability_state_schema_unsupported");
  record(value.profiles);
  for (const [scope, profile] of Object.entries(value.profiles)) {
    requireContract(/^[a-f0-9]{64}$/.test(scope));
    record(profile);
    requireContract(Array.isArray(profile.releases) && typeof profile.pendingReload === "boolean");
    requireContract(profile.lastOperationId === undefined || typeof profile.lastOperationId === "string" && /^[a-f0-9]{64}$/.test(profile.lastOperationId));
    requireContract(profile.pendingProviders === undefined || isAgentHostList(profile.pendingProviders, { allowEmpty: true, duplicates: "allow", maxLength: null }));
    for (const release of profile.releases) validateRelease(release);
  }
  return value as unknown as InstalledCapabilityState;
}

/** Caller holds the profile installation lock. Preserve other owners and versions. */
export async function commitInstalledState(root: string, scope: string, releases: CapabilityRelease[], pendingReload: boolean, operationId?: string, pendingProviders: AgentHost[] = []): Promise<void> {
  const state = await readInstalledState(root);
  const key = createHash("sha256").update(scope).digest("hex");
  const previous = state.profiles[key]?.releases ?? [];
  const merged = new Map(previous.map(release => [release.id, release]));
  for (const release of releases) merged.set(release.id, validateRelease(release));
  state.profiles[key] = { releases: [...merged.values()], pendingReload: pendingReload || state.profiles[key]?.pendingReload === true, pendingProviders, ...(operationId ? { lastOperationId: operationId } : {}) };
  await atomicReplace(join(root, "installed.json"), JSON.stringify(state));
}

/** Cache a verified release before invoking handlers. Cached files are retained on
 * a failed operation; only a successful state commit activates the new version.
 * Callers must still verify signed service metadata before trusting this cache. */
export async function cacheRelease(root: string, release: CapabilityRelease, staged: string): Promise<string> {
  validateRelease(release);
  const parent = join(root, release.id);
  const target = join(parent, release.version);
  await mkdir(parent, { recursive: true });
  requireContract(!(await lstat(parent)).isSymbolicLink(), "capability_cache_path_invalid");
  try {
    const stat = await lstat(target);
    requireContract(stat.isDirectory() && !stat.isSymbolicLink(), "capability_cache_path_invalid");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await rename(staged, target);
  }
  await verifyReleaseFiles(target, release);
  return target;
}

export async function verifyReleaseFiles(target: string, release: CapabilityRelease): Promise<void> {
  const directory = await lstat(target);
  requireContract(directory.isDirectory() && !directory.isSymbolicLink(), "capability_cache_path_invalid");
  for (const asset of release.assets) {
    let path = target;
    for (const part of asset.path.split("/")) {
      path = join(path, part);
      requireContract(!(await lstat(path)).isSymbolicLink(), "capability_cache_path_invalid");
    }
    const metadata = await lstat(path);
    requireContract(metadata.isFile() && metadata.size === asset.size, "capability_cache_integrity_invalid");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    requireContract(hash.digest("hex") === asset.sha256, "capability_cache_integrity_invalid");
  }
}

/** Explicit repair only. Preserve the damaged cache for inspection and never
 * remove the old bytes before a complete replacement has passed verification. */
export async function repairCachedRelease(root: string, release: CapabilityRelease, staged: string): Promise<string> {
  validateRelease(release);
  await verifyReleaseFiles(staged, release);
  const parent = join(root, release.id);
  const target = join(parent, release.version);
  requireContract(!(await lstat(parent)).isSymbolicLink(), "capability_cache_path_invalid");
  const quarantine = join(root, "quarantine");
  await mkdir(quarantine, { recursive: true });
  requireContract(!(await lstat(quarantine)).isSymbolicLink(), "capability_cache_path_invalid");
  const backup = join(quarantine, `${release.id}@${release.version}.${randomUUID()}`);
  let moved = false;
  try {
    const stat = await lstat(target);
    requireContract(stat.isDirectory() && !stat.isSymbolicLink(), "capability_cache_path_invalid");
    await rename(target, backup);
    moved = true;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  try { await rename(staged, target); }
  catch (error) { if (moved) await rename(backup, target); throw error; }
  return target;
}
