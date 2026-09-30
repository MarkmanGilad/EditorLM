import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { stageCapabilityRelease } from "../src/capabilities/download.js";
import type { CapabilityRelease } from "../src/capabilities/contracts.js";
import { CapabilityGatewayClient } from "../src/gateway/capabilityGatewayClient.js";

const keys = generateKeyPairSync("ed25519");
const release: CapabilityRelease = { schemaVersion: 1, keyId: "test", id: "ocr.fra", version: "1.0.0", category: "ocr-language",
  minimumClientVersion: "1.4.0", defaultLocale: "en", locales: { en: { title: "French OCR", description: "French data" } },
  targets: [{ os: "win32", arch: "x64" }], dependencies: [], components: [{ type: "ocr-language", handlerVersion: 1, config: { locale: "fr", language: "fra", asset: "tessdata/fra.traineddata" } }],
  assets: [{ path: "tessdata/fra.traineddata", size: 4, sha256: createHash("sha256").update("test").digest("hex") }] };
function entry() {
  const payload = Buffer.from(JSON.stringify(release));
  return { id: release.id, version: release.version, category: release.category, releaseStatus: "published",
    envelope: { schemaVersion: 1, keyId: "test", payloadBase64: payload.toString("base64"), sha256: createHash("sha256").update(payload).digest("hex"), signatureBase64: sign(null, payload, keys.privateKey).toString("base64") } };
}

test("capability client verifies server resolution and sends no unrequested project fields", async () => {
  const seen: unknown[] = [];
  const client = new CapabilityGatewayClient({ serviceUrl: "https://skills.example.invalid", target: { clientVersion: "1.4.0", os: "win32", arch: "x64" },
    trustedKeys: new Map([["test", keys.publicKey]]), sessionProvider: { getActiveAccessToken: async () => "token" },
    fetchImplementation: async (url, init) => {
      assert.equal(init?.redirect, "error");
      seen.push(JSON.parse(String(init?.body)));
      return Response.json({ schemaVersion: 1, releases: [entry()], totalBytes: 4, downloads: [{ relativeUrl: "https://evil.invalid" }] });
    } });
  const result = await client.resolve([{ id: "ocr.fra", project: "must not be sent" } as { id: string }]);
  assert.deepEqual(result.releases, [release]);
  assert.deepEqual(seen, [{ releases: [{ id: "ocr.fra" }], os: "win32", arch: "x64" }]);
});

test("capability client rejects tampered signed resolution", async () => {
  const signed = entry();
  signed.envelope.sha256 = "0".repeat(64);
  const client = new CapabilityGatewayClient({ serviceUrl: "https://skills.example.invalid", target: { clientVersion: "1.4.0", os: "win32", arch: "x64" },
    trustedKeys: new Map([["test", keys.publicKey]]), sessionProvider: { getActiveAccessToken: async () => "token" },
    fetchImplementation: async () => Response.json({ schemaVersion: 1, releases: [signed], totalBytes: 4 }) });
  await assert.rejects(client.resolve([{ id: release.id }]), /capability_hash_invalid/);
});

test("capability staging verifies bytes and never overwrites an existing release", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-package-test-"));
  try {
    const first = await stageCapabilityRelease(root, release, async () => new Response("test"));
    const second = await stageCapabilityRelease(root, release, async () => new Response("test"));
    assert.notEqual(first, second);
    assert.equal(await readFile(join(first, "tessdata", "fra.traineddata"), "utf8"), "test");
    for (const body of ["bad!", "shorter than declared", "x"]) {
      await assert.rejects(stageCapabilityRelease(root, release, async () => new Response(body)), /capability_download/);
    }
    assert.equal((await readdir(root)).length, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("capability staging rejects traversal before requesting any bytes", async () => {
  let called = false;
  await assert.rejects(stageCapabilityRelease("unused", { ...release, assets: [{ ...release.assets[0], path: "../secret" }] }, async () => {
    called = true;
    return new Response("test");
  }), /capability_asset_path_invalid/);
  assert.equal(called, false);
});


test("capability dependency conflict stays actionable while unknown service diagnostics stay hidden", async () => {
  const { capabilityMessage } = await import("../src/ui/capabilityMessages.js");
  for (const code of ["capability_dependency_conflict", "private-server-detail"]) {
    const client = new CapabilityGatewayClient({ serviceUrl: "https://skills.example.invalid", target: { clientVersion: "2.6.14", os: "win32", arch: "x64" },
      trustedKeys: new Map(), sessionProvider: { getActiveAccessToken: async () => "token" },
      fetchImplementation: async () => Response.json({ error: code }, { status: 409 }) });
    await assert.rejects(client.resolve([{ id: "editorlm.core" }]), (error: Error) => {
      assert.equal(error.message, code === "capability_dependency_conflict" ? code : "capability_service_unavailable");
      assert.doesNotMatch(capabilityMessage(error, "en"), /private-server-detail/);
      if (code === "capability_dependency_conflict") {
        assert.match(capabilityMessage(error, "en"), /incompatible/);
        assert.match(capabilityMessage(error, "he"), /incompatible/);
      }
      return true;
    });
  }
});
