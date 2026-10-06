import { compareVersions, requireContract, validateRelease, type CapabilityRelease } from "./contracts.js";

export interface CapabilityTarget {
  clientVersion: string;
  os: "win32" | "darwin" | "linux";
  arch: "x64" | "arm64";
}

/** Input must be signature-verified and freshly authorized by the service first.
 * Pure dependency ordering is not an authorization or an installation operation. */
export function resolveCapabilityReleases(
  requested: readonly { id: string; version: string }[],
  releases: readonly CapabilityRelease[],
  target: CapabilityTarget,
): CapabilityRelease[] {
  requireContract(requested.length > 0 && requested.length <= 100);
  const catalog = new Map<string, CapabilityRelease>();
  for (const candidate of releases) {
    const release = validateRelease(candidate);
    const key = `${release.id}@${release.version}`;
    requireContract(!catalog.has(key), "capability_release_duplicate");
    catalog.set(key, release);
  }
  const versions = new Map<string, string>();
  const visiting = new Set<string>();
  const complete = new Set<string>();
  const result: CapabilityRelease[] = [];
  function visit(id: string, version: string): void {
    requireContract(!versions.has(id) || versions.get(id) === version, "capability_dependency_conflict");
    requireContract(!visiting.has(id), "capability_dependency_cycle");
    if (complete.has(id)) return;
    const release = catalog.get(`${id}@${version}`);
    requireContract(release, "capability_dependency_missing");
    requireContract(compareVersions(target.clientVersion, release.minimumClientVersion) >= 0, "capability_client_incompatible");
    requireContract(release.targets.some(entry => entry.os === target.os && entry.arch === target.arch), "capability_platform_incompatible");
    versions.set(id, version);
    visiting.add(id);
    for (const dependency of release.dependencies) visit(dependency.id, dependency.version);
    visiting.delete(id);
    complete.add(id);
    result.push(release);
  }
  for (const request of requested) visit(request.id, request.version);
  return result;
}
