'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {observedControl,codexWrapper,launchMeasurements,readTimings} = require('./native-agent-evidence.cjs');

const url = 'vscode-webview://test.invalid/index.html?id=panel&extensionId=openai.chatgpt';
const registry = {Codex:12, 'Claude Code':26, Copilot:14};
const activated = {Codex:302, 'Claude Code':465, Copilot:520};
const probe = {started:1120, registrationMs:registry, activationMs:activated, codexRequestMs:680, codexOpenedMs:812};
const legacy = {secondLaunchToProbeMs:4621,
  secondLaunchToActivationMs:{Codex:4754, 'Claude Code':5250, Copilot:5274}};

test('old startup receipts remain readable without inferring interactive readiness', () => {
  assert.deepEqual(readTimings(legacy), {codexControl:'not-measured'});
  assert.throws(() => readTimings({...legacy,secondCodexControl:'login'}));
  assert.throws(() => readTimings({...legacy,timingSchema:'unrecognized'}));
});

test('the same clock distinguishes registration, activation and a usable second panel', () => {
  for (const kind of ['login','composer']) {
    const row = launchMeasurements(1000, probe, 92000, {kind});
    assert.equal(row.secondLaunchToProbeMs,120);
    assert.equal(row.secondLaunchToRegistrationMs.Codex,132);
    assert.equal(row.secondLaunchToActivationMs.Codex,422);
    assert.equal(row.secondLaunchToCodexRequestMs,800);
    assert.equal(row.secondLaunchToCodexOpenedMs,932);
    assert.deepEqual(readTimings(JSON.parse(JSON.stringify(row))), {codexControl:kind, observedMs:91000});
    for (const mutation of [{secondLaunchToRegistrationMs:{}},{secondLaunchToActivationMs:{}},
      {secondLaunchToCodexControlMs:600},{secondLaunchToCodexRequestMs:180},
      {secondLaunchToCodexOpenedMs:420},{secondCodexControl:'error'}]) {
      assert.throws(()=>readTimings({...row,...mutation}));
    }
  }
  for (const state of [undefined,null,{},true,{recovery:true},{kind:'composer',recovery:true}])
    assert.throws(() => launchMeasurements(1000,probe,2000,state));
  assert.throws(() => launchMeasurements(1200,probe,2000,{kind:'login'}));
  assert.throws(() => launchMeasurements(1000,{...probe,registrationMs:{...registry,Codex:500}},2000,{kind:'login'}));
});

function scene(split=true) {
  function box() {
    return {isConnected:true,checkVisibility:()=>true,closest:()=>null,getAttribute:()=>null,
      clientTop:0,clientLeft:0,offsetWidth:300,offsetHeight:120,
      getBoundingClientRect(){return {left:0,top:0,width:this.offsetWidth,height:this.offsetHeight};},
      contains(element){return this===element;}};
  }
  const control = {...box(),innerText:'Sign in with ChatGPT',matches:()=>false,click(){assert.fail('no click');}};
  const body = {visibilityState:'visible',querySelectorAll:()=>[control],elementFromPoint:()=>control};
  const active = {...box(),contentDocument:body};
  const wrapper = {visibilityState:'visible',location:{href:url},
    getElementById:id=>id==='active-frame'?active:null,elementFromPoint:()=>active};
  const outer = {...box(),src:url};
  const workbench = {visibilityState:'visible',querySelectorAll:()=>[outer],elementFromPoint:()=>outer};
  const frame = {type:'iframe',url,webSocketDebuggerUrl:'test'};
  const work = {type:'page'};
  async function command(target, method, params, id) {
    if (method==='Page.getFrameTree') return {frame:{id:'main',url:'editor'},childFrames:split?[]:[{frame:{url,id:'inner'}}]};
    assert.equal(method,'Runtime.evaluate');
    assert.ok(!id || (!split && id==='inner'));
    return vm.runInNewContext(params.expression,{document:target===frame||id?wrapper:workbench});
  }
  const read=()=>observedControl(work,split?[frame]:[],command);
  return {control,body,active,wrapper,outer,workbench,read};
}

