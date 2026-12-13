'use strict';
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {runInNewContext} = require('node:vm');

const gate = fs.readFileSync(path.join(__dirname, '../access/gate.cjs'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const origin = 'https://test.invalid';

// Run the actual account controller with no network, disk, browser or real identity.
async function screen({hint='1', platform='win32', args=[], saved=false, offline=false,
                       invalid=false, failBrowser=false, encrypted=true, browser, onStart}={}) {
  const app = Object.assign(new EventEmitter(), {
    getPath:()=>'/fixture', requestSingleInstanceLock:()=>true, setAsDefaultProtocolClient() {},
  });
  const ipcMain = new EventEmitter(), frame = {}, events=[], opened=[], requests=[];
  const proc = {platform, argv:args, env:{EDITORLM_SETUP_SIGN_IN:hint}};
  const safeStorage = {isEncryptionAvailable:()=>encrypted, decryptString:()=>JSON.stringify({tokenEnd:Date.now()+120000})};
  const shell = {openExternal: async url => {
    opened.push(url);
    if (failBrowser && opened.length === 1) throw new Error('No handler');
    return browser?.(url);
  }};
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {mainFrame:frame, setWindowOpenHandler(){},
      send:(_name,_text,phase)=>events.push(phase)});
    show() { events.push('visible'); }
    isDestroyed() {return false;}
    async loadFile() {this.webContents.emit('did-finish-load');}
  }
  const modules = {
    electron: {app, BrowserWindow, safeStorage, shell, ipcMain, powerMonitor:new EventEmitter()},
    './deployment.json':{origin}, './lease.cjs':{leaseExpiry:()=>0},
    './diagnostics.cjs':{diagnosticAction:()=>()=>{}},
    './inherited-git-config.cjs':{clearIncompleteGitConfig(){}},
    'node:fs':{existsSync:name=>saved && name.endsWith('desktop-account.bin'),
      readFileSync:()=>{if (!saved) throw new Error('No account');return 'fixture';}},
  };
  const fakeFetch = async (url,options) => {
    const body=JSON.parse(options.body);
    requests.push({url,body});
    if(offline && requests.length===1)throw Error('offline');
    if(!url.endsWith('/start'))return {ok:false,status:503};
    await onStart?.(requests.length);
    return {ok:true,json:async()=>({url:origin+'/auth/connect?state='+(invalid?'unknown':body.state)})};
  };
  let now=Date.now();
  const timers = new Set();
  const schedule = (callback, delay) => {
    const timer={callback,deadline:now+delay};
    timers.add(timer);
    return timer;
  };
  const module={exports:{}};
  runInNewContext(gate, {module, __dirname, process:proc, fetch:fakeFetch, URL, AbortSignal,
    Date:{now:()=>now}, clearTimeout:timer=>timers.delete(timer), setTimeout:schedule,
    require:id=>modules[id]??(id.startsWith('node:')?require(id):{})});
  let rejection;
  void module.exports.unlock().catch(error=>{rejection=error;});
  await tick();
  if(rejection)throw rejection;
  assert.equal(proc.env.EDITORLM_SETUP_SIGN_IN,undefined);
  return {events, opened, requests, expire:()=>{now+=900001;},
    advance(ms) {
      now+=ms;
      for (const timer of [...timers]) if (timer.deadline<=now && timers.delete(timer)) timer.callback();
    },
    action:(name, senderFrame=frame)=>ipcMain.emit('editorlm:account-action',{senderFrame},name),
    callback:state=>app.emit('second-instance',{},['editorlm://account/sign-in?state='+state+'&code='+'b'.repeat(43)])};
}

test('fresh setup shows the window and opens a single browser request without an extra click', async () => {
  const view=await screen();
  assert.equal(view.events[0],'visible');
  assert.equal(view.events.at(-1),'browser');
  assert.equal(view.opened.length,1);
  assert.equal(view.requests.length,1);
  const {body}=view.requests[0];
  assert.match(body.state,/^[0-9a-f]{64}$/);
  assert.match(body.challenge,/^[\w-]{43}$/);
  assert.equal(body.callback_uri,'editorlm://account/sign-in');
  view.callback('a'.repeat(64));
  await tick();
  assert.equal(view.requests.length,1);
  view.callback(body.state); view.callback(body.state);
  await tick();
  assert.equal(view.requests.length,2);
  assert.equal(view.requests[1].url,origin+'/api/desktop/redeem');
  assert.equal(createHash('sha256').update(view.requests[1].body.verifier).digest('base64url'),body.challenge);
});

