import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { secureSecretMatch } from "../src/integrations/bridgeSecurity.js";
import { installationFailureMessage } from "../src/shared/installationDiagnostics.js";

test("tool discovery is authenticated but never records an assistant connection receipt", async () => {
  const source = await readFile("out/src/integrations/editorLmBridge.js", "utf8");
  const start = source.indexOf("async function handleBridgeLine(");
  const end = source.indexOf("async function handleWorkspaceBridgeRequest(", start);
  assert.ok(start >= 0 && end > start);
  const records: unknown[][] = [];
  const project = path.resolve("fixture-project");
  const workspace = { isTrusted: true, workspaceFolders: [{ uri: { fsPath: project } }] };
  const state = { hosts: ["codex", "claude-code"], enabled: { "provider.codex": { operationId: "codex-operation" }, "provider.claude-code": { operationId: "claude-operation" } } };
  let consent = true;
  const context = { cloudIdleSession_js_1: { cloudIdleSession: () => undefined }, path, vscode: { workspace },
    bridgeSecurity_js_1: { secureSecretMatch }, codedError: (code: string) => Error(code),
    workspaceIdentity_js_1: { sameWorkspace: (a: string, b: string) => a === b },
    projectState_js_1: { readProjectCapabilities: async () => state },
    usageConsent_js_1: { hasUsageConsent: async () => consent, editorLmApplicationDataRoot: () => "/fixture-local" },
    agentReadiness_js_1: { recordAgentReadiness: async (...args: unknown[]) => { records.push(args); } },
  };
  const handle = runInNewContext(`${source.slice(start, end)}; handleBridgeLine`, context);
  const request = (host = "codex", secret = "fixture-secret", projectRoot = project) => JSON.stringify({ method: "project_capabilities", host, secret, projectRoot });
  await handle(request(), "fixture-secret", {}, {});
  await handle(request("claude-code"), "fixture-secret", {}, {});
  assert.equal(records.length, 0);
  await assert.rejects(handle(request("codex", "wrong"), "fixture-secret", {}, {}), /bridge_unauthorized/);
  await assert.rejects(handle(request("codex", "fixture-secret", "other"), "fixture-secret", {}, {}), /workspace_mismatch/);
  workspace.isTrusted = false;
  await assert.rejects(handle(request(), "fixture-secret", {}, {}), /workspace_trust_required/);
  workspace.isTrusted = true;
  await handle(request("unknown"), "fixture-secret", {}, {});
  consent = false;
  await handle(request(), "fixture-secret", {}, {});
  assert.equal(records.length, 0);
});

