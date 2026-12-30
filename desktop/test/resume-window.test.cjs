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
const nextTurn = () => new Promise(resolve=>setImmediate(resolve));
const first = 'openai.chatgpt';
const eventName = 'vscode:editorlmFolderRestored';

function admitted(extra={}) {
  const calls=[], ipcMain=new EventEmitter(), mainFrame={};
  const sender = {mainFrame, isDestroyed:()=>false,
    getURL:()=> 'vscode-file://vscode-app/c:/EditorLM/resources/app/out/vs/code/electron-browser/workbench/workbench.html',
    send:(name,value)=>calls.push([name,value])};
  const win={webContents:sender,isDestroyed:()=>false,show:()=>calls.push('shown')};
  const screen={isDestroyed:()=>false,isVisible:()=>true,hide:()=>calls.push('hidden')};
  const state = {session:{userId:'owner'},admittedUser:'owner',admitted:true,closing:false,
    platform:'windows',base:'2.7.54',preparingWorkspace:true,reviewingTrust:false,phase:'preparing',
    process:{env:{EDITORLM_DESKTOP_RESUME_AGENT:first}},hidden:new Set([win]),expiry:()=>Date.now()+60000,
    resumedEditor:undefined,screen,ipcMain,BrowserWindow:{fromWebContents:()=>win},...extra};
  runInNewContext(gate.slice(gate.indexOf('const returningUser ='),gate.indexOf('  function status(')),state);
  const send=(frame=mainFrame)=>ipcMain.emit(eventName,{sender,senderFrame:frame});
  return {calls,state,win,send,sender};
}

test('return reveals only the restored workbench and does not acknowledge setup or start updates',()=>{
  const {calls,send,state,win}=admitted();
  send();send();
  assert.deepEqual(calls,['hidden',['vscode:editorlmResuming',true],'shown']);
  assert.equal(state.hidden.has(win),false);
  assert.equal(state.preparingWorkspace,true);
  state.finishResume();
  assert.equal(state.resumedEditor,undefined);
  assert.deepEqual(calls.at(-1),['vscode:editorlmResuming',false]);
});

test('early display cannot admit a new account, bypass a lock, revive a window or conceal a required prompt',()=>{
  for (const extra of [{admitted:false},{closing:true},{preparingWorkspace:false},{reviewingTrust:true},
    {admittedUser:'different'},{session:undefined},{expiry:()=>0},{expiry:()=>Date.now()-1},{phase:'workspaceFailed'},
    {screen:undefined},{screen:{isDestroyed:()=>false,isVisible:()=>false}},{platform:'macos'},{base:undefined},
    {process:{env:{}}},{process:{env:{EDITORLM_DESKTOP_RESUME_AGENT:first,EDITORLM_DESKTOP_OPENING_EVIDENCE:'1'}}},
    {hidden:new Set()},{BrowserWindow:{fromWebContents:()=>null}}]){
    const t=admitted(extra); t.send();assert.deepEqual(t.calls,[]);
  }
  const t=admitted();
  t.send({});t.send(null);
  t.sender.getURL=()=> 'https://example.invalid/workbench.html';t.send();
  t.sender.getURL=()=> 'vscode-file://vscode-app/other.html';t.send();
  t.sender.isDestroyed=()=>true;t.send();
  assert.deepEqual(t.calls,[]);
});

test('native folder marker and local activity preserve focus without collecting input', async()=>{
  for(const mode of ['restored','missing','moved','remote','multi','new','unc','read-error','normal']){
    const calls=[], on=new EventEmitter(), handlers=new Map(), events=new EventTarget();
    let activity, finish, ended=false, folders=[];
    const uri={scheme:mode==='remote'?'remote':'file',authority:mode==='unc'?'host':'',path:'/c:/demo',
      with:patch=>({...uri,...patch}),toString:()=>uri.path};
    if(mode!=='new')folders.push({uri});
    if(mode==='multi')folders.push({uri});
    const api={vscode:{process:{env:mode==='normal'?{}:{EDITORLM_DESKTOP_RESUME_AGENT:first}}},
      _register(){},Ke:{registerCommand:(k,fn)=>handlers.set(k,fn)},AbortController,setTimeout,clearTimeout,
      contextService:{getWorkspace:()=>({folders})},addEventListener:events.addEventListener.bind(events),
      fileService:{exists:async marker=>{
        assert.equal(marker.path,'/c:/demo/.editorlm/PROJECT_MAP.md');
        if(mode==='moved')folders=[];
        if(mode==='read-error')throw Error('access');
        return mode!=='missing';
      }},
      lifecycleService:{when:async n=>{assert.equal(n,3);}},
      EDITORLM_NATIVE_IPC:{on:on.on.bind(on),send:(...args)=>calls.push(args)},
      progressService:{withProgress:async(_,work)=>{await work();ended=true;}}};
    runInNewContext(hook+'\nvoid 0',api);
    await nextTurn();
    assert.deepEqual(calls,mode==='restored'?[[eventName]]:[]);
    if(mode!=='restored')continue;
    activity=handlers.get('_editorlm.keepStartupFocus');
    assert.equal(activity(),false);
    on.emit('vscode:editorlmResuming',{},true);
    events.dispatchEvent(new Event('keydown'));
    assert.equal(activity(),true);
    on.emit('vscode:editorlmResuming',{},false);
    await nextTurn();
    assert.equal(ended,true);
  }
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
