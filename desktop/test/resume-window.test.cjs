'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {EventEmitter} = require('node:events');
const {runInNewContext} = require('node:vm');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const delay = require('../provider-startup.cjs');
const gate = fs.readFileSync(require.resolve('../access/gate.cjs'),'utf8');
const hook = fs.readFileSync(require.resolve('../access/workbench-save.js'),'utf8');
const {agentAction, selectedAgents, agentAdditions, startupAction, startupPreferences} = require('../access/agent-selection.cjs');
const assistantViews = require('../assistant-view.cjs');
const first = 'openai.chatgpt';
const claude = 'anthropic.claude-code';
const copilot = 'github.copilot-chat';
const turn = () => new Promise(resolve => setImmediate(resolve));

test('no startup IPC or native window show bypasses the project and assistant handshake', () => {
  assert.doesNotMatch(gate,/editorlmFolderRestored|resumedEditor/);
  assert.doesNotMatch(hook,/keepStartupFocus|editorlmResuming/);
  const events = [];
  const frame = {hide:()=>events.push('hidden'), on(){}, once(){}, close(){}, isDestroyed:()=>false};
  const app = new EventEmitter(), hidden = new Set();
  const start = gate.indexOf("app.on('browser-window-created'");
  const end = gate.indexOf('    // A visible progress screen', start);
  assert.ok(start > 0 && end > start);
  const state = {app,hidden,preparingWorkspace:true,reviewingTrust:false,closing:false,screen:frame};
  runInNewContext(gate.slice(start,end)+'});',state);
  const win = Object.assign(new EventEmitter(), {hide:()=>events.push('hidden')});
  app.emit('browser-window-created', {},win);
  win.emit('show');win.emit('show');
  assert.deepEqual(events,['hidden','hidden']);
  assert.ok(hidden.has(win));
  state.preparingWorkspace=false;win.emit('show');
  assert.equal(events.length,2);
});

test('the native window is held before painting except for trust and after readiness',()=>{
  const start = gate.indexOf('if (windowsStartup) app.editorlmHoldStartupEditor');
  const end = gate.indexOf('let lastPreparingEditorClosed',start);
  assert.ok(start>0 && end>start);
  const state={app:{},hidden:new Set(),windowsStartup:true,preparingWorkspace:true,reviewingTrust:false,closing:false};
  runInNewContext(gate.slice(start,end),state);
  const probe=state.app.editorlmHoldStartupEditor,win={};
  assert.equal(probe(),true);
  assert.equal(state.hidden.size,0);
  assert.equal(probe(win),true);
  assert.ok(state.hidden.has(win));
  state.reviewingTrust=true;
  assert.equal(probe({}),false);
  state.reviewingTrust=false; state.preparingWorkspace=false;
  assert.equal(probe({}),false);
  assert.equal(state.hidden.size,1);
});

test('automatic restoration skips only old unselected chat containers without changing explicit opens',()=>{
  const {restore}=assistantViews();
  for (const [provider, ids] of [
    [first, ['workbench.view.extension.codexViewContainer','workbench.view.extension.codexSecondaryViewContainer']],
    [claude, ['workbench.view.extension.claude-sidebar','workbench.view.extension.claude-sidebar-secondary',
              'workbench.view.extension.claude-sessions-sidebar']],
    [copilot, ['workbench.panel.chat']]
  ]) {
    for (const id of ids) {
      assert.equal(restore(id,''),true);
      assert.equal(restore(id,provider),true);
      assert.equal(restore(id,[first,claude,copilot].join(',')),true);
      assert.equal(restore(id,[first,claude,copilot].filter(x=>x!==provider).join(',')),false);
    }
  }
  assert.equal(restore('workbench.view.explorer',claude),true);
  assert.equal(restore('workbench.view.extension.unrelated',first),true);
});

