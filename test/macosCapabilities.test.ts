import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import test from "node:test";
import type { CapabilityRelease, SignedCapabilityRelease } from "../src/capabilities/contracts.js";
import type { CapabilityOperation } from "../src/capabilities/manager.js";
import { readProjectCapabilities, type AgentHost } from "../src/capabilities/projectState.js";
import { resolveCapabilityReleases } from "../src/capabilities/resolver.js";
import { CapabilityService } from "../src/capabilities/service.js";
import { hasUsageConsent, missingHostConsent } from "../src/core/usageConsent.js";
import { CapabilityGatewayClient } from "../src/gateway/capabilityGatewayClient.js";

const requireScript = createRequire(resolve("package.json"));
const { buildPackages } = requireScript("./scripts/build-capability-packages.cjs");
const { signRelease } = requireScript("./scripts/sign-capability-release.cjs");

test("Mac candidate declarations resolve all three providers on both architectures without widening optional packages", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-mac-packages-"));
  try {
    const defaults = buildPackages(process.cwd(), join(root, "windows"), "test-key", "2.2.0", { legacyPlatformCore: true }) as CapabilityRelease[];
    // Model the previously published Windows catalog independently of the current service floor.
    for (const release of defaults) release.minimumClientVersion = "2.4.5";
    assert.ok(defaults.every(release => release.targets.length === 1 && release.targets[0].os === "win32"));
    const releases = buildPackages(process.cwd(), join(root, "mac"), "test-key", "2.3.0", { legacyPlatformCore: true, includeMacos: true }) as CapabilityRelease[];
    assert.equal(releases.length, 5);
    const copilot = releases.find(release => release.id === "provider.github-copilot")!;
    assert.equal(copilot.minimumClientVersion, "2.6.41");
    for (const arch of ["arm64", "x64"] as const) assert.throws(() => resolveCapabilityReleases(
      [{ id: copilot.id, version: copilot.version }], releases,
      { os: "darwin", arch, clientVersion: "2.6.40" }), /capability_client_incompatible/);
    const medical = releases.find(release => release.id === "medical.il-disability")!;
    assert.deepEqual(medical.targets, [{ os: "win32", arch: "x64" }]);
    assert.equal(medical.minimumClientVersion, "2.6.14", "Older Windows clients must not select a release whose exact core is too new");
    for (const arch of ["arm64", "x64"] as const) {
      const target = { os: "darwin", arch, clientVersion: "2.6.41" } as const;
      for (const host of ["codex", "claude-code", "github-copilot"]) {
        const requested = [{ id: `provider.${host}`, version: "2.3.0" }];
        const plan = resolveCapabilityReleases(requested, releases, target);
        assert.deepEqual(plan.map(release => release.id), ["editorlm.core", `provider.${host}`]);
        assert.ok(plan.every(release => release.assets.length === 0));
        assert.throws(() => resolveCapabilityReleases([{ id: `provider.${host}`, version: "2.2.0" }], defaults, target), /capability_platform_incompatible/);
        assert.throws(() => resolveCapabilityReleases(requested, releases, { ...target, clientVersion: "2.5.20" }), /capability_client_incompatible/);
      }
      assert.throws(() => resolveCapabilityReleases([{ id: medical.id, version: medical.version }], releases, target), /capability_platform_incompatible/);
    }
    assert.equal(resolveCapabilityReleases(releases.map(({ id, version }) => ({ id, version })), releases,
      { os: "win32", arch: "x64", clientVersion: "2.6.41" }).length, 5);
    // Exercise the real server's newest-compatible selection as well as the
    // client's exact dependency resolver. A widened core must not strand old clients.
    const key = generateKeyPairSync("ed25519");
    const rows = [...defaults, ...releases].map(release => ({ capability_id: release.id, version: release.version,
      category: release.category, release_status: "published",
      signed_envelope: signRelease(Buffer.from(JSON.stringify(release)), key.privateKey.export({ type: "pkcs8", format: "pem" })).envelope }));
    const serverCheck = spawnSync(process.env.EDITORLM_TEST_SERVICE_PYTHON ?? "python", ["-c", `
import json,sys
sys.path.insert(0,sys.argv[1])
from capability_resolution import resolve_releases
rows=json.load(sys.stdin)
ids=['editorlm.core','provider.codex','provider.claude-code','medical.il-disability']
for client,expected in [('2.5.20','2.2.0'),('2.6.14','2.3.0')]:
 result=resolve_releases(rows,[{'id':i} for i in ids],client,'win32','x64')
 assert len(result['releases'])==4 and all(r['version']==expected for r in result['releases'])
for arch in ['arm64','x64']:
 result=resolve_releases(rows,[{'id':i} for i in ids[:3]],'2.6.14','darwin',arch)
 assert len(result['releases'])==3 and all(r['version']=='2.3.0' for r in result['releases'])
 try: resolve_releases(rows,[{'id':'medical.il-disability'}],'2.6.14','darwin',arch)
 except ValueError as error: assert str(error)=='capability_release_unavailable'
 else: raise AssertionError('Mac medical release unexpectedly offered')
`, resolve("gateway/skill-service")], { input: JSON.stringify(rows), encoding: "utf8", windowsHide: true, timeout: 10_000 });
    assert.equal(serverCheck.status, 0, `${serverCheck.error ?? ""}\n${serverCheck.stderr}`);
    assert.throws(() => buildPackages(process.cwd(), join(root, "bad"), "test-key", "2.3.0", { legacyPlatformCore: true, includeMacos: "yes" }), /boolean/);
    await assert.rejects(fs.stat(join(root, "bad")), { code: "ENOENT" });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("signed Mac candidates complete isolated setup for each host selection; incompatible and corrupt catalog entries stay blocked", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-mac-setup-"));
  try {
    const releases = buildPackages(process.cwd(), join(root, "packages"), "test-key", "2.3.0", { legacyPlatformCore: true, includeMacos: true }) as CapabilityRelease[];
    const key = generateKeyPairSync("ed25519");
    const entries = releases.map(release => ({ id: release.id, version: release.version, category: release.category, releaseStatus: "published",
      envelope: signRelease(Buffer.from(JSON.stringify(release)), key.privateKey.export({ type: "pkcs8", format: "pem" })).envelope as SignedCapabilityRelease }));
    const keys = new Map([["test-key", key.publicKey.export({ type: "spki", format: "pem" }).toString()]]);
    for (const arch of ["arm64", "x64"] as const) {
      const target = { os: "darwin", arch, clientVersion: "2.6.41" } as const;
      const gateway = new CapabilityGatewayClient({ serviceUrl: "https://skills.example.invalid", target, trustedKeys: keys,
        sessionProvider: { getActiveAccessToken: async () => "test-token" },
        fetchImplementation: async (url, init) => {
          const pathname = new URL(String(url)).pathname;
          if (pathname.endsWith("/catalog")) return Response.json({ schemaVersion: 1, entries });
          const body = JSON.parse(String(init?.body));
          if (pathname.endsWith("/authorize")) return Response.json({ schemaVersion: 1, authorized: true, releases: body.releases });
          assert.ok(pathname.endsWith("/resolve"), "No asset downloads expected for core/provider setup");
          assert.equal(body.os, "darwin");
          assert.equal(body.arch, arch);
          const ids = new Set(["editorlm.core", ...body.releases.map((item: { id: string }) => item.id)]);
          return Response.json({ schemaVersion: 1, releases: entries.filter(entry => ids.has(entry.id)), totalBytes: 0 });
        },
      });
      assert.deepEqual((await gateway.catalog()).map(release => release.id), ["editorlm.core", "provider.codex", "provider.claude-code", "provider.github-copilot"]);
      for (const hosts of [["codex"], ["claude-code"], ["github-copilot"], ["codex", "claude-code"], ["codex", "github-copilot"], ["claude-code", "github-copilot"], ["codex", "claude-code", "github-copilot"]] as AgentHost[][]) {
        const directory = join(root, `${arch}-${hosts.join("-")}`);
        const project = join(directory, "project");
        await fs.mkdir(project, { recursive: true });
        await fs.writeFile(join(project, "user-note.txt"), "Preserved");
        const installed: AgentHost[] = [];
        let confirmations = 0;
        const service = new CapabilityService({ root: join(directory, "cache"), project, scope: directory, keys, gateway,
          tessdata: join(directory, "tessdata"), confirm: async () => { confirmations++; return true; }, confirmChange: async () => true,
          installHost: async host => { installed.push(host); }, isHostConfigured: async host => installed.includes(host),
        });
        const operation = await service.installSetup(["editorlm.core", ...hosts.map(host => `provider.${host}`)],
          { hosts, settings: { conversation: "Hebrew", artifact: "English" } }, `setup-${arch}-${hosts.join("-")}`);
        let state: CapabilityOperation = operation;
        const deadline = Date.now() + 15_000;
        while (!["awaiting_host_reload", "failed", "completed", "cancelled"].includes(state.state) && Date.now() < deadline) {
          await pause(25);
          state = await service.dispatch({ action: "status", operation_id: operation.operationId }) as CapabilityOperation;
        }
        assert.equal(state.state, "awaiting_host_reload", state.error);
        assert.equal(confirmations, 1);
        assert.deepEqual(installed.sort(), [...hosts].sort());
        await service.completeSetup(operation.operationId);
        assert.equal((await service.dispatch({ action: "status", operation_id: operation.operationId }) as CapabilityOperation).state, "completed");
        const settings = await readProjectCapabilities(project);
        assert.deepEqual(settings.hosts.sort(), [...hosts].sort());
        assert.equal(settings.pendingReload, false);
        assert.equal(await fs.readFile(join(project, "user-note.txt"), "utf8"), "Preserved");
        const ocrFiles = await fs.readdir(join(directory, "tessdata")).catch(() => []);
        assert.ok(!ocrFiles.some(name => name.endsWith(".traineddata") || name === "editorlm-languages.json"));
      }
      const medical = entries.find(entry => entry.id === "medical.il-disability")!;
      const original = medical.envelope;
      medical.envelope = { ...original, signatureBase64: Buffer.alloc(64).toString("base64") };
      await assert.rejects(gateway.catalog(), /capability_signature_invalid/);
      medical.envelope = original;
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("Mac installer writes current base consent without approving either host", async () => {
  await fs.mkdir("output", { recursive: true });
  const root = await fs.mkdtemp(join(resolve("output"), "editorlm-mac-consent-"));
  try {
    const source = (await fs.readFile("installer/macos/Install-EditorLM.command", "utf8")).replace(/\r\n/g, "\n");
    const start = source.indexOf('mkdir -p "$(dirname "$CONSENT_PATH")"');
    const end = source.indexOf('\nTEMP_ROOT="$(mktemp', start);
    assert.ok(start > 0 && end > start);
    const consent = join(root, "state", "usage-consent.json");
    const bash = process.platform === "win32" ? join(process.env.ProgramFiles ?? "C:/Program Files", "Git/bin/bash.exe") : "/bin/bash";
    const result = spawnSync(bash, ["-c", 'set -eu\nCONSENT_PATH="$1"\n' + source.slice(start, end), "consent-test", "state/usage-consent.json"],
      { cwd: root, encoding: "utf8", windowsHide: true, timeout: 10_000 });
    assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stderr}`);
    assert.equal(await hasUsageConsent(consent), true);
    assert.deepEqual(await missingHostConsent(["codex", "claude-code"], consent), ["codex", "claude-code"]);
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
