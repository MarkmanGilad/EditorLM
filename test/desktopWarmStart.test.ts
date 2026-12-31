import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { agentHosts, type AgentHost } from "../src/core/agentHosts.js";
import { requiredDesktopAgentsReady } from "../src/ui/agentInstallation.js";

const id = (host: AgentHost) => agentHosts[host].extensionId.toLowerCase();
const all = (Object.keys(agentHosts) as AgentHost[]).map(id);
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

async function fixture(hosts: AgentHost[], selection = all) {
  const events: string[] = [];
  const env: Record<string,string> = {
    EDITORLM_DESKTOP_RESUME_AGENT:selection[0], EDITORLM_DESKTOP_FIRST_AGENT:selection[0],
    EDITORLM_DESKTOP_WAIT_CHAT:"1", EDITORLM_DESKTOP_SESSION_FILE:"fixture",
    EDITORLM_DESKTOP_COPILOT_VERSION:"1.0.0", EDITORLM_DESKTOP_SELECTED_AGENTS:selection.join(",")
  };
  const saved = {last:"project", starter:"project", starterComplete:true};
  const workspace = {isTrusted:true, workspaceFolders:[{uri:{scheme:"file",fsPath:"project"}}],
    getConfiguration:() => ({get:() => "off"})};
  const state = {shell:true, version:"1.0.0", reject:false, registered:true};
  let reply!: (ready: boolean) => void;
  const interactive = new Promise<boolean>(resolve => {reply=resolve;});
  const vscode = {
    workspace,
    extensions:{getExtension:(extensionId:string) => state.registered ? {
      packageJSON:{version:state.version}, isActive:false,
      async activate() {
        events.push("activate:"+extensionId);
        if (state.reject) throw Error("provider_offline");
        this.isActive=true;
      }
    } : undefined},
    commands:{executeCommand:async (command:string, host:string) => {
      if (command === "_editorlm.copilotAvailableForSignIn") return;
      assert.equal(command,"_editorlm.waitForAssistantView");
      events.push("wait:"+host);
      return interactive;
    }}
  };
  const load = async <T>(file:string, modules:Record<string,unknown>) => {
    const api = {} as T;
    runInNewContext(await readFile("out/src/"+file+".js","utf8"),{exports:api,process:{env},
      require:(name:string) => name === "vscode" ? vscode : modules[name] ?? {}});
    return api;
  };
  const catalog = JSON.stringify(all.map(id => ({id,version:"1.0.0"})));
  const broker = {desktopSession:async (stage:string) => {events.push(stage);}};
  const meta = await load<typeof import("../src/core/agentHosts.js")>("core/agentHosts",{});
  const desktop = await load<typeof import("../src/integrations/desktopStartup.js")>("integrations/desktopStartup",{
    "../core/agentHosts.js":meta, "../gateway/desktopSession.js":broker,
    "../project/setupFolder.js":{hasDesktopProjectShell:async () => state.shell},
    "../project/desktopFolders.js":{ownsDesktopStarter:async () => true},
    "./agentNavigation.js":{selectedProjectAgents:async () => hosts,
      focusSelectedAgent:async (host: AgentHost) => {events.push("focus:"+host);return true;}}
  });
  const agents = await load<typeof import("../src/ui/desktopAgents.js")>("ui/desktopAgents",{
    "node:fs/promises":{readFile:async () => catalog}, "../gateway/desktopSession.js":broker
  });
  const startup = new desktop.DesktopStartup({globalState:{get:() => saved}} as never,{} as never,
    "fixture",async () => "fixture",() => {});
  const launch = async () => {
    const returningAgent = startup.returningAgent();
    let opening:Promise<void> | undefined;
    const start = agents.prepareDesktopAgents(rows => {
      if (requiredDesktopAgentsReady(rows)) opening ??= startup.finish();
    }, {trustGranted:false, returningAgent});
    assert.equal(agents.prepareDesktopAgents(),start);
    await start;
    return {opening};
  };
  return {events,env,saved,workspace,state,reply,startup,agents,launch};
}

