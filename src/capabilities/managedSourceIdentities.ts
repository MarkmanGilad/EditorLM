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
  const state = await readProjectCapabilitiesOptional(projectRoot);
  const identities: ManagedSourceIdentity[] = [];
  for (const [id, enabled] of Object.entries(state?.enabled ?? {})) {
    try {
      const envelope = JSON.parse(await readFile(join(options.capabilityCacheRoot, "envelopes", `${id}@${enabled.version}.json`), "utf8"));
      const release = verifyCapabilityRelease(envelope, await readBuildTrust(options.extensionRoot));
      if (release.id !== id || release.version !== enabled.version) continue;
      for (const component of release.components.filter(c => c.type === "project-assets")) {
        const asset = release.assets.find(a => a.path === component.config?.asset);
        if (!asset) continue;
        const declared = component.config?.sourcePath;
        // Existing signed medical packages predate the generic sourcePath declaration.
        const sourcePaths = typeof declared === "string" && declared.startsWith("sources/") && !declared.includes("\\")
          && !declared.split("/").some(p => !p || p === "." || p === "..") ? [declared.normalize("NFC")]
          : id === medicalCapabilityId && component.config?.destination === "law/impairment-schedule/DisabilityStatue.html"
            ? ["sources/regulations/DisabilityStatue.html", `sources/regulations/DisabilityStatue-${asset.sha256}.html`] : [];
        if (!sourcePaths.length) continue;
        identities.push({ packageId: release.id, packageVersion: release.version,
          sourceVersion: `${release.id}@${release.version}`, sha256: asset.sha256, sourcePaths });
      }
    } catch { /* Unavailable/untrusted packages do not block other local registrations. */ }
  }
  return identities;
}