test('a fresh Windows profile restores only the primary chat while the launcher waits for it', () => {
  const {restore} = assistantViews();
  const panel = { [first]:'workbench.view.extension.codexSecondaryViewContainer',
    [claude]:'workbench.view.extension.claude-sidebar', [copilot]:'workbench.panel.chat' };
  const all = Object.keys(panel).join(',');
  for (const preferred of Object.keys(panel)) {
    const launch = {EDITORLM_DESKTOP_FIRST_AGENT:preferred, EDITORLM_DESKTOP_WAIT_CHAT:'1'};
    for (const [provider,id] of Object.entries(panel)) {
      assert.equal(restore(id, all, launch), preferred === provider);
      assert.equal(restore(id, all, {...launch,EDITORLM_DESKTOP_WAIT_CHAT:undefined}), true);
      assert.equal(restore(id, all, {...launch,EDITORLM_DESKTOP_FIRST_AGENT:'unknown'}), true);
      assert.equal(restore(id, provider, launch), true, 'A stale first choice must not hide the only selected provider');
      assert.equal(restore(id, Object.keys(panel).filter(p=>p!==provider).join(','), launch), false);
    }
    assert.equal(restore('workbench.view.explorer', all, launch), true);
    assert.equal(restore('workbench.panel.output', all, launch), true);
  }
});

test('trust registration skips startup for unselected agents but still handles explicit requests', async () => {
  // Exercise the workbench dispatch separately from the Node startup hook.
  const added = 'async _activateAddedExtensionIfNeeded(e){let t=null,i=!1,'+
    'n=this._activationEventReader.readActivationEvents(e);for(let r of n){'+
    'if(this._allRequestedActivateEvents.has(r)){t=r;break}if(r==="*"){t=r;break}'+
    'if(r==="onStartupFinished"){t=r;break}}return t}';
  const scan = 'this.getAllChatSessionContributions().map(async t=>{e&&!e.includes(t.type)||'+
    'await this.doActivateChatSessionItemController(t.type)})';
  const py=['import json, sys','from build_gate import defer_new_agents as change',
    'added, scan = json.load(sys.stdin)',
    'print(change(added+scan).split("this.getAllChatSessionContributions")[0])',
    'for bad in [added, scan, added+added+scan]:',
    '    try: change(bad)',
    '    except ValueError: continue',
    '    raise Exception("unreviewed drift")'].join('\n');
  const method=execFileSync(process.platform==='win32'?'python':'python3',['-B','-c',py],
    {cwd:path.resolve(__dirname,'..'),windowsHide:true,encoding:'utf8',input:JSON.stringify([added,scan])});
  const env={EDITORLM_DESKTOP_SELECTED_AGENTS:claude};
  const ctx={vscode:{process:{env}}};
  const workbench=runInNewContext('const editorlmAssistantViews=('+assistantViews.toString()+')();({'+method+'})',ctx);
  workbench._activationEventReader={readActivationEvents:e=>e.events};
  workbench._allRequestedActivateEvents=new Set(['onStartupFinished','onView:userOpened']);
  const open=(value,...extra)=>workbench._activateAddedExtensionIfNeeded({identifier:{value},events:['onStartupFinished',...extra]});
  for (const id of ['GitHub.copilot-chat','openai.chatgpt','OpenAI.codex-audio']) {
    assert.equal(await open(id),null);
    assert.equal(await open(id,'onView:userOpened'),'onView:userOpened');
  }
  for (const id of ['Anthropic.claude-code','editorlm.editorlm','vscode.git']) assert.equal(await open(id),'onStartupFinished');
  env.EDITORLM_DESKTOP_SELECTED_AGENTS=first+','+copilot;
  assert.equal(await open('GitHub.copilot-chat'),'onStartupFinished');
  assert.equal(await open('openai.codex-audio'),'onStartupFinished');
  assert.equal(await open(claude),null);
  delete env.EDITORLM_DESKTOP_SELECTED_AGENTS;
  assert.equal(await open(claude),'onStartupFinished');
  env.EDITORLM_DESKTOP_BACKGROUND_AGENTS=claude;
  assert.equal(await open(claude),null);
});

