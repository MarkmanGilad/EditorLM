import type { RegistryRecord } from "./sourceRegistry.js";

export interface ManagedSourceIdentity {
  packageId: string;
  packageVersion: string;
  sourceVersion: string;
  sha256: string;
}

/** Signed managed-source identity supplies navigation metadata, never summary permission. */
export function applyManagedSourceDescription(record: RegistryRecord, identity: ManagedSourceIdentity): boolean {
  if (identity.packageId !== "medical.il-disability" || identity.sha256 !== record.sourceSha256) return false;
  const before = JSON.stringify([record.managedSourceIdentity, record.navigation]);
  record.managedSourceIdentity = { ...identity };
  record.navigation ??= { complete: false, version: { sourceSha256: identity.sha256, canonicalTextSha256: record.lastProcessed?.canonicalTextSha256 ?? null } };
  if (!record.navigation.description?.trim()) record.navigation.description = "Israeli disability regulations and impairment schedule; legal reference material, not patient evidence.";
  return before !== JSON.stringify([record.managedSourceIdentity, record.navigation]);
}
