import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("native tool discovery records only authenticated, trusted, enabled project connections", async () => {
  const source = await readFile("out/src/integrations/editorLmBridge.js", "utf8");
  const start = source.indexOf("async function handleBridgeLine(");
  const end = source.indexOf("async function handleWorkspaceBridgeRequest(", start);
  assert.ok(start >= 0 && end > start);
  const records: unknown[][] = [];
  const project = path.resolve("fixture-project");
  const workspace = { isTrusted: true, workspaceFolders: [{ uri: { fsPath: project } }] };
  const state = { hosts: ["codex", "claude-code"], enabled: { "provider.codex": { operationId: "codex-operation" }, "provider.claude-code": { operationId: "claude-operation" } } };
  let consent = true;
  const context = { path, vscode: { workspace },
    secureSecretMatch: (a: string, b: string) => a === b, codedError: (code: string) => Error(code),
    workspaceIdentity_js_1: { sameWorkspace: (a: string, b: string) => a === b },
    projectState_js_1: { readProjectCapabilities: async () => state },
    usageConsent_js_1: { hasUsageConsent: async () => consent, editorLmApplicationDataRoot: () => "/fixture-local" },
    agentReadiness_js_1: { recordAgentReadiness: async (...args: unknown[]) => { records.push(args); } },
  };
  const handle = runInNewContext(`${source.slice(start, end)}; handleBridgeLine`, context);
  const request = (host = "codex", secret = "fixture-secret", projectRoot = project) => JSON.stringify({ method: "project_capabilities", host, secret, projectRoot });
  await handle(request(), "fixture-secret", {}, {});
  await handle(request("claude-code"), "fixture-secret", {}, {});
  assert.deepEqual(records.map(row => row.slice(2)), [["codex", "mcp-tools-list", "codex-operation"], ["claude-code", "mcp-tools-list", "claude-operation"]]);
  await assert.rejects(handle(request("codex", "wrong"), "fixture-secret", {}, {}), /bridge_unauthorized/);
  await assert.rejects(handle(request("codex", "fixture-secret", "other"), "fixture-secret", {}, {}), /workspace_mismatch/);
  workspace.isTrusted = false;
  await assert.rejects(handle(request(), "fixture-secret", {}, {}), /workspace_trust_required/);
  workspace.isTrusted = true;
  await handle(request("unknown"), "fixture-secret", {}, {});
  consent = false;
  await handle(request(), "fixture-secret", {}, {});
  assert.equal(records.length, 2);
});

test("background setup observations retain check failures until the connections become ready", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const start = source.indexOf("function observe(service, id)");
  const end = source.indexOf("async function refresh(", start);
  assert.ok(start >= 0 && end > start);
  const messages: { error?: string }[] = [];
  let ready = false;
  let tick = () => {};
  const context = { timer: undefined, observation: 0, disposed: false, checkingConnection: false,
    verificationError: "Not yet verified: Codex.", operationStartedHere: true, locale: "he",
    setInterval: (fn: () => void) => { tick = fn; return 1; }, clearInterval: () => {},
    panel: { webview: { postMessage: (data: { error?: string }) => { messages.push(data); } } },
    setupProgress_js_1: { readSetupProgress: async () => ({ state: "awaiting_host_reload", hosts: [{ host: "codex", ready, pending: false }] }) },
    capabilityMessages_js_1: { capabilityEffectMessage: (s: string) => s, capabilityMessage: (s: string) => s },
  };
  const observe = runInNewContext(`${source.slice(start, end)}; observe`, context);
  observe({}, "operation");
  await new Promise(resolve => setImmediate(resolve));
  tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.length, 2);
  assert.ok(messages.every(message => message.error === "Not yet verified: Codex."));
  ready = true;
  tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.at(-1)?.error, undefined);
});
