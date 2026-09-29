import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readProjectCapabilitiesOptional, medicalCapabilityId } from "./projectState.js";
import { verifyCapabilityRelease } from "./signatures.js";
import { readBuildTrust } from "./trust.js";
import type { ManagedSourceIdentity } from "../sources/regulationsDescription.js";

export interface SourceRegistrationOptions { capabilityCacheRoot: string; extensionRoot: string }

/** Read-only. Project state selects a release; only the client's signature keys establish identity. */
export async function readManagedSourceIdentities(projectRoot: string, options?: SourceRegistrationOptions): Promise<ManagedSourceIdentity[]> {
  if (!options) return [];
  try {
    const enabled = (await readProjectCapabilitiesOptional(projectRoot))?.enabled[medicalCapabilityId];
    if (!enabled) return [];
    const envelope = JSON.parse(await readFile(join(options.capabilityCacheRoot, "envelopes", `${medicalCapabilityId}@${enabled.version}.json`), "utf8"));
    const release = verifyCapabilityRelease(envelope, await readBuildTrust(options.extensionRoot));
    if (release.id !== medicalCapabilityId || release.version !== enabled.version) return [];
    const components = release.components.filter(c => c.type === "project-assets"
      && c.config?.destination === "law/impairment-schedule/DisabilityStatue.html");
    if (components.length !== 1) return [];
    const asset = release.assets.find(a => a.path === components[0]!.config?.asset);
    if (!asset) return [];
    return [{ packageId: release.id, packageVersion: release.version,
      // Release provenance, never a claim about the currency of the legislation.
      sourceVersion: `${release.id}@${release.version}`, sha256: asset.sha256 }];
  } catch {
    // An unavailable/untrusted identity must not prevent ordinary local registration.
    return [];
  }
}
