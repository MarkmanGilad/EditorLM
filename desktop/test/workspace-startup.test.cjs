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

async function settingsProgress(respond, platform='win32') {
  const filename=require.resolve('../../out/src/gateway/desktopSession.js');
  const local=createRequire(filename), file=path.join(os.tmpdir(),'session-17.json');
  const env={EDITORLM_DESKTOP_SESSION_FILE:file,EDITORLM_DESKTOP_SELECTED_AGENTS:'anthropic.claude-code'};
  const api={}, calls=[], updates=[];
  const reader={readFile:async name=>{
    assert.equal(name,file);
    return JSON.stringify({port:12345,secret:'0'.repeat(64)});
  }};
  runInNewContext(await fs.readFile(filename,'utf8'),{exports:api,process:{env,platform},
    require:id=>id==='node:fs/promises'?reader:local(id),AbortSignal,setTimeout:cb=>setImmediate(cb),
    fetch:async(link,init)=>{
      assert.equal(init.method,'POST');
      assert.equal(init.redirect,'error');
      const action=new URL(link).pathname;
      calls.push(action);
      return {ok:true,status:200,json:async()=>respond(action)};
    }});
  const run=host=>api.addDesktopAgent(host,(step,percent)=>updates.push([step,percent]));
  return {env,calls,updates,run,api};
}

test('only a compatible Mac launcher can store a separate next-launch preference',async()=>{
  for (const platform of ['win32','darwin']) {
    const {api,calls,env}=await settingsProgress(action=>action==='/agent-startup'
      ? {current:'anthropic.claude-code'} : {current:'openai.chatgpt'},platform);
    assert.equal(await api.desktopStartupAgents(),undefined);
    env.EDITORLM_DESKTOP_AGENT_PREFERENCES='1';
    if(platform==='win32'){
      assert.equal(await api.desktopStartupAgents(),undefined);
      assert.equal(calls.length,0);
      continue;
    }
    const previous=await api.desktopStartupAgents();
    assert.deepEqual([...previous.hosts],['claude-code']);
    for(const ids of [[],['unknown'],['codex','codex']])
      await assert.rejects(api.saveDesktopStartupAgents(previous.current,ids),/unavailable/);
    const saved=await api.saveDesktopStartupAgents(previous.current,['codex']);
    assert.deepEqual([...saved.hosts],['codex']);
    assert.equal(env.EDITORLM_DESKTOP_SELECTED_AGENTS,'anthropic.claude-code');
    assert.deepEqual(calls,['/agent-startup','/agent-startup/anthropic.claude-code/openai.chatgpt']);
  }
});

test('only missing assistants from the requested list reach the Mac settings form',async()=>{
  for(const missing of [['github.copilot-chat'],['openai.codex-audio'],['anthropic.claude-code'],['bad'],['openai.chatgpt','openai.chatgpt'],[]]){
    const {api,env}=await settingsProgress(()=>({error:'missing',missing}),'darwin');
    env.EDITORLM_DESKTOP_AGENT_PREFERENCES='1';
    const result=await api.saveDesktopStartupAgents('legacy',['codex','github-copilot']);
    if (missing[0]==='github.copilot-chat') assert.deepEqual([...result.missing],['github-copilot']);
    else assert.equal(result,'changed');
  }
});

test('settings polls one approved Codex job and never attributes a parallel audio percentage to Codex',async()=>{
  const {agentAdditions}=require('../access/agent-selection.cjs');
  let emit, finish;
  const remembered=[], installed=[];
  const jobs=agentAdditions(()=>true,async(ids,signal,report)=>{
    installed.push(ids);
    emit=report;
    await new Promise(resolve=>{finish=resolve;});
  },id=>remembered.push(id),()=>assert.fail('unexpected failure'),()=>assert.fail('unexpected Copilot check'));
  const events=[
    ['Codex','downloading',20,100], ['Codex Audio','downloading',100,100],
    ['Codex Audio','extracting',23,99], ['Codex','downloading',43,100],
    ['Codex Audio','retrying',5,100], ['Codex','downloading',100,100],
    ['Codex','extracting',330,12], ['Codex','extracting',700,97]
  ];
  const {run,env,updates,calls}=await settingsProgress(async action=>{
    if(action==='/agent-check/codex') {
      if(events.length) emit(...events.shift());
      else {finish();await new Promise(resolve=>setImmediate(resolve));}
    }
    return jobs.request(action);
  });
  await assert.rejects(run('other'),/selection_unavailable/);
  assert.equal(calls.length,0);
  await run('codex');
  assert.deepEqual(calls,['/agent-add/codex',...Array(9).fill('/agent-check/codex')]);
  assert.deepEqual(installed,[['openai.chatgpt','openai.codex-audio']]);
  assert.deepEqual(remembered,['openai.chatgpt']);
  assert.deepEqual(updates,[['waiting',undefined],['downloading',20],['audio',undefined],['audio',undefined],
    ['downloading',43],['audio',undefined],['downloading',100],['extracting',12],['extracting',97]]);
  delete env.EDITORLM_DESKTOP_SELECTED_AGENTS;
  await assert.rejects(run('codex'),/selection_unavailable/);
  assert.equal(calls.length,10);
});

test('settings labels the actual retry download and starts fresh after a failed add',async()=>{
  const download=(received,total=100)=>({stage:'installing',name:'Codex',step:'downloading',received,total});
  const status=[download(72),{...download(72),step:'retrying'},download(3),
    {...download(95),name:'Codex Audio'},download(75),{stage:'failed'},download(1),download(61),
    // A retry event can be missed between two polls.
    download(9),{stage:'ready'}];
  const {run,updates,calls}=await settingsProgress(()=>status.shift());
  await assert.rejects(run('codex'),/desktop_agent_install_failed/);
  await run('codex');
  assert.deepEqual(calls,['/agent-add/codex',...Array(5).fill('/agent-check/codex'),'/agent-add/codex',...Array(3).fill('/agent-check/codex')]);
  assert.deepEqual(updates,[['downloading',72],['retrying',undefined],['retry-download',3],['audio',undefined],
    ['retry-download',75],['downloading',1],['downloading',61],['retry-download',9]]);
});

test('settings shows percentages only for named providers and valid measurements',async()=>{
  const item={stage:'installing',name:'Claude Code',step:'downloading',received:1,total:3};
  const invalid=[{total:undefined},{total:0},{received:undefined},{total:'3'},{received:1.5},
    {received:-2,total:-4},{received:4},{total:2**30+1}];
  const status=[{...item,name:undefined},{...item,name:'Unknown 99%'},{...item,name:'Codex Audio'},
    ...invalid.map(patch=>({...item,...patch})),item,
    ...[undefined,'9',1.5,-1,101,0,87,17].map(total=>({...item,step:'extracting',total})),{stage:'ready'}];
  const {run,updates}=await settingsProgress(()=>status.shift());
  await run('claude-code');
  assert.deepEqual(updates,[...Array(3).fill(['installing',undefined]), ...invalid.map(()=>['downloading',undefined]),
    ['downloading',33], ...Array(5).fill(['extracting',undefined]), ['extracting',0], ['extracting',87], ['extracting',undefined]]);
});