test('assistant webview sends a single readiness flag only for a usable control, never its contents',()=>{
  const script=fs.readFileSync(require.resolve('../assistant-controls.js'),'utf8');
  function exercise(active, electron=true) {
    const events=[], controls=[];
    let watch, watchdog, stopped=false;
    const contentDocument={documentElement:{},querySelectorAll:()=>controls};
    const state={onElectron:electron, searchParams:new URLSearchParams('editorlmAssistant='+active),
      newFrame:{isConnected:true, contentDocument},contentDocument,
      contentWindow:{getComputedStyle:node=>({visibility:node.visibility??'visible'})},
      editorlmInteractive:false,postSize:()=>events.push(state.editorlmInteractive),
      MutationObserver:class {constructor(cb){watch=cb;} observe(){} disconnect(){stopped=true;}},
      setTimeout(fn,ms){assert.equal(ms,60000);watchdog=fn;return 1;},
      clearTimeout(timer){assert.equal(timer,1);watchdog=undefined;}};
    runInNewContext(script,state);
    return {state,controls,events,get watch(){return watch;},get stopped(){return stopped;}, get timeout(){return watchdog;}};
  }
  assert.equal(exercise('0').watch,undefined);
  assert.equal(exercise('1',false).watch,undefined);
  const frame=exercise('1');
  const base={get value(){throw Error('no value access');},get innerText(){throw Error('no content access');},
    getClientRects:()=>[{}],closest:()=>null};
  for(const change of [{disabled:true},{readOnly:true},{type:'hidden'},{closest:()=>({})},
       {getClientRects:()=>[]},{visibility:'hidden'}]) {
    frame.controls.push(Object.create(base,Object.getOwnPropertyDescriptors(change)));
    frame.watch();
    assert.deepEqual(frame.events,[]);
  }
  frame.controls.push(base);
  frame.watch();
  assert.deepEqual(frame.events,[true]);
  assert.equal(frame.stopped,true);
  assert.equal(frame.timeout,undefined);
  const old=exercise('1');
  old.state.newFrame.isConnected=false;
  old.watch();
  assert.equal(old.stopped,true);
  assert.deepEqual(old.events,[]);
  const blocked=exercise('1');
  blocked.timeout();
  assert.equal(blocked.stopped,true);
  assert.deepEqual(blocked.events,[]);
});

function view(id) {
  const e=new EventEmitter();
  const listen=name=>callback=>{e.on(name,callback);return {dispose(){e.off(name,callback);}};};
  const panel={id,visible:true,onDispose:listen('dispose'),onDidChangeBodyVisibility:listen('visibility'),
    isBodyVisible:()=>panel.visible};
  const layout = {editorlmInteractive:false};
  const observe = read => {
    const notify = () => read({readObservable:data=>data});
    notify();
    return listen('layout')(notify);
  };
  return {panel,webview:{intrinsicContentSize:layout},e,entered(){layout.editorlmInteractive=true;e.emit('layout');},observe};
}

test('a visible, resolved view and provider startup are both required, in either order', async () => {
  for (const early of [true,false]) {
    const views=assistantViews(1000);
    const codex=view('chatgpt.sidebarSecondaryView'),other=view('claudeVSCodeSidebar');
    const finish=views.watch(codex.panel,codex.webview,codex.observe);
    views.watch(other.panel,other.webview,other.observe)();
    other.entered();
    assert.equal(await views.wait('claude-code'),true);
    assert.equal(await views.wait('not-supported'),false);
    if(early)codex.entered();
    else finish();
    let result;
    const pending=views.wait('codex').then(value=>{result=value;});
    await turn();assert.equal(result,undefined);
    codex.panel.visible=false;
    if(early)finish();
    else codex.entered();
    await turn();assert.equal(result,undefined);
    codex.panel.visible=true;codex.e.emit('visibility');
    await pending;assert.equal(result,true);
    codex.e.emit('dispose');
    assert.equal(codex.e.eventNames().length,0);
  }
});

test('disposed, inactive and unrelated panels cannot satisfy or indefinitely block the wait',async()=>{
  const views=assistantViews(12);
  const c=view('claudeVSCodeSidebarSecondary');
  const done=views.watch(c.panel,c.webview,c.observe);
  c.e.emit('dispose');done();
  assert.equal(views.watch(view('claudeVSCodeSessionsList').panel,{}),undefined);
  assert.equal(await views.wait('claude-code'),false);
});

