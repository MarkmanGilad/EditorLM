import { agentHostIds, agentHosts, isAgentHost } from "../src/core/agentHosts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { validateProjectCapabilities } from "../src/capabilities/projectState.js";
import { createPendingCapabilitySetup } from "../src/capabilities/setupDraft.js";
import { readInstalledState } from "../src/capabilities/state.js";
import { validateRelease } from "../src/capabilities/contracts.js";
import { CapabilityService } from "../src/capabilities/service.js";

const candidates: unknown[][] = [[], ["codex"], ["claude-code"], ["codex", "claude-code"], ["codex", "codex"], ["codex", "claude-code", "codex"], [...agentHostIds], ["codex", "codex", "codex", "codex"], ["unknown"], [42]];
test("current host list contracts retain their distinct empty, duplicate and length rules", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-host-contracts-"));
  try {
    for (const hosts of candidates) {
      const known = hosts.every(isAgentHost);
      const unique = new Set(hosts).size === hosts.length;
      const bounded = hosts.length <= agentHostIds.length;
      const check = (valid: boolean, run: () => unknown) => valid ? assert.doesNotThrow(run) : assert.throws(run, /capability_provider_required/);
      for (const pendingReload of [false, true]) check(known && unique && bounded && (hosts.length > 0 || pendingReload), () => validateProjectCapabilities({ schemaVersion: 1, hosts, pendingReload, enabled: {} }));
      check(known && unique && bounded && hosts.length > 0, () => createPendingCapabilitySetup({ accountSubject: "fixture", locale: "en", ids: agentHostIds.map(host => agentHosts[host].providerId), hosts: hosts as any, conversation: "English", artifact: "English" }, 0));
      // Exercise the public entry's validation and deduplication without installing packages.
      const service = Object.create(CapabilityService.prototype) as CapabilityService;
      let selected: unknown;
      Object.assign(service, { options: { project: root }, manager: { install: async (_ids: unknown, _key: unknown, setup: unknown) => { selected = setup; return {}; } } });
      const install = () => service.installSetup(agentHostIds.map(host => agentHosts[host].providerId), { hosts: hosts as any, settings: { conversation: "English", artifact: "English" } }, "fixture");
      if (known && bounded && hosts.length > 0) { await install(); assert.deepEqual((selected as any).hosts, [...new Set(hosts)]); }
      else await assert.rejects(install(), /capability_provider_required/);
      await writeFile(join(root, "installed.json"), JSON.stringify({ schemaVersion: 1, profiles: { ["a".repeat(64)]: { releases: [], pendingReload: true, pendingProviders: hosts } } }));
      if (known) assert.deepEqual((await readInstalledState(root)).profiles["a".repeat(64)].pendingProviders, hosts);
      else await assert.rejects(readInstalledState(root), /capability_manifest_invalid/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("release host validation preserves the existing String conversion", async () => {
  const envelope = JSON.parse(await readFile("gateway/skill-service/capability-releases/provider.codex/1.4.0/envelope.json", "utf8"));
  const release = JSON.parse(Buffer.from(envelope.payloadBase64, "base64").toString("utf8"));
  release.components.find((component: any) => component.type === "provider").config.host = ["codex"];
  assert.doesNotThrow(() => validateRelease(release));
});
