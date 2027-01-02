import assert from "node:assert/strict";
import test from "node:test";
import { readFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import * as net from "node:net";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { execFileSync } from "node:child_process";

/** Real compiled native adapter + bridge + OS local socket. Only VS Code's
 * event/save API, deployment selection and unrelated routes are substituted. */
test("native cloud idle evidence uses the existing authenticated bridge, events and Save All", { timeout: 15_000 }, async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "editorlm-idle-native-"));
  const localRequire = createRequire(__filename), events = new Map<string, Array<(value?: any) => void>>();
  let now = 0, saves = 0, background = "idle", selection: ((choice: string) => void) | undefined;
  let duringSave = () => {};
  const event = (name: string) => (listener: (value?: any) => void) => {
    events.set(name, [...(events.get(name) ?? []), listener]); return { dispose() {} };
  };
  const documents: Array<{ isDirty: boolean; isUntitled: boolean }> = [];
  const tabs: Array<{ isDirty: boolean }> = [];
  const warnings: string[] = [];
  let browserKnown = true, browserMissing = false;
  const browserCommands = new Map<string, (accessor: unknown, request: unknown) => Promise<any>>();
  const browserEvents = new Map<string, (event: unknown) => void>();
  const { installBrowser } = localRequire("../../infrastructure/azure/cloud-idle-activity.cjs");
  const notices = new Set<object>();
  const navigations: string[] = [];
  const document = { documentElement: { lang: "en" }, body: { appendChild: (node: object) => notices.add(node) },
    createElement: () => { const node = { style: {}, setAttribute() {}, remove: () => notices.delete(node) }; return node; } };
  installBrowser({ document, location: { replace: (url: string) => navigations.push(url) }, crypto: localRequire("node:crypto"), performance: { now: () => now }, setTimeout, clearTimeout,
    addEventListener: (name: string, listener: (event: unknown) => void) => browserEvents.set(name, listener) },
  { registerCommand: (name: string, listener: any) => browserCommands.set(name, listener) });
  const releaseInputs = JSON.parse(await readFile(path.resolve(__dirname, "../../infrastructure/azure/cloud-release-inputs.json"), "utf8"));
  const claudeVersion = releaseInputs.components.find((c: { id: string }) => c.id === "claude-code").version;
  const claudeExtension = { isActive: false, packageJSON: { version: claudeVersion } };
  const codexExtension = { isActive: false, packageJSON: { version: "26.1002.51308" } };
  let claudeState = "busy", claudeCommandMissing = false;
  const nativeCommands = new Map<string, (request: unknown) => any>(), nativeContext: any = { subscriptions: [] };
  let nativeCalls = 0;
  const nativeComm: any = { shutDown: false, channels: new Map(), claudeProcesses: new Map(),
    fromClientStream: { queue: [], isDone: false, started: true, readResolve() {}, enqueue() {} },
    pendingChannels: new Map(), pendingChannelOps: new Map(), abortControllers: new Map(),
    outstandingRequests: new Map(), designLoginRuns: new Map(), activeOAuthQuery: null, pendingLogin: null,
    async fromClient(value: unknown) { nativeCalls++; return value; }, async launchClaude() {}, async runLogin() {} };
  const nativeManager = { allComms: new Set([nativeComm]), ownLogoutInFlight: false };
  const nativeInstall = localRequire("../../infrastructure/azure/cloud-claude-activity.cjs").install;
  const nativeFence = localRequire("../../test/fixtures/cloudNativeFence.cjs").fenceFs();
  runInNewContext(`(${nativeInstall.toString()})(vscode, context, manager, createReader, createGate)`, {
    vscode: { commands: { registerCommand: (name: string, handler: any) => { nativeCommands.set(name, handler); return { dispose() {} }; } } },
    context: nativeContext, manager: nativeManager, Map, Set, setTimeout, clearTimeout,
    createReader: () => () => ({ state: "funded" }),
    createGate: localRequire("../../infrastructure/azure/cloud-claude-funding.cjs").createGate,
    process: { platform: "linux", pid: 20, getgid: () => 1000, hrtime: { bigint: () => BigInt(now) * 1000000n } },
    require: (name: string) => { assert.equal(name, "node:fs"); return nativeFence.api; },
  });
  const codexAdapter = localRequire("../../infrastructure/azure/cloud-codex-activity.cjs");
  const codexManager: any = {
    initialized: true, fatalError: null, processExit: null, stdoutReaderFinished: false,
    proc: { pid: 42, killed: false, exitCode: null, stdin: { destroyed: false }, stdout: { destroyed: false, readableLength: 0 } },
    pendingRequests: new Map(), pendingNotifications: [], pendingTurnStartRequestIds: new Set(), pendingPrewarmedThreadStartRequestIds: new Set(),
    stdoutMessageReader: { getCurrentLineProgress: () => null }, incomingLineProcessor: { getQueueDepth: () => 0 },
    sendMessage() { return true; }, startCodexProcess() { this.editorlmIdleReset(); return { success: true }; },
    broadcastFatalError() {}, teardownProcess() {},
  };
  runInNewContext(`(${codexAdapter.install.toString()})(vscode, context, manager, ${codexAdapter.createObserver.toString()}, () => () => ({ state: "funded" }))`, {
    vscode: { commands: { registerCommand: (name: string, handler: any) => { nativeCommands.set(name, handler); return { dispose() {} }; } } },
    context: nativeContext, manager: codexManager, Map, Set, setTimeout, clearTimeout,
    process: { platform: "linux", pid: 20, getgid: () => 1000, hrtime: { bigint: () => BigInt(now) * 1000000n } },
    require: (name: string) => { assert.equal(name, "node:fs"); return { ...nativeFence.api, readFileSync: (path: string) => {
      assert.equal(path, "/proc/42/stat"); return "42 (codex) S " + Array(18).fill("0").join(" ") + " 12345 0";
    } }; },
  });
  const vscode: any = {
    extensions: { getExtension: (id: string) => id === "anthropic.claude-code" ? claudeExtension : codexExtension },
    commands: { executeCommand: async (command: string, request: { nonce: string }) => {
      if (command === "_editorlm.cloudIdle.codex" || command === "_editorlm.cloudIdle.codexHold") return nativeCommands.get(command)!(request);
      if (command === "_editorlm.cloudIdle.claude" || command === "_editorlm.cloudIdle.claudeHold") {
        if (claudeCommandMissing) throw Error("command not found");
        const observed = nativeCommands.get(command)!(request);
        return claudeState === "idle" ? observed : { ...observed, state: claudeState, processes: [] };
      }
      assert.ok(["_editorlm.cloudIdle.snapshot", "_editorlm.cloudIdle.hold", "_editorlm.cloudIdle.release", "_editorlm.cloudIdle.disconnect"].includes(command));
      if (browserMissing) throw Error("command not found");
      const response = await browserCommands.get(command)!(undefined, request);
      return command.endsWith(".release") || command.endsWith(".disconnect") ? response : { ...response, known: browserKnown && response.known };
    } },
    Disposable: class { constructor(readonly dispose: () => void) {} },
    workspace: { isTrusted: true, workspaceFolders: [], textDocuments: documents, notebookDocuments: [],
      saveAll: async (untitled: boolean) => { assert.equal(untitled, false); assert.equal(notices.size, 1); saves++; duringSave(); documents.forEach(d => { d.isDirty = false; }); tabs.forEach(t => { t.isDirty = false; }); return true; },
      ...Object.fromEntries(["onDidChangeTextDocument", "onDidChangeNotebookDocument", "onDidChangeWorkspaceFolders"].map(n => [n, event(n)])) },
    window: { terminals: [], tabGroups: { all: [{ tabs }], onDidChangeTabs: event("onDidChangeTabs") },
      showWarningMessage: (message: string) => { warnings.push(message); return new Promise(resolve => { selection = resolve; }); },
      ...Object.fromEntries(["onDidChangeActiveTextEditor", "onDidChangeTextEditorSelection", "onDidChangeTextEditorVisibleRanges", "onDidChangeWindowState", "onDidOpenTerminal", "onDidCloseTerminal", "onDidChangeActiveTerminal"].map(n => [n, event(n)])) },
    tasks: { taskExecutions: [], onDidStartTask: event("onDidStartTask"), onDidEndTask: event("onDidEndTask") },
  };
  const context: any = { subscriptions: [], globalStorageUri: { fsPath: path.join(folder, "storage") }, logUri: { fsPath: path.join(folder, "logs") }, globalState: { get: () => "en" } };
  const core = localRequire("../src/core/cloudIdleSession.js");
  const target = { name: "credits-new-azure", id: "credits-new-azure:synthetic", origins: { "account-web": "https://new-account.editorlm.com" } };
  async function load(relative: string, dependencies: Record<string, unknown>) {
    const filename = path.resolve(__dirname, relative), exports = {};
    const require = (name: string) => name in dependencies ? dependencies[name] : name.startsWith("node:") ? localRequire(name) : {};
    runInNewContext(await readFile(filename, "utf8"), { exports, require, Buffer, AbortController, process: {...process, platform:"linux"}, console, setTimeout, clearTimeout }, { filename });
    return exports as any;
  }
  const claudeActivity = await load("../src/integrations/cloudClaudeActivity.js", { vscode });
  let automaticFunding = "funded";
  let automaticStorage = "available";
  const automatic = await load("../src/gateway/automaticCloudWork.js", {
    "../core/automaticWorkAdmission.js": localRequire("../src/core/automaticWorkAdmission.js"),
    "./serviceDeployment.js": { serviceDeployment: () => target },
    "./cloudFundingReader.js": { createReader: () => () => ({ state: automaticFunding }) },
    "./cloudStorage.js": { cloudStorageState: () => ({ state: automaticStorage }) },
  });
  const interfaceLocale = localRequire("../src/ui/interfaceLocale.js");
  const adapter = await load("../src/integrations/cloudIdleSession.js", {
    vscode, "node:perf_hooks": { performance: { now: () => now } }, "../core/cloudIdleSession.js": core,
    "./cloudClaudeActivity.js": claudeActivity,
    "../gateway/automaticCloudWork.js": automatic,
    "../gateway/cloudFundingReader.js": { createReader: () => () => ({ state: automaticFunding }) },
    "../gateway/cloudOwnerStopReader.js": localRequire("../src/gateway/cloudOwnerStopReader.js"),
    "../gateway/serviceDeployment.js": { serviceDeployment: () => target }, "../ui/interfaceLocale.js": interfaceLocale,
  });
  adapter.registerCloudIdleSession(context, async () => background);
  const bridge = await load("../src/integrations/editorLmBridge.js", {
    vscode, "./cloudIdleSession.js": adapter, "../ui/interfaceLocale.js": interfaceLocale,
    "./bridgeEndpoint.js": localRequire("../src/integrations/bridgeEndpoint.js"),
    "./bridgeSecurity.js": localRequire("../src/integrations/bridgeSecurity.js"),
    "../core/usageConsent.js": { editorLmApplicationDataRoot: () => folder },
    "../shared/publicError.js": { fallbackErrorDiagnostic: () => undefined, publicError: (e: any) => ({ code: e.code ?? "bridge_error" }) },
  });
  let handle: any;
  try {
    handle = await bridge.startEditorLmBridge(context, {});
    const names = await readdir(handle.registryPath);
    assert.equal(names.length, 1);
    const descriptor = JSON.parse(await readFile(path.join(handle.registryPath, names[0]!), "utf8"));
    assert.deepEqual(descriptor.cloudIdle, { schemaVersion: 1, deploymentId: target.id });
    let holdSequence = 0, currentHold = "b".repeat(64);
    const call = (method: string, fields: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => {
      if (method === "prepare") currentHold = (++holdSequence).toString(16).padStart(64, "0");
      const socket = net.createConnection(descriptor.pipeName); let buffer = "";
      socket.setTimeout(2000, () => socket.destroy(Error("local bridge timeout")));
      socket.on("error", reject); socket.setEncoding("utf8");
      socket.on("connect", () => socket.write(JSON.stringify({ method: "cloud_idle_" + method, secret: descriptor.secret,
        params: { challenge: "a".repeat(64), policy: { revision: 1, warningMs: 1_800_000, disconnectMs: 2_700_000 },
          ...(["prepare", "cancel", "disconnect"].includes(method) ? { holdId: currentHold } : {}) }, ...fields }) + "\n"));
      socket.on("data", data => { buffer += data; });
      socket.on("end", () => { try { resolve(JSON.parse(buffer)); } catch (e) { reject(e); } });
    });
    assert.equal((await call("status", { secret: "incorrect" })).error.code, "bridge_unauthorized");
    assert.equal((await call("status", { projectRoot: folder })).error.code, "cloud_idle_unavailable");
    const automaticRelease = automatic.automaticCloudWork.begin();
    assert.equal(typeof automaticRelease, "function");
    assert.equal((await call("status")).result.background, "busy", "An admitted automatic worker fences the real idle bridge");
    automaticFunding = "draining";
    assert.equal(automatic.automaticCloudWork.begin(), undefined);
    assert.equal((await call("status")).result.background, "busy", "Funding loss cannot release an existing worker fence");
    automaticRelease();
    const recoveryRelease = automatic.automaticCloudWork.beginRecovery();
    assert.equal(typeof recoveryRelease, "function");
    assert.equal((await call("status")).result.background, "busy", "Recovery retains the real native work fence without authorizing new work");
    assert.equal(automatic.automaticCloudWork.begin(), undefined);
    recoveryRelease(); recoveryRelease(); automaticFunding = "funded";
    automaticStorage = "full";
    assert.equal(automatic.automaticCloudWork.begin(), undefined, "Full storage blocks new automatic work even with paid coverage");
    const quotaRecovery = automatic.automaticCloudWork.beginRecovery();
    assert.equal(typeof quotaRecovery, "function", "Existing results can finish with the native fence while storage is full");
    quotaRecovery(); automaticStorage = "available";
    await call("status"); // Observe this browser identity before counting idle.
    now = 1_800_000;
    assert.equal((await call("warn")).result.warningShown, true); assert.match(warnings[0]!, /15 minutes/);
    now = 2_700_000; documents.push({ isDirty: true, isUntitled: false }); tabs.push({ isDirty: true });
    const prepared = await call("prepare");
    assert.equal(prepared.result.prepared, true); assert.equal(saves, 1); assert.equal(notices.size, 1);
    const agents = await call("agents");
    assert.equal(agents.result.scope, "editor-agents"); assert.equal(agents.result.state, "idle");
    const checkedAgents = execFileSync("python", ["-c", "import sys,json;sys.path.insert(0,'infrastructure/azure');from workspace_billing_editor import agent_evidence;v=json.load(sys.stdin);print(agent_evidence(v,v['deploymentId'],dict(challenge=v['challenge'],policy=v['policy']))['state'])"],
      { input: JSON.stringify(agents.result), encoding: "utf8", windowsHide: true });
    assert.equal(checkedAgents.trim(), "idle");
    const checked = execFileSync("python", ["-c", "import sys,json;sys.path.insert(0,'infrastructure/azure');from workspace_billing_editor import evidence;v=json.load(sys.stdin);print(evidence(v,v['deploymentId'],dict(challenge=v['challenge'],policy=v['policy'],holdId=v['holdId']))['scope'])"],
      { input: JSON.stringify(prepared.result), encoding: "utf8", windowsHide: true });
    assert.equal(checked.trim(), "editor", "The real Python root-guard parser accepts the native bridge receipt");
    assert.equal(JSON.stringify(prepared).includes(folder), false); assert.equal(JSON.stringify(prepared).includes(descriptor.secret), false);
    events.get("onDidChangeTextEditorSelection")![0]!();
    assert.equal((await call("status")).result.prepared, false); assert.equal(notices.size, 0);
    now += 1_800_000; await call("warn"); selection!("Keep working"); await Promise.resolve();
    assert.equal((await call("status")).result.warningShown, false);
    now += 1_800_000; await call("warn"); now += 900_000;
    documents[0]!.isDirty = documents[0]!.isUntitled = true;
    assert.equal((await call("prepare")).result.prepared, false); assert.equal(saves, 1);
    background = "unknown"; assert.equal((await call("status")).result.background, "unknown");
    background = "idle"; vscode.window.terminals.push({});
    assert.equal((await call("status")).result.background, "busy");
    vscode.window.terminals.length = 0; vscode.tasks.taskExecutions.push({});
    assert.equal((await call("status")).result.background, "busy");
    vscode.tasks.taskExecutions.length = 0;
    claudeExtension.isActive = true;
    assert.equal((await call("status")).result.background, "busy", "Native agent work blocks the editor idle receipt");
    claudeState = "idle"; claudeCommandMissing = true;
    assert.equal((await call("status")).result.background, "unknown", "A missing pinned agent adapter cannot grant readiness");
    claudeCommandMissing = false;
    assert.equal((await call("status")).result.background, "idle");
    codexExtension.isActive = true;
    codexManager.sendMessage({ id: "list", method: "model/list", params: {} });
    assert.equal((await call("status")).result.background, "busy", "Busy Codex blocks an otherwise idle Claude and editor");
    codexManager.editorlmIdleObserve({ id: "list", result: {} });
    assert.equal((await call("status")).result.background, "idle");
    browserEvents.get("pointerdown")!({ isTrusted: true });
    assert.equal((await call("status")).result.idleForMs, 0, "Webview activity resets the editor interval");
    browserKnown = false;
    assert.equal((await call("status")).result.background, "unknown");
    browserKnown = true; browserMissing = true;
    assert.equal((await call("status")).result.background, "unknown", "An old browser cannot authorize idle");
    browserMissing = false; await call("status");
    now += 1_800_000; await call("warn"); now += 900_000;
    documents[0]!.isUntitled = false;
    let intercepted = false;
    duringSave = () => browserEvents.get("beforeinput")!({ isTrusted: true, cancelable: true,
      preventDefault: () => { intercepted = true; }, stopImmediatePropagation() {} });
    const raced = await call("prepare");
    assert.equal(intercepted, true, "The browser holds input before native Save All starts");
    assert.equal(raced.result.prepared, false, "New input intent during saving cancels readiness");
    assert.equal(notices.size, 0, "The failed handshake restores browser editing");
    await call("status");
    now += 1_800_000; await call("warn"); now += 900_000;
    let nativePending: Promise<unknown> | undefined;
    const payload = { private: "not included in idle evidence" };
    duringSave = () => {
      assert.equal(automatic.automaticCloudWork.begin(), undefined, "New automatic work cannot enter the native save hold");
      assert.equal(automatic.automaticCloudWork.beginRecovery(), undefined, "Recovery must also respect the native save hold");
      nativePending = nativeComm.fromClient(payload);
      assert.equal(nativeCalls, 0, "Native input waits behind the save handshake");
    };
    const nativeRaced = await call("prepare");
    assert.equal(nativeRaced.result.prepared, false, "A native request invalidates the idle receipt");
    assert.equal(await nativePending, payload);
    assert.equal(nativeCalls, 1, "Cancellation delivers the original native request exactly once");
    assert.equal(notices.size, 0);
    duringSave = () => {}; await call("status");
    now += 1_800_000; await call("warn"); now += 900_000;
    duringSave = () => {
      assert.equal(codexManager.sendMessage({ id: "raced", method: "model/list", params: {} }), true);
    };
    assert.equal((await call("prepare")).result.prepared, false, "Codex input during saving cancels the combined hold");
    assert.equal(notices.size, 0);
    assert.ok([...nativeFence.files.values()].every((f: any) => f.closed), "Partial or canceled preparation releases both providers");
    codexManager.editorlmIdleObserve({ id: "raced", result: {} });
    duringSave = () => {}; await call("status");
    now += 1_800_000; await call("warn"); now += 900_000;
    const finalPrepared = (await call("prepare")).result;
    assert.equal(finalPrepared.prepared, true);
    const heldAgents = (await call("agents", { params: { challenge: "a".repeat(64),
      policy: finalPrepared.policy, holdId: finalPrepared.holdId } })).result;
    assert.equal(heldAgents.state, "idle"); assert.equal(heldAgents.holdId, finalPrepared.holdId);
    assert.deepEqual(heldAgents.fenceProviders, ["claude", "codex"], "Active Claude without processes still requires its own live writer");
    assert.deepEqual(heldAgents.processes, [{ provider: "codex", version: "26.1002.51308", pid: 42, start: "12345" }]);
    codexExtension.packageJSON.version = "26.1117.41037";
    const updatedAgents = (await call("agents", { params: { challenge: "a".repeat(64),
      policy: finalPrepared.policy, holdId: finalPrepared.holdId } })).result;
    assert.deepEqual(updatedAgents.processes, [{ provider: "codex", version: "26.1117.41037", pid: 42, start: "12345" }]);
    codexExtension.packageJSON.version = "26.1002.51308";
    assert.ok(heldAgents.holdRemainingMs > 0 && heldAgents.holdRemainingMs <= finalPrepared.holdRemainingMs);
    const checkedHeldAgents = execFileSync("python", ["-c", "import sys,json;sys.path.insert(0,'infrastructure/azure');from workspace_billing_editor import agent_evidence;v=json.load(sys.stdin);print(agent_evidence(v,v['deploymentId'],dict(challenge=v['challenge'],policy=v['policy'],holdId=v['holdId']))['state'])"],
      { input: JSON.stringify(heldAgents), encoding: "utf8", windowsHide: true });
    assert.equal(checkedHeldAgents.trim(), "idle");
    const disconnect = await call("disconnect");
    assert.equal(disconnect.result.requested, true);
    assert.deepEqual(navigations, ["https://new-account.editorlm.com/account"]);
    const checkedDisconnect = execFileSync("python", ["-c", "import sys,json;sys.path.insert(0,'infrastructure/azure');from workspace_billing_editor import disconnect_evidence;v=json.load(sys.stdin);print(disconnect_evidence(v,v['deploymentId'],dict(challenge=v['challenge'],policy=v['policy'],holdId=v['holdId']))['scope'])"],
      { input: JSON.stringify(disconnect.result), encoding: "utf8", windowsHide: true });
    assert.equal(checkedDisconnect.trim(), "editor-disconnect");
    // Legacy deployment does not register metadata or native idle behavior.
    target.name = "legacy"; const other: any = { subscriptions: [] };
    adapter.registerCloudIdleSession(other, async () => "idle");
    assert.equal(adapter.cloudIdleSession(other), undefined); assert.equal(other.subscriptions.length, 0);
    await call("cancel");
    target.name = "credits-new-azure";
    adapter.cloudIdleSession(context).activity();
    automaticFunding = "draining";
    const drainParams = { challenge: "a".repeat(64), policy: finalPrepared.policy,
      holdId: "f".repeat(64), reason: "funding" };
    await call("warn", { params: { challenge: drainParams.challenge, policy: drainParams.policy, reason: "funding" } });
    const drained = (await call("prepare", { params: drainParams })).result;
    assert.equal(drained.prepared, true, JSON.stringify(drained)); assert.equal(drained.idleForMs, 0);
    assert.equal(drained.warningShown, false); assert.equal(drained.reason, "funding");
    const drainAgents = (await call("agents", { params: drainParams })).result;
    assert.equal(drainAgents.state, "idle"); assert.equal(drainAgents.reason, "funding");
    const validatedDrain = execFileSync("python", ["-c",
      "import sys,json;sys.path.insert(0,'infrastructure/azure');from workspace_billing_editor import evidence,agent_evidence;v=json.load(sys.stdin);evidence(v['editor'],v['deployment'],v['request']);agent_evidence(v['agents'],v['deployment'],v['request']);print('ok')"],
      { input: JSON.stringify({ editor: drained, agents: drainAgents, deployment: target.id, request: drainParams }), encoding: "utf8", windowsHide: true });
    assert.equal(validatedDrain.trim(), "ok");
    automaticFunding = "funded";
    assert.ok((await call("disconnect", { params: drainParams })).error, "Restored funding must revoke the native drain hold");
  } finally {
    handle?.dispose(); context.subscriptions.forEach((item: any) => item.dispose());
    nativeContext.subscriptions.forEach((item: any) => item.dispose());
    await rm(folder, { recursive: true, force: true });
  }
});
