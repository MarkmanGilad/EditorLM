import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { readFile } from "node:fs/promises";
import { mountAgentInstallation, requiredDesktopAgentsReady, type AgentInstallation } from "../src/ui/agentInstallation.js";
import { installationCopy } from "../src/ui/installationMessages.js";
import { homeText } from "../src/ui/homeMessages.js";
import { locales } from "../src/ui/interfaceLocale.js";
import { getWelcomeHtml } from "../src/ui/welcome.js";

test("a verified Settings addition refreshes the live desktop list once without exposing other providers", async () => {
  const source = await readFile("out/src/ui/desktopAgents.js", "utf8");
  const env = {EDITORLM_DESKTOP_SESSION_FILE:"fixture", EDITORLM_DESKTOP_SELECTED_AGENTS:"anthropic.claude-code",
    EDITORLM_DESKTOP_COPILOT_VERSION:"0.71.0"};
  const api = {} as typeof import("../src/ui/desktopAgents.js");
  class EventEmitter {
    callback?: () => void;
    event(callback: () => void) { this.callback = callback; return {dispose: () => { this.callback = undefined; }}; }
    fire() { this.callback?.(); }
  }
  runInNewContext(source, {exports:api, process:{env}, require:(id:string) => id === "vscode" ? {EventEmitter} : {}});
  let changes = 0;
  const listener = api.onDesktopAgentAdded(() => { changes++; });
  const names = () => Array.from(api.desktopAgentInstallation(), row => row.name);
  api.desktopAgentVerified("GitHub.copilot-chat");
  api.desktopAgentVerified("openai.chatgpt");
  assert.deepEqual(names(),["Claude Code"]);
  assert.equal(changes,0);
  env.EDITORLM_DESKTOP_SELECTED_AGENTS += ",openai.chatgpt";
  api.desktopAgentVerified("openai.codex-audio");
  api.desktopAgentVerified("openai.chatgpt");
  api.desktopAgentVerified("openai.chatgpt");
  assert.equal(changes,1);
  assert.deepEqual(names(),["Claude Code","Codex"]);
  assert.equal(api.desktopAgentInstallation()[1].phase,"ready");
  listener.dispose();
  env.EDITORLM_DESKTOP_SELECTED_AGENTS += ",github.copilot-chat";
  api.desktopAgentVerified("GitHub.copilot-chat");
  assert.equal(changes,1);
  assert.deepEqual(names(),["Claude Code","Codex","Copilot"]);
});

