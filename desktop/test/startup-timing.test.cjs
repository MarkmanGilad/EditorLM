'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const {startupTiming} = require('../access/startup-timing.cjs');

test('one owner records only elapsed milliseconds and ignores additional windows and payloads',async () => {
  const rows = [];
  let t = 183;
  const peer = startupTiming(row => rows.push(row), () => t++);
  peer.mark('screen'); await peer.mark('ready');
  assert.deepEqual(rows,[]);
  const clock = startupTiming(row => rows.push(row), () => t++);
  clock.mark('screen'); clock.mark('checking'); clock.mark('authorized');
  clock.own();
  clock.mark('secret'); clock.mark('__proto__');
  clock.mark('agentFiles'); clock.mark('agentFiles'); clock.mark('agents');
  clock.mark('editor'); clock.mark('core'); clock.mark('chat');
  await clock.mark('ready'); await clock.mark('failed'); await clock.mark('ready');
  assert.deepEqual(rows,[{gate:186,screen:187,checking:188,authorized:189,
    agentFiles:190,agents:191,editor:192,core:193,chat:194,ready:195}]);
});

test('installer launches include time before Node and never persist the supplied timestamp',async () => {
  const rows=[];
  let ticks=320, wall=1800000007500;
  const clock=startupTiming(row=>rows.push(row),()=>ticks,'1800000000000',()=>wall);
  assert.equal(clock.fromSetup,true);
  clock.own();ticks+=210;wall+=45000;clock.mark('screen');ticks+=1050;await clock.mark('ready');
  assert.deepEqual(rows,[{process:7180,gate:7500,screen:7710,ready:8760}]);
  for (const hint of ['short',null,'1800000099999','1700000000000','1800000052400']) {
    const plain=startupTiming(row=>rows.push(row),()=>ticks,hint,()=>wall);
    assert.equal(plain.fromSetup,false);
    plain.own();await plain.mark('ready');
    assert.deepEqual(rows.at(-1),{gate:ticks,ready:ticks});
  }
});

test('the installer observes the actual account title only after launching the editor',()=>{
  const read=leaf=>readFileSync(join(__dirname,'..',leaf),'utf8');
  const title=read('access/account.html').match(/<title>([^<]+)<\/title>/)[1];
  const script=read('windows-entry-point.iss');
  assert.notEqual(title,script.match(/SetupCaption = '([^']+)'/)[1], 'must not match the wizard itself');
  assert(script.includes("FindWindowByWindowName('"+title+"')"));
  assert.match(read('installer.iss'), /Flags: nowait; Check: LaunchAfterInstall; BeforeInstall: PrepareEditorLaunch; AfterInstall: ShowEditorLaunch/);
  assert.match(script,/if not InteractiveSetup or SetupIsMinimized\(WizardForm\.Handle\) then Exit/);
  assert.match(script,/for Attempt := 1 to 150 do/);
  assert.match(script,/Page\.Animate;\s+Sleep\(80\)/);
});

test('ordinary cold launches count pre-Node time without claiming an installer handoff',async () => {
  const rows=[];
  let n=480, wall=1800000004820;
  const ordinary=startupTiming(row=>rows.push(row),()=>n,undefined,()=>wall,()=>1800000000000);
  assert.equal(ordinary.fromSetup,false);
  ordinary.own();n+=200;wall-=12000;ordinary.mark('screen');n+=4000;await ordinary.mark('ready');
  assert.deepEqual(rows,[{engine:4340,gate:4820,screen:5020,ready:9020}]);
  for (const read of [()=>{throw Error('unavailable')},()=>null,()=>NaN,()=>wall+10,()=>wall-1,()=>wall-300000]) {
    const plain=startupTiming(row=>rows.push(row),()=>n,undefined,()=>wall,read);
    plain.own();await plain.mark('ready');
    assert.equal(plain.fromSetup,false);
    assert.deepEqual(rows.at(-1),{gate:n,ready:n});
  }
});

test('the startup clock orders writes, tolerates failures and records a late confirmation',async () => {
  const rows=[];
  let t=0;
  const clock=startupTiming(async row => {
    rows.push(row);
    if (rows.length === 1) throw Error('locked');
  },()=>++t);
  clock.own();
  clock.mark('delayed');clock.mark('interaction');clock.mark('ready');
  await clock.mark('core');
  assert.deepEqual(rows,[{gate:1,delayed:2},{gate:1,delayed:2,interaction:3,ready:4},
    {gate:1,delayed:2,interaction:3,ready:4,core:5}]);
});

const gate=readFileSync(join(__dirname,'../access/gate.cjs'),'utf8');
function trial(read) {
  const timings=[],messages=[],jobs=[];
  const state={preparingWorkspace:true,reviewingTrust:false,closing:false,phase:'preparing',
    workbenchReady:false,startup:{mark:x=>timings.push(x)},startupExtension:'/app/ext',
    clearTimeout(job){if (job) job.cancelled=true;},
    setTimeout(fn,delay){const job={fn,delay}; jobs.push(job);return job;},
    status(text,phase){messages.push(phase);state.phase=phase;},app:{getPath:()=>'/profile'},
    incompleteBuiltinCache:read};
  const start=gate.indexOf('function startPreparationTimer()');
  const end=gate.indexOf('let componentState,',start);
  assert(start>0 && end>start);
  runInNewContext('let preparationTimer,slowTimer;'+gate.slice(start,end),state);
  state.startPreparationTimer();
  return {timings,messages,state,jobs,fire:ms=>jobs.find(j=>j.delay===ms&&!j.cancelled)?.fn()};
}

test('only positive evidence of an incomplete live catalog exposes early recovery',async () => {
  const broken=trial(async()=>true);
  await broken.fire(15000);
  assert.deepEqual(broken.timings,['delayed','incompleteCatalog']);
  await broken.fire(120000);
  assert.deepEqual(broken.messages,['workspaceFailed']);
  const slow=trial(async()=>false);
  await slow.fire(15000);
  assert.deepEqual(slow.messages,[]);
  await slow.fire(120000);
  assert.deepEqual(slow.messages,['workspaceFailed']);
  const active=trial(async()=>assert.fail('already activated'));
  active.state.workbenchReady=true;
  await active.fire(15000);
  assert.deepEqual(active.messages,[]);
});

test('late scan results cannot cover the editor, trust, a later attempt, or a ready chat',async () => {
  for (const change of [s=>s.closing=true,s=>s.preparingWorkspace=false,s=>s.reviewingTrust=true,
    s=>s.workbenchReady=true,s=>s.startPreparationTimer(),s=>s.phase='workspaceFailed']) {
    let finish;
    const session=trial(()=>new Promise(r=>finish=r));
    const task=session.fire(15000);
    change(session.state);
    finish(true);
    await task;
    assert.deepEqual(session.messages,[]);
  }
});
