import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { requireContract, validateRelease, type CapabilityRelease } from "./contracts.js";

/** Caller supplies private profile staging storage, never a source/work directory.
 * Fresh directories and exclusive files prevent overwriting prior releases.
 * No archive extraction, symlink installation or executable invocation occurs here. */
export async function stageCapabilityRelease(
  stagingRoot: string, release: CapabilityRelease,
  fetchAsset: (asset: CapabilityRelease["assets"][number]) => Promise<Response>,
): Promise<string> {
  validateRelease(release);
  await mkdir(stagingRoot, { recursive: true });
  const staging = await mkdtemp(join(stagingRoot, "release-"));
  try {
    for (const asset of release.assets) {
      const response = await fetchAsset(asset);
      requireContract(response.ok && response.body, "capability_download_failed");
      const destination = join(staging, ...asset.path.split("/"));
      await mkdir(dirname(destination), { recursive: true });
      const file = await open(destination, "wx", 0o600);
      const reader = response.body.getReader();
      const hash = createHash("sha256");
      let length = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          length += next.value.byteLength;
          requireContract(length <= asset.size, "capability_download_size_invalid");
          hash.update(next.value);
          let offset = 0;
          while (offset < next.value.byteLength) {
            const { bytesWritten } = await file.write(next.value, offset, next.value.byteLength - offset);
            requireContract(bytesWritten > 0, "capability_download_write_failed");
            offset += bytesWritten;
          }
        }
        requireContract(length === asset.size && hash.digest("hex") === asset.sha256, "capability_download_integrity_invalid");
        await file.sync();
      } finally {
        try { await reader.cancel(); } finally { await file.close(); }
      }
    }
    return staging;
  } catch (error) {
    // Only this invocation's freshly created staging directory is removed.
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}