test("staged startup admits the selected agent, waits for live registration and retries only the failed background job", async () => {
  const source = await readFile("out/src/ui/desktopAgents.js", "utf8");
  for (const first of ["openai.chatgpt","anthropic.claude-code","github.copilot-chat"]) {
    const loaded: {exports:Record<string,unknown>} = {exports:{}};
    const calls:string[] = [], checks:boolean[] = [], snapshots:AgentInstallation[][] = [];
    const ids=["openai.chatgpt","anthropic.claude-code"], second=ids.find(id=>id!==first)!;
    const extension = (id:string, version="1.2.3") => ({packageJSON:{version},isActive:false,
      async activate(){calls.push(id);this.isActive=true;}});
    const known = new Map([first,"github.copilot-chat",...ids.filter(id=>id!==second)].map(id=>[id,extension(id)]));
    const audio="openai.codex-audio";
    const listeners = new Set<()=>void>();
    let step=0;
    const bridge = {
      desktopSession: async () => undefined,
      desktopAgentStatus: async (retry:boolean) => {
        checks.push(retry); step++;
        if (step===1) return [{id:second,phase:"extracting",received:11544,total:62},{id:audio,phase:"queued"}];
        if (step===2) {
          setImmediate(()=>{known.set(second,extension(second));for(const listen of listeners) listen();});
          return [{id:second,phase:"ready"},{id:audio,phase:"failed",reason:"agent_store"}];
        }
        known.set(audio,extension(audio));
        return [{id:second,phase:"ready"},{id:audio,phase:"ready"}];
      }
    };
    const vscode = {extensions:{getExtension:(id:string)=>known.get(id),
      onDidChange:(listen:()=>void)=>{listeners.add(listen);return {dispose:()=>listeners.delete(listen)};}},
      workspace:{isTrusted:true,getConfiguration:()=>({get:()=>"off"})}};
    runInNewContext(source,{module:loaded,exports:loaded.exports,process:{env:{
      EDITORLM_DESKTOP_SESSION_FILE:"test",EDITORLM_DESKTOP_COPILOT_VERSION:"1.2.3",EDITORLM_DESKTOP_FIRST_AGENT:first,
      EDITORLM_DESKTOP_BACKGROUND_AGENTS:second+","+audio}}, clearTimeout,
      setTimeout:(fn:()=>void,ms:number)=>setTimeout(fn,ms===1000?1:ms),
      require:(id:string)=>id==="vscode"?vscode:id==="node:fs/promises"?{readFile:async()=>JSON.stringify(ids.map(id=>({id,version:"1.2.3"})))}:bridge});
    const {prepareDesktopAgents,monitorDesktopAgents}=loaded.exports as Record<string,(report:(rows:AgentInstallation[])=>void,retry?:boolean)=>Promise<void>>;
    const report=(rows:AgentInstallation[])=>{snapshots.push(rows);};
    await prepareDesktopAgents(report);
    assert.ok(requiredDesktopAgentsReady(snapshots.at(-1)));
    assert.deepEqual(calls,[first]);
    assert.equal(checks.length,0);
    const watching=monitorDesktopAgents(report);
    assert.equal(watching,monitorDesktopAgents(report));
    await watching;
    assert.equal(listeners.size,0);
    assert.ok(snapshots.some(rows=>rows.some(row=>row.phase==="extracting"&&row.files===11544&&row.received===62)));
    assert.ok(snapshots.at(-1)?.some(row=>row.name==="Codex Audio"&&row.reason==="store"));
    assert.ok(requiredDesktopAgentsReady(snapshots.at(-1)));
    await monitorDesktopAgents(report,true);
    assert.deepEqual(calls,[first]);
    assert.deepEqual(checks,[false,false,true]);
    assert.ok(snapshots.at(-1)?.every(row=>row.phase==="ready"));
  }
});

test("trust waits only for missing providers, then activates once or reports genuine failures", async () => {
  const source = await readFile("out/src/ui/desktopAgents.js", "utf8");
  for (const scenario of ["ready","delayed","in-between","no-event","disabled","mismatch","rejected","lost-trust","normal-start"]) {
    const loaded: {exports: Record<string, unknown>} = {exports: {}};
    const codex = "openai.chatgpt", claude = "anthropic.claude-code";
    const timers = new Set<() => void>(), listeners = new Set<() => void>();
    const events: string[] = [], calls: string[] = [];
    let registered = ["ready","mismatch","rejected"].includes(scenario);
    let trusted = true;
    const providers = new Map([codex,claude].map(id => [id, {
      packageJSON: {version: id === codex && scenario === "mismatch" ? "2.0.0" : "1.0.0"},
      isActive: false,
      async activate() {
        calls.push(id);
        if (id === codex && scenario === "rejected") throw Error("private failure");
        this.isActive = true;
      }
    }]));
    const extensions = {
      getExtension: (id: string) => id === codex && !registered ? undefined : providers.get(id),
      onDidChange(fn: () => void) {
        listeners.add(fn);
        if (scenario === "in-between") registered = true;
        return {dispose() { listeners.delete(fn); }};
      }
    };
    runInNewContext(source, {module:loaded, exports:loaded.exports,
      process: {env: {EDITORLM_DESKTOP_SESSION_FILE:"test", EDITORLM_AGENT_CATALOG:"catalog"}},
      setTimeout(fn: () => void, ms: number) { assert.ok(ms > 0 && ms <= 5000); timers.add(fn); return fn; },
      clearTimeout(fn: () => void) { timers.delete(fn); },
      require: (id: string) => id === "vscode" ? {extensions, workspace: {
        get isTrusted() { return trusted; }, getConfiguration: () => ({get: () => "off"})
      }} : id === "node:fs/promises" ? {readFile: async () => JSON.stringify(
        [codex,claude].map(id => ({id,version:"1.0.0"})))}
        : id === "../gateway/desktopSession.js" ? {desktopSession: async (event: string) => events.push(event)} : undefined
    });
    const prepare = loaded.exports.prepareDesktopAgents as (report: (rows: AgentInstallation[]) => void,
      options: {trustGranted:boolean}) => Promise<void>;
    const snapshots: AgentInstallation[][] = [];
    const options = {trustGranted:scenario !== "normal-start"};
    const pending = prepare(rows => snapshots.push(rows), options);
    assert.equal(prepare(() => {}, options), pending);
    await new Promise<void>(resolve => setImmediate(resolve));
    if (["delayed","no-event","disabled","lost-trust"].includes(scenario)) {
      assert.deepEqual(calls,[claude]);
      assert.deepEqual(events,[]);
      assert.equal(snapshots.at(-1)?.[0].phase,"queued");
      assert.equal(listeners.size,1);
      assert.equal(timers.size,1);
      for (const fn of listeners) fn(); // An unrelated extension appeared.
      assert.equal(listeners.size,1);
      registered = scenario !== "disabled";
      trusted = scenario !== "lost-trust";
      for (const fn of scenario === "no-event" || !registered ? timers : listeners) fn();
    }
    await pending;
    const ok = ["ready","delayed","in-between","no-event"].includes(scenario);
    assert.equal(requiredDesktopAgentsReady(snapshots.at(-1)),ok,scenario);
    assert.deepEqual(events,ok ? [] : ["agent-failed"]);
    assert.equal(calls.filter(id => id === claude).length,1);
    assert.equal(calls.filter(id => id === codex).length,Number(ok || scenario === "rejected"));
    assert.equal(listeners.size,0);
    assert.equal(timers.size,0);
  }
});

