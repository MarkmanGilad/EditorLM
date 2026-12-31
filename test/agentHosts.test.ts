import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { agentHosts, agentHostIds, isAgentHost, parseAgentHost, hostExtensionIds, hostExtensionIdsForPlatform, hostFromProviderId, isAgentHostList, agentHostFromArguments } from "../src/core/agentHosts.js";

test("reopening a project uses only providers selected for this desktop profile without changing membership", async () => {
  const registry = {} as typeof import("../src/core/agentHosts.js");
  const env: Record<string, string> = { EDITORLM_DESKTOP_SESSION_FILE: "fixture", EDITORLM_DESKTOP_COPILOT_VERSION: "1.0.0" };
  runInNewContext(await readFile("out/src/core/agentHosts.js", "utf8"), { exports: registry, process: { env } });
  const project = { hosts: ["claude-code", "github-copilot", "codex"], enabled: { "editorlm.core": {} } };
  const navigation = {} as typeof import("../src/integrations/agentNavigation.js");
  const modules: Record<string, unknown> = {
    vscode: { workspace: { workspaceFolders: [{ uri: { scheme: "file", fsPath: "/fixture" } }] } },
    "node:os": { homedir: () => "/fixture" }, "../project/setupFolder.js": { cloudDocumentsRoot: () => undefined },
    "../core/agentHosts.js": registry, "../capabilities/projectState.js": { readProjectCapabilitiesOptional: async () => project },
  };
  runInNewContext(await readFile("out/src/integrations/agentNavigation.js", "utf8"), {
    exports: navigation, process: { env, platform: "darwin" }, require: (id: string) => modules[id] ?? {},
  });
  assert.deepEqual(await navigation.selectedProjectAgents(), project.hosts);
  env.EDITORLM_DESKTOP_SELECTED_AGENTS = "openai.chatgpt";
  assert.deepEqual(await navigation.selectedProjectAgents(), ["codex"]);
  assert.equal(await navigation.focusSelectedAgent("claude-code"), false);
  env.EDITORLM_DESKTOP_SELECTED_AGENTS += ",github.copilot-chat";
  assert.deepEqual(await navigation.selectedProjectAgents(), ["github-copilot", "codex"]);
  assert.deepEqual(project.hosts, ["claude-code", "github-copilot", "codex"]);
  project.hosts = ["claude-code"];
  assert.deepEqual(await navigation.selectedProjectAgents(), []);
  delete env.EDITORLM_DESKTOP_SELECTED_AGENTS;
  assert.deepEqual(await navigation.selectedProjectAgents(), ["claude-code"]);
});

test("registry rejects unknown, non-string and inherited identities", () => {
  for (const host of agentHostIds) { assert.equal(parseAgentHost(host, "fixture"), host); assert.equal(hostFromProviderId(agentHosts[host].providerId, "fixture"), host); }
  for (const value of ["", "unknown", "constructor", "toString", "__proto__", null, undefined, 3, {}, ["codex"]]) {
    assert.equal(isAgentHost(value), false); assert.throws(() => parseAgentHost(value, "fixture"), /^Error: fixture$/);
    assert.throws(() => hostFromProviderId(value, "fixture"), /^Error: fixture$/);
  }
});
test("host extension inventories install dependencies before the assistant", () => {
  assert.deepEqual(hostExtensionIds("codex"), ["openai.codex-audio", "openai.chatgpt"]);
  assert.deepEqual(hostExtensionIds("claude-code"), ["anthropic.claude-code"]);
  assert.deepEqual(hostExtensionIds("github-copilot"), ["GitHub.copilot-chat"]);
});
test("list validation options are independent and preserve input order and duplicates", () => {
  for (const allowEmpty of [true, false]) for (const duplicates of ["allow", "reject"] as const) for (const maxLength of [null, 0, 1, 2]) {
    for (const value of [[], ["codex"], ["claude-code", "codex"], ["codex", "codex"], ["codex", "codex", "codex"]]) {
      const before = [...value];
      assert.equal(isAgentHostList(value, { allowEmpty, duplicates, maxLength }), (allowEmpty || value.length > 0) && (duplicates === "allow" || new Set(value).size === value.length) && (maxLength === null || value.length <= maxLength));
      assert.deepEqual(value, before);
    }
  }
  for (const value of [undefined, {}, "codex", ["unknown"]]) assert.equal(isAgentHostList(value, { allowEmpty: true, duplicates: "allow", maxLength: null }), false);
});
test("only an absent host flag defaults; malformed and repeated flags fail", () => {
  assert.equal(agentHostFromArguments(["--bridge", "fixture"]), "codex");
  for (const host of agentHostIds) assert.equal(agentHostFromArguments(["--agent-host", host]), host);
  for (const args of [["--agent-host"], ["--agent-host", ""], ["--agent-host", "unknown"], ["--agent-host", "--project-root", "fixture"], ["--agent-host", "codex", "--agent-host", "codex"]]) assert.throws(() => agentHostFromArguments(args), /invalid_agent_host/);
});

test("Linux checks the installed host manifest without imposing desktop-only dependencies", () => {
  assert.deepEqual(hostExtensionIdsForPlatform("codex", "linux", {}), ["openai.chatgpt"]);
  assert.deepEqual(hostExtensionIdsForPlatform("codex", "linux"), ["openai.chatgpt"]);
  const manifest = { extensionDependencies: ["openai.codex-audio"] };
  assert.deepEqual(hostExtensionIdsForPlatform("codex", "linux", manifest), ["openai.codex-audio", "openai.chatgpt"]);
  for (const platform of ["win32", "darwin"]) assert.deepEqual(hostExtensionIdsForPlatform("codex", platform, {}), hostExtensionIds("codex"));
  assert.deepEqual(hostExtensionIdsForPlatform("claude-code", "linux", {}), ["anthropic.claude-code"]);
  assert.throws(() => hostExtensionIdsForPlatform("codex", "linux", { extensionDependencies: "broken" }), /invalid_host_extension_dependencies/);
});