test('installer and settings accept only exact, nonempty assistant selections',()=>{
  for (const raw of [null,{},1,'','unknown',first+',',first+','+first,' '+first,'openai.codex-audio',first+'?x'])
    assert.equal(selectedAgents(raw),undefined);
  for (const ids of [[first],[claude],[copilot],[first,claude],[first,copilot],[claude,copilot],[first,claude,copilot]])
    assert.deepEqual(selectedAgents(ids.join(',')),ids);
  for (const path of ['/agent-add/other','/agent-add/../codex','/agent-add/codex?x=1','/agent-add/claude-code/','/agent-check/Codex'])
    assert.equal(agentAction(path),undefined);
  for(const id of [claude,copilot])assert.equal(delay(first,id,first),-1);
  assert.equal(delay(first,'openai.codex-audio',claude),-1);
  assert.equal(delay(first,'openai.codex-audio',first),0);
  assert.equal(delay(first,'vscode.git',first),0);
});

test('Mac startup preferences require a local selection, installed packages and an uninterrupted authorized session',async()=>{
  const read = '/agent-startup';
  const save = read + '/legacy/' + first;
  for (const suffix of ['/', '/legacy/', '/legacy/unknown', '/legacy/openai.codex-audio', '/legacy/'+first+','+first,
    '/legacy/'+first+'?x', '/legacy/'+first+'/extra', '/other/'+first]) assert.equal(startupAction(read+suffix),undefined);
  assert.deepEqual(startupAction(read),{});
  assert.deepEqual(startupAction(save),{expected:'legacy',ids:[first]});
  let allowed=false, blocked=false, installed=false, writes=0, writeError=false, release;
  const profile={firstAgent:claude,starterConsentVersion:2};
  const original={...profile};
  const prefs=startupPreferences(profile,()=>allowed,()=>blocked,
    async ids => installed ? await new Promise(resolve=>{release=resolve;}) : ids,
    ()=>{ if(writeError)throw Error('disk'); writes++; });
  const request=path=>prefs.request(startupAction(path));
  assert.equal(await request(read),undefined);
  assert.equal(await request(save),undefined);
  allowed=true;
  assert.deepEqual(await request(read),{current:'legacy'});
  blocked=true;
  assert.deepEqual(await request(save),{error:'busy'});
  blocked=false;
  assert.deepEqual(await prefs.request({expected:'legacy',ids:[]}),{error:'changed'});
  assert.deepEqual(await request(save),{error:'missing',missing:[first]});
  installed=true;
  const pending=request(save);
  assert.equal(prefs.busy(),true);
  assert.deepEqual(await request(save),{error:'busy'});
  allowed=false;
  release([]);
  assert.deepEqual(await pending,{error:'changed'});
  assert.equal(prefs.busy(),false);
  allowed=true;
  writeError=true;
  const fails=request(save);
  release([]);
  await assert.rejects(fails,/disk/);
  assert.deepEqual(profile,original);
  assert.equal(writes,0);
  writeError=false;
  const saved=request(save);
  release([]);
  assert.deepEqual(await saved,{current:first});
  assert.deepEqual(profile,{...original,agentSelection:first});
  assert.deepEqual(await request(save),{error:'changed'}); // stale second window
  const extend=request(read+'/'+first+'/'+claude+','+first);
  release([]);
  assert.deepEqual(await extend,{current:claude+','+first});
  assert.equal(writes,2);
});