test("a globally disabled bundled Copilot can complete desktop readiness without changing its enablement", async () => {
  const source = await readFile("out/src/ui/desktopAgents.js", "utf8");
  const loaded: {exports: Record<string, unknown>} = {exports: {}};
  const active = new Map(["openai.chatgpt", "anthropic.claude-code"].map(id => [id,
    {packageJSON:{version:"1.2.3"}, isActive:false, async activate() { this.isActive = true; }}]));
  const commands: string[] = [], changed: string[] = [], failures: string[] = [];
  runInNewContext(source, {module:loaded, exports:loaded.exports,
    process:{env:{EDITORLM_DESKTOP_SESSION_FILE:"session.json", EDITORLM_AGENT_CATALOG:"catalog.json",
      EDITORLM_DESKTOP_COPILOT_VERSION:"0.71.0"}},
    require:(id: string) => id === "node:fs/promises" ? {readFile:async () => JSON.stringify([
      {id:"openai.chatgpt",version:"1.2.3"},{id:"anthropic.claude-code",version:"1.2.3"}])}
      : id === "vscode" ? {workspace:{getConfiguration:() => ({get:() => false, update:async () => changed.push("setting")})},
        extensions:{getExtension:(name:string) => active.get(name)},
        commands:{executeCommand:async (name:string) => {commands.push(name); return "0.71.0";}}}
      : id === "../gateway/desktopSession.js" ? {desktopSession:async (name:string) => failures.push(name)}
      : undefined});
  const prepare = loaded.exports.prepareDesktopAgents as () => Promise<void>;
  const rows = loaded.exports.desktopAgentInstallation as () => AgentInstallation[];
  await prepare();
  assert.deepEqual(JSON.parse(JSON.stringify(rows().map(row => [row.name,row.phase]))),
    [["Codex","ready"],["Claude Code","ready"],["Copilot","ready"]]);
  assert.deepEqual(commands,["_editorlm.copilotAvailableForSignIn"]);
  assert.deepEqual(changed,[]);
  assert.deepEqual(failures,[]);
});

