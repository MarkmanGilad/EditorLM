'use strict';
// No Electron process or real browser is started by these lifecycle tests.
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const {EventEmitter}=require('node:events');
const {hiddenAssistantWindow,assertHiddenAssistant}=require('./native-update-probe.cjs');

const sample=()=>({
  synthetic:true,privatePort:true,helpRejected:true,coveredRejected:true,loginUsable:true,sameDimensions:true,
  visibilityBefore:'hidden',visibilityAtReply:'hidden',replyMs:0
});

function fixture(mode){
  const state={closed:0,detached:0};
  const session={webRequest:{onBeforeRequest(fn){
    if(fn===null){state.detached++;return;}
    for(const url of ['about:blank','https://test.example.invalid','file:///blocked','data:,blocked'])
      fn({url},result=>assert.equal(result.cancel,url!=='about:blank'));
  }}};
  class TestWindow extends EventEmitter{
    constructor(config){
      super();
      assert.deepEqual(config,{show:false,webPreferences:{session,sandbox:true,contextIsolation:true,nodeIntegration:false}});
      const self=this;
      this.webContents=Object.assign(new EventEmitter(),{
        session:mode==='other-session'?{}:session,
        getURL:()=>mode==='navigated'?'about:other':'about:blank',
        setWindowOpenHandler(fn){assert.deepEqual(fn(),{action:'deny'});},
        async executeJavaScript(code){
          assert.equal(code,'synthetic');
          if(mode==='throw')throw Error('probe-rejected');
          if(mode==='timeout')return new Promise(()=>{});
          if(mode==='focus'||mode==='show')self.emit(mode);
          return sample();
        }
      });
    }
    async loadURL(url){
      assert.equal(url,'about:blank');
      if(mode==='load')throw Error('load-failed');
      if(mode!=='missing-load')this.webContents.emit('did-finish-load');
    }
    isVisible(){return false;}
    isFocused(){return false;}
    isDestroyed(){return state.closed===1;}
    destroy(){state.closed++;}
  }
  return {state,run:()=>hiddenAssistantWindow(TestWindow,session,'synthetic')};
}

test('hidden assistant evidence rejects early, incomplete, visible or stale observations',async()=>{
  const {run,state}=fixture();
  const good=await run();
  assertHiddenAssistant(good);
  assert.deepEqual(state,{closed:1,detached:1});
  for(const name of ['synthetic','privatePort','helpRejected','coveredRejected','loginUsable','sameDimensions']){
    assert.throws(()=>assertHiddenAssistant({...good,sample:{...good.sample,[name]:false}}));
  }
  for(const change of [{before:{visible:true,focused:false}},{after:{visible:false,focused:true}},
    {shown:true},{focused:true},{destroyed:false},{extra:'unexpected'},{sample:{...good.sample,extra:true}},
    {elapsedMs:10001},{didFinishLoadMs:-1},{sample:{...good.sample,replyMs:NaN}},{sample:undefined}])
    assert.throws(()=>assertHiddenAssistant({...good,...change}));
  // A painted page can be visible to the DOM even when its native window is hidden.
  assertHiddenAssistant({...good,sample:{...good.sample,visibilityBefore:'visible',visibilityAtReply:'visible'}});
});

test('hidden probe closes its window and detaches the request filter on errors and on focus changes',async()=>{
  for(const mode of ['load','missing-load','other-session','navigated','throw','show','focus']){
    const {run,state}=fixture(mode);
    await assert.rejects(run(),/load-failed|hidden_assistant_load|probe-rejected|hidden_assistant_presentation/);
    assert.deepEqual(state,{closed:1,detached:1});
  }
});

test('an unresponsive hidden renderer cannot hold up the acceptance run',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {run,state}=fixture('timeout');
  const done=assert.rejects(run(),/hidden_assistant_timeout/);
  await Promise.resolve();
  t.mock.timers.tick(10000);
  await done;
  assert.deepEqual(state,{closed:1,detached:1});
});

test('the hidden assistant exercise stays in the disposable Mac access probe only',()=>{
  const read=name=>fs.readFileSync(require.resolve(name),'utf8').replaceAll('\r\n','\n');
  const build=read('../build_gate.py');
  const probe=read('./native-update-probe.cjs');
  const runner=read('./native.mjs');
  assert.equal((build.match(/native-update-probe\.cjs/g)||[]).length,3);
  const guard=build.slice(build.indexOf('    if native_test:\n        # Real-window'),build.indexOf('    if mac and native_test:'));
  assert.equal((guard.match(/native-update-probe\.cjs/g)||[]).length,3);
  assert.match(probe,/function install\(root\)\{\n  if\(process.env.GITHUB_ACTIONS!=='true'\)throw/);
  assert.match(probe,/const checkAssistant=process.platform==='darwin'&&fs.existsSync\(path.join\(root,'mac-hidden-test.request'\)\);/);
  assert.doesNotMatch(probe,/\bconst root=/);
  assert.match(probe,/if\(checkAssistant\)\{\n          if\(process.arch!=='arm64'\)throw/);
  assert.match(runner,/if \(mac && !agentMode\) \{\n    nativeUpdateProbe.assertHiddenAssistant\(proof.hiddenAssistant\);/);
  assert.match(runner,/if \(!agentMode\) \{[^{}]*writeFileSync\(path.join\(temp,'mac-hidden-test.request'\)/);
  for(const file of ['../access/gate.cjs','../assistant-controls-mac.js','../assistant-view-mac.cjs']){
    assert.doesNotMatch(read(file),/native-update-probe|hiddenFrameCase|mac-hidden-test\.request|hidden_assistant_/);
  }
});
