import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { verifyCapabilityRelease } from "./signatures.js";
import { requireContract, CapabilityContractError, type CapabilityRelease } from "./contracts.js";
import { cacheRelease } from "./state.js";

/** Missing metadata can be fetched afresh; damaged metadata must never fall back. */
export class CapabilityCacheMissingError extends CapabilityContractError {
  constructor() { super("capability_cache_integrity_invalid"); }
}

/** Production keys must be supplied by the signed client build, never project settings or the server response. */
export async function readBuildTrust(extensionRoot: string): Promise<ReadonlyMap<string, string>> {
  const value = JSON.parse(await readFile(join(extensionRoot, "resources", "capability-trust.json"), "utf8"));
  requireContract(value.schemaVersion === 1 && Array.isArray(value.keys), "capability_trust_unavailable");
  const keys = new Map<string, string>();
  for (const item of value.keys) {
    requireContract(typeof item.id === "string" && typeof item.publicKey === "string" && !keys.has(item.id), "capability_trust_unavailable");
    keys.set(item.id, item.publicKey);
  }
  requireContract(keys.size > 0, "capability_publication_pending");
  return keys;
}
export async function verifyCachedRelease(root: string, id: string, version: string, keys: ReadonlyMap<string, string>): Promise<CapabilityRelease> {
  requireContract(/^[a-z][a-z0-9.-]*$/.test(id) && /^\d+\.\d+\.\d+$/.test(version));
  let release: CapabilityRelease;
  try {
    release = verifyCapabilityRelease(JSON.parse(await readFile(join(root, "envelopes", `${id}@${version}.json`), "utf8")), keys);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new CapabilityCacheMissingError();
    throw new CapabilityContractError("capability_cache_integrity_invalid");
  }
  requireContract(release.id === id && release.version === version, "capability_cache_integrity_invalid");
  await cacheRelease(root, release, join(root, id, version));
  return release;
}