test("Copilot registration can follow folder trust without delaying the other agents or bypassing policy", async () => {
  const source = await readFile("out/src/ui/desktopAgents.js", "utf8");
  for (const kind of ["available", "late", "no-event", "sign-in", "disabled", "wrong-bundle", "wrong-version", "lost-trust", "known-sign-in"]) {
    const loaded: {exports: Record<string, unknown>} = {exports:{}};
    const listeners = new Set<() => void>(), timers = new Set<() => void>();
    const codex = "openai.chatgpt", claude = "anthropic.claude-code", copilot = "github.copilot-chat";
    let trusted = true, queries = 0, present = kind === "available";
    const calls: string[] = [], problems: string[] = [];
    const entries = new Map([codex,claude,copilot].map(id => [id,{
      packageJSON:{version:"1.2.3"}, isActive:false,
      async activate() { calls.push(id); this.isActive = true; }
    }]));
    runInNewContext(source,{module:loaded, exports:loaded.exports,
      process:{env:{EDITORLM_DESKTOP_SESSION_FILE:"test",EDITORLM_AGENT_CATALOG:"list",EDITORLM_DESKTOP_COPILOT_VERSION:"1.2.3"}},
      setTimeout(fn: () => void, ms: number) {assert.ok(ms <= 5000); timers.add(fn); return fn;},
      clearTimeout(fn: () => void) {timers.delete(fn);},
      require:(name:string) => name === "vscode" ? {
        workspace:{get isTrusted(){return trusted;}, getConfiguration:()=>({get:()=>"off"})},
        extensions:{getExtension:(id:string) => id !== copilot || present ? entries.get(id) : undefined,
          onDidChange(fn: () => void) {listeners.add(fn);return {dispose(){listeners.delete(fn);}};}},
        commands:{executeCommand:async (id:string) => {
          assert.equal(id,"_editorlm.copilotAvailableForSignIn"); queries++;
          if (kind === "wrong-bundle") return "2.0.0";
          if (kind === "known-sign-in" || (kind === "sign-in" && queries > 1)) return "1.2.3";
          return undefined;
        }}
      } : name === "node:fs/promises" ? {readFile:async ()=>JSON.stringify([codex,claude].map(id=>({id,version:"1.2.3"})))}
        : name === "../gateway/desktopSession.js" ? {desktopSession:async (s:string)=>problems.push(s)} : undefined});
    const snapshots: AgentInstallation[][] = [];
    const prepare = loaded.exports.prepareDesktopAgents as (report:(rows:AgentInstallation[])=>void,options:{trustGranted:boolean})=>Promise<void>;
    const pending = prepare(rows=>snapshots.push(rows),{trustGranted:true});
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.ok(requiredDesktopAgentsReady(snapshots.at(-1)),kind);
    if (!["available","known-sign-in","wrong-bundle"].includes(kind)) {
      assert.equal(snapshots.at(-1)?.at(-1)?.phase,"queued",kind);
      assert.equal(timers.size,1);
      assert.equal(listeners.size,1);
      assert.deepEqual(problems,[]);
      present = !["disabled","sign-in"].includes(kind);
      if (kind === "wrong-version") entries.get(copilot)!.packageJSON.version = "2.0.0";
      if (kind === "lost-trust") trusted = false;
      for (const fn of present && kind !== "no-event" ? listeners : timers) fn();
    }
    await pending;
    const active = ["available","late","no-event"].includes(kind);
    const ready = active || ["known-sign-in","sign-in"].includes(kind);
    assert.equal(snapshots.at(-1)?.at(-1)?.phase,ready ? "ready" : "failed",kind);
    assert.deepEqual(calls,active ? [codex,claude,copilot] : [codex,claude],kind);
    assert.deepEqual(problems,ready ? [] : ["agent-failed"],kind);
    assert.equal(queries,kind === "available" ? 0 : ["disabled","sign-in"].includes(kind) ? 2 : 1,kind);
    assert.equal(timers.size,0);
    assert.equal(listeners.size,0);
  }
});

test("the desktop profile keeps the editor's auto-update setting stable across agent starts", async () => {
  const source = await readFile("out/src/ui/desktopAgents.js", "utf8");
  for (const initial of ["off", "on", false, true]) {
    let value = initial;
    const writes: unknown[] = [];
    const settings = {
      get: (key: string) => { assert.equal(key, "autoUpdate"); return value; },
      update: async (key: string, next: string | boolean, target: number) => {
        assert.equal(key, "autoUpdate");
        assert.equal(target, 1);
        writes.push(next);
        value = next;
      },
    };
    const loaded: {exports: Record<string, unknown>} = {exports: {}};
    const providers = ["openai.chatgpt", "anthropic.claude-code"].map(id => ({id, version:"1.2.3"}));
    runInNewContext(source, {module:loaded, exports:loaded.exports,
      process:{env:{EDITORLM_DESKTOP_SESSION_FILE:"session.json", EDITORLM_AGENT_CATALOG:"catalog.json"}},
      require:(id: string) => id === "node:fs/promises" ? {readFile:async () => JSON.stringify(providers)}
        : id === "vscode" ? {ConfigurationTarget:{Global:1}, workspace:{getConfiguration:() => settings},
          extensions:{getExtension:() => ({packageJSON:{version:"1.2.3"}, isActive:true, activate:async () => {}})}}
        : undefined});
    const prepare = loaded.exports.prepareDesktopAgents as () => Promise<void>;
    await prepare();
    await prepare();
    assert.deepEqual(writes, initial === "on" ? ["off"] : initial === true ? [false] : []);
    const rows = loaded.exports.desktopAgentInstallation as () => AgentInstallation[];
    assert.ok(requiredDesktopAgentsReady(rows()));
  }
});

