import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as registry from "../src/core/agentHosts.js";
import { assistantProgressText } from "../src/ui/capabilityMessages.js";
import { setupText } from "../src/ui/setupMessages.js";

function findExpression(source: string, name: string): string {
  const file = ts.createSourceFile("fixture.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let result: string | undefined;
  function walk(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(file) === name && ts.isArrowFunction(node.initializer)) result = node.initializer.getText(file);
    ts.forEachChild(node, walk);
  }
  walk(file); assert.ok(result, name); return result;
}
function desktopHelper<T>(name: "preparingDesktopExtension" | "addSelectedDesktopAgent", source: string, context: object): (id: string, show?: (msg?:string) => void) => Promise<T> {
  const file = ts.createSourceFile("fixture.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const fn = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(fn);
  return runInNewContext(`(${fn.getText(file)})`, context);
}

test("desktop registration honors broker state and a declared audio dependency", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const id = "openai.chatgpt", audio = "openai.codex-audio";
  const env: Record<string, string> = {EDITORLM_DESKTOP_FIRST_AGENT:"anthropic.claude-code", EDITORLM_DESKTOP_BACKGROUND_AGENTS:id};
  let manifest: {extensionDependencies?: string[]} | undefined;
  let phase = "queued", checks = 0;
  const inspect = desktopHelper<boolean>("preparingDesktopExtension", source, {
    process:{env},
    vscode:{extensions:{getExtension:(key: string) => key === id && manifest ? {packageJSON:manifest} : undefined}},
    desktopSession_js_1:{desktopAgentStatus: async () => { checks++; return [{id, phase}]; }}
  });
  assert.equal(await inspect(id), false);
  env.EDITORLM_DESKTOP_SESSION_FILE = "fixture";
  assert.equal(await inspect("anthropic.claude-code"), false);
  assert.equal(checks, 0);
  assert.equal(await inspect(id), true);
  phase = "failed"; assert.equal(await inspect(id), false);
  phase = "ready"; assert.equal(await inspect(id), false);
  phase = "extracting"; assert.equal(await inspect(id), true);
  manifest = {};
  assert.equal(await inspect(id), false);
  assert.equal(await inspect(audio), true);
  for (const dependency of [audio, "OpenAI.codex-audio"]) {
    manifest.extensionDependencies = [dependency];
    assert.equal(await inspect(audio), false);
  }
  assert.equal(checks, 4);
});

test("the Mac preference handler rejects missing consent, stale accounts, concurrent setup and withdrawn trust", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const handler = source.slice(source.indexOf('if (message.action === "saveStartupAgents")'),source.indexOf('if (message.action === "saveDraft")'));
  const currentDocument = source.slice(source.indexOf("function currentDocument("), source.indexOf("function cancelConfirmation("));
  const roots = [{uri:{scheme:"file",fsPath:"project"}}];
  assert.match(handler,/saveDesktopStartupAgents/);
  const results: string[] = [];
  const writes: string[] = [];
  let consent = false, subject = "owner";
  const context = {
    settingsRevision:"r", startupChoice:{subject:"owner",current:"legacy"}, disposed:false, project:"project",
    windowProject:"project", documentId:"original", page:{session:1,subject:"owner"},
    catalog:[{id:"provider.codex"}], busy:false, confirmation:undefined, operationId:undefined,
    agentHosts_js_2:registry, panel:{visible:true,webview:{postMessage:({startupResult}:{startupResult:string})=>results.push(startupResult)}},
    vscode:{workspace:{isTrusted:true,workspaceFolders:roots}},
    usageConsent_js_1:{missingHostConsent:async()=>consent ? [] : ["codex"]},
    accountIdentity_js_1:{accessTokenSubject:()=>subject}, account:{displaySessionRevision:1,getActiveAccessToken:async()=>undefined},
    desktopSession_js_1:{saveDesktopStartupAgents:async (previous:string, hosts:string[])=>{
      writes.push(previous+":"+hosts.join(","));
      return {current:"openai.chatgpt",hosts};
    }}
  };
  const run=runInNewContext(`(async message=>{${currentDocument}
    const source = documentId;
    const current = () => currentDocument(source);
    ${handler}})`,context);
  const valid={action:"saveStartupAgents",revision:"r",confirmed:true,hosts:["provider.codex"]};
  await run(valid); assert.equal(results.pop(),"consent");
  consent=true;
  for (const patch of [{hosts:[]},{hosts:["provider.unknown"]},{confirmed:false},{revision:"old"}]) {
    await run({...valid,...patch}); assert.equal(results.pop(),"changed");
  }
  subject="other"; await run(valid); assert.equal(results.pop(),"changed"); subject="owner";
  context.vscode.workspace.isTrusted=false; await run(valid); assert.equal(results.length,0);
  context.vscode.workspace.isTrusted=true;
  context.busy=true; await run(valid); assert.equal(results.pop(),"busy"); context.busy=false;
  const changingDisplay=run(valid);
  context.documentId = "replaced";
  await changingDisplay;
  assert.equal(results.length,0,"no stale response for the replacement page");
  const changingAccount = run(valid);
  context.account.displaySessionRevision++;
  await changingAccount;
  assert.equal(results.length,0,"no stale write in the next session");
  context.page.session = context.account.displaySessionRevision;
  assert.equal(writes.length,0);
  const one=run(valid);
  await run(valid); await one;
  assert.deepEqual(results,["busy","saved"]);
  assert.deepEqual(writes,["legacy:codex"]);
});

