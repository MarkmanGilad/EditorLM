import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initialProviderIds } from "../src/core/agentHosts.js";
import { capabilitySetupHtml } from "../src/ui/capabilitySetup.js";
import { readCapabilitySetupDefaults } from "../src/capabilities/setupDefaults.js";
import { writeProjectCapabilities } from "../src/capabilities/projectState.js";
import { openAgentPanels } from "../src/integrations/agentPanels.js";
import { openCopilotSetup } from "../src/integrations/copilotSetup.js";

test("pending Copilot uses native setup on explicit action and respects cancellation and scope", async () => {
  const calls: unknown[][] = [];
  const options = { project: "fixture", currentProject: "fixture", pending: true,
    commands: async () => ["workbench.action.chat.triggerSetup"],
    execute: async (...args: unknown[]) => { calls.push(args); return true; } };
  assert.equal(await openCopilotSetup(options), true);
  assert.deepEqual(calls, [["workbench.action.chat.triggerSetup"]]);
  assert.equal(await openCopilotSetup({ ...options, execute: async () => false }), false);
  await assert.rejects(openCopilotSetup({ ...options, pending: false }), /capability_not_ready/);
  await assert.rejects(openCopilotSetup({ ...options, currentProject: "other" }), /capability_local_folder_required/);
  assert.equal(calls.length, 1);
  assert.equal(await openCopilotSetup({ ...options, commands: async () => [] }), false);
  assert.deepEqual(calls[1], ["extension.open", "github.copilot-chat"]);
});

test("All agents start unselected on every supported platform and existing selections survive", async () => {
  for (const platform of ["win32", "darwin", "linux"]) assert.deepEqual(initialProviderIds(platform), []);
  assert.deepEqual(initialProviderIds("darwin"), []);
  const catalog: any[] = [{ id: "provider.github-copilot", version: "1.0.0", category: "provider", assets:[], dependencies:[], defaultLocale: "en", locales: { en: { title: "GitHub Copilot", description: "Test" } } }];
  const windows = capabilitySetupHtml(catalog, "", "en", {}, "win32");
  assert.match(windows, /GitHub Copilot/); assert.doesNotMatch(windows, /Experimental|ניסיוני/);
  assert.equal(catalog[0].locales.en.title, "GitHub Copilot", "Rendering must not mutate the signed catalog");
  const mac = capabilitySetupHtml(catalog, "", "en", {}, "darwin");
  assert.match(mac, /value="provider.github-copilot"/);
  assert.match(mac, /id="manage-github-copilot"/);
  const root = await mkdtemp(join(tmpdir(), "editorlm-setup-defaults-"));
  try {
    await writeProjectCapabilities(root, { schemaVersion: 1, hosts: ["codex"], enabled: {}, pendingReload: false });
    const defaults = await readCapabilitySetupDefaults(root, "synthetic");
    assert.deepEqual(defaults.ids, ["provider.codex"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("Copilot opens in Agent mode without changing Codex or Claude command arguments", async () => {
  const calls: unknown[][] = [];
  await openAgentPanels(["codex", "github-copilot", "claude-code"], async (...args) => { calls.push(args); });
  assert.deepEqual(calls, [["chatgpt.openSidebar"], ["workbench.action.chat.open", { mode: "agent" }], ["claude-vscode.sidebar.open"]]);
});
