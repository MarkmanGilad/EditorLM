import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { agentHostIds, type AgentHost } from "../src/core/agentHosts.js";
import { desktopHelpHtml } from "../src/ui/desktopHelp.js";
import { gettingStartedHtml } from "../src/ui/gettingStarted.js";

test("desktop Help starts with one provider's sign-in, separate help topics and no account fields", () => {
  const previous = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  try {
    process.env.EDITORLM_DESKTOP_SESSION_FILE = "test";
    for (const locale of ["he", "en"]) {
      const page = gettingStartedHtml(locale, agentHostIds);
      assert.match(page, locale === "he" ? /dir="rtl"/ : /dir="ltr"/);
      assert.equal(page.match(/data-instructions="/g)?.length, 3);
      assert.equal(page.match(/data-host="/g)?.length, 3);
      assert.equal(page.match(/data-topic="/g)?.length, 7);
      assert.match(page, /data-directory hidden/);
      assert.match(page, /data-command="help-language"/);
      assert.match(page, /data-command="report-issue"/);
      assert.match(page, locale === "he" ? /מספר הדיווח/ : /receipt number/);
      assert.match(page, /data-jump="sources"/);
      assert.match(page, locale === "he" ? /פתח לתיוג/ : /Open for Tagging/);
      assert.match(page, locale === "he" ? /גיבוי ושחזור/ : /Backup and recovery/);
      assert.match(page, /data-command="openExplorer"/);
      assert.match(page, /Sign in with ChatGPT/);
      assert.match(page, /Claude\.ai Subscription/);
      assert.match(page, /Trust folder/);
      assert.match(page, /SessionStart/);
      assert.doesNotMatch(desktopHelpHtml(locale, ["codex"]), /Trust folder|SessionStart/);
      assert.match(page, /Authorize/);
      assert.match(page, /Continue in browser/);
      assert.match(page, /Continue with GitHub/);
      assert.match(page, locale === "he" ? /אין לשלוח סיסמה/ : /Never send a password/);
      assert.doesNotMatch(page, /<input|<form|https?:\/\/|fetch\(|localStorage|setup-notice/);
      for (const section of page.matchAll(/<section data-instructions="[^"]+"[^>]*hidden>([\s\S]*?)<\/section>/g)) {
        assert.equal(section[1].match(/<li>/g)?.length, 3);
        assert.match(section[1], /<details id="help-retry-[a-z-]+"><summary>/);
      }
    }
  } finally {
    if (previous === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    else process.env.EDITORLM_DESKTOP_SESSION_FILE = previous;
  }
});

test("only selected assistants have instructions, reloading restores the selection without activating it", () => {
  const page = desktopHelpHtml("he", ["claude-code", "claude-code", "github-copilot", "bogus" as AgentHost]);
  assert.doesNotMatch(page, /data-host="codex"|data-host="bogus"|Sign in with ChatGPT/);
  assert.equal(page.match(/data-host="/g)?.length, 2);
  const empty = desktopHelpHtml("en", []);
  assert.match(empty, /data-command="guide-open-folder"/);
  assert.doesNotMatch(empty, /data-host="|data-instructions="|Continue in browser/);
  const calls: unknown[] = [];
  let state = {host:"github-copilot", topic:"start"};
  const buttons = ["claude-code","github-copilot"].map(host=>({dataset:{host},onclick:()=>{},setAttribute() {}}));
  const cards = buttons.map(({dataset:{host}})=>({dataset:{instructions:host},hidden:true}));
  const script = page.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1];
  runInNewContext(script, {
    acquireVsCodeApi: () => ({getState:()=>state, setState:(s: typeof state)=>{state=s;}, postMessage:(m: unknown)=>calls.push(m)}),
    document: {
      querySelector: () => null,
      querySelectorAll: (s: string) => s === "[data-host]" ? buttons : s === "[data-instructions]" ? cards : [],
    },
  });
  assert.deepEqual(cards.map(c=>c.hidden),[true,false]);
  assert.equal(calls.length,0);
  buttons[0].onclick();
  assert.equal(state.host,"claude-code");
  assert.deepEqual(cards.map(c=>c.hidden),[false,true]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{command:"focus-agent", host:"claude-code"}]);
});

async function starter(options: {trusted?: boolean; installed?: boolean; own?: boolean; shell?: boolean; first?:string;
  evidence?: boolean; document?: boolean; customEditor?: boolean; waitingTab?: boolean; missingHost?: boolean; failFocusOnce?: boolean} = {}) {
  const source = await readFile("out/src/integrations/desktopStartup.js", "utf8");
  const events: string[] = [];
  let complete = Boolean(options.installed);
  let failures = options.failFocusOnce ? 1 : 0;
  const context = {globalState:{get:()=>({starterComplete:complete,last:"test-project"}),
    update:async (_key: string, saved: {starterComplete:boolean})=>{complete=saved.starterComplete;}}};
  const modules: Record<string, unknown> = {
    vscode:{
      workspace:{isTrusted:options.trusted!==false,workspaceFolders:[{uri:{scheme:"file",fsPath:"test-project"}}]},
      window:{activeTextEditor:options.document,tabGroups:{activeTabGroup:{activeTab:options.customEditor || options.waitingTab}}},
      commands:{executeCommand:async (command:string,reason?:string)=>events.push([command,reason].join("/"))},
    },
    "../gateway/desktopSession.js":{desktopSession:async (stage:string)=>events.push(stage)},
    "../project/desktopFolders.js":{ownsDesktopStarter:async()=>options.own!==false},
    "../project/setupFolder.js":{hasDesktopProjectShell:async()=>options.shell!==false},
    "../capabilities/projectState.js":require("../src/capabilities/projectState.js"),
    "../core/agentHosts.js":{...require("../src/core/agentHosts.js"), desktopStarterHosts:()=>agentHostIds},
    "../core/usageConsent.js":{hasUsageConsent:async()=>true, missingHostConsent:async()=>[]},
    "./capabilityIntegration.js":{installDesktopStarter:async()=>events.push("install")},
    "./agentPanels.js":{openAgentPanels:async()=>events.push("tabs")},
    "./agentNavigation.js":{selectedProjectAgents:async()=>options.missingHost?["codex"]:agentHostIds,
      focusSelectedAgent:async (host:string)=>{events.push(host);return failures--<=0;}},
  };
  const output: any = {};
  runInNewContext(source, {exports:output,require:(id:string)=>modules[id]??require(id),console:{error:()=>{}},
    process:{env:{EDITORLM_DESKTOP_STARTER_OWNER:"user", EDITORLM_DESKTOP_FIRST_AGENT:options.first, EDITORLM_DESKTOP_OPENING_EVIDENCE:options.evidence?"1":undefined}}});
  let waiting = Boolean(options.waitingTab);
  const startup=new output.DesktopStartup(context,{},"user",async()=>"registry",()=>{
    if (complete && waiting) { waiting=false; events.push("close-wait"); }
  },()=>waiting);
  await Promise.all([startup.finish(),startup.finish()]);
  return {startup, events, complete:()=>complete};
}

test("a staged first chat focuses the selected assistant once and help opens with the matching sign-in", async () => {
  const saved=process.env.EDITORLM_DESKTOP_FIRST_AGENT;
  try {
    for (const [first,host] of [["openai.chatgpt","codex"],["anthropic.claude-code","claude-code"],["github.copilot-chat","github-copilot"]]) {
      const start = await starter({first});
      assert.deepEqual(start.events,["workspace-preparing","install",host,"workspace-ready","editorlm.gettingStarted/first-desktop-chat"]);
      process.env.EDITORLM_DESKTOP_FIRST_AGENT=first;
      assert.ok(desktopHelpHtml("he",agentHostIds).includes("b.dataset.host==='" + host + "'"));
    }
  } finally {
    if (saved === undefined) delete process.env.EDITORLM_DESKTOP_FIRST_AGENT;
    else process.env.EDITORLM_DESKTOP_FIRST_AGENT=saved;
  }
});

test("first-chat help waits for all selected assistants, preserves focus and never interrupts a document or return visit", async () => {
  const guide = "editorlm.gettingStarted/first-desktop-chat";
  const start = await starter();
  await start.startup.finish();
  assert.deepEqual(start.events,["workspace-preparing","install","tabs","codex","workspace-ready",guide]);
  assert.ok(start.complete());
  const slow = await starter({waitingTab:true});
  assert.deepEqual(slow.events.slice(-4),["codex","close-wait","workspace-ready",guide]);
  for (const options of [{installed:true},{own:false},{evidence:true},{document:true},{customEditor:true},
    {waitingTab:true,evidence:true},{waitingTab:true,document:true},{waitingTab:true,installed:true}]) {
    const attempt=await starter(options);
    assert.equal(attempt.startup.stage,"ready");
    assert.ok(!attempt.events.includes(guide));
  }
  for (const options of [{trusted:false},{shell:false},{missingHost:true}]) {
    const attempt=await starter(options);
    assert.equal(attempt.complete(),false);
    assert.ok(!attempt.events.includes(guide));
    assert.equal(attempt.startup.stage,options.trusted===false?"trust":"failed");
  }
});

test("a busy native chat can be retried without reinstalling a verified starter or showing two guides", async () => {
  const start=await starter({failFocusOnce:true});
  assert.equal(start.startup.stage,"failed");
  assert.ok(start.complete());
  await start.startup.finish();
  assert.equal(start.startup.stage,"ready");
  assert.equal(start.events.filter(x=>x==="install").length,1);
  assert.equal(start.events.filter(x=>x.startsWith("editorlm.gettingStarted/")).length,1);
});