test('no automatic browser on upgrade, manual open, a saved account, a source link or macOS', async () => {
  for(const option of [{hint:'0'}, {hint:''}, {saved:true}, {platform:'darwin'},
      {args:['editorlm://editorlm.editorlm/open-pdf?fixture=1']}]) {
    const view=await screen(option);
    assert.equal(view.opened.length,0);
    assert.equal(view.requests.filter(r=>r.url.endsWith('/start')).length,0);
  }
  const manual=await screen({hint:'0'});
  manual.action('login',{});
  await tick();assert.equal(manual.opened.length,0);
  manual.action('login');manual.action('login');await tick();
  assert.equal(manual.opened.length,1);
});

test('reopening a failed browser preserves the same request until it expires, then creates a fresh one', async () => {
  const view=await screen({failBrowser:true});
  assert.equal(view.events.at(-1),'loginFailed');
  view.action('retry');view.action('retry');await tick();
  assert.equal(view.events.at(-1),'browser');
  assert.equal(view.opened.length,2);
  assert.equal(view.opened[0],view.opened[1]);
  assert.equal(view.requests.length,1);
  view.expire();view.action('login');await tick();
  assert.equal(view.requests.length,2);
  assert.notEqual(view.opened[2],view.opened[1]);
});

test('opening the browser again after a missed return replaces a potentially used link', async () => {
  const view=await screen();
  view.action('login');view.action('login');await tick();
  assert.equal(view.opened.length,2);
  assert.notEqual(view.opened[0],view.opened[1]);
  const [first,second]=view.requests.map(r=>r.body);
  assert.notEqual(first.challenge,second.challenge);
  view.callback(first.state);await tick();
  assert.equal(view.requests.length,2);
  view.callback(second.state);view.callback(second.state);await tick();
  assert.equal(view.requests.length,3);
  assert.equal(view.requests[2].url,origin+'/api/desktop/redeem');
  assert.equal(createHash('sha256').update(view.requests[2].body.verifier).digest('base64url'),second.challenge);
});

test('the operating system can return before it finishes launching the browser', async () => {
  let reject;
  const view=await screen({browser:()=>new Promise((_,fail)=>{reject=fail;})});
  view.callback(view.requests[0].body.state);await tick();
  assert.equal(view.requests.at(-1).url,origin+'/api/desktop/redeem');
  const events=view.events.slice();
  reject(Error('Late launch failure'));await tick();
  assert.deepEqual(view.events,events);
});

test('a valid return during a retry takes priority over opening a second browser', async () => {
  let release;
  const view=await screen({onStart:n=>n===2?new Promise(resolve=>{release=resolve;}):undefined});
  view.action('login');await tick();
  const {state}=view.requests[0].body;
  view.callback(state);release();await tick();
  assert.equal(view.opened.length,1);
  assert.equal(view.requests.at(-1).url,origin+'/api/desktop/redeem');
  assert.equal(view.requests.at(-1).body.state,state);
});

test('an expired or interrupted return offers sign-in again without admitting the user', async () => {
  for(const expired of [true,false]){
    const view=await screen();
    if(expired)view.expire();
    view.callback(view.requests[0].body.state);await tick();
    assert.equal(view.events.at(-1),'loginFailed');
    assert.equal(view.requests.length,expired?1:2);
    view.action('login');await tick();
    assert.equal(view.events.at(-1),'browser');
    assert.notEqual(view.opened[0],view.opened[1]);
    assert.equal(view.requests.filter(r=>r.url.endsWith('/entitlement')).length,0);
  }
});

test('an abandoned login stops waiting and an old deadline never interrupts the replacement window',async()=>{
  const view=await screen();
  view.advance(600000);
  assert.equal(view.events.at(-1),'browser');
  view.action('login'); await tick();
  assert.equal(view.requests.length,2);
  view.advance(300001);
  assert.equal(view.events.at(-1),'browser');
  view.advance(600000);
  assert.equal(view.events.at(-1),'loginFailed');
  for (const request of [...view.requests]) view.callback(request.body.state);
  await tick();
  assert.equal(view.requests.length,2);
  view.action('login'); await tick();
  assert.equal(view.events.at(-1),'browser');
  assert.equal(view.opened.length,3);
});

test('offline, invalid response and unavailable secure storage leave the window open for retry', async () => {
  for(const options of [{offline:true},{invalid:true},{encrypted:false}]) {
    const view=await screen(options);
    assert.equal(view.events.at(-1),'loginFailed');
    assert.equal(view.opened.length,0);
    view.action('retry');await tick();
    assert.equal(view.opened.length,options.offline?1:0);
    if(options.encrypted===false)assert.equal(view.requests.length,0);
  }
});
