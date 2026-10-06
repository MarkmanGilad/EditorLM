import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { validateRelease, type CapabilityRelease } from "../src/capabilities/contracts.js";
import { resolveCapabilityReleases } from "../src/capabilities/resolver.js";
import { CapabilityGatewayClient } from "../src/gateway/capabilityGatewayClient.js";
import { renderManagedAsset } from "../src/project/projectAssets.js";

const scripts = createRequire(resolve("package.json"));
const { buildPackages } = scripts("./scripts/build-capability-packages.cjs");
const { signRelease } = scripts("./scripts/sign-capability-release.cjs");

test("Linux project instructions use the provisioned server runtime and POSIX shell", { skip: process.platform !== "linux" }, () => {
  const rendered = renderManagedAsset("{{PRIVATE_PYTHON_CODE_FENCE}}\n{{PRIVATE_PYTHON_COMMAND}}", 2);
  assert.equal(rendered, 'bash\n"${XDG_DATA_HOME:-$HOME/.local/share}/EditorLM/runtime/python-3.12.10/bin/python3"');
  assert.ok(!rendered.includes("LOCALAPPDATA"));
});

test("Linux preview keeps desktop packages separate and resolves only tested provider targets", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-linux-packages-"));
  try {
    const releases: CapabilityRelease[] = buildPackages(process.cwd(), join(root, "linux"), "test-key", "2.3.6", { linuxPreview: true });
    assert.deepEqual(releases.map(release => release.id), ["editorlm.core", "provider.codex", "provider.claude-code"]);
    const desktop: CapabilityRelease[] = buildPackages(process.cwd(), join(root, "desktop"), "test-key", "2.3.5", { includeMacos: true });
    assert.ok(desktop.every(release => release.targets.every(target => target.os !== "linux")));
    for (const host of ["codex", "claude-code"]) {
      const requested = [{ id: `provider.${host}`, version: "2.3.6" }];
      assert.deepEqual(resolveCapabilityReleases(requested, releases,
        { os: "linux", arch: "x64", clientVersion: "2.6.48" }).map(release => release.id), ["editorlm.core", `provider.${host}`]);
      for (const target of [
        { os: "linux", arch: "arm64", clientVersion: "2.6.48" },
        { os: "win32", arch: "x64", clientVersion: "2.6.48" },
        { os: "darwin", arch: "x64", clientVersion: "2.6.48" },
        { os: "linux", arch: "x64", clientVersion: "2.6.47" },
      ] as const) assert.throws(() => resolveCapabilityReleases(requested, releases, target), /incompatible/);
    }
    assert.throws(() => validateRelease({ ...releases[0], targets: [...releases[0].targets, { os: "win32", arch: "x64" }] }), /capability_platform_mixed/);
    assert.throws(() => buildPackages(process.cwd(), join(root, "mixed"), "test-key", "2.3.6", { linuxPreview: true, includeMacos: true }), /separate release/);

    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const entries = releases.map(release => ({ id: release.id, version: release.version, category: release.category,
      releaseStatus: "published", envelope: signRelease(Buffer.from(JSON.stringify(release)), privateKey.export({ type: "pkcs8", format: "pem" })).envelope }));
    let request = "";
    const gateway = new CapabilityGatewayClient({ serviceUrl: "https://skills.editorlm.com",
      target: { os: "linux", arch: "x64", clientVersion: "2.6.48" }, trustedKeys: new Map([["test-key", publicKey]]),
      sessionProvider: { getActiveAccessToken: async () => "test-token" },
      fetchImplementation: async input => {
        request = String(input);
        return new Response(JSON.stringify({ schemaVersion: 1, entries }), { headers: { "content-type": "application/json" } });
      } });
    assert.deepEqual(await gateway.catalog(), releases);
    assert.equal(new URL(request).search, "?os=linux&arch=x64");
    entries[0].envelope.signatureBase64 = Buffer.alloc(64).toString("base64");
    await assert.rejects(gateway.catalog(), /capability_signature_invalid/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