test("required providers become available together while optional Copilot is still starting", async () => {
  const loaded: {exports: Record<string, unknown>} = {exports: {}};
  let resolveOptional!: () => void;
  const optional = new Promise<void>(resolve => { resolveOptional = resolve; });
  let started = 0;
  const active = new Map(["openai.chatgpt","anthropic.claude-code","github.copilot-chat"].map(id => [id, {
    packageJSON:{version:"1.2.3"}, isActive:false, async activate() {
      started++;
      if (id === "github.copilot-chat") await optional;
      this.isActive = true;
    }
  }]));
  runInNewContext(await readFile("out/src/ui/desktopAgents.js", "utf8"), {module:loaded, exports:loaded.exports,
    process:{env:{EDITORLM_DESKTOP_SESSION_FILE:"session.json", EDITORLM_AGENT_CATALOG:"catalog.json",
      EDITORLM_DESKTOP_COPILOT_VERSION:"1.2.3"}},
    require:(id: string) => id === "node:fs/promises" ? {readFile:async () => JSON.stringify(
      [...active.keys()].map(id => ({id,version:"1.2.3"})))}
      : id === "vscode" ? {workspace:{getConfiguration:() => ({get:() => false})},
        extensions:{getExtension:(name:string) => active.get(name)}} : undefined});
  const prepare = loaded.exports.prepareDesktopAgents as (report:(rows:AgentInstallation[])=>void) => Promise<void>;
  const snapshots: AgentInstallation[][] = [];
  const pending = prepare(rows => snapshots.push(rows));
  await new Promise<void>(resolve => setImmediate(resolve));
  try {
    assert.equal(started,3);
    assert.ok(requiredDesktopAgentsReady(snapshots.at(-1)));
    assert.equal(snapshots.at(-1)?.at(-1)?.phase,"queued");
  } finally { resolveOptional(); }
  await pending;
  assert.equal(snapshots.at(-1)?.at(-1)?.phase,"ready");
});

test("a failed optional Copilot does not block a workspace with both required agents ready", () => {
  const core: AgentInstallation[] = [{name:"Codex",phase:"ready"},{name:"Claude Code",phase:"ready"}];
  assert.equal(requiredDesktopAgentsReady([...core,{name:"Copilot",phase:"failed",reason:"registration"}]),true);
  assert.equal(requiredDesktopAgentsReady([...core.slice(0,1),{name:"Claude Code",phase:"failed"}]),false);
  assert.equal(requiredDesktopAgentsReady([{name:"Copilot",phase:"ready"}]),false);
});