test("returning Desktop activates and focuses just the project's selected provider, then waits for interaction",async () => {
  for (const hosts of [["claude-code"],["claude-code","codex"],["github-copilot"]] as AgentHost[][]) {
    const chosen = hosts.includes("codex") ? "codex" : hosts[0];
    const {events,env,startup,agents,reply,launch} = await fixture(hosts);
    const {opening} = await launch();
    assert.ok(opening);
    await turn();
    const expected = ["activate:"+id(chosen),"workspace-chat","focus:"+chosen];
    if (chosen !== "github-copilot") {
      assert.equal(startup.stage,"preparing");
      assert.deepEqual(events,[...expected,"wait:"+chosen]);
      expected.push("wait:"+chosen);
      reply(true);
    }
    await Promise.all([opening,startup.finish()]);
    assert.deepEqual(events,[...expected,"workspace-ready"]);
    assert.equal(agents.desktopAgentInstallation().filter(row=>row.primary).length,1);
    assert.equal(agents.desktopAgentInstallation().find(row=>row.primary)?.name,agentHosts[chosen].label.replace("GitHub ",""));
    assert.equal(env.EDITORLM_DESKTOP_FIRST_AGENT,id("codex"));
    assert.equal(env.EDITORLM_DESKTOP_SELECTED_AGENTS,all.join(","));
  }
});

test("return priority excludes first setup, explicit evidence, untrusted, switched or incomplete projects",async () => {
  for (const scenario of ["cold","evidence","deferred","trust","owner","starter","shell","switch","trust-lost","multi","unsupported","empty"]) {
    const {env,workspace,state,saved,startup,events}=await fixture(scenario==="empty"?[]:["claude-code"],
      scenario==="unsupported"?[id("codex")]:all);
    if (scenario==="cold") delete env.EDITORLM_DESKTOP_RESUME_AGENT;
    if (scenario==="evidence") env.EDITORLM_DESKTOP_OPENING_EVIDENCE="1";
    if (scenario==="deferred") env.EDITORLM_DESKTOP_BACKGROUND_AGENTS=id("claude-code");
    if (scenario==="trust") workspace.isTrusted=false;
    if (scenario==="owner") saved.last="another folder";
    if (scenario==="starter") saved.starterComplete=false;
    if (scenario==="shell") state.shell=false;
    if (scenario==="multi") workspace.workspaceFolders.push({uri:{scheme:"file",fsPath:"other"}});
    const pending=startup.returningAgent();
    if (scenario==="switch") workspace.workspaceFolders=[{uri:{scheme:"file",fsPath:"other"}}];
    if (scenario==="trust-lost") workspace.isTrusted=false;
    assert.equal(await pending,undefined,scenario);
    assert.deepEqual(events,[]);
  }
});

test("return priority still enforces registration, version, activation, trust and native readiness",async () => {
  for (const scenario of ["mismatch","missing","reject","trust","timeout","switch","second-root"]) {
    const {state,workspace,launch,agents,reply,events,startup}=await fixture(["claude-code"]);
    if (scenario==="mismatch") state.version="0.9.0";
    if (scenario==="missing") state.registered=false;
    if (scenario==="reject") state.reject=true;
    const attempt=launch();
    if (scenario==="trust") workspace.isTrusted=false;
    const {opening}=await attempt;
    if (scenario==="timeout" || scenario==="switch" || scenario==="second-root") {
      await turn();
      assert.ok(opening);
      if (scenario==="switch") workspace.workspaceFolders[0].uri.fsPath="other";
      if (scenario==="second-root") workspace.workspaceFolders.push({uri:{scheme:"file",fsPath:"other"}});
      reply(scenario!=="timeout");await opening;
      assert.equal(startup.stage,"failed");
    } else {
      assert.equal(opening,undefined);
      assert.equal(requiredDesktopAgentsReady(agents.desktopAgentInstallation()),false);
      assert.ok(!events.some(event=>event.startsWith("focus:")));
    }
    assert.ok(!events.includes("workspace-ready"));
  }
});

test("the background scan pause ends at readiness, failure, an ineligible return or its own deadline",async () => {
  const src=await readFile("out/src/extension.js","utf8");
  const begin=src.indexOf("async function waitForReturningChat(");
  const end=src.indexOf("async function offerDesktopUpdate(",begin);
  assert.ok(begin>=0 && end>begin);
  const wait=runInNewContext(src.slice(begin,end)+";waitForReturningChat",{setTimeout,clearTimeout}) as
    (agent: Promise<string | undefined>, opening: Promise<void>, limit?:number) => Promise<void>;
  const agent = Promise.resolve(id("codex"));
  let release!: () => void;
  const opening = new Promise<void>(resolve=>{release=resolve;});
  let ran = false;
  const scans = wait(agent,opening).then(()=>{ran=true;});
  await turn();assert.equal(ran,false);
  release();await scans;
  assert.equal(ran,true);
  await wait(agent,Promise.reject(Error("startup_failed")));
  const stalled = new Promise<void>(()=>{});
  const guard=setTimeout(()=>{},500);
  try {
    await wait(Promise.resolve(undefined),stalled);
    await wait(agent,stalled,5);
  } finally {clearTimeout(guard);}
});
