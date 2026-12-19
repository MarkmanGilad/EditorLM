import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { readFile } from "node:fs/promises";
import { mountAgentInstallation, requiredDesktopAgentsReady, type AgentInstallation } from "../src/ui/agentInstallation.js";
import { getWelcomeHtml } from "../src/ui/welcome.js";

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

test("a restricted desktop folder shows its confirmation action before queued assistants in both languages", () => {
  const rows: AgentInstallation[] = [{name: "Codex", phase: "queued"}, {name: "Claude Code", phase: "queued"}];
  for (const locale of ["en", "he"]) {
    const state = {desktopInstallation: rows, workspaceOpen: true, initialized: false, accountState: "active" as const, interfaceLocale: locale};
    const restricted = getWelcomeHtml({...state, workspaceTrusted: false});
    assert.match(restricted, /data-command="manage-trust"/);
    assert.match(restricted, locale === "he" ? /פתיחת חלון האישור/ : /Open folder confirmation/);
    assert.doesNotMatch(restricted, /id="install-row-0"|vscode\.postMessage\(\{command:"desktop-installation-status"/);
    assert.match(getWelcomeHtml({...state, workspaceTrusted: true}), /id="install-row-0"/);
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
  runInNewContext("(" + mountAgentInstallation.toString() + ")(true, rows)", {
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