test("background setup observations retain local check failures until setup completes", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const start = source.indexOf("function observe(service, id)");
  const end = source.indexOf("async function refresh(", start);
  assert.ok(start >= 0 && end > start);
  const messages: { error?: string }[] = [];
  let ready = false;
  let tick = () => {};
  const context = { timer: undefined, observation: 0, disposed: false, checkingConnection: false, firstRun: false, lastProgress: undefined, verificationAttempted: "operation",
    completionRevealedFor: undefined, showGettingStartedOnDone: false, documents: undefined, revealEditorLmSidebar: async () => {}, showInstalledAgents: async () => {}, context: {}, automaticSetupCheck: (_id: string, run: () => Promise<void>) => run(),
    verificationError: "Not yet verified: Codex.", operationStartedHere: true, locale: "he",
    setInterval: (fn: () => void) => { tick = fn; return 1; }, clearInterval: () => {},
    panel: { webview: { postMessage: (data: { error?: string }) => { messages.push(data); } } },
    setupProgress_js_1: { readSetupProgress: async () => ({ state: ready ? "completed" : "awaiting_host_reload", hosts: [{ host: "codex", ready, pending: false }] }) },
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

test("setup shows the failed installation step before historical effects and hides it after successful retry", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const start = source.indexOf("function observe(service, id)"), end = source.indexOf("async function refresh(", start);
  const messages: { details?: string }[] = [];
  let state = "failed";
  const failures = [{ at: new Date().toISOString(), phase: "applying", step: "codex.registration", errorType: "Error", systemCode: "EPERM", syscall: "rename" }];
  const context = { timer: undefined, observation: 0, disposed: false, checkingConnection: false, firstRun: false, lastProgress: undefined as undefined | { render(): { details?: string } }, verificationAttempted: "operation",
    completionRevealedFor: undefined, showGettingStartedOnDone: false, documents: undefined, verificationError: undefined, revealEditorLmSidebar: async () => {}, showInstalledAgents: async () => {}, context: {}, automaticSetupCheck: (_id: string, run: () => Promise<void>) => run(), operationStartedHere: true, locale: "en",
    setInterval: () => 1, clearInterval: () => {}, status: () => assert.fail("Observation failed"),
    panel: { webview: { postMessage: (data: { details?: string }) => { messages.push(data); } } },
    setupProgress_js_1: { readSetupProgress: async () => ({ state, hosts: [], failures, externalEffects: ["Historical step"] }) },
    capabilityMessages_js_1: { capabilityEffectMessage: (s: string) => s, capabilityMessage: (s: string) => s },
    installationDiagnostics_js_1: { installationFailureMessage },
  };
  const observe = runInNewContext(`${source.slice(start, end)}; observe`, context);
  observe({}, "operation");
  await new Promise(resolve => setImmediate(resolve));
  assert.match(messages.at(-1)?.details ?? "", /^Failed step: Codex.*EPERM.*\nHistorical step/);
  assert.ok(context.lastProgress);
  for (const [locale, heading] of Object.entries({ en:"Failed step", fr:"Échec de l’étape", es:"Paso fallido", ar:"تعذرت الخطوة", he:"השלב שנכשל" })) {
    context.locale = locale;
    const details = context.lastProgress.render().details ?? "";
    assert.ok(details.startsWith(heading + ": Codex"), locale);
    assert.match(details, /EPERM.*rename.*\nHistorical step$/);
    if (locale === "ar" || locale === "he") assert.match(details, /\u2066EPERM\u2069.*\u2066rename\u2069/);
  }
  assert.equal(messages.length,1,"re-rendering diagnostics must not restart the failed operation");
  state = "completed";
  observe({}, "operation");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.at(-1)?.details, "Historical step");
});

test("verified cloud setup opens Explorer and the agent shortcuts once, without waiting for Done", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const start = source.indexOf("function observe(service, id)"), end = source.indexOf("async function refresh(", start);
  const calls: string[] = [];
  let ready = false, tick = () => {};
  const env = { timer: undefined, observation: 0, disposed: false, checkingConnection: false, firstRun: false, lastProgress: undefined, verificationAttempted: "op",
    agentProgress: new WeakMap<object, { locale: string; text: string }>(),
    completionRevealedFor: undefined, showGettingStartedOnDone: true, documents: "/srv/editorlm/user/Documents", verificationError: undefined,
    revealEditorLmSidebar: async () => {}, showInstalledAgents: async () => {}, context: {}, operationStartedHere: true, locale: "he",
    setInterval: (fn: () => void) => { tick = fn; return 1; }, clearInterval() {}, status: (message: string) => assert.fail(message),
    panel: { dispose: () => { calls.push("dispose"); }, webview: { postMessage() {} } },
    vscode: { commands: { executeCommand: async (command: string) => { calls.push(command); } } },
    setupProgress_js_1: { readSetupProgress: async () => ({ state: ready ? "completed" : "applying", hosts: [] }) },
    capabilityMessages_js_1: { capabilityEffectMessage: (s: string) => s, capabilityMessage: (s: string) => s },
  };
  runInNewContext(`${source.slice(start, end)}; observe({}, 'op')`, env);
  await new Promise(resolve => setImmediate(resolve));assert.deepEqual(calls, []);
  ready = true;tick();await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["workbench.view.explorer", "workbench.files.action.focusFilesExplorer", "dispose", "editorlm.gettingStarted"]);
  tick();await new Promise(resolve => setImmediate(resolve));assert.equal(calls.length, 4);
});
