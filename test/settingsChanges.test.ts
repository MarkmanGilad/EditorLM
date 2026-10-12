import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { CapabilityService } from "../src/capabilities/service.js";
import { CapabilityContractError, type CapabilityRelease } from "../src/capabilities/contracts.js";
import { readProjectCapabilities, type AgentHost } from "../src/capabilities/projectState.js";
import { readProjectSettings } from "../src/core/projectSettings.js";
import { loadCapabilitySetupModel } from "../src/capabilities/setupDefaults.js";
import { setupConfirmationText } from "../src/ui/capabilityMessages.js";
import { currentCapabilityReleases } from "./capabilityReleaseFixture.js";

async function settle(service: CapabilityService, id: string) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const operation = await service.dispatch({ action: "status", operation_id: id }) as any;
    if (["failed", "completed", "awaiting_host_reload", "cancelled"].includes(operation.state)) return operation;
    await pause(50);
  }
  assert.fail("Settings operation did not settle");
}

async function fixture(initialHosts: AgentHost[] = ["codex", "claude-code"]) {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-settings-test-")), project = join(root, "project");
  const core = currentCapabilityReleases(root).releases.find(release => release.id === "editorlm.core")!;
  const releases: CapabilityRelease[] = [core, ...(["codex", "claude-code"] as AgentHost[]).map(host => ({ ...core,
    id: `provider.${host}`, category: "provider" as const, dependencies: [],
    components: [{ type: "provider" as const, handlerVersion: 1 as const, config: { host } }],
    locales: { en: { title: host === "codex" ? "Codex" : "Claude Code", description: "Fixture" } },
  })), { ...core, id: "expertise.fixture", category: "expertise", dependencies: [],
    components: [{ type: "managed-data", handlerVersion: 1, config: {} }],
    locales: { en: { title: "Optional fixture", description: "Fixture" } } }];
  const actions: string[] = [];
  const ocrRelease = { ...core, id: "ocr.fra", category: "ocr-language" as const, components: [{ type: "ocr-language" as const, handlerVersion: 1 as const, config: { language: "fra", locale: "fr" } }] };
  let approve = true, failure: "pending" | "fatal" | "check" | "disable" | undefined;
  let onConfirm: (() => Promise<void>) | undefined;
  const service = new CapabilityService({ root: join(root, "cache"), project, scope: "settings-fixture", keys: new Map(),
    tessdata: join(root, "tessdata"), confirm: async () => { await onConfirm?.(); return approve; }, confirmChange: async () => true,
    installHost: async host => { actions.push(`install:${host}`); if (host === "claude-code" && failure === "pending") throw new CapabilityContractError("provider_installation_pending");
      if (host === "claude-code" && failure === "fatal") throw Error("claude_mcp_registration_collision"); },
    disableHost: async host => { actions.push(`disable:${host}`); if (failure === "disable") { failure = undefined; throw Error("fixture-disable-failed"); } },
    isHostConfigured: async () => failure !== "check", syncHosts: async () => {},
    gateway: { catalog: async () => releases, resolve: async requested => ({ releases: releases.filter(release => requested.some(item => item.id === release.id)), totalBytes: 0 }),
      authorize: async () => {}, asset: async () => assert.fail("Fixture must not download") } });
  try {
    const installed = await service.installSetup(["editorlm.core", "expertise.fixture", ...initialHosts.map(host => `provider.${host}`)],
      { hosts: initialHosts, settings: { conversation: "Hebrew", artifact: "Hebrew", ocrLanguages: ["eng", "heb", "fra"] } }, "initial-settings");
    assert.equal((await settle(service, installed.operationId)).state, "awaiting_host_reload");
    await service.completeSetup(installed.operationId);
    const original = join(project, "sources", "original.txt");
    await fs.writeFile(original, "User original: never edit");
    const before = await readProjectCapabilities(project), settingsPath = join(project, ".editorlm", "PROJECT_SETTINGS.md");
    const settingsBefore = await fs.readFile(settingsPath, "utf8");
    actions.length = 0;
    return { root, project, service, releases, ocrRelease, before, settingsPath, settingsBefore, actions,
      setApprove: (value: boolean) => { approve = value; }, setFailure: (value: typeof failure) => { failure = value; },
      setOnConfirm: (value: typeof onConfirm) => { onConfirm = value; },
      apply: async (hosts: AgentHost[], ids = ["editorlm.core", ...hosts.map(host => `provider.${host}`)]) => {
        const operation = await service.installSetup(ids, { hosts, settings: { conversation: "English", artifact: "English", ocrLanguages: ["eng", "heb"] } }, "change-settings", true);
        return settle(service, operation.operationId);
      },
      cleanup: async () => { assert.equal(await fs.readFile(original, "utf8"), "User original: never edit"); await fs.rm(root, { recursive: true, force: true }); } };
  } catch (error) { await fs.rm(root, { recursive: true, force: true }); throw error; }
}