test("a restricted desktop folder shows its confirmation action before queued assistants in all languages", () => {
  const rows: AgentInstallation[] = [{name: "Codex", phase: "queued"}, {name: "Claude Code", phase: "queued"}];
  for (const locale of locales) {
    const state = {desktopInstallation: rows, workspaceOpen: true, initialized: false, accountState: "active" as const, interfaceLocale: locale};
    const restricted = getWelcomeHtml({...state, workspaceTrusted: false});
    assert.match(restricted, /data-command="manage-trust"/);
    assert.ok(restricted.includes(homeText(locale, "openConfirmation")));
    assert.doesNotMatch(restricted, /id="install-row-0"|vscode\.postMessage\(\{command:"desktop-installation-status"/);
    assert.match(getWelcomeHtml({...state, workspaceTrusted: true}), /id="install-row-0"/);
  }
});

test("installation progress localizes independently and preserves the original approval when required", () => {
  for (const locale of locales) {
    const elements = new Map<string, any>();
    function element(id: string) {
      if (!elements.has(id)) elements.set(id, { textContent: "", hidden: false, dataset: {}, removeAttribute() {} });
      return elements.get(id);
    }
    let send!: (message: {data: {type: string; rows: AgentInstallation[]}}) => void;
    const copy = installationCopy(locale);
    const rows: AgentInstallation[] = [{name: "Codex", primary: true, phase: "extracting", files: 1234}];
    runInNewContext("(" + mountAgentInstallation.toString() + ")(copy, rows, 'consent')", {
      copy, rows, document: {getElementById: element}, window: {addEventListener: (_: string, fn: typeof send) => { send = fn; }}
    });
    assert.ok(element("install-state-0").textContent.includes((1234).toLocaleString(locale)));
    assert.equal(element("install-approve").hidden, true);
    assert.equal(element("install-help").lang, locale);
    Object.assign(rows[0], { phase: "downloading", received: 4 * 1048576, total: 8 * 1048576 });
    send({data: {type: "agent-installation", rows}});
    const progress = element("install-state-0").textContent;
    assert.ok(progress.includes(new Intl.NumberFormat(locale, { style: "percent" }).format(0.5)));
    assert.ok(progress.includes("\u2066" + (4).toLocaleString(locale) + " / " + (8).toLocaleString(locale) + " MiB\u2069"));
    rows[0].phase = "ready";
    send({data: {type: "agent-installation", rows}});
    assert.equal(element("install-title").textContent, copy.consentTitle);
    assert.equal(element("install-approve").hidden, false);
    const original = "en";
    assert.equal(element("install-help").lang, original);
    assert.equal(element("install-help").dir, installationCopy(original).dir);
    assert.equal(element("install-help").textContent, installationCopy(original).approval);
  }
});

test("desktop setup follows real installation states and only offers a usable next step", () => {
  const elements = new Map<string, {textContent: string; hidden: boolean; dataset: Record<string, string>; value?: number; max?: number; removeAttribute(name: string): void}>();
  function element(id: string) {
    if (!elements.has(id)) elements.set(id, {textContent: "", hidden: false, dataset: {}, removeAttribute() { delete this.value; }});
    return elements.get(id)!;
  }
  let send!: (message: {data: {type: string; rows: AgentInstallation[]}}) => void;
  const rows: AgentInstallation[] = [{name: "Codex", phase: "connecting"}, {name: "Claude Code", phase: "queued"}];
  const html = getWelcomeHtml({desktopInstallation: rows, workspaceOpen: false, initialized: false, accountState: "active", interfaceLocale: "he"});
  assert.doesNotMatch(html, /guide-copilot|Connecting an assistant from the browser editor|data-command="guide-codex"/);
  runInNewContext("(" + mountAgentInstallation.toString() + ")(copy, rows)", {
    copy: installationCopy("he"),
    rows, document: {getElementById: element}, window: {addEventListener: (_: string, handler: typeof send) => { send = handler; }}
  });
  const change = () => send({data: {type: "agent-installation", rows}});
  assert.equal(element("desktop-next").hidden, true);
  assert.match(element("install-help").textContent, /להמתין/);
  Object.assign(rows[0], {phase: "downloading", received: 4*1048576, total: 8*1048576}); change();
  assert.equal(element("install-progress-0").value, 4*1048576);
  assert.match(element("install-state-0").textContent, /4 \/ 8 MiB/);
  rows[0].phase = "installing"; change(); assert.equal(element("install-progress-0").value, undefined);
  rows[0].phase = "ready"; rows[1].phase = "failed"; rows[1].reason = "store"; change();
  assert.equal(element("desktop-next").hidden, false); assert.equal(element("install-retry").hidden, false);
  assert.match(element("install-state-1").textContent, /חנות/);
  rows[0].phase = "failed"; change(); assert.equal(element("desktop-next").hidden, true);
  rows[0].phase = "ready"; rows[1].phase = "installing"; change(); assert.equal(element("desktop-next").hidden, true);
  rows[1].phase = "ready"; change();
  assert.equal(element("desktop-next").hidden, false); assert.equal(element("install-retry").hidden, true);
  assert.match(element("install-title").textContent, /הותקנו/);
});