test("desktop settings remember a newly selected provider only after success and do not redownload it", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const env: Record<string,string> = {EDITORLM_DESKTOP_SESSION_FILE:"fixture", EDITORLM_DESKTOP_SELECTED_AGENTS:"anthropic.claude-code"};
  const calls: string[] = [], progress: string[] = [];
  let fail = true;
  const add = desktopHelper<void>("addSelectedDesktopAgent", source, {
    process:{env}, agentHosts_js_2:registry,
    capabilityMessages_js_1:{assistantProgressText}, setupMessages_js_1:{setupText},
    interfaceLocale_js_1:{getInterfaceLocale:()=>"en"},
    vscode:{ProgressLocation:{Window:1}, window:{withProgress:async (_:unknown, run:(output:unknown)=>Promise<void>) =>
      run({report:({message}:{message:string})=>progress.push(message)})}},
    desktopSession_js_1:{addDesktopAgent:async(host:string,report:(step:string,pct:number)=>void)=>{
      calls.push(host);
      if (!fail) report("audio",99);
      report("downloading",25);
      if (fail) throw Error("offline");
    }}
  });
  await add("claude-code");
  assert.deepEqual(calls,[]);
  const messages: (string | undefined)[] = [];
  const show = (message?: string) => messages.push(message);
  await assert.rejects(add("codex", show),/offline/);
  assert.equal(env.EDITORLM_DESKTOP_SELECTED_AGENTS,"anthropic.claude-code");
  fail=false;
  await add("codex", show);
  await add("codex");
  assert.equal(env.EDITORLM_DESKTOP_SELECTED_AGENTS,"anthropic.claude-code,openai.chatgpt");
  assert.deepEqual(calls,["codex","codex"]);
  assert.deepEqual(progress,["Downloading 25%","Preparing audio support","Downloading 25%"]);
  assert.deepEqual(messages,[
    "Setting up Codex · Downloading 25%", undefined,
    "Setting up Codex · Preparing audio support", "Setting up Codex · Downloading 25%", undefined
  ]);
});

