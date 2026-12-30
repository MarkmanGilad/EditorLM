const test = require('node:test');
const assert = require('node:assert/strict');
const {createRequire} = require('node:module');
const {runInNewContext} = require('node:vm');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

test('starter waits for trust and project initialization before releasing the editor, then restores the same project', async t => {
  const documents = await fs.mkdtemp(path.join(os.tmpdir(),'elm-desktop-start-'));
  t.after(() => fs.rm(documents,{recursive:true,force:true}));
  const values = new Map(), events = [];
  const context = {globalState:{get:key=>values.get(key),update:async(key,value)=>values.set(key,value)}};
  const workspace = {isTrusted:false,workspaceFolders:[]};
  const owner = 'test-owner';
  const filename = require.resolve('../../out/src/integrations/desktopStartup.js');
  const localRequire = createRequire(filename);
  const overrides = {
    vscode:{workspace,window:{tabGroups:{activeTabGroup:{}}},Uri:{file:fsPath=>({scheme:'file',fsPath})},commands:{executeCommand:async(command,uri)=>{
      if(command==='editorlm.gettingStarted'){events.push(uri);return;}
      assert.equal(command,'vscode.openFolder'); workspace.workspaceFolders=[{uri}];
    }}},
    '../gateway/desktopSession.js':{desktopSession:async stage=>events.push(stage)},
    '../core/usageConsent.js':{hasUsageConsent:async()=>true, missingHostConsent:async()=>[]},
    './capabilityIntegration.js':{installDesktopStarter:async(_ctx,_account,folder)=>{
      events.push('install');
      for (const part of ['.editorlm','work','sources']) await fs.mkdir(path.join(folder,part));
      for (const file of ['.editorlm/PROJECT_MAP.md','.editorlm/PROJECT_SETTINGS.md','AGENTS.md']) await fs.writeFile(path.join(folder,file),'test');
    }},
    './agentNavigation.js':{selectedProjectAgents:async()=>['codex','claude-code'],focusSelectedAgent:async()=>{events.push('panel');return true;}}
  };
  const exports = {};
  runInNewContext(await fs.readFile(filename,'utf8'), {exports,require:id=>overrides[id]||localRequire(id),process:{env:{
    EDITORLM_DESKTOP_DOCUMENTS:documents, EDITORLM_DESKTOP_STARTER_OWNER:owner
  }}});
  const create = () => new exports.DesktopStartup(context,{},owner,async()=>'registry',()=>{});
  const first=create(); assert.ok(await first.selectFolder());
  const original=workspace.workspaceFolders[0].uri.fsPath;
  await first.finish(); assert.deepEqual(events,['workspace-trust']);
  workspace.isTrusted=true; await Promise.all([first.finish(),first.finish()]);
  assert.deepEqual(events,['workspace-trust','workspace-preparing','install','panel','workspace-ready','first-desktop-chat']);
  events.length=0; workspace.workspaceFolders=[]; const second=create();
  assert.ok(await second.selectFolder()); assert.equal(workspace.workspaceFolders[0].uri.fsPath,original);
  await second.finish(); assert.deepEqual(events,['panel','workspace-ready']);
  for (const answer of [false,true]) {
    events.length=0;
    let respond;
    overrides.vscode.commands.executeCommand=async (command,id)=>{
      assert.equal(command,'_editorlm.waitForAssistantView');
      assert.equal(id,'codex');
      events.push('waiting');
      return new Promise(resolve=>{respond=resolve;});
    };
    const next={};
    runInNewContext(await fs.readFile(filename,'utf8'), {exports:next, require:id=>overrides[id]||localRequire(id),process:{env:{
      EDITORLM_DESKTOP_DOCUMENTS:documents,EDITORLM_DESKTOP_SESSION_FILE:'fixture',
      EDITORLM_DESKTOP_FIRST_AGENT:'openai.chatgpt',EDITORLM_DESKTOP_WAIT_CHAT:'1'
    }}});
    const startup=new next.DesktopStartup(context,{},owner,async()=>'registry',()=>{});
    const task=startup.finish();
    for(let i=0; i<50&&!respond;i++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.deepEqual(events,['workspace-chat','panel','waiting']);
    respond(answer);await task;
    assert.equal(startup.stage,answer?'ready':'failed');
    assert.equal(events.at(-1),answer?'workspace-ready':'workspace-failed');
  }
});

test('a fresh desktop selects just the chosen providers, validates choices and retains previous defaults',async()=>{
  const filename=require.resolve('../../out/src/core/agentHosts.js');
  const env={EDITORLM_DESKTOP_SESSION_FILE:'fixture',EDITORLM_DESKTOP_COPILOT_VERSION:'1.0.0'};
  const module={};
  runInNewContext(await fs.readFile(filename,'utf8'),{exports:module,process:{env},require:createRequire(filename)});
  assert.deepEqual([...module.desktopStarterHosts()],['codex','claude-code','github-copilot']);
  for (const [choice,providers] of [
    ['anthropic.claude-code',['claude-code']],
    ['github.copilot-chat',['github-copilot']],
    ['openai.chatgpt,github.copilot-chat',['codex','github-copilot']],
    ['anthropic.claude-code,openai.chatgpt',['claude-code','codex']],
  ]) {
    env.EDITORLM_DESKTOP_SELECTED_AGENTS=choice;
    assert.deepEqual([...module.desktopStarterHosts()],providers);
    assert.deepEqual([...module.initialProviderIds()],providers.map(p=>'provider.'+p));
  }
  for (const choice of ['', 'openai.codex-audio', 'missing','openai.chatgpt,openai.chatgpt']) {
    env.EDITORLM_DESKTOP_SELECTED_AGENTS=choice;
    assert.throws(()=>module.desktopStarterHosts(),/invalid_desktop_assistant_selection/);
  }
});

test('settings starts one approved job, polls progress without restarting and handles a failed add',async()=>{
  const filename=require.resolve('../../out/src/gateway/desktopSession.js');
  const local=createRequire(filename), file=path.join(os.tmpdir(),'session-17.json');
  const env={EDITORLM_DESKTOP_SESSION_FILE:file,EDITORLM_DESKTOP_SELECTED_AGENTS:'anthropic.claude-code'};
  const api={}, calls=[], updates=[], status=[
    {stage:'waiting'},{stage:'installing',step:'downloading',received:5,total:20},
    {stage:'installing',step:'extracting',received:44,total:97},{stage:'ready'},{stage:'failed'}];
  const reader={readFile:async name=>{
    assert.equal(name,file);
    return JSON.stringify({port:12345,secret:'0'.repeat(64)});
  }};
  runInNewContext(await fs.readFile(filename,'utf8'),{exports:api,process:{env,platform:'win32'},
    require:id=>id==='node:fs/promises'?reader:local(id),AbortSignal,setTimeout:cb=>setImmediate(cb),
    fetch:async(link,init)=>{
      assert.equal(init.method,'POST');
      assert.equal(init.redirect,'error');
      calls.push(new URL(link).pathname);
      return {ok:true,status:200,json:async()=>status.shift()};
    }});
  const run=host=>api.addDesktopAgent(host,(step,percent)=>updates.push([step,percent]));
  await assert.rejects(run('other'),/selection_unavailable/);
  assert.equal(calls.length,0);
  await run('codex');
  assert.deepEqual(calls,['/agent-add/codex',...Array(3).fill('/agent-check/codex')]);
  assert.deepEqual(updates,[['waiting',undefined],['downloading',25],['extracting',97]]);
  await assert.rejects(run('codex'),/desktop_agent_install_failed/);
  assert.equal(calls.length,5);
  delete env.EDITORLM_DESKTOP_SELECTED_AGENTS;
  await assert.rejects(run('codex'),/selection_unavailable/);
  assert.equal(calls.length,5);
});
