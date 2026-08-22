import { createHash, timingSafeEqual } from "node:crypto";

export function secureSecretMatch(candidate: unknown, expected: string): boolean {
  if (typeof candidate !== "string") return false;
  const candidateDigest = createHash("sha256").update(candidate, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(candidateDigest, expectedDigest);
}