test('active Codex panel is required in a separate and a shared renderer', async () => {
  assert.ok(codexWrapper(url));
  for (const invalid of ['about:blank', url.replace('index','fake'),url.replace('vscode-webview','https'),
      url.replace('openai.chatgpt','other'),url.replace('id=panel','id=')]) assert.equal(codexWrapper(invalid),false);
  for (const split of [true,false]) {
    const s=scene(split);
    assert.deepEqual(await s.read(),{kind:'login'});
    s.control.innerText='Log in with ChatGPT';
    assert.deepEqual(await s.read(),{kind:'login'});
    s.control.innerText='Settings';
    assert.equal(await s.read(),null);
    s.control.innerText='Try again';
    assert.deepEqual(await s.read(),{recovery:true});
    s.outer.src = url.replace('panel','previous');
    assert.equal(await s.read(),null);
    s.outer.src = url;
    Object.defineProperty(s.control,'innerText',{get:()=>assert.fail('composer contents must not be read')});
    s.control.matches=()=>true;
    s.control.isContentEditable=true;
    assert.deepEqual(await s.read(),{kind:'composer'});
    s.control.readOnly=true;
    assert.equal(await s.read(),null);
  }
});

test('hidden tabs, an old frame, disabled controls and obstructions do not count', async () => {
  for (const change of [
    s=>{s.workbench.visibilityState='hidden';},s=>{s.body.visibilityState='hidden';},
    s=>{s.wrapper.visibilityState='hidden';},s=>{s.control.disabled=true;},
    s=>{s.active.checkVisibility=()=>false;},s=>{s.control.closest=()=>({});},
    s=>{s.outer.src=url.replace('panel','old');},s=>{s.outer.offsetWidth=0;},
    s=>{s.workbench.elementFromPoint=()=>({});},s=>{s.wrapper.elementFromPoint=()=>({});},
    s=>{s.body.elementFromPoint=()=>({});},s=>{s.wrapper.getElementById=()=>null;},
    s=>{s.workbench.querySelectorAll=()=>[s.outer,s.outer];}
  ]) {
    const s=scene();
    change(s);
    assert.equal(await s.read(),null);
  }
});

// Exercise the actual disposable extension, including the failure path after
// all provider versions have been populated but a panel command rejects.
async function runProbe(fail) {
  const names = ['openai.chatgpt','anthropic.claude-code','github.copilot-chat'];
  let clock=1000, measurements;
  const handlers=Object.fromEntries(names.map(id=>[id,{
    packageJSON:{version:'1.0.0',contributes:{commands:[{command:id}]}},isActive:false,
    async activate(){clock+=100; this.isActive=true;}
  }]));
  const vscode={
    extensions:{getExtension:id=>handlers[id],onDidChange:()=>({dispose(){}})},
    commands:{getCommands:async()=>names,executeCommand:async name=>{
      if (fail && name==='chatgpt.openSidebar') throw Error('Rejected');
    }}
  };
  const mocked={vscode,'node:path':path,'node:diagnostics_channel':{channel:()=>({subscribe(){}})},
    'node:fs':{statSync:()=>({isDirectory:()=>true}),appendFileSync(){}},
    './ui/desktopAgents.js':{
      desktopAgentInstallation:()=>[{name:'Codex',primary:true,phase:'ready'}],
      async prepareDesktopAgents(report){await handlers[names[0]].activate();report([{name:'Codex',primary:true,phase:'ready'}]);},
      async monitorDesktopAgents(){},
    }};
  const code=fs.readFileSync(path.join(__dirname,'agent-probe','extension.cjs'),'utf8');
  return new Promise((resolve,reject) => {
    mocked['node:fs/promises']={async writeFile(file, data) {
      if (file.endsWith('activation.json')) measurements=JSON.parse(data);
      if (file.endsWith('result.json')) resolve({result:JSON.parse(data),measurements});
    }};
    const env={EDITORLM_DESKTOP_FIRST_AGENT:names[0],CODEX_HOME:'test',CLAUDE_CONFIG_DIR:'test'};
    const api={exports:{},__dirname:'mock',process:{env,platform:'darwin'},Date:{now:()=>clock},
      require:id=>{assert.ok(id in mocked);return mocked[id];}};
    try {vm.runInNewContext(code,api);api.exports.activate();} catch(error){reject(error);}
  });
}
test('probe measures real activation separately and reports a rejected panel command', async () => {
  const ok=await runProbe(false);
  assert.equal(ok.measurements.registrationMs.Codex,0);
  assert.equal(ok.measurements.activationMs.Codex,100);
  assert.equal(ok.result['openai.chatgpt'],'1.0.0');
  assert.deepEqual((await runProbe(true)).result,{failed:true});
});
