import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import type { CapabilityRelease } from "../src/capabilities/contracts.js";

/** Build the current declarations and authenticate their exact bytes with a test-only key. */
export function currentCapabilityReleases(root: string) {
  const requireScript = createRequire(resolve("package.json"));
  const { buildPackages } = requireScript("./scripts/build-capability-packages.cjs");
  const keys = generateKeyPairSync("ed25519");
  const releases = buildPackages(process.cwd(), join(root, "unsigned-packages"), "fixture-key", "1.4.0", { legacyPlatformCore: true }) as CapabilityRelease[];
  const envelopes = releases.map(release => {
    const bytes = Buffer.from(JSON.stringify(release));
    return { schemaVersion: 1 as const, keyId: "fixture-key", payloadBase64: bytes.toString("base64"),
      sha256: createHash("sha256").update(bytes).digest("hex"), signatureBase64: sign(null, bytes, keys.privateKey).toString("base64") };
  });
  return { releases, envelopes, keys: new Map([["fixture-key", keys.publicKey.export({ type: "spki", format: "pem" }).toString()]]) };
}
