import assert from "node:assert/strict";
import test from "node:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CapabilityService } from "../src/capabilities/service.js";
import { CapabilityGatewayClient } from "../src/gateway/capabilityGatewayClient.js";
import { CapabilityCacheMissingError, verifyCachedRelease } from "../src/capabilities/trust.js";
import { writeProjectCapabilities } from "../src/capabilities/projectState.js";
import type { CapabilityRelease, SignedCapabilityRelease } from "../src/capabilities/contracts.js";
import { buildProjectSettingsMarkdown } from "../src/core/projectSettings.js";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { isSharedCoreRelease, validateRelease, sharedCoreTargets } from "../src/capabilities/contracts.js";
import { resolveCapabilityReleases } from "../src/capabilities/resolver.js";

const signing = generateKeyPairSync("ed25519");
const keys = new Map([["portability-test", signing.publicKey.export({ format: "pem", type: "spki" }).toString()]]);

test("new platform builds emit byte-identical shared core and pin it independently of native versions", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-shared-core-build-"));
  try {
    const { buildPackages } = createRequire(resolve("package.json"))("./scripts/build-capability-packages.cjs");
    const profiles = [
      { native: "2.4.0", options: {}, os: "win32", arch: "x64" },
      { native: "2.4.0", options: { includeMacos: true }, os: "darwin", arch: "arm64" },
      { native: "2.4.1", options: { linuxPreview: true }, os: "linux", arch: "x64" },
    ] as const;
    let common = "";
    for (const profile of profiles) {
      const releases = buildPackages(process.cwd(), join(root, profile.os), "portability-test", profile.native,
        { ...profile.options, coreVersion: "2.4.0" }) as CapabilityRelease[];
      const core = releases.find(r => r.id === "editorlm.core")!;
      assert.ok(isSharedCoreRelease(core));
      const bytes = JSON.stringify(core);
      if (common) assert.equal(bytes, common, "The shared core must have one immutable identity across platform builds"); else common = bytes;
      const plan = resolveCapabilityReleases([{ id: "provider.codex", version: profile.native }], releases,
        { os: profile.os, arch: profile.arch, clientVersion: "2.7.9" });
      assert.deepEqual(plan.map(r => [r.id, r.version]), [["editorlm.core", "2.4.0"], ["provider.codex", profile.native]]);
      const native = releases.find(r => r.id === "provider.codex")!;
      assert.equal(native.minimumClientVersion, core.minimumClientVersion);
      assert.throws(() => validateRelease({ ...core, assets: [{ path: "run.bin", size: 1, sha256: "a".repeat(64) }] }), /capability_platform_mixed/);
      assert.throws(() => validateRelease({ ...core, minimumClientVersion: "2.7.8" }), /capability_platform_mixed/);
      assert.throws(() => validateRelease({ ...native, targets: core.targets }), /capability_platform_mixed/);
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("publication refuses a new platform-specific core or a new dependency on a historical split core", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-core-publication-"));
  try {
    const { preparePublication } = createRequire(resolve("package.json"))("./scripts/prepare-capability-publication.cjs");
    const [legacy] = await cores();
    for (const version of ["1.0.1", "2.4.0"]) {
      await assert.rejects(preparePublication([{ envelope: envelope({ ...legacy, version }), assetDirectory: root }], keys), /publication_shared_core_required/);
    }
    const provider: CapabilityRelease = { ...legacy, id: "provider.codex", category: "provider", version: "2.4.1",
      dependencies: [{ id: "editorlm.core", version: "2.3.7" }], components: [{ type: "provider", handlerVersion: 1, config: { host: "codex" } }] };
    for (const version of ["1.0.1", "2.4.1"]) {
      await assert.rejects(preparePublication([{ envelope: envelope({ ...provider, version }), assetDirectory: root }], keys), /publication_shared_core_dependency_required/);
    }
    const shared = { ...legacy, version: "2.4.0", minimumClientVersion: "2.7.9", targets: sharedCoreTargets };
    await assert.rejects(preparePublication([{ envelope: envelope({ ...shared, version: "2.3.5" }), assetDirectory: root }], keys), /publication_shared_core_required/);
    const independent = { ...provider, version: "1.0.1", dependencies: [{ id: "editorlm.core", version: shared.version }] };
    const sql = await preparePublication([shared, independent].map(release => ({ envelope: envelope(release), assetDirectory: root })), keys);
    assert.match(sql, /'editorlm.core'/);
    assert.match(sql, /'provider.codex'/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
function envelope(release: CapabilityRelease): SignedCapabilityRelease {
  const bytes = Buffer.from(JSON.stringify(release));
  return { schemaVersion: 1, keyId: "portability-test", payloadBase64: bytes.toString("base64"),
    sha256: createHash("sha256").update(bytes).digest("hex"), signatureBase64: sign(null, bytes, signing.privateKey).toString("base64") };
}
async function cores() {
  return Promise.all(["2.3.5", "2.3.7"].map(async version => {
    const signed = JSON.parse(await fs.readFile(join(process.cwd(), "gateway/skill-service/capability-releases/editorlm.core", version, "envelope.json"), "utf8"));
    return { ...JSON.parse(Buffer.from(signed.payloadBase64, "base64").toString("utf8")), keyId: "portability-test" } as CapabilityRelease;
  }));
}
function gateway(releases: CapabilityRelease[], os: "win32" | "darwin" | "linux", arch: "x64" | "arm64" = "x64",
  controls: { revoke?: string; badSignature?: string; clientVersion?: string } = {}) {
  const authorized: string[] = [];
  const client = new CapabilityGatewayClient({ serviceUrl: "https://skills.example.invalid",
    target: { os, arch, clientVersion: controls.clientVersion ?? "2.7.9" }, trustedKeys: keys,
    sessionProvider: { getActiveAccessToken: async () => "test-token" },
    fetchImplementation: async (input, init) => {
      assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer test-token");
      const url = new URL(String(input));
      let payload: unknown;
      if (url.pathname === "/v1/capabilities/catalog") {
        assert.equal(url.searchParams.get("category"), "core");
        const linux = url.searchParams.get("os") === "linux";
        payload = { schemaVersion: 1, entries: releases.filter(r => r.targets.some(t => (t.os === "linux") === linux)).map(r => {
          const signed = envelope(r);
          if (controls.badSignature === r.version) signed.signatureBase64 = Buffer.alloc(64).toString("base64");
          return { id: r.id, version: r.version, category: r.category, releaseStatus: "published", envelope: signed };
        }) };
      } else {
        assert.equal(url.pathname, "/v1/capabilities/authorize", "Skill portability must not download or resolve native packages");
        const body = JSON.parse(String(init?.body));
        const version = body.releases[0].version;
        if (controls.revoke === version) return new Response(JSON.stringify({ error: "capability_release_revoked" }), { status: 403 });
        authorized.push(version);
        payload = { schemaVersion: 1, authorized: true, releases: body.releases };
      }
      return new Response(JSON.stringify(payload), { headers: { "content-type": "application/json" } });
    } });
  return { client, authorized };
}

test("published desktop/cloud core declarations work in both directions after fresh exact authorization", async () => {
  const releases = await cores();
  assert.deepEqual(releases[0].components, releases[1].components);
  for (const [os, arch, from, to] of [
    ["win32", "x64", "2.3.7", "2.3.5"], ["darwin", "arm64", "2.3.7", "2.3.5"], ["linux", "x64", "2.3.5", "2.3.7"],
  ] as const) {
    const { client, authorized } = gateway(releases, os, arch);
    assert.equal((await client.equivalentCoreSkillRelease(from)).version, to);
    assert.deepEqual(authorized, [from, to]);
  }
});

test("core portability rejects changed declarations, assets, dependencies, client floors and unauthorized releases", async () => {
  for (const change of ["declaration", "asset", "dependency", "handler", "client", "target", "missing"] as const) {
    const releases = await cores();
    const native = releases[0];
    if (change === "declaration") native.components[0].config!.skills![0].description += "changed";
    if (change === "asset") native.assets.push({ path: "extra.txt", size: 1, sha256: "a".repeat(64) });
    if (change === "dependency") native.dependencies.push({ id: "provider.codex", version: "2.3.5" });
    if (change === "handler") native.components.push({ type: "managed-data", handlerVersion: 1 });
    if (change === "client") releases[1].minimumClientVersion = "99.0.0";
    if (change === "target") native.targets = [{ os: "darwin", arch: "arm64" }];
    if (change === "missing") releases.pop();
    const { client, authorized } = gateway(releases, "win32");
    await assert.rejects(client.equivalentCoreSkillRelease("2.3.7"), /capability_core_equivalence_unavailable/);
    assert.deepEqual(authorized, []);
  }
  for (const version of ["2.3.5", "2.3.7"]) {
    const releases = await cores();
    await assert.rejects(gateway(releases, "win32", "x64", { revoke: version }).client.equivalentCoreSkillRelease("2.3.7"), /capability_release_revoked/);
    await assert.rejects(gateway(releases, "win32", "x64", { badSignature: version }).client.equivalentCoreSkillRelease("2.3.7"), /capability_signature_invalid/);
  }
});

test("desktop settings cannot silently remove a shared cloud-only assistant", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-shared-host-"));
  const saved = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  try {
    process.env.EDITORLM_DESKTOP_SESSION_FILE = "test-session.json";
    const project = join(root, "project"), { client } = gateway(await cores(), "win32");
    await writeProjectCapabilities(project, { schemaVersion: 1, hosts: ["codex", "github-copilot"], enabled: {}, pendingReload: false });
    const settingsPath = join(project, ".editorlm/PROJECT_SETTINGS.md"), statePath = join(project, ".editorlm/state/capabilities.json");
    await fs.writeFile(settingsPath, buildProjectSettingsMarkdown({ layoutVersion: 2, conversation: "Hebrew", artifact: "Hebrew" }));
    const before = await Promise.all([statePath, settingsPath].map(p => fs.readFile(p, "utf8")));
    const service = new CapabilityService({ project, root: join(root, "cache"), scope: "shared-host", keys, gateway: client, tessdata: join(root, "ocr"),
      confirm: async () => assert.fail("No confirmation"), confirmChange: async () => assert.fail("No changes"), installHost: async () => assert.fail("No host installation") });
    await assert.rejects(service.installSetup(["editorlm.core", "provider.codex"],
      { hosts: ["codex"], settings: { conversation: "Hebrew", artifact: "Hebrew" } }, "shared-host-settings", true), /capability_shared_host_unavailable/);
    assert.deepEqual(await Promise.all([statePath, settingsPath].map(p => fs.readFile(p, "utf8"))), before);
  } finally {
    if (saved === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE; else process.env.EDITORLM_DESKTOP_SESSION_FILE = saved;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("settings reject a native core downgrade before confirmation or project writes", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-core-downgrade-"));
  try {
    const project = join(root, "project"), releases = await cores(), native = releases[0];
    await writeProjectCapabilities(project, { schemaVersion: 1, hosts: [], pendingReload: false,
      enabled: { "editorlm.core": { version: "2.3.7", enabledAt: new Date().toISOString(), skills: releases[1].components[0].config!.skills } } });
    const statePath = join(project, ".editorlm/state/capabilities.json"), settingsPath = join(project, ".editorlm/PROJECT_SETTINGS.md");
    await fs.writeFile(settingsPath, buildProjectSettingsMarkdown({ layoutVersion: 2, conversation: "Hebrew", artifact: "Hebrew" }));
    const before = await Promise.all([statePath, settingsPath].map(p => fs.readFile(p, "utf8")));
    const service = new CapabilityService({ project, root: join(root, "cache"), scope: "downgrade", keys, tessdata: join(root, "ocr"),
      gateway: { catalog: async () => [native], resolve: async () => ({ releases: [native], envelopes: [envelope(native)], totalBytes: 0 }), authorize: async () => {}, asset: async () => assert.fail("No download") },
      confirm: async () => assert.fail("No confirmation"), confirmChange: async () => assert.fail("No changes"), installHost: async () => assert.fail("No host installation") });
    const operation = await service.installSetup(["editorlm.core"], { hosts: [], settings: { conversation: "Hebrew", artifact: "Hebrew" } }, "blocked-core-downgrade", true);
    await assert.rejects(service.verifySetupWhenSettled(operation.operationId), /capability_core_downgrade_blocked/);
    assert.deepEqual(await Promise.all([statePath, settingsPath].map(p => fs.readFile(p, "utf8"))), before);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("missing core metadata uses signed native declarations without changing shared files; damaged or optional metadata never falls back", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-portable-core-"));
  try {
    const project = join(root, "project"), cache = join(root, "cache"), releases = await cores();
    const skills = releases[1].components[0].config!.skills!;
    await writeProjectCapabilities(project, { schemaVersion: 1, hosts: ["codex", "claude-code", "github-copilot"], pendingReload: false,
      enabled: { "editorlm.core": { version: "2.3.7", enabledAt: new Date().toISOString(), skills } } });
    const statePath = join(project, ".editorlm/state/capabilities.json"), settingsPath = join(project, ".editorlm/PROJECT_SETTINGS.md");
    await fs.writeFile(settingsPath, "Keep Hebrew and user model settings");
    await fs.mkdir(join(project, "work"));
    const docPath = join(project, "work/document.md");
    await fs.writeFile(docPath, "Keep the user's document");
    const paths = [statePath, settingsPath, docPath];
    const before = await Promise.all(paths.map(p => fs.readFile(p, "utf8")));
    const { client } = gateway(releases, "win32");
    const service = new CapabilityService({ project, root: cache, scope: "portability", keys, gateway: client, tessdata: join(root, "ocr"),
      confirm: async () => assert.fail("No setup"), confirmChange: async () => assert.fail("No changes"), installHost: async () => assert.fail("No host installation") });
    await assert.rejects(verifyCachedRelease(cache, "editorlm.core", "2.3.7", keys), error => error instanceof CapabilityCacheMissingError);
    assert.deepEqual(await service.authorizeSkill("editorlm-document-review"), { id: "editorlm.core", version: "2.3.5" });
    await assert.rejects(fs.stat(cache), { code: "ENOENT" }, "Read-only portability creates no cache or installation");
    assert.deepEqual(await Promise.all(paths.map(p => fs.readFile(p, "utf8"))), before);
    await fs.mkdir(join(cache, "envelopes"), { recursive: true });
    const envelopePath = join(cache, "envelopes/editorlm.core@2.3.7.json");
    await fs.writeFile(envelopePath, "damaged");
    await assert.rejects(service.authorizeSkill("editorlm-document-review"), error =>
      error instanceof Error && error.message === "capability_cache_integrity_invalid" && !(error instanceof CapabilityCacheMissingError));
    await fs.unlink(envelopePath);
    const optional = { schemaVersion: 1 as const, hosts: ["codex" as const], pendingReload: false,
      enabled: { "expertise.test": { version: "2.3.7", enabledAt: new Date().toISOString(), skills } } };
    await writeProjectCapabilities(project, optional);
    await assert.rejects(service.authorizeSkill("editorlm-document-review"), error => error instanceof CapabilityCacheMissingError);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