test('Settings adds only the approved assistant, shares requests, serializes extensions and handles relock',async()=>{
  let allowed=true, release, failures=0, builtin=true;
  const writes=[],remembered=[];
  const q=agentAdditions(()=>allowed,async(ids,signal,report)=>{
    writes.push(ids);
    report('test','downloading',5,10);
    await new Promise(resolve=>{release=resolve;signal.addEventListener('abort',resolve,{once:true});});
  },id=>remembered.push(id),()=>failures++,async()=>{if(!builtin)throw Error('bundled_copilot_missing');});
  const start=host=>q.request('/agent-add/'+host)?.stage;
  const status=host=>q.request('/agent-check/'+host)?.stage;
  assert.equal(status('claude-code'),undefined);
  assert.equal(start('unknown'),undefined);
  assert.equal(start('claude-code'),'waiting');await turn();
  assert.equal(start('claude-code'),'installing');
  assert.equal(start('codex'),'waiting');await turn();
  assert.deepEqual(writes,[[claude]]);
  release();await turn();
  assert.equal(status('claude-code'),'ready');
  assert.equal(status('codex'),'installing');
  assert.deepEqual(writes[1],[first,'openai.codex-audio']);
  allowed=false;q.pause();await turn();
  assert.equal(status('codex'),undefined);
  assert.equal(start('github-copilot'),undefined);
  allowed=true;
  assert.equal(status('codex'),'failed');assert.equal(failures,0);
  assert.deepEqual(remembered,[claude]);
  start('github-copilot');await turn();
  assert.equal(status('github-copilot'),'ready');
  builtin=false;
  start('github-copilot');await turn();
  assert.equal(status('github-copilot'),'failed');
  assert.equal(failures,1);
  assert.equal(writes.length,2);
  start('codex');await turn();release();await turn();
  assert.equal(status('codex'),'ready');assert.equal(writes.length,3);
  assert.deepEqual(remembered,[claude,copilot,first]);
});

test('only the two secondary native providers wait, with distinct deadlines',()=>{
  const providers=[first,'anthropic.claude-code','github.copilot-chat'];
  for(const choice of providers){
    assert.equal(delay(choice,choice),0);
    assert.equal(delay(choice,'editorlm.editorlm'),0);
    assert.equal(delay(choice,'openai.codex-audio'),0);
    assert.equal(delay(choice,'vscode.git'),0);
    assert.deepEqual(providers.map(id=>delay(choice,id)).sort((a,b)=>a-b),[0,4000,6500]);
    for(const missing of ['other',undefined,''])assert.equal(delay(missing,choice),0);
  }
});

test('pinned host checks live registration before retrying automatic activation and rejects upstream drift',()=>{
  const py=['from build_gate import prioritize_returning_agent as change',
    'text="_activateOneStartupFinished(e,n){this.started.push(e.identifier.value)}"',
    'print(change(text))',
    'for bad in ["",text+text]:',
    '    try: change(bad)',
    '    except ValueError: continue',
    '    raise Exception("unreviewed drift")'].join('\n');
  const method=execFileSync(process.platform==='win32'?'python':'python3',['-B','-c',py],
    {cwd:path.resolve(__dirname,'..'),windowsHide:true,encoding:'utf8'});
  for(const platform of ['win32','darwin']){
    const selected={EDITORLM_DESKTOP_SELECTED_AGENTS:first};
    const active=[];
    const explicit=runInNewContext('({started:active,'+method+'})',{active,process:{platform,env:selected}});
    for (const value of [first,claude,'GitHub.copilot-chat','openai.codex-audio','vscode.git'])
      explicit._activateOneStartupFinished({identifier:{value}},'onStartupFinished');
    assert.deepEqual(active,platform==='darwin'?[first,'vscode.git']:[first,'openai.codex-audio','vscode.git']);
    assert.equal(assistantViews().selected('openai.codex-audio',first,platform),platform==='win32');
    assert.equal(assistantViews().selected('openai.codex-audio',undefined,platform),true);
    const started=[],queued=[],registry=new Map();
    const host=runInNewContext('({started,_myRegistry:registry,'+method+'})',{
      started,process:{platform,env:{EDITORLM_DESKTOP_RESUME_AGENT:first}},
      registry:{getExtensionDescription:key=>registry.get(key.value)},
      setTimeout:(fn,ms)=>({unref(){queued.push({fn,ms});}})});
    for(const value of [first,'GitHub.copilot-chat','anthropic.claude-code']){
      const entry={identifier:{value}};registry.set(value,entry);
      host._activateOneStartupFinished(entry,'onStartupFinished');
    }
    if(platform==='darwin'){assert.equal(started.length,3);assert.equal(queued.length,0);continue;}
    assert.deepEqual(started,[first]);
    assert.equal(queued.length,2);
    registry.delete('anthropic.claude-code');
    for(const t of queued)t.fn();
    assert.deepEqual(started,[first,'GitHub.copilot-chat']);
  }
});
