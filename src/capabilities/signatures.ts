import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { TextDecoder } from "node:util";
import { record, requireContract, validateRelease, type CapabilityRelease } from "./contracts.js";

const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;

function decodeBase64(value: unknown, maxBytes: number): Buffer {
  requireContract(typeof value === "string" && value.length > 0 && value.length <= Math.ceil(maxBytes / 3) * 4);
  const bytes = Buffer.from(value, "base64");
  requireContract(bytes.length <= maxBytes && bytes.toString("base64") === value);
  return bytes;
}

/** Trust comes exclusively from the client's key ring, never from the signed payload. */
export function verifyCapabilityRelease(envelope: unknown, trustedKeys: ReadonlyMap<string, string | KeyObject>): CapabilityRelease {
  record(envelope);
  requireContract(envelope.schemaVersion === 1, "capability_schema_unsupported");
  requireContract(typeof envelope.keyId === "string");
  const trustedKey = trustedKeys.get(envelope.keyId);
  requireContract(trustedKey, "capability_signing_key_unknown");
  const payload = decodeBase64(envelope.payloadBase64, MAX_PAYLOAD_BYTES);
  const signature = decodeBase64(envelope.signatureBase64, 64);
  requireContract(signature.length === 64, "capability_signature_invalid");
  requireContract(createHash("sha256").update(payload).digest("hex") === envelope.sha256, "capability_hash_invalid");
  const key = typeof trustedKey === "string" ? createPublicKey(trustedKey) : trustedKey;
  requireContract(key.type === "public" && key.asymmetricKeyType === "ed25519", "capability_signing_key_invalid");
  requireContract(verify(null, payload, key, signature), "capability_signature_invalid");
  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
  } catch {
    requireContract(false, "capability_manifest_invalid");
  }
  const release = validateRelease(decoded);
  requireContract(release.keyId === envelope.keyId, "capability_signing_key_mismatch");
  return release;
}