test("installation and disable dispatch invoke only the selected native adapter", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const calls: string[] = [];
  const context = {
    projectMigrationGate_js_1: { assertProjectMigrationReady: async () => {} },
    agentHosts_js_1: registry,
    agentHosts_js_2: registry,
    process: { platform: "win32", env:{} },
    copilotMcpProvider_js_1: { applyCopilotMcpRegistration: async () => { calls.push("install:github-copilot"); }, disableCopilotMcp: async () => { calls.push("disable:github-copilot"); } },
    context: { globalStorageUri: { fsPath: "fixture" }, globalState: { get: () => undefined, update: async () => undefined } }, project: "fixture", registry: "fixture",
    registrationInventory_js_1: { removeTrackedRegistration: async (host: string) => { calls.push(`disable:${host}`); } },
    codexMcpRegistration_js_1: { disableEditorLmMcp: async () => { calls.push("disable:codex"); }, enableEditorLmMcp: async () => { calls.push("install:codex"); } },
    applyClaudeMcpRegistration: async () => { calls.push("install:claude-code"); },
    usageConsent_js_1: { missingHostConsent: async () => [] },
    installationDiagnostics_js_1: { installationStep: async (_step: string, run: () => Promise<unknown>) => run() },
    setupFolder_js_1: { cloudDocumentsRoot: () => undefined },
    node_os_1: { homedir: () => "/desktop-user" },
    vscode: { env: { uiKind: 1 }, UIKind: { Web: 2 }, extensions: { getExtension: () => ({}) }, workspace: { getConfiguration: () => ({ inspect: () => ({}), get: () => false }) } },
    copilotDefault_js_1: { enableChatForSelectedCopilot: async () => true },
    chatSettingOwnerKey: "owner",
    extensionRegistration_js_1: { waitForExtensionRegistration: async () => true, ensureExtensionRegistration: async () => true },
    vscodeExtensionRegistry: {},
  };
  for (const action of ["disable", "install"]) {
    const run = runInNewContext(`(${findExpression(source, `${action}Host`)})`, {
      ...context, preparingDesktopExtension: desktopHelper<boolean>("preparingDesktopExtension", source, context),
      addSelectedDesktopAgent: desktopHelper<void>("addSelectedDesktopAgent", source, context)
    });
    for (const host of registry.agentHostIds) { calls.length = 0; await run(host); assert.deepEqual(calls, [`${action}:${host}`]); }
    calls.length = 0; await assert.rejects(run("unknown")); assert.deepEqual(calls, []);
  }
});
test("native installation and removal decisions expire on a locale round trip, session or folder change", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const helper = source.match(/async function confirmInWindow\([\s\S]*?\n    \}/)?.[0] ?? "";
  assert.ok(helper);
  for (const kind of ["confirm", "confirmChange"]) {
    const expression = findExpression(source, kind);
    for (const change of ["none", "cancel", "locale", "session", "project", "trust"]) {
      let consent = 0, locale = "fr";
      const listeners = new Set<() => void>();
      const account = { displaySessionRevision: 1, getActiveAccessToken: async () => "session" };
      const workspace = { isTrusted:true, workspaceFolders:[{uri:{scheme:"file",fsPath:"here"}}] };
      const choose = async (_message: string, _options: unknown, label: string) => {
        if (change === "locale") for (const next of ["ar","fr"]) { locale = next; for (const changed of listeners) changed(); }
        if (change === "session") account.displaySessionRevision++;
        if (change === "project") workspace.workspaceFolders[0].uri.fsPath = "elsewhere";
        if (change === "trust") workspace.isTrusted = false;
        return change === "cancel" ? undefined : label;
      };
      const run = runInNewContext(`${helper}\n(${expression})`, {
        account, project:"here", subject:"owner", accountIdentity_js_1:{accessTokenSubject:()=>"owner"},
        vscode:{workspace,window:{showInformationMessage:choose,showWarningMessage:choose}},
        setupMessages_js_1:{setupText}, capabilityMessages_js_1:{hostConsentText:()=>""},
        interfaceLocale_js_1:{getInterfaceLocale:()=>locale,onInterfaceLocaleChanged:(fn:()=>void)=>{
          listeners.add(fn); return { dispose:()=>listeners.delete(fn) };
        }},
        usageConsent_js_1:{ missingHostConsent:async()=>["codex"], acceptHostConsent:async()=>{ consent++; } }
      });
      const accepted = kind === "confirm" ? await run({totalBytes:0,releases:[]}) : await run("disable",["provider.codex"]);
      assert.equal(accepted, change === "none", kind + " " + change);
      assert.equal(consent, kind === "confirm" && change === "none" ? 1 : 0);
      assert.equal(listeners.size,0);
    }
  }
});

test("rollback and resume cannot silently add another agent with historical consent", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const allowed = new Set(["codex"]);
  const ctx = {
    agentHosts_js_1: { ...registry, desktopAgentSelected: (host: string) => allowed.has(host) },
    usageConsent_js_1: { missingHostConsent: async () => [] },
  };
  const install = runInNewContext(`(${findExpression(source, "installHost")})`, ctx);
  const requiresConfirmation = runInNewContext(`(${findExpression(source, "requiresConfirmation")})`, ctx);
  for (const host of ["claude-code", "github-copilot"]) {
    const plan = { releases: [{ components: [{ type: "provider", config: { host } }] }] };
    assert.equal(await requiresConfirmation(plan), true);
    await install(host, "rollback"); // no registration or launcher call exists in this context
    allowed.add(host);
    assert.equal(await requiresConfirmation(plan), false);
  }
});

test("workflow bridge forwards the validated host unchanged to the authenticated service client", async () => {
  const source = await readFile("out/src/integrations/editorLmBridge.js", "utf8");
  const file = ts.createSourceFile("bridge.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declaration = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "handleWorkspaceBridgeRequest");
  assert.ok(declaration);
  const observed: string[] = [];
  const context = {
    projectMigrationGate_js_1: { assertProjectMigrationReady: async () => {} },
    agentHosts_js_1: registry,
    usageConsent_js_1: { hasUsageConsent: async () => true },
    vscode: { workspace: { getConfiguration: () => ({ get: () => "https://fixture.invalid" }) } },
    projectWorkflowGatewayClient_js_1: { ProjectWorkflowGatewayClient: class { async getProjectWorkflow(request: { host: string }) { observed.push(request.host); return {}; } } },
    projectState_js_1: { readProjectCapabilities: async () => ({ enabled: {} }) },
    requiredBridgeString: (value: unknown) => { assert.equal(typeof value, "string"); return value; },
  };
  const run = runInNewContext(`${declaration.getText(file)}; handleWorkspaceBridgeRequest`, context);
  for (const host of registry.agentHostIds) await run({ method: "get_project_workflow", host, params: { clientVersion: "1.0.0", requestId: "fixture" } }, "fixture", {}, {});
  assert.deepEqual(observed, registry.agentHostIds);
  await assert.rejects(run({ method: "get_project_workflow", host: "unknown", params: {} }, "fixture", {}, {}), /capability_provider_not_enabled/);
});
