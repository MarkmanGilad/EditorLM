import type { RegistryRecord } from "./sourceRegistry.js";

export interface ManagedSourceIdentity {
  packageId: string;
  packageVersion: string;
  sourceVersion: string;
  sha256: string;
}

/** Signed managed-source identity supplies navigation metadata. */
export function applyManagedSourceDescription(record: RegistryRecord, identity: ManagedSourceIdentity): boolean {
  if (identity.packageId !== "medical.il-disability" || identity.sha256 !== record.sourceSha256) return false;
  const before = JSON.stringify([record.managedSourceIdentity, record.navigation]);
  record.managedSourceIdentity = { ...identity };
  record.navigation ??= { complete: false, version: { sourceSha256: identity.sha256, canonicalTextSha256: record.lastProcessed?.canonicalTextSha256 ?? null } };
  if (!record.navigation.description?.trim()) record.navigation.description = "Israeli disability regulations and impairment schedule; legal reference material, not patient evidence.";
  return before !== JSON.stringify([record.managedSourceIdentity, record.navigation]);
}

/** Display only: content identity alone does not identify an installed copy. */
export function isSystemSource(source: string, record: Partial<Pick<RegistryRecord, "managedSourceIdentity" | "sourceSha256" | "observedSourceSha256">>): boolean {
  const identity = record.managedSourceIdentity;
  if (!identity || identity.packageId !== "medical.il-disability"
    || typeof identity.packageVersion !== "string" || !identity.packageVersion.trim()
    || typeof identity.sourceVersion !== "string" || !identity.sourceVersion.trim()
    || typeof identity.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(identity.sha256)
    || identity.sha256 !== record.sourceSha256
    || (record.observedSourceSha256 !== undefined && record.observedSourceSha256 !== identity.sha256)) return false;
  const canonical = source.normalize("NFC");
  return canonical === "sources/regulations/DisabilityStatue.html"
    || canonical === `sources/regulations/DisabilityStatue-${identity.sha256}.html`;
}
