import type { RegistryRecord } from "./sourceRegistry.js";

export interface ManagedSourceIdentity {
  packageId: string;
  packageVersion: string;
  sourceVersion: string;
  sha256: string;
  sourcePaths?: string[];
  description?: string;
}

/** Signed managed-source identity supplies navigation metadata. */
export function applyManagedSourceDescription(record: RegistryRecord, identity: ManagedSourceIdentity): boolean {
  if (!identity.packageId?.trim() || identity.sha256 !== record.sourceSha256) return false;
  const before = JSON.stringify([record.managedSourceIdentity, record.navigation]);
  record.managedSourceIdentity = { ...identity };
  record.navigation ??= { complete: false, version: { sourceSha256: identity.sha256, canonicalTextSha256: record.lastProcessed?.canonicalTextSha256 ?? null } };
  if (!record.navigation.description?.trim()) record.navigation.description = identity.description?.trim() || (identity.packageId === "medical.il-disability" ? "Israeli disability regulations and impairment schedule; legal reference material, not patient evidence." : "Managed reference material supplied by an installed EditorLM capability; not user evidence.");
  return before !== JSON.stringify([record.managedSourceIdentity, record.navigation]);
}

/** Installed-reference identity for readiness and corpus scope; a matching hash alone is insufficient. */
export function isSystemSource(source: string, record: Partial<Pick<RegistryRecord, "managedSourceIdentity" | "sourceSha256" | "observedSourceSha256">>): boolean {
  const identity = record.managedSourceIdentity;
  if (!identity || typeof identity.packageId !== "string" || !identity.packageId.trim()
    || typeof identity.packageVersion !== "string" || !identity.packageVersion.trim()
    || typeof identity.sourceVersion !== "string" || !identity.sourceVersion.trim()
    || typeof identity.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(identity.sha256)
    || identity.sha256 !== record.sourceSha256
    || (record.observedSourceSha256 !== undefined && record.observedSourceSha256 !== identity.sha256)) return false;
  const canonical = source.normalize("NFC");
  if (!canonical.startsWith("sources/") || canonical.includes("\\") || canonical.split("/").some(part => !part || part === "." || part === "..")) return false;
  // Preserve the existing package contract; new packages declare their own installation paths.
  const installedPaths = identity.sourcePaths ?? (identity.packageId === "medical.il-disability"
    ? ["sources/regulations/DisabilityStatue.html", `sources/regulations/DisabilityStatue-${identity.sha256}.html`] : []);
  return Array.isArray(installedPaths) && installedPaths.includes(canonical);
}