test("Apply changes disables unchecked components, preserves cache and reopens current language choices", async () => {
  const f = await fixture();
  try {
    const beforeModel = await loadCapabilitySetupModel(f.project, "account", async () => [...f.releases, f.ocrRelease]);
    assert.equal(beforeModel.defaults.ids.includes("ocr.fra"), process.platform !== "linux");
    const result = await f.apply(["codex"]);
    assert.equal(result.state, "awaiting_host_reload", result.error);
    await f.service.completeSetup(result.operationId);
    const after = await readProjectCapabilities(f.project);
    assert.deepEqual(after.hosts, ["codex"]);
    assert.deepEqual(Object.keys(after.enabled).sort(), ["editorlm.core", "provider.codex"]);
    assert.deepEqual(f.actions, ["install:codex", "disable:claude-code"]);
    const settings = await readProjectSettings(f.project);
    assert.equal(settings?.conversation, "English");
    assert.deepEqual(settings?.ocrLanguages, ["eng", "heb"]);
    await fs.access(join(f.root, "cache", "expertise.fixture", "1.4.0"));
    const model = await loadCapabilitySetupModel(f.project, "account", async () => [...f.releases, f.ocrRelease]);
    assert.equal(model.defaults.maintenance, true);
    assert.ok(!model.defaults.ids.includes("expertise.fixture"));
    assert.ok(!model.defaults.ids.includes("provider.claude-code"));
    assert.ok(!model.defaults.ids.includes("ocr.fra"));
  } finally { await f.cleanup(); }
});

test("settings cancellation and stale confirmation leave project data untouched", async () => {
  for (const stale of [false, true]) {
    const f = await fixture();
    try {
      if (stale) f.setOnConfirm(async () => { await fs.appendFile(f.settingsPath, "\nUser edit during confirmation\n"); });
      else f.setApprove(false);
      const result = await f.apply(["codex"]);
      assert.equal(result.state, stale ? "failed" : "cancelled", result.error);
      if (stale) assert.equal(result.error, "capability_settings_changed");
      assert.ok(!result.externalEffects?.includes("managed-rollback-requires-repair"));
      assert.deepEqual(f.actions, []);
      assert.deepEqual(await readProjectCapabilities(f.project), f.before);
      assert.equal(await fs.readFile(f.settingsPath, "utf8"), f.settingsBefore + (stale ? "\nUser edit during confirmation\n" : ""));
    } finally { await f.cleanup(); }
  }
});

test("replacement is configured before removal; pending, failed or unverified replacement preserves existing host", async () => {
  for (const failure of [undefined, "pending", "fatal", "check", "disable"] as const) {
    const f = await fixture(["codex"]);
    try {
      f.setFailure(failure);
      const result = await f.apply(["claude-code"]);
      assert.equal(result.state, failure ? "failed" : "awaiting_host_reload", result.error);
      assert.equal(f.actions[0], "install:claude-code");
      if (failure) {
        assert.deepEqual(await readProjectCapabilities(f.project), f.before);
        assert.equal(await fs.readFile(f.settingsPath, "utf8"), f.settingsBefore);
        assert.ok(!result.externalEffects?.includes("managed-rollback-requires-repair"), JSON.stringify(result));
        if (failure === "disable") assert.ok(f.actions.includes("install:codex"), "Restore partially removed registration");
        else assert.ok(!f.actions.includes("disable:codex"), "Keep existing host on failed replacement");
        assert.ok(f.actions.includes("disable:claude-code"), "Retire unsuccessful replacement intent");
        f.setFailure(undefined);
        await f.service.dispatch({ action: "resume", operation_id: result.operationId });
        assert.equal((await settle(f.service, result.operationId)).state, "awaiting_host_reload", "Retry must complete after rollback");
      } else assert.deepEqual(f.actions, ["install:claude-code", "disable:codex"]);
    } finally { await f.cleanup(); }
  }
});

test("settings preserve core and block agent replacement snapshots while allowing no selected host", async () => {
  const f = await fixture();
  try {
    const result = await f.apply(["codex"], ["provider.codex"]);
    assert.equal(result.error, "capability_core_required");
    assert.deepEqual(f.actions, []);
    await assert.rejects(f.service.dispatch({ action: "install", ids: ["provider.codex"], replace: true }), /capability_request_invalid/);
  } finally { await f.cleanup(); }
});

test("an explicitly confirmed core-only settings replacement keeps originals and disconnects all hosts", async () => {
  const f = await fixture();
  try {
    const result = await f.apply([]);
    assert.equal(result.error, undefined);
    assert.deepEqual((await readProjectCapabilities(f.project)).hosts, []);
  } finally { await f.cleanup(); }
});

test("change confirmation identifies removed components and separates project removal from uninstall", async () => {
  const f = await fixture();
  try {
    for (const locale of ["en", "he"]) {
      const result = setupConfirmationText({ releases: f.releases.filter(item => ["editorlm.core", "provider.codex"].includes(item.id)), totalBytes: 0 },
        f.project, [], locale, { hosts: ["codex"], settings: { conversation: "English", artifact: "English", ocrLanguages: ["eng", "heb"] },
          replace: { project: f.before, settingsSha256: "fixture" } }, f.releases);
      assert.match(result.summary, /Claude Code/);
      assert.match(result.summary, /Optional fixture/);
      assert.match(result.summary, locale === "he" ? /לא יימחקו/ : /will not be deleted/);
      assert.match(result.summary, locale === "he" ? /שפת המסמכים/ : /Document language/);
    }
  } finally { await f.cleanup(); }
});
