import { coreSkills } from "./projectFixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { CapabilityService } from "../src/capabilities/service.js";
import { commitInstalledState, cacheRelease } from "../src/capabilities/state.js";
import { readProjectCapabilities, writeProjectCapabilities } from "../src/capabilities/projectState.js";
import { initializeProject } from "../src/project/projectInitializer.js";
import { readProjectSettings, updateProjectLanguageSettings, buildProjectSettingsMarkdown } from "../src/core/projectSettings.js";
import { CapabilityContractError, type CapabilityRelease } from "../src/capabilities/contracts.js";
import type { AgentHost } from "../src/capabilities/projectState.js";
import { readInstalledState } from "../src/capabilities/state.js";
import { setupOcrLanguages } from "../src/core/languages.js";
import { CapabilityServiceUnavailableError } from "../src/gateway/capabilityGatewayClient.js";
import { ManagedServiceUnavailableError } from "../src/gateway/managedReadDeadline.js";
import { trackRegistration, removeTrackedRegistration, listTrackedRegistrations } from "../src/integrations/registrationInventory.js";
import { updateOwnedCodexRegistration } from "../src/integrations/codexMcpOwnership.js";
import { refreshManagedProjectAssets } from "../src/project/projectAssets.js";
import { readProjectLayoutVersion } from "../src/core/projectLayout.js";
import { currentCapabilityReleases } from "./capabilityReleaseFixture.js";

test("approved English starter configures both preinstalled assistants without downloading assets or opening setup", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-cloud-starter-"));
  try {
    const project = join(root, "project1"), ids = ["editorlm.core", "provider.codex", "provider.claude-code"];
    const signed = currentCapabilityReleases(root);
    const releases = signed.releases.filter(release => ids.includes(release.id));
    const envelopes = signed.envelopes.filter((_, i) => ids.includes(signed.releases[i].id));
    const hosts: AgentHost[] = ["codex", "claude-code"], connected = new Set<AgentHost>();
    const settings = {conversation:"English", artifact:"English"} as const;
    await writeProjectCapabilities(project, {schemaVersion:1, hosts:[], enabled:{}, pendingReload:false});
    await initializeProject(project, settings);
    const service = new CapabilityService({project, root:join(root,"cache"), scope:"starter", keys:signed.keys,
      tessdata:join(root,"tessdata"), confirm:async () => assert.fail("unexpected setup prompt"), confirmChange:async () => false,
      gateway:{catalog:async () => releases, resolve:async () => ({releases,envelopes,totalBytes:0}),
        authorize:async () => {}, asset:async () => assert.fail("unexpected download")},
      installHost:async host => { connected.add(host); }, isHostConfigured:async host => connected.has(host)});
    const operation = await service.installSetup(ids, {hosts,settings}, "cloud-first-project-v1", true, async () => true);
    await service.verifySetupWhenSettled(operation.operationId);
    const state = await readProjectCapabilities(project);
    assert.deepEqual(new Set(state.hosts), new Set(hosts));
    assert.deepEqual(connected, new Set(hosts));
    assert.equal(state.pendingReload, false);
    assert.deepEqual(Object.keys(state.enabled).sort(), ids.sort());
  } finally { await fs.rm(root, {recursive:true, force:true}); }
});

