import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { runInNewContext } from "node:vm";
import * as hosts from "../src/core/agentHosts.js";
import * as defaults from "../src/ui/copilotDefault.js";
import { CapabilityContractError } from "../src/capabilities/contracts.js";

// Load the real integration module and invoke the installHost callback it gives
// the capability service; rendering a selectable host does not test activation.
async function activation(platform: string, scenario: string) {
  let options: any;
  let disabled = scenario === "owned-disabled" || scenario === "user-disabled";
  let owner = scenario === "owned-disabled" ? { owned: true, value: true } : undefined;
  let writes = 0, registrations = 0, checks = 0;
  const chat = {
    inspect: () => ({ globalValue: disabled }),
    get: () => disabled,
    update: async (_key: string, value: boolean) => { disabled = value; writes++; },
  };
  const dependencies: Record<string, any> = {
    "vscode": {
      workspace: { isTrusted: true, getConfiguration: (key: string) => key === "chat" ? chat : { get: () => "https://fixture.invalid" } },
      ConfigurationTarget: { Global: 1 },
    },
    "node:path": path,
    "../core/agentHosts.js": hosts,
    "../ui/copilotDefault.js": defaults,
    "../core/usageConsent.js": {
      hasUsageConsent: async () => true, editorLmApplicationDataRoot: () => "fixture",
      missingHostConsent: async () => scenario === "no-consent" ? ["github-copilot"] : [],
    },
    "../gateway/accountIdentity.js": { accessTokenSubject: () => "fixture-account" },
    "../capabilities/trust.js": { readBuildTrust: async () => new Map() },
    "../gateway/capabilityGatewayClient.js": { CapabilityGatewayClient: class {} },
    "../capabilities/service.js": { CapabilityService: class { constructor(value: any) { options = value; } } },
    "../capabilities/contracts.js": { CapabilityContractError },
    "./setupFollower.js": { createOncePerOperation: () => () => {} },
    "../shared/installationDiagnostics.js": { installationStep: async (_name: string, run: () => Promise<void>) => run() },
    "./extensionRegistration.js": { waitForExtensionRegistration: async (id: string) => {
      assert.equal(id, "GitHub.copilot-chat"); checks++; return scenario !== "missing-extension";
    } },
    "./copilotMcpProvider.js": { applyCopilotMcpRegistration: async (_context: any, registry: string, project: string, approved: boolean) => {
      assert.equal(registry, "fixture-registry"); assert.equal(project, "fixture-project"); assert.equal(approved, true); registrations++;
    } },
  };
  const exports: any = {};
  runInNewContext(await readFile("out/src/integrations/capabilityIntegration.js", "utf8"), {
    exports, process: { platform, arch: "arm64", env: {} },
    // Unused collaborators are inert. Unexpected calls fail instead of touching
    // native VS Code, the network or the developer's current project.
    require: (name: string) => dependencies[name] ?? {},
  });
  const context = {
    extensionPath: "fixture-extension", extension: { packageJSON: { version: "1.0.0" } },
    globalStorageUri: { fsPath: "fixture-storage" },
    globalState: { get: () => owner, update: async (_key: string, value: any) => { owner = value; } },
  };
  await exports.capabilityService(context, { getActiveAccessToken: async () => "fixture-token" }, "fixture-project", "fixture-registry");
  let failure: any;
  try { await options.installHost("github-copilot"); } catch (error) { failure = error; }
  return { failure, writes, registrations, checks };
}

for (const platform of ["win32", "darwin", "linux"]) {
  test(`Copilot activation reaches native MCP registration on ${platform}`, async () => {
    for (const scenario of ["ready", "owned-disabled"]) {
      const result = await activation(platform, scenario);
      assert.equal(result.failure, undefined);
      assert.equal(result.registrations, 1);
      assert.equal(result.checks, 1);
      assert.equal(result.writes, scenario === "owned-disabled" ? 1 : 0);
    }
  });
  test(`Copilot activation on ${platform} preserves consent and independently disabled settings`, async () => {
    for (const scenario of ["user-disabled", "missing-extension", "no-consent"]) {
      const result = await activation(platform, scenario);
      assert.equal(result.failure?.code, scenario === "no-consent" ? "capability_consent_required" : "copilot_unavailable");
      assert.equal(result.registrations, 0);
      assert.equal(result.writes, 0);
    }
  });
}

test("unsupported platforms cannot activate Copilot", async () => {
  const result = await activation("freebsd", "ready");
  assert.equal(result.failure?.code, "copilot_unavailable");
  assert.equal(result.registrations, 0);
});
