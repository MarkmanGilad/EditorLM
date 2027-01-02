'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {repeatId, openingLabel, installButtons, timings, aggregate}=require('./windows-update-lab-startup.cjs');
const {locales}=require('../access/languages.js');

const sample=(repeat=1,elapsed=700)=>({
  phase:'after',version:'1.0.2',repeat,startedAt:10000,exitCode:0,
  startup:{screen:31,editor:94,chat:200,ready:440,core:540},
  events:[
    {event:'preparation-visible',at:10040},
    {event:'opening-label-visible',at:10100},
    {event:'present-request',at:10400},
    {event:'preparation-closed',at:10410},
    {event:'editor-visible',at:10411},
    {event:'/workspace-ready',at:10440,status:200},
    {event:'editor-usable',at:10000+elapsed,login:true,editable:false,unobscured:true,
      extensionId:'openai.chatgpt',assistant:true,activeFrame:true,width:250,height:600},
    {event:'/ready',at:10555,status:200},
    {event:'active-core-agent',at:10578},
    {event:'profile-settings',at:10579},
    {event:'repeat-tabs',at:11000,groups:[{active:'welcome'},{active:'preview'}],displayed:0},
    {event:'pane-geometry',at:11110,panes:[{welcome:true},{previewText:true,previewHit:true}]},
    {event:'observed-quit-request',at:12000},
    {event:'observed-window-closed',at:12020}
  ]
});

test('repeat files are distinct from originals, path traversal and other trials rejected',()=>{
  const ids=new Set();
  for(const phase of ['before','after']) {
    for(const n of [undefined,...'1234567']) ids.add(repeatId(phase,n));
    for(const bad of ['','0','8','01','../','-1','1/2']) assert.throws(()=>repeatId(phase,bad));
  }
  assert.throws(()=>repeatId('before/after','1'));
  assert.equal(ids.size,16);
});

test('only the running, unobscured step starts the visible clock',()=>{
  const el={textContent:'פתיחת העורך וחלון השיחה',checkVisibility:()=>true,
    getBoundingClientRect:()=>({width:150,height:40,left:0,top:0}),contains:item=>item===el};
  const doc={visibilityState:'visible',body:{dataset:{phase:'preparing'}},
    querySelectorAll:s=>s==='#tasks li[data-state="run"] .name'?[el]:[],elementFromPoint:()=>el};
  assert.equal(openingLabel(doc),true);
  assert.equal(openingLabel({...doc,visibilityState:'hidden'}),false);
  assert.equal(openingLabel({...doc,elementFromPoint:()=>null}),false);
  assert.equal(openingLabel({...doc,body:{dataset:{phase:'checking'}}}),false);
  el.textContent='Codex';
  assert.equal(openingLabel(doc),false);
  const {editorTask}=require('../access/account-text.js').messages;
  for(const lang of locales) {
    const page={...doc,documentElement:{lang}};
    el.textContent=editorTask[lang];
    assert.equal(openingLabel(page),true);
    el.textContent=editorTask[lang==='he'?'ar':'he'];
    assert.equal(openingLabel(page),false);
  }
  assert.equal(openingLabel({...doc,documentElement:{lang:'unsupported'}}),false);
});

test('automation recognizes exactly the installer offer in a single supported language',()=>{
  const {messages}=require('../access/update-text.js');
  for(const lang of locales) {
    const buttons=['saveInstall','later','reveal'].map(key=>messages[key][lang]);
    assert.equal(installButtons(buttons),true);
    assert.equal(installButtons(buttons.slice(0,2)),false);
    assert.equal(installButtons([...buttons,'Extra']),false);
    assert.equal(installButtons([buttons[1],buttons[0],buttons[2]]),false);
    assert.equal(installButtons([buttons[0],messages.later[lang==='ar'?'en':'ar'],buttons[2]]),false);
  }
  assert.equal(installButtons(),false);
});

test('workspace may be presented before core. Keep actual visible wait and independent missing source',()=>{
  const row=timings(sample(1,460));
  assert.equal(row.observed,true);
  assert.equal(row.clock.core,540);
  assert.equal(row.highWaterMs,540);
  assert.equal(row.openingWaitMs,360);
  assert.equal(row.processToUsableMs,460);
  assert.equal(row.relativeMs.coreResponse,555);
  assert.equal(row.relativeMs.preparationClosed,410);
  assert.equal(row.editorToReadyMs,346);
  assert.equal(row.welcome,true);
  assert.equal(row.bothVisible,false);
  assert.equal(row.sourceVisible,0);
  assert.equal(row.previewVisible,true);
});

test('a late restoration sample never extends the actual wait and a focus sample is independent of visibility',()=>{
  const run=sample(0);
  const event=name=>run.events.find(e=>e.event===name);
  event('editor-visible').focused=false;
  event('editor-usable').focused=true;
  run.events.push({event:'restore-watch-start',at:11000},{event:'tabs-at-measurement',at:16020});
  const row=timings(run);
  assert.equal(row.openingWaitMs,600);
  assert.equal(row.processToUsableMs,700);
  assert.equal(row.restoreWatchMs,5020);
  assert.equal(row.focusedAtShow,false);
  assert.equal(row.focusedAtUsable,true);
  assert.equal(timings(sample(1)).focusedAtShow,null);
  assert.equal(timings(sample(1)).restoreWatchMs,null);
});

test('late sampling never replaces a missing label or a hidden, covered or failed frame',()=>{
  for(const missing of ['editor-visible','editor-usable','/ready','/workspace-ready','preparation-closed','present-request']) {
    const run=sample();
    run.events=run.events.filter(e=>e.event!==missing);
    assert.equal(timings(run).observed,false,missing);
    assert.equal(timings(run).openingWaitMs,null);
  }
  for(const changed of [{width:0},{login:false},{extensionId:'other'},{unobscured:false},{at:10090}]) {
    const run=sample();
    Object.assign(run.events.find(e=>e.event==='editor-usable'),changed);
    assert.equal(timings(run).observed,false);
  }
  const run=sample();
  run.events=run.events.filter(e=>e.event!=='opening-label-visible');
  assert.equal(timings(run).observed,true);
  assert.equal(timings(run).openingWaitMs,null);
  run.events.push({event:'/workspace-trust',at:10900});
  assert.equal(timings(run).observed,false);
});

test('retain every attempt, original delayed flag, median and slowest without a new performance threshold',()=>{
  const rows=[sample(0,98000),sample(1,500),sample(2,36000),sample(3,3500),sample(4,800),sample(5,6000)];
  rows[3].events=rows[3].events.filter(e=>e.event!=='/ready');
  rows[4].startup.delayed=15010;
  const result=aggregate(rows,'after');
  assert.equal(result.first.processToUsableMs,98000);
  assert.equal(result.attempts,5);
  assert.equal(result.unattempted,2);
  assert.equal(result.observed,4);
  assert.equal(result.delayed,1);
  assert.deepEqual(result.openingWaitMs,{samples:4,missing:1,median:3300,worst:35900});
  assert.equal(result.rows[2].observed,false);
  assert.equal(aggregate(rows,'before').openingWaitMs.median,null);
});