test("incompatible signed core is refused before setup changes and retries with the published replacement", async () => {
  for (const version of ["1.4.0", "2.1.0"]) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-core-preflight-"));
    const project = join(root, "project");
    const historical = JSON.parse(await fs.readFile(join(process.cwd(), "gateway/skill-service/capability-releases/editorlm.core", version, "envelope.json"), "utf8"));
    const oldCore = JSON.parse(Buffer.from(historical.payloadBase64, "base64").toString("utf8")) as CapabilityRelease;
    const current = currentCapabilityReleases(root);
    const provider = current.releases.find(release => release.id === "provider.codex")!;
    let core = oldCore;
    let confirmations = 0, downloads = 0, installs = 0, rollbacks = 0;
    const service = new CapabilityService({ root: join(root, "cache"), project, scope: "preflight", keys: current.keys,
      tessdata: join(root, "tessdata"), confirm: async () => { confirmations++; return true; }, confirmChange: async () => true,
      installHost: async () => { installs++; }, disableHost: async () => { rollbacks++; },
      gateway: { catalog: async () => [core, provider], resolve: async () => ({ releases: [provider, core], totalBytes: 0 }),
        authorize: async () => {}, asset: async () => { downloads++; throw Error("No assets expected"); } },
    });
    try {
      await fs.mkdir(project);
      await fs.writeFile(join(project, "user-note.txt"), "Preserve my project");
      const operation = await service.installSetup([core.id, provider.id], { hosts: ["codex"], settings: { conversation: "Hebrew", artifact: "Hebrew" } }, "preflight-key");
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt) await service.dispatch({ action: "resume", operation_id: operation.operationId });
        const result = await settle(service, operation.operationId);
        assert.equal(result.state, "failed");
        assert.equal(result.error, "capability_skill_declaration_mismatch");
        assert.equal(result.externalEffects?.includes("managed-rollback-requires-repair") ?? false, false);
        assert.deepEqual([confirmations, downloads, installs, rollbacks], [0, 0, 0, 0]);
        assert.deepEqual(await fs.readdir(project), ["user-note.txt"]);
        assert.equal(await fs.readFile(join(project, "user-note.txt"), "utf8"), "Preserve my project");
      }
      core = current.releases.find(release => release.id === "editorlm.core")!;
      let reviews = 0;
      await service.resumeSetup(operation.operationId, async (_plan, setup) => {
        reviews++;
        assert.deepEqual(setup?.hosts, ["codex"]);
        assert.equal(setup?.settings.conversation, "Hebrew");
        return true;
      });
      const recovered = await settle(service, operation.operationId);
      assert.deepEqual([reviews, confirmations], [1, 0]);
      assert.equal(recovered.state, "awaiting_host_reload", recovered.error);
      assert.equal(installs, 1);
      assert.equal(rollbacks, 0);
      assert.equal(await fs.readFile(join(project, "user-note.txt"), "utf8"), "Preserve my project");
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

test("fresh setup and repeated retry retire failed Codex intents without rolling back unrelated configuration", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-setup-foreign-connection-"));
  const project = join(root, "project"), config = join(root, "config.toml"), inventory = join(root, "inventory");
  const owner = JSON.stringify([join(root, "storage"), project]);
  const original = '[mcp_servers.editorlm]\ncommand = "user-owned"\n';
  const releases: CapabilityRelease[] = (["claude-code", "codex"] as AgentHost[]).map(host => ({ ...base, id: `provider.${host}`,
    components: [{ type: "provider", handlerVersion: 1, config: { host } }] }));
  const skills = (await fs.readdir(join(__dirname, "../../resources/project-shell/skills/stubs")))
    .filter(name => !name.startsWith("medical-"))
    .map(name => ({ name: `editorlm-${name}`, description: "Core workflow" }));
  releases.unshift({ ...base, id: "editorlm.core", category: "core", components: [{ type: "managed-skills", handlerVersion: 1, config: { skills } }] });
  const manifestPath = join(project, ".editorlm/state/managed-skill-stubs.json");
  let appliedManifest = "";
  const service = new CapabilityService({ root: join(root, "cache"), project, scope: "fixture", keys: new Map(),
    tessdata: join(root, "tessdata"), confirm: async () => true, confirmChange: async () => true,
    installHost: async host => {
      appliedManifest = await fs.readFile(manifestPath, "utf8");
      if (host === "codex") await trackRegistration({ host, owner, project, extensionPath: join(root, "extension"), configPath: config },
        () => updateOwnedCodexRegistration(config, owner, { command: process.execPath, serverPath: join(root, "server.js"), registryPath: join(root, "registry"), medical: false }), inventory);
    },
    disableHost: async host => { if (host === "codex") await removeTrackedRegistration(host, owner, inventory); },
    gateway: { catalog: async () => releases, resolve: async () => ({ releases, totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
  });
  try {
    await fs.writeFile(config, original);
    const operation = await service.installSetup(releases.map(release => release.id), { hosts: ["claude-code", "codex"], settings: { conversation: "English", artifact: "English" } }, "setup-retry");
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await service.dispatch({ action: "resume", operation_id: operation.operationId });
      const result = await settle(service, operation.operationId);
      assert.equal(result.state, "failed");
      assert.equal(result.error, "codex_mcp_ownership_conflict");
      assert.ok(!result.externalEffects?.includes("managed-rollback-requires-repair"));
      assert.equal(await fs.readFile(config, "utf8"), original);
      const receipt = JSON.parse(await fs.readFile(join(project, ".editorlm", "state", "capability-transactions", `${operation.operationId}.json`), "utf8"));
      assert.equal(receipt.beforeInitialized, false, "Retry must retain the original fresh-install baseline");
      assert.equal((await listTrackedRegistrations(inventory)).length, 0, `failed attempt ${attempt} left an intent: ${JSON.stringify(result)}`);
      assert.equal(JSON.parse(await fs.readFile(manifestPath, "utf8")).skills.length, 0);
      if (attempt === 0) {
        // Recreate the old release's interrupted rollback: baseline restored,
        // but installed envelopes still recorded and recovery required.
        await fs.writeFile(manifestPath, appliedManifest);
        await assert.rejects(refreshManagedProjectAssets(project, await readProjectLayoutVersion(project)), /capability_state_repair_required/);
        const journal = join(root, "cache/transactions", `${operation.operationId}.json`);
        const saved = JSON.parse(await fs.readFile(journal, "utf8"));
        saved.externalEffects.push("managed-rollback-requires-repair");
        await fs.writeFile(journal, JSON.stringify(saved));
      }
    }
    // Simulate a user-resolved conflict in this isolated fixture, then normal retry.
    await fs.writeFile(config, "");
    await service.dispatch({ action: "resume", operation_id: operation.operationId });
    assert.equal((await settle(service, operation.operationId)).state, "awaiting_host_reload");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("adding French OCR or changing output language preserves existing source defaults", () => {
  assert.deepEqual(setupOcrLanguages(["heb"], ["fra"]), ["heb"]);
  assert.deepEqual(setupOcrLanguages(["fra"], []), ["fra"]);
  assert.deepEqual(setupOcrLanguages(undefined, ["fra"]), ["eng", "fra", "heb"]);
  assert.deepEqual(setupOcrLanguages(undefined, []), ["eng", "heb"]);
});

const base: CapabilityRelease = { schemaVersion: 1, keyId: "test", id: "provider.claude-code", version: "1.0.0", category: "provider",
  minimumClientVersion: "1.4.0", defaultLocale: "en", locales: { en: { title: "Claude", description: "Test" } },
  targets: [{ os: "win32", arch: "x64" }], dependencies: [], components: [{ type: "provider", handlerVersion: 1, config: { host: "claude-code" } }], assets: [] };

test("a failed provider preserves the other host in either order and can be retried or explicitly deselected", async () => {
  for (const failed of ["codex", "claude-code"] as AgentHost[]) for (const resolution of ["retry", "deselect", "fatal-retry"] as const) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-partial-provider-"));
    const project = join(root, "project"), cache = join(root, "cache");
    const working: AgentHost = failed === "codex" ? "claude-code" : "codex";
    let failure: "pending" | "fatal" | undefined = "pending";
    const calls: AgentHost[] = [], disabled: AgentHost[] = [];
    let ready = false;
    const releases: CapabilityRelease[] = (["codex", "claude-code"] as AgentHost[]).map(host => ({ ...base, id: `provider.${host}`, components: [{ type: "provider", handlerVersion: 1, config: { host } }] }));
    const options = { root: cache, project, scope: "partial", keys: new Map<string, string>(), tessdata: join(root, "tessdata"), confirm: async () => true, confirmChange: async () => true,
      installHost: async (host: AgentHost) => { calls.push(host); if (host === failed && failure) throw failure === "pending" ? new CapabilityContractError("provider_installation_pending") : Error("codex_mcp_ownership_conflict"); },
      disableHost: async (host: AgentHost) => { disabled.push(host); }, isHostConfigured: async () => ready,
      gateway: { catalog: async () => releases, resolve: async (ids: { id: string }[]) => ({ releases: releases.filter(release => ids.some(item => item.id === release.id)), totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    };
    try {
      let service = new CapabilityService(options);
      const operation = await service.installSetup(releases.map(item => item.id), { hosts: ["codex", "claude-code"], settings: { conversation: "Hebrew", artifact: "Hebrew" } }, "partial-key");
      const partial = await settle(service, operation.operationId);
      assert.equal(partial.state, "failed", partial.error);
      assert.equal(partial.error, "provider_installation_pending");
      assert.deepEqual(partial.pendingProviders, [failed]);
      assert.deepEqual((await readProjectCapabilities(project)).hosts, [working]);
      assert.equal(disabled.length, 0);
      assert.deepEqual(Object.values((await readInstalledState(cache)).profiles)[0].releases.map(item => item.id), [`provider.${working}`]);
      await assert.rejects(service.completeSetup(operation.operationId), /capability_not_ready/);
      await assert.rejects(service.deselectPendingHost(operation.operationId, failed), /capability_ready_provider_required/);
      ready = true;
      service = new CapabilityService(options); // Simulate a window/process restart.
      if (resolution === "deselect") {
        await service.deselectPendingHost(operation.operationId, failed);
        await service.completeSetup(operation.operationId);
        assert.deepEqual(disabled, [failed]);
        assert.equal((await service.dispatch({ action: "resume", operation_id: operation.operationId }) as any).state, "completed");
      } else {
        failure = resolution === "fatal-retry" ? "fatal" : undefined;
        const retry = await service.dispatch({ action: "resume", operation_id: operation.operationId }) as any;
        assert.notEqual(retry.operationId, operation.operationId);
        const result = await settle(service, retry.operationId);
        assert.equal(result.state, resolution === "fatal-retry" ? "failed" : "awaiting_host_reload", result.error);
        assert.equal(calls.filter(host => host === working).length, 1, "Retry must not reinstall the successful host");
        assert.ok((await readProjectCapabilities(project)).enabled[`provider.${working}`]);
        assert.ok(!disabled.includes(working), "Retry rollback must retain the committed first host");
        if (resolution === "retry") {
          await service.completeSetup(retry.operationId); // Previous host's observation remains valid.
          assert.equal((await readProjectCapabilities(project)).pendingReload, false);
        } else {
          assert.ok((await service.hostStatus(retry.operationId)).some(item => item.host === failed && item.pending));
          const restoredId = await service.deselectPendingHost(retry.operationId, failed);
          await service.completeSetup(restoredId);
          assert.equal((await readProjectCapabilities(project)).pendingReload, false);
        }
      }
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

test("fresh-profile Copilot setup never rolls back other assistants, including after restart and retry", async () => {
  for (const hosts of [["github-copilot", "codex", "claude-code"], ["claude-code", "codex", "github-copilot"]] as AgentHost[][]) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-fresh-copilot-"));
    const project = join(root, "project"), cache = join(root, "cache");
    let copilotReady = false, claudeReady = false;
    const calls: AgentHost[] = [], checks: AgentHost[] = [];
    const releases: CapabilityRelease[] = hosts.map(host => ({ ...base, id: `provider.${host}`, components: [{ type: "provider", handlerVersion: 1, config: { host } }] }));
    const options = { root: cache, project, scope: "fresh-copilot", keys: new Map<string, string>(), tessdata: join(root, "tessdata"), confirm: async () => true, confirmChange: async () => true,
      installHost: async (host: AgentHost) => { calls.push(host); if (host === "github-copilot" && !copilotReady) throw new CapabilityContractError("copilot_unavailable"); },
      disableHost: async () => assert.fail("Pending Copilot must not roll back other hosts"),
      isHostConfigured: async (host: AgentHost) => { checks.push(host); return host === "claude-code" ? claudeReady : host === "github-copilot" ? copilotReady : true; },
      gateway: { catalog: async () => releases, resolve: async (ids: { id: string }[]) => ({ releases: releases.filter(release => ids.some(item => item.id === release.id)), totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    };
    try {
      let service = new CapabilityService(options);
      const operation = await service.installSetup(releases.map(item => item.id), { hosts, settings: { conversation: "Hebrew", artifact: "Hebrew" } }, "clean-profile");
      const partial = await settle(service, operation.operationId);
      assert.deepEqual(partial.pendingProviders, ["github-copilot"]);
      assert.equal(partial.failures?.[0].reason, "copilot_unavailable");
      assert.deepEqual(calls, hosts, "All selected providers are attempted");
      await assert.rejects(service.checkSetup(operation.operationId), /capability_setup_check_failed/);
      assert.ok(checks.includes("codex") && checks.includes("claude-code"), "A failed check cannot skip another host");
      assert.ok(!checks.includes("github-copilot"), "An uninstalled provider is never marked checked");
      assert.equal((await service.hostStatus(operation.operationId)).find(item => item.host === "codex")?.ready, true);
      service = new CapabilityService(options); // Fresh extension host, durable partial commit.
      claudeReady = true;
      await service.checkSetup(operation.operationId);
      assert.equal((await service.hostStatus(operation.operationId)).filter(item => item.ready).length, 2);
      assert.equal((await readProjectCapabilities(project)).pendingReload, true);
      await assert.rejects(service.completeSetup(operation.operationId), /capability_not_ready/);
      copilotReady = true;
      const retry = await service.dispatch({ action: "resume", operation_id: operation.operationId }) as any;
      assert.equal((await settle(service, retry.operationId)).state, "awaiting_host_reload");
      await service.checkSetup(retry.operationId);
      assert.equal((await service.hostStatus(retry.operationId)).filter(item => item.ready).length, 3);
      assert.deepEqual(calls.slice(hosts.length), ["github-copilot"]);
      assert.equal((await readProjectCapabilities(project)).pendingReload, false);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

test("a failed selected provider blocks completion until the user deselects it", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-no-provider-"));
  const project = join(root, "project");
  const service = new CapabilityService({ root: join(root, "cache"), project, scope: "none", keys: new Map(), tessdata: join(root, "data"), confirm: async () => true, confirmChange: async () => true,
    installHost: async () => { throw new CapabilityContractError("provider_installation_pending"); }, isHostConfigured: async () => false,
    gateway: { catalog: async () => [base], resolve: async () => ({ releases: [base], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() } });
  try {
    const operation = await service.installSetup([base.id], { hosts: ["claude-code"], settings: { conversation: "English", artifact: "English" } }, "none-key");
    assert.equal((await settle(service, operation.operationId)).error, "provider_installation_pending");
    const state = await readProjectCapabilities(project);
    assert.deepEqual(state.hosts, []);
    assert.equal(state.pendingReload, true);
    assert.deepEqual(await service.hostStatus(operation.operationId), [{ host: "claude-code", ready: false, pending: true }]);
    await assert.rejects(service.completeSetup(operation.operationId), /capability_not_ready/);
    await service.deselectPendingHost(operation.operationId, "claude-code");
    await service.completeSetup(operation.operationId);
    assert.deepEqual(await service.hostStatus(operation.operationId), []);
    assert.equal((await readProjectCapabilities(project)).pendingReload, false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("chronological setup of signed current packages verifies each host after restart without duplicate stubs", async () => {
  for (const hosts of [[], ["codex"], ["claude-code"], ["codex", "claude-code"]] as const) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-real-core-"));
    try {
      const ids = ["editorlm.core", ...hosts.map(host => `provider.${host}`)];
      const fixture = currentCapabilityReleases(root);
      const envelopes = fixture.envelopes.filter((_, index) => ids.includes(fixture.releases[index].id));
      const releases: CapabilityRelease[] = envelopes.map(envelope => JSON.parse(Buffer.from(envelope.payloadBase64, "base64").toString("utf8")));
      const project = join(root, "project");
      const installed: string[] = [];
      const ready = new Set<AgentHost>();
      let authorizationCalls = 0;
      let sourcesReady = false;
      const options = { root: join(root, "cache"), project, scope: "real-core", keys: fixture.keys, tessdata: join(root, "tessdata"),
        confirm: async () => { throw Error("Setup must use inline confirmation"); }, confirmChange: async () => false, installHost: async (host: AgentHost) => { installed.push(host); },
        isHostConfigured: async (host: AgentHost) => ready.has(host),
        registerMedicalSource: async () => { if (!sourcesReady) throw Error("medical_source_registration_failed"); },
        gateway: { catalog: async () => releases, resolve: async () => ({ releases, envelopes, totalBytes: 0 }), authorize: async () => { authorizationCalls++; }, asset: async () => { throw Error("No core/provider assets expected"); } },
      };
      let service = new CapabilityService(options);
      const operation = await service.installSetup(ids, { hosts: [...hosts], settings: { conversation: "Hebrew", artifact: "Hebrew" } }, "actual-core", false, async (_plan, setup) => {
        assert.deepEqual(setup?.hosts, [...hosts]);
        return true;
      });
      const result = await settle(service, operation.operationId);
      assert.equal(result.state, "awaiting_host_reload", result.error);
      assert.deepEqual(installed, hosts);
      assert.deepEqual((await readProjectSettings(project))?.ocrLanguages, ["eng", "heb"]);
      if (hosts.length) await assert.rejects(service.completeSetup(operation.operationId), /capability_setup_check_failed/);
      service = new CapabilityService(options); // Extension-host restart; disk state survives.
      for (const host of hosts) {
        ready.add(host);
        if (ready.size < hosts.length) await assert.rejects(service.completeSetup(operation.operationId), /capability_setup_check_failed/);
      }
      await assert.rejects(service.completeSetup(operation.operationId), /medical_source_registration_failed/);
      assert.equal((await readProjectCapabilities(project)).pendingReload, true);
      sourcesReady = true;
      await service.completeSetup(operation.operationId);
      assert.equal((await readProjectCapabilities(project)).pendingReload, false);
      assert.deepEqual((await service.hostStatus(operation.operationId)).map(item => item.host), hosts);
      assert.equal((await service.dispatch({ action: "resume", operation_id: operation.operationId }) as any).state, "completed");
      assert.deepEqual(installed, hosts, "Finishing or resuming must not reinstall either host");
      for (const host of hosts) {
        const skills = await fs.readdir(join(project, host === "codex" ? ".agents" : ".claude", "skills"));
        assert.equal(skills.length, 10);
        assert.equal(new Set(skills).size, 10);
      }
      const beforeCoreSkill = authorizationCalls;
      assert.deepEqual(await service.authorizeSkill("editorlm-draft"), { id: "editorlm.core", version: "1.4.0" });
      assert.equal(authorizationCalls, beforeCoreSkill);
      await assert.rejects(service.authorizeSkill("editorlm-guessed-optional"), /capability_skill_not_enabled/);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

test("optional skill membership uses signed declarations, not medical prefixes or edited local metadata", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-membership-"));
  try {
    const project = join(root, "project"), cache = join(root, "cache");
    const keys = generateKeyPairSync("ed25519");
    const release: CapabilityRelease = { ...base, id: "expertise.test", category: "expertise", components: [{ type: "managed-skills", handlerVersion: 1, config: { skills: [{ name: "editorlm-special-report", description: "Test" }] } }] };
    const bytes = Buffer.from(JSON.stringify(release));
    const envelope = { schemaVersion: 1, keyId: "test", payloadBase64: bytes.toString("base64"), sha256: createHash("sha256").update(bytes).digest("hex"), signatureBase64: sign(null, bytes, keys.privateKey).toString("base64") };
    await fs.mkdir(join(cache, "envelopes"), { recursive: true });
    await fs.writeFile(join(cache, "envelopes", `${release.id}@${release.version}.json`), JSON.stringify(envelope));
    const staged = join(root, "staged");
    await fs.mkdir(staged);
    await cacheRelease(cache, release, staged);
    const state = { schemaVersion: 1 as const, hosts: ["codex"] as AgentHost[], enabled: { [release.id]: { version: release.version, enabledAt: new Date().toISOString(), skills: [{ name: "editorlm-special-report", description: "Test" }, { name: "editorlm-forged", description: "Forged" }] } }, pendingReload: false };
    await writeProjectCapabilities(project, state);
    let authorized = 0;
    let entitled = true;
    let transportFailure: Error | undefined;
    const service = new CapabilityService({ root: cache, project, scope: "membership", keys: new Map([["test", keys.publicKey.export({ type: "spki", format: "pem" }).toString()]]), tessdata: join(root, "tessdata"), confirm: async () => false, confirmChange: async () => false, installHost: async () => {}, gateway: { catalog: async () => [], resolve: async () => assert.fail("Must not resolve"), authorize: async () => { authorized++; if (transportFailure) throw transportFailure; if (!entitled) throw new Error("capability_entitlement_required"); }, asset: async () => assert.fail("Must not download") } });
    assert.deepEqual(await service.authorizeSkill("editorlm-special-report"), { id: release.id, version: release.version });
    entitled = false;
    await assert.rejects(service.authorizeSkill("editorlm-special-report"), /capability_entitlement_required/);
    transportFailure = new CapabilityServiceUnavailableError();
    await assert.rejects(service.authorizeSkill("editorlm-special-report"), error => error instanceof ManagedServiceUnavailableError && error.operation === "guidance");
    transportFailure = new CapabilityContractError("capability_service_unavailable");
    await assert.rejects(service.authorizeSkill("editorlm-special-report"), error => error === transportFailure && !(error instanceof ManagedServiceUnavailableError));
    transportFailure = undefined;
    assert.deepEqual(await readProjectCapabilities(project), state);
    assert.equal(await fs.readFile(join(cache, "envelopes", `${release.id}@${release.version}.json`), "utf8"), JSON.stringify(envelope));
    entitled = true;
    assert.deepEqual(await service.authorizeSkill("editorlm-special-report"), { id: release.id, version: release.version });
    await assert.rejects(service.authorizeSkill("editorlm-forged"), /capability_skill_not_enabled/);
    state.enabled = {};
    await writeProjectCapabilities(project, state);
    await assert.rejects(service.authorizeSkill("editorlm-special-report"), /capability_skill_not_enabled/);
    assert.equal(authorized, 5);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

async function settle(service: CapabilityService, operationId: string): Promise<any> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const operation = await service.dispatch({ action: "status", operation_id: operationId }) as any;
    if (["completed", "awaiting_host_reload", "cancelled", "failed"].includes(operation.state)) return operation;
    await pause(100);
  }
  assert.fail("Installation did not settle");
}

test("trusted setup has no project effects on cancellation and initializes only selected hosts after approval", async () => {
  for (const approved of [false, true]) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-setup-"));
    const project = join(root, "project");
    await fs.mkdir(project);
    let hostInstalls = 0;
    let authorized = false;
    const service = new CapabilityService({ root: join(root, "cache"), project, scope: "account/project", keys: new Map(), tessdata: join(root, "tessdata"),
      confirm: async () => { assert.deepEqual(await fs.readdir(project), []); return approved; }, confirmChange: async () => false,
      installHost: async () => { assert.equal(authorized, true); hostInstalls++; },
      gateway: { catalog: async () => [base], resolve: async () => ({ releases: [base], totalBytes: 0 }), authorize: async () => { authorized = true; }, asset: async () => new Response() },
    });
    try {
      const operation = await service.installSetup([base.id], { hosts: ["claude-code"], settings: { conversation: "Hebrew", artifact: "French", ocrLanguages: ["eng", "heb"] } }, "setup-key");
      const result = await settle(service, operation.operationId);
      assert.equal(result.state, approved ? "awaiting_host_reload" : "cancelled", result.error);
      assert.equal(hostInstalls, approved ? 1 : 0);
      if (!approved) assert.deepEqual(await fs.readdir(project), []);
      else {
        assert.deepEqual((await readProjectCapabilities(project)).hosts, ["claude-code"]);
        assert.equal((await readProjectSettings(project))?.artifact, "French");
        const status = await service.dispatch({ action: "status" }) as any;
        assert.ok(status.storage.releases.every((item: any) => item.enabled === true));
        assert.equal(status.storage.declaredAssetBytes, 0);
        assert.equal(status.storage.retainedDeclaredAssetBytes, 0);
        await fs.access(join(project, "CLAUDE.md"));
        assert.match(await fs.readFile(join(project, "AGENTS.md"), "utf8"), /editorlm-agent-connection/);
      }
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

test("existing-project setup changes language defaults transactionally and preserves user notes", async () => {
  for (const outcome of ["success", "cancel", "failure"] as const) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-language-update-"));
    const project = join(root, "project");
    try {
      await writeProjectCapabilities(project, { schemaVersion: 1, hosts: ["codex"], enabled: { "editorlm.core": { version: base.version, enabledAt: new Date().toISOString(), skills: coreSkills.map(name => ({ name: `editorlm-${name}`, description: `Fixture ${name}.` })) } }, pendingReload: false });
      await initializeProject(project, { conversation: "Hebrew", artifact: "Hebrew" });
      const target = join(project, ".editorlm", "PROJECT_SETTINGS.md");
      await fs.appendFile(target, "\nUser note: preserve this exactly.\n");
      const before = await fs.readFile(target, "utf8");
      const service = new CapabilityService({ root: join(root, "cache"), project, scope: "language-update", keys: new Map(), tessdata: join(root, "tessdata"),
        confirm: async () => outcome !== "cancel", confirmChange: async () => false,
        installHost: async () => { if (outcome === "failure") throw Error("provider failure"); },
        gateway: { catalog: async () => [base], resolve: async () => ({ releases: [base], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
      });
      const operation = await service.installSetup([base.id], { hosts: ["claude-code"], settings: { conversation: "English", artifact: "French", ocrLanguages: ["eng", "heb"] } }, "language-update");
      const result = await settle(service, operation.operationId);
      assert.equal(result.state, outcome === "success" ? "awaiting_host_reload" : outcome === "cancel" ? "cancelled" : "failed");
      if (outcome === "success") {
        assert.equal((await readProjectSettings(project))?.artifact, "French");
        assert.deepEqual((await readProjectSettings(project))?.ocrLanguages, ["eng", "heb"]);
        assert.match(await fs.readFile(target, "utf8"), /User note: preserve this exactly\.\n$/);
      } else assert.equal(await fs.readFile(target, "utf8"), before);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

test("language changes reject customized managed rules rather than overwriting them", () => {
  const settings = buildProjectSettingsMarkdown({ conversation: "Hebrew", artifact: "Hebrew", layoutVersion: 2 });
  const edited = settings.replace("Write every response", "User custom rule: write every response");
  assert.throws(() => updateProjectLanguageSettings(edited, { conversation: "English", artifact: "Hebrew" }), /language_rule_conflict/);
});

test("cloud OCR languages on the desktop and Linux require no local cache, network or confirmation", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-cloud-language-"));
  const session = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  const unexpected = async (): Promise<never> => { throw Error("Network or confirmation called for cloud OCR"); };
  const service = new CapabilityService({ root, project: join(root, "project"), scope: "cloud", keys: new Map(), tessdata: join(root, "tessdata"), confirm: unexpected, confirmChange: unexpected, installHost: unexpected,
    gateway: { catalog: unexpected, resolve: unexpected, authorize: unexpected, asset: unexpected } });
  try {
    if (process.platform !== "linux") process.env.EDITORLM_DESKTOP_SESSION_FILE = join(root, "mock-session");
    for (const [language, expected] of Object.entries({
      ar:"ara", en:"eng", es:"spa", fr:"fra", he:"heb", ru:"rus", de:"deu", it:"ita", pt:"por", uk:"ukr", pl:"pol",
      nl:"nld", tr:"tur", el:"ell", hi:"hin", ja:"jpn", ko:"kor", "zh-Hans":"chi_sim", "zh-Hant":"chi_tra",
    })) {
      assert.deepEqual(await service.dispatch({ action: "add_ocr_language", language }), { status: "available_in_cloud", language: expected, downloadRequired: false });
    }
    assert.deepEqual(await fs.readdir(root), []);
    for (const language of ["unsupported", "constructor", "__proto__", ["fr"], null]) {
      await assert.rejects(service.dispatch({ action: "add_ocr_language", language }), /ocr_language_unsupported/);
    }
    await assert.rejects(service.dispatch({ action: "install", ids: [base.id], confirmed: true }), /capability_request_invalid/);
  } finally {
    if (session === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    else process.env.EDITORLM_DESKTOP_SESSION_FILE = session;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("managed desktop setup without an OCR selection keeps a prior source hint or chooses automatic recognition", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-setup-source-hint-"));
  const session = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  try {
    process.env.EDITORLM_DESKTOP_SESSION_FILE = join(root, "mock-session");
    for (const hint of [undefined, ["ara"], ["eng", "heb"]]) {
      const scope = hint?.join("-") ?? "fresh";
      const project = join(root, scope);
      if (hint) {
        await writeProjectCapabilities(project, { schemaVersion: 1, hosts: [], enabled: {}, pendingReload: false });
        await fs.writeFile(join(project, ".editorlm", "PROJECT_SETTINGS.md"), buildProjectSettingsMarkdown({
          conversation: "Spanish", artifact: "Arabic", ocrLanguages: hint, layoutVersion: 2,
        }));
      }
      const unexpected = async (): Promise<never> => assert.fail("unexpected install, network call or approval");
      const service = new CapabilityService({
        project, scope, root: join(root, "cache"), keys: new Map(), tessdata: join(root, "tessdata"),
        confirm: unexpected, confirmChange: unexpected, installHost: unexpected,
        gateway: { catalog: unexpected, authorize: unexpected, asset: unexpected,
          resolve: async () => { throw new CapabilityContractError("capability_catalog_unavailable"); } },
      });
      const operation = await service.installSetup(["editorlm.core"], {
        hosts: [], settings: { conversation: "French", artifact: "Hebrew" },
      }, "setup-source-hint", Boolean(hint));
      await assert.rejects(service.verifySetupWhenSettled(operation.operationId));
      assert.deepEqual(operation.setup?.settings.ocrLanguages, hint ?? ["auto"]);
      assert.deepEqual((await readProjectSettings(project))?.ocrLanguages, hint);
    }
  } finally {
    if (session === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    else process.env.EDITORLM_DESKTOP_SESSION_FILE = session;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("provider deactivation permits no selected hosts and never removes installed extensions", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-disable-host-"));
  let ready = false;
  let disabled = 0;
  let confirmations = 0;
  const project = join(root, "project");
  const service = new CapabilityService({ root: join(root, "cache"), project, scope: "hosts", keys: new Map(), tessdata: join(root, "tessdata"),
    confirm: async () => false, confirmChange: async () => { confirmations++; return true; }, installHost: async () => assert.fail("Must not install"),
    isHostConfigured: async () => ready, disableHost: async () => { disabled++; },
    gateway: { catalog: async () => [], resolve: async () => assert.fail("Disable must not resolve or download"), authorize: async () => {}, asset: async () => assert.fail("Must not download") } });
  try {
    const state = { schemaVersion: 1 as const, hosts: ["codex", "claude-code"] as AgentHost[], enabled: { "editorlm.core": { version: base.version, enabledAt: new Date().toISOString(), skills: coreSkills.map(name => ({ name: `editorlm-${name}`, description: `Fixture ${name}.` })) }, "provider.codex": { version: "1.0.0", enabledAt: new Date().toISOString() }, "provider.claude-code": { version: "1.0.0", enabledAt: new Date().toISOString() } }, pendingReload: false };
    await writeProjectCapabilities(project, state);
    await initializeProject(project, { conversation: "Hebrew", artifact: "Hebrew" });
    const blocked = await service.dispatch({ action: "disable", ids: ["provider.claude-code"], idempotency_key: "blocked-key" }) as any;
    assert.equal((await settle(service, blocked.operationId)).error, "capability_ready_provider_required");
    assert.equal(confirmations, 0);
    ready = true;
    const removed = await service.dispatch({ action: "disable", ids: ["provider.claude-code"], idempotency_key: "remove-key" }) as any;
    assert.equal((await settle(service, removed.operationId)).state, "awaiting_host_reload");
    assert.deepEqual((await readProjectCapabilities(project)).hosts, ["codex"]);
    assert.equal(disabled, 1);
    assert.equal(confirmations, 1);
    const last = await service.dispatch({ action: "disable", ids: ["provider.codex"], idempotency_key: "last-host-key" }) as any;
    assert.equal((await settle(service, last.operationId)).state, "awaiting_host_reload");
    await service.completeSetup(last.operationId);
    assert.deepEqual((await readProjectCapabilities(project)).hosts, []);
    assert.equal(disabled, 2);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test("partial setup requires approval, preserves settings and supports rollback and retry", async () => {
  for (const outcome of ["success", "cancel", "failure", "changed", "new-record"] as const) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-partial-completion-"));
    const project = join(root, "project"), target = join(project, ".editorlm", "PROJECT_SETTINGS.md");
    const before = buildProjectSettingsMarkdown({ conversation: "Hebrew", artifact: "French", layoutVersion: 1 }) + "\nUser note: keep me.\n";
    let installs = 0, fail = outcome === "failure";
    try {
      await fs.mkdir(join(project, ".editorlm"), { recursive: true });
      await fs.writeFile(target, before);
      await fs.writeFile(join(project, "user-note.txt"), "Original user file");
      const service = new CapabilityService({ root: join(root, "cache"), project, scope: "partial/setup", keys: new Map(), tessdata: join(root, "tessdata"),
        confirm: async (_plan, setup) => {
          assert.equal(setup?.partialSettingsSha256, createHash("sha256").update(before).digest("hex"));
          assert.deepEqual(await fs.readdir(join(project, ".editorlm")), ["PROJECT_SETTINGS.md"]);
          if (outcome === "changed") await fs.appendFile(target, "Concurrent note\n");
          if (outcome === "new-record") await fs.writeFile(join(project, ".editorlm", "index.sqlite"), "Concurrent data");
          return outcome !== "cancel";
        }, confirmChange: async () => false,
        installHost: async () => { installs++; if (fail) throw Error("provider failure"); },
        gateway: { catalog: async () => [base], resolve: async () => ({ releases: [base], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
      });
      const operation = await service.installSetup([base.id], { hosts: ["claude-code"], settings: { conversation: "Hebrew", artifact: "French" } }, "partial-key");
      let result = await settle(service, operation.operationId);
      assert.equal(result.state, outcome === "success" ? "awaiting_host_reload" : outcome === "cancel" ? "cancelled" : "failed", result.error);
      assert.equal(await fs.readFile(target, "utf8"), before + (outcome === "changed" ? "Concurrent note\n" : ""));
      assert.equal(await fs.readFile(join(project, "user-note.txt"), "utf8"), "Original user file");
      if (["cancel", "changed", "new-record"].includes(outcome)) assert.equal(installs, 0);
      if (outcome === "failure") {
        fail = false;
        await service.dispatch({ action: "resume", operation_id: operation.operationId });
        result = await settle(service, operation.operationId);
        assert.equal(result.state, "awaiting_host_reload", result.error);
      }
      if (["success", "failure"].includes(outcome)) {
        assert.equal((await readProjectSettings(project))?.layoutVersion, 1);
        await fs.access(join(project, ".editorlm", "PROJECT_MAP.md"));
        const receipt = JSON.parse(await fs.readFile(join(project, ".editorlm", "state", "capability-transactions", operation.operationId + ".json"), "utf8"));
        assert.equal(receipt.settingsBefore, before);
        assert.equal(receipt.beforeInitialized, false);
      }
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});
