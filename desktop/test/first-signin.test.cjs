'use strict';
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {runInNewContext} = require('node:vm');

const gate = fs.readFileSync(path.join(__dirname, '../access/gate.cjs'), 'utf8');
const {format} = require('../access/account-text.js');
const {locales} = require('../access/languages.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
const origin = 'https://test.invalid';

test('startup distinguishes download, retry, verification and counted component files in the existing screen',()=>{
  const step = runInNewContext(gate.slice(gate.indexOf('function componentStep('),gate.indexOf('const diagnostics =')) + '\ncomponentStep');
  const report = state => format('he',step(state));
  assert.match(report({phase:'downloading',bytes:37,total:148}),/25%/);
  assert.match(report({phase:'retrying'}),/מנסים שוב/);
  assert.match(report({phase:'verifying'}),/בודקים/);
  assert.match(report({phase:'verified'}),/מכינים/);
  assert.match(report({phase:'applying',done:103,total:781}),/103 מתוך 781/);
  assert.doesNotMatch(report({phase:'downloading'}),/NaN|undefined|%/);
});

test('startup shows selected Codex ready only after the requested foreground audio dependency', () => {
  const section = gate.slice(gate.indexOf('function preparationStep('), gate.indexOf('const diagnostics ='));
  const create = runInNewContext(section + '\npreparationProgress');
  const codex = 'openai.chatgpt', audio = 'openai.codex-audio';
  function fixture(selected = [codex]) {
    const tasks = [], messages = [];
    const progress = create(selected, (name,state,detail,...rest) => tasks.push([name,state,format('he',detail),...rest]),
      token => messages.push(format('he',token)));
    return {...progress, tasks, messages};
  }
  const retry = fixture();
  retry.report('Codex', 'ready');
  assert.deepEqual(retry.tasks, [], 'do not announce success before the audio check, which may fail');
  retry.planned([audio]);
  retry.report('Codex Audio', 'downloading', 99, 100);
  retry.report('Codex Audio', 'retrying', 99, 100);
  assert.deepEqual(retry.tasks, [['Codex', 'run', 'רכיב הקול']]);
  assert.ok(retry.messages.every(text => !/מוכן|%/.test(text)));
  retry.report('Codex Audio', 'ready');
  assert.deepEqual(retry.tasks.at(-1), ['Codex', 'done', 'מותקן']);

  const manifest = fixture();
  manifest.planned([codex]);
  manifest.report('Codex Audio', 'required');
  manifest.report('Codex', 'ready');
  assert.deepEqual(manifest.tasks, [['Codex', 'run', 'רכיב הקול']]);
  manifest.report('Codex Audio', 'ready');
  assert.deepEqual(manifest.tasks.at(-1), ['Codex', 'done', 'מותקן']);

  const concurrent = fixture();
  concurrent.planned([codex, audio]);
  concurrent.report('Codex', 'downloading', 43, 100);
  concurrent.report('Codex Audio', 'extracting', 25, 99);
  concurrent.report('Codex Audio', 'ready');
  assert.equal(concurrent.tasks.length, 1);
  assert.equal(concurrent.tasks[0][3], 43);
  concurrent.report('Codex', 'ready');
  assert.deepEqual(concurrent.tasks.at(-1), ['Codex', 'done', 'מותקן']);

  for (const cached of [false, true]) {
    const next = fixture();
    next.report('Codex', 'ready');
    if (cached) next.report('Codex Audio', 'ready');
    next.planned([]);
    assert.deepEqual(next.tasks, [['Codex', 'done', 'מותקן']], 'no wait for absent or previously installed audio');
  }
  const other = fixture(['anthropic.claude-code']);
  other.report('Claude Code', 'ready');
  assert.deepEqual(other.tasks, [['Claude Code', 'done', 'מותקן']]);
  const background = fixture(null);
  background.report('Codex', 'ready');
  assert.deepEqual(background.tasks, [['Codex', 'done', 'מותקן']]);
});

function closingFixture(platform = 'windows', hostFirst = false) {
  const start = gate.indexOf('      if (screen) {', gate.indexOf('await prepareDesktopMcp('));
  const end = gate.indexOf("      app.removeListener('open-url'", start);
  assert.ok(start > 0 && end > start);
  const app = new EventEmitter();
  const open = new Set();
  const state = {screen:{}, platform, app, preparingWorkspace:true, lastPreparingEditorClosed:false, setImmediate, clearImmediate,
    BrowserWindow:{getAllWindows:() => [...open]}, reviewingTrust:false, workbenchReady:false, workspacePresented:false};
  let quits = 0, exited = false;
  app.quit = () => {
    quits++;
    const request = {preventDefault() { this.prevented = true; }};
    app.emit('before-quit', request);
    if (request.prevented) return;
    app.emit('will-quit', request);
    if (!request.prevented) exited = true;
  };
  const host = () => app.quit();
  if (hostFirst) app.on('window-all-closed', host);
  runInNewContext(gate.slice(start, end), state);
  return {app, state, open, host, quits:() => quits, exited:() => exited};
}

test('closing the last Windows editor releases the process after account handoff without a host handler', async () => {
  const windows = closingFixture();
  windows.app.emit('window-all-closed');
  await tick();
  assert.equal(windows.quits(), 0, 'the account-to-workbench gap must stay alive');
  windows.state.workbenchReady = true;
  windows.app.emit('window-all-closed');
  await tick();
  assert.equal(windows.quits(), 0, 'activation alone must not interrupt workspace preparation');
  windows.state.preparingWorkspace = false;
  windows.app.emit('window-all-closed');
  await tick();
  assert.equal(windows.quits(), 1, 'closing the final ready editor must exit');
  const early = closingFixture();
  const ready = gate.indexOf("record('workspace_ready');");
  const restored = gate.indexOf('restoreWindows();', ready);
  assert.ok(ready > 0 && restored > ready);
  runInNewContext(gate.slice(ready, restored), Object.assign(early.state,
    {record() {}, clearTimeout() {}, preparationTimer:undefined, slowTimer:undefined, macStartup:false}));
  early.app.emit('window-all-closed');
  await tick();
  assert.equal(early.quits(), 1, 'a visible editor can close before component confirmation completes');
  const prompt = closingFixture();
  prompt.state.reviewingTrust = true;
  prompt.app.emit('window-all-closed');
  await tick();
  assert.equal(prompt.quits(), 1, 'closing the last trust-prompt editor must exit');
  const interrupted = closingFixture();
  interrupted.state.lastPreparingEditorClosed = true;
  interrupted.app.emit('window-all-closed');
  await tick();
  assert.equal(interrupted.quits(), 1, 'the last actual editor closed during setup');
  const mac = closingFixture('macos');
  mac.state.preparingWorkspace = false;
  mac.state.workbenchReady = true;
  mac.app.emit('window-all-closed');
  await tick();
  assert.equal(mac.quits(), 0, 'Mac window-close behavior stays with the host');
});

test('the workbench can finish its asynchronous storage shutdown before the final quit', async () => {
  for (const hostFirst of [true, false]) {
    for (const step of ['trust', 'visible', 'ready', 'setup']) {
      const trial = closingFixture('windows', hostFirst);
      const {app, state, host} = trial;
      state.lastPreparingEditorClosed = step === 'setup';
      state.reviewingTrust = step === 'trust';
      state.preparingWorkspace = state.reviewingTrust || state.lastPreparingEditorClosed;
      state.workspacePresented = !state.preparingWorkspace;
      state.workbenchReady = step === 'ready';
      // VSCodium's will-quit handler consumes one event, waits for the DB,
      // unregisters its listener and only then calls quit a second time.
      let finishSaving;
      const storage = new Promise(resolve => { finishSaving = resolve; });
      if (!hostFirst) app.on('window-all-closed', host);
      app.once('will-quit', event => {
        event.preventDefault();
        storage.then(() => { app.removeListener('window-all-closed', host); app.quit(); });
      });
      app.emit('window-all-closed');
      await tick();
      await tick();
      assert.equal(trial.quits(), 1, step);
      assert.equal(trial.exited(), false, 'the one-time storage guard must not be bypassed');
      finishSaving();
      await tick();
      assert.equal(trial.exited(), true);
      assert.equal(trial.quits(), 2);
    }
  }
});

test('the Windows fallback respects a quit veto, a new window and duplicate close notifications', async () => {
  const trial = closingFixture();
  const {app, state, host, open} = trial;
  state.preparingWorkspace = false;
  state.workspacePresented = true;
  app.once('window-all-closed', host);
  app.once('before-quit', e => e.preventDefault());
  app.emit('window-all-closed');
  await tick();
  assert.equal(trial.quits(), 1);
  assert.equal(trial.exited(), false);
  app.emit('window-all-closed');
  open.add({});
  await tick();
  assert.equal(trial.quits(), 1, 'a newly opened editor must not close');
  open.clear();
  app.emit('window-all-closed');
  app.emit('window-all-closed');
  await tick();
  assert.equal(trial.quits(), 2);
  assert.equal(trial.exited(), true);
});

test('Windows setup defers to the last-window handler when its last editor already closed', () => {
  const start = gate.indexOf("screen.on('closed'");
  const end = gate.indexOf('    screen.show();', start);
  assert.ok(start > 0 && end > start);
  for (const [platform, admitted, reviewingTrust, preparingWorkspace, closing, expected, lastPreparingEditorClosed=false] of [
    ['windows', true, false, true, false, 0, true],
    ['windows', true, true, true, false, 0],
    ['windows', false, false, false, false, 1],
    ['windows', true, false, true, false, 1],
    ['windows', true, false, false, false, 0],
    ['windows', true, false, true, true, 0],
    ['macos', true, true, true, false, 1]
  ]) {
    let quits = 0;
    const state = {screen:new EventEmitter(), app:{quit() { quits++; }}, platform,
      admitted, reviewingTrust, preparingWorkspace, closing, lastPreparingEditorClosed};
    runInNewContext(gate.slice(start, end), state);
    state.screen.emit('closed');
    assert.equal(state.screen, undefined);
    assert.equal(quits, expected);
  }
});

test('closing the last Windows editor dismisses its visible progress or hidden setup', () => {
  const fixture = (extra = {}) => {
    const app = new EventEmitter(), windows = new Set(), hidden = new Set();
    const screen = {destroy() { windows.delete(screen); }, isDestroyed: () => !windows.has(screen)};
    windows.add(screen);
    const state = {app, hidden, screen, BrowserWindow: {getAllWindows: () => [...windows]},
      lastPreparingEditorClosed:false, clearTimeout(){state.timerCleared=true;}, preparationTimer:{},
      admitted:true, preparingWorkspace:true, reviewingTrust:true, closing:false, platform:'windows', ...extra};
    const start = gate.indexOf("app.on('browser-window-created'");
    runInNewContext(gate.slice(start, gate.indexOf("app.once('will-quit'", start)), state);
    function open(url = 'vscode-file://vscode-app/out/vs/code/electron-browser/workbench/workbench.html#startup') {
      let disposed = Boolean(extra.disposed);
      const webContents = Object.assign(new EventEmitter(), {
        isDestroyed:() => disposed, getURL:() => { assert.ok(!disposed); return url; }
      });
      const win = Object.assign(new EventEmitter(), {webContents, isDestroyed:() => !windows.has(win)});
      windows.add(win); hidden.add(win); app.emit('browser-window-created', {}, win);
      return {
        load(next = url) { url = next; webContents.emit('did-finish-load'); },
        request:() => win.emit('close'),
        dispose() { disposed = true; },
        finish() { disposed = true; windows.delete(win); win.emit('closed'); }
      };
    }
    return {screen, hidden, open, state};
  };
  const {screen, hidden, open} = fixture();
  const first = open(), second = open();
  first.request(); first.finish();
  assert.equal(screen.isDestroyed(), false, 'another project is open');
  second.request();
  assert.equal(screen.isDestroyed(), false, 'a save prompt can still cancel closing');
  second.finish();
  assert.equal(screen.isDestroyed(), true);
  assert.equal(hidden.size, 0);
  // Real renderer exits may never emit "close". The workbench usually
  // loads before the native folder prompt appears.
  const exit = fixture({reviewingTrust:false});
  const left = exit.open(), right = exit.open();
  left.load(); right.load();
  exit.state.reviewingTrust = true;
  left.finish();
  assert.equal(exit.screen.isDestroyed(), false, 'a second project is still open');
  right.finish();
  assert.equal(exit.screen.isDestroyed(), true, 'last renderer closed without a close event');
  assert.equal(exit.hidden.size, 0);

  const veto = fixture(), editor = veto.open();
  editor.load(); editor.request();
  assert.equal(veto.screen.isDestroyed(), false);
  editor.load('file:///account.html'); editor.finish();
  assert.equal(veto.screen.isDestroyed(), false, 'updated identity after navigation');

  const tearingDown = fixture(), disposed = tearingDown.open();
  disposed.load(); disposed.dispose(); disposed.request(); disposed.finish();
  assert.equal(tearingDown.screen.isDestroyed(), true, 'URL no longer available on close');

  for (const workbenchReady of [false,true]) {
    const preparing = fixture({reviewingTrust:false,workbenchReady});
    const primary = preparing.open(), other = preparing.open();
    primary.load(); other.load(); primary.finish();
    assert.equal(preparing.state.lastPreparingEditorClosed, false);
    assert.equal(preparing.screen.isDestroyed(), false);
    other.request();
    assert.equal(preparing.screen.isDestroyed(), false, 'save veto remains possible');
    other.finish();
    assert.equal(preparing.state.lastPreparingEditorClosed, true);
    assert.equal(preparing.state.timerCleared, true);
    assert.equal(preparing.screen.isDestroyed(), true);
  }

  for (const overrides of [{closing:true}, {preparingWorkspace:false},
    {platform:'macos'}, {admitted:false}, {utility:true}, {disposed:true}]) {
    const other = fixture(overrides);
    const win = other.open(overrides.utility ? 'file:///account.html' : undefined);
    win.request(); win.finish();
    assert.equal(other.screen.isDestroyed(), false, JSON.stringify(overrides));
  }
});

// Run the actual account controller with no network, disk, browser or real identity.
async function screen({hint='1', updated, focused=false, platform='win32', args=[], saved=false, offline=false,
                       invalid=false, failBrowser=false, encrypted=true, browser, onStart, packaged=false,
                       preferred=[], savedLocale, readOnly=false}={}) {
  const app = Object.assign(new EventEmitter(), {
    getPreferredSystemLanguages:()=>preferred,
    getPath:()=>'/fixture', requestSingleInstanceLock:()=>true, setAsDefaultProtocolClient() {},
  });
  const ipcMain = new EventEmitter(), frame = {}, events=[], opened=[], requests=[], messages=[];
  const proc = {platform, argv:args, env:{EDITORLM_SETUP_SIGN_IN:hint, EDITORLM_SETUP_UPDATED:updated,
    EDITORLM_DESKTOP_DISPLAY_CHOICE:'he'}}; // A stale inherited value must never supply the choice.
  const choices=[], selections=[], displayed=[], preferences=[];
  const safeStorage = {isEncryptionAvailable:()=>encrypted, encryptString:value=>{
    const {firstAgent,agentSelection}=JSON.parse(value);
    selections.push({firstAgent,agentSelection});return 'fixture';
  }, decryptString:()=>JSON.stringify({tokenEnd:Date.now()+120000})};
  const shell = {openExternal: async url => {
    opened.push(url);
    if (failBrowser && opened.length === 1) throw new Error('No handler');
    return browser?.(url);
  }};
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {mainFrame:frame, setWindowOpenHandler(){},
      send:(_name,text,phase,_tasks,choose,locale,temporary)=>{
        events.push(phase); messages.push(text); choices.push(choose); displayed.push({locale,temporary});
      }});
    show() { events.push('visible'); }
    focus() { events.push('focus'); }
    isFocused() { return focused; }
    isMinimized() { return !!this.minimized; }
    isAlwaysOnTop() { return !!this.pinned; }
    setAlwaysOnTop(pin) { this.pinned = pin; events.push('pinned:'+pin); }
    moveTop() { events.push('moveTop'); }
    flashFrame(state) { events.push('flash:'+state); }
    isDestroyed() {return false;}
    async loadFile() {this.webContents.emit('did-finish-load');}
  }
  const modules = {
    electron: {app, BrowserWindow, safeStorage, shell, ipcMain, powerMonitor:new EventEmitter()},
    './entry-locale.cjs':require('../access/entry-locale.cjs'),
    './languages.js':require('../access/languages.js'),
    './account-text.js':require('../access/account-text.js'),
    './update-text.js':require('../access/update-text.js'),
    './deployment.json':{origin}, './lease.cjs':{leaseExpiry:()=>0},
    './agent-selection.cjs':require('../access/agent-selection.cjs'),
    './diagnostics.cjs':{diagnosticAction:()=>()=>{}},
    './inherited-git-config.cjs':{clearIncompleteGitConfig(){}},
    './macos-update.cjs':{installing:()=>false,takeFailure:()=>false},
    './startup-timing.cjs':{startupTiming:()=>({mark(){}})},
    'node:fs':{existsSync:name=>(packaged && name.endsWith('product-version.json')) || (saved && name.endsWith('desktop-account.bin')),
      mkdirSync(){}, renameSync(){}, openSync(name){return name;},closeSync(){},unlinkSync(){},
      writeFileSync(name,data){
        if (name.includes('opening-language')) {
          if (readOnly) throw Error('read-only');
          preferences.push(data);
        }
      },
      lstatSync(name){
        assert.equal(path.basename(name),'opening-language');
        return {isFile:()=>true,size:savedLocale?.length};
      },
      readFileSync:name=>{
        if (name.endsWith('opening-language')) return savedLocale;
        if(packaged && name.endsWith('product-version.json'))return '{"version":"1.0.0"}';
        if(!saved)throw Error('No account');
        return 'fixture';
      }},
  };
  const fakeFetch = async (url,options) => {
    const body=JSON.parse(options.body);
    requests.push({url,body});
    if(offline && requests.length===1)throw Error('offline');
    if(packaged && url.endsWith('/redeem'))return {ok:true,json:async()=>({userId:'fixture',accessToken:'local',refreshToken:'local',expiresIn:1200})};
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
  runInNewContext(gate, {module, __dirname, process:proc, fetch:fakeFetch, URL, AbortSignal, AbortController,
    Date:{now:()=>now}, clearTimeout:timer=>timers.delete(timer), setTimeout:schedule,
    require:id=>modules[id]??(id.startsWith('node:')?require(id):{})});
  let rejection;
  void module.exports.unlock().catch(error=>{rejection=error;});
  await tick();
  if(rejection)throw rejection;
  assert.equal(proc.env.EDITORLM_SETUP_SIGN_IN,undefined);
  assert.equal(proc.env.EDITORLM_SETUP_UPDATED,undefined);
  return {events, messages, opened, requests, choices, selections, displayed, preferences,
    choice:()=>proc.env.EDITORLM_DESKTOP_DISPLAY_CHOICE,
    hint:()=>proc.env.EDITORLM_DESKTOP_LOCALE, expire:()=>{now+=900001;},
    advance(ms) {
      now+=ms;
      for (const timer of [...timers]) if (timer.deadline<=now && timers.delete(timer)) timer.callback();
    },
    action:(name, senderFrame=frame)=>ipcMain.emit('editorlm:account-action',{senderFrame},name),
    callback:state=>app.emit('second-instance',{},['editorlm://account/sign-in?state='+state+'&code='+'b'.repeat(43)])};
}

test('the packaged Mac and Windows account form saves the exact nonempty choices on sign-in', async ()=>{
  const codex='openai.chatgpt', claude='anthropic.claude-code', copilot='github.copilot-chat';
  for(const platform of ['darwin','win32'])
    for(const ids of [[codex],[claude],[copilot],[codex,claude],[codex,copilot],[claude,copilot],[codex,claude,copilot]]) {
    const view=await screen({platform,hint:'0',packaged:true});
    assert.equal(view.choices.at(-1),true);
    if(ids[0]!==codex || ids.length>1)view.action('agents:'+ids.join(','));
    for(const invalid of ['first:'+claude,'agents:','agents:openai.codex-audio','agents:'+codex+','+codex])view.action(invalid);
    view.action('agents:'+claude,{});
    view.action('login'); await tick();
    view.action('agents:'+claude);
    view.callback(view.requests[0].body.state); await tick();
    assert.deepEqual(view.selections,[{firstAgent:ids[0],agentSelection:ids.join(',')}]);
  }
  assert.equal((await screen({platform:'darwin',hint:'0'})).choices.at(-1),false);
});

test('the post-update window requests attention once and never authorizes sign-in', async () => {
  for (const [params, expected] of [
    [{updated:'1'},['focus','moveTop','flash:true']],
    [{updated:'1',focused:true},['focus']],
    [{updated:'1',platform:'darwin'},[]],
    [{updated:'0'},[]],
    [{},[]],
  ]) {
    const view=await screen({hint:'0',...params});
    assert.equal(view.events[0],'visible');
    assert.deepEqual(view.events.filter(e=>['focus','moveTop','flash:true'].includes(e)),expected);
    assert.equal(view.opened.length,0);
    assert.equal(view.requests.length,0);
  }
});

test('only a Windows setup handoff can pin preparation and it gives way to browser sign-in', async () => {
  const pinned = view => view.events.filter(e=>e.startsWith('pinned:'));
  const reinstall=await screen({hint:'0',updated:'1',saved:true});
  assert.deepEqual(pinned(reinstall),['pinned:true','pinned:false'],'a failed account check hands control back');
  assert.deepEqual(pinned(await screen({hint:'0',saved:true})),[]);
  assert.deepEqual(pinned(await screen({platform:'darwin',updated:'1',saved:true})),[]);
  const fresh=await screen();
  assert.deepEqual(pinned(fresh),[]);
  fresh.callback(fresh.requests[0].body.state);
  await tick();
  assert.deepEqual(pinned(fresh),['pinned:true','pinned:false']);
});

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

test('the native wait screen identifies the matching browser window without displaying any login proof', async () => {
  const view=await screen();
  for (const attempt of [0,1]) {
    if (attempt) {view.action('login'); await tick();}
    const {state,challenge}=view.requests[attempt].body;
    const message=view.messages.at(-1);
    assert.equal(view.events.at(-1),'browser');
    assert.ok(message.includes('\u2066'+state.slice(0,8).toUpperCase()+'\u2069'));
    assert.ok(!message.toLowerCase().includes(state.slice(0,9)));
    assert.ok(!message.includes(challenge) && !message.includes(view.opened[attempt]));
  }
  view.advance(900001);
  assert.equal(view.events.at(-1),'loginFailed');
  assert.doesNotMatch(view.messages.at(-1), /[A-F0-9]{8}/);
});

test('no automatic browser on upgrade, manual open, a saved account, a source link or macOS', async () => {
  for(const option of [{hint:'0'}, {hint:''}, {saved:true}, {platform:'darwin'},
      {args:['editorlm://editorlm.editorlm/open-pdf?fixture=1']},
      {args:['editorlm://editorlm.editorlm/open-slide?fixture=1']}]) {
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

test('only a saved choice overrides English, even on a Hebrew, Arabic, French or Spanish desktop', async () => {
  for (const [preferred,savedLocale,expected] of [
    [['he-IL'],undefined,'en'], [['ar-EG'],undefined,'en'], [['es-MX'],undefined,'en'],
    [['it-IT','fr-CA','ar-EG'],undefined,'en'], [['ar-EG','es-MX'],'es','es'],
    [['de-DE','iw-IL'],'xx','en'], [['xx','bad-tag-1'],undefined,'en'],
    [['fr-CH'],'joined-value','en'], [[],undefined,'en'], ...locales.map(code=>[['he-IL'],code,code])
  ]) {
    const view=await screen({hint:'0',preferred,savedLocale});
    assert.equal(view.hint(),expected);
    assert.equal(view.choice(),locales.includes(savedLocale) ? savedLocale : undefined);
    assert.deepEqual(view.displayed,[{locale:expected,temporary:false}]);
    assert.equal(view.messages[0],format(expected,'welcome'));
    assert.deepEqual(view.preferences,[]);
    assert.deepEqual(view.requests,[]);
  }
});

test('sign-in and account share only an explicit display choice and leave the account protocol unchanged', async () => {
  for (const savedLocale of [undefined,'xx',...locales]) {
    const view=await screen({savedLocale,preferred:['ar-EG']});
    const suffix=locales.includes(savedLocale) ? '#ui_lang='+savedLocale : '';
    assert.equal(view.requests.length,1);
    const {url,body}=view.requests[0];
    assert.equal(url,origin+'/api/desktop/start');
    assert.deepEqual(Object.keys(body).sort(),['callback_uri','challenge','locale','state']);
    assert.equal(body.locale,'en');
    assert.equal(body.callback_uri,'editorlm://account/sign-in');
    assert.deepEqual(view.opened,[origin+'/auth/connect?state='+body.state+suffix]);
    view.action('account'); await tick();
    assert.equal(view.opened[1],origin+'/account'+suffix);
    assert.equal(view.requests.length,1);
    assert.deepEqual(view.preferences,[]);
  }
});

test('a retry reads the latest choice without replacing the saved browser request',async()=>{
  const view=await screen({failBrowser:true,readOnly:true});
  const url=view.opened[0];
  assert.equal(new URL(url).hash,'');
  view.action('locale:ar');
  assert.equal(view.choice(),'ar');
  view.action('retry'); await tick();
  assert.equal(view.opened[1],url+'#ui_lang=ar');
  view.action('locale:en');
  assert.equal(view.choice(),'en');
  view.action('account'); await tick();
  assert.equal(view.opened[2],origin+'/account#ui_lang=en');
  assert.equal(view.requests.length,1);
  assert.deepEqual(view.preferences,[]);
});

test('only this account frame can choose a language, without login, permission or agent side effects', async () => {
  for (const platform of ['darwin','win32']) {
    const view=await screen({platform,hint:'0',preferred:['he-IL'],savedLocale:'fr',packaged:true});
    view.action('agents:anthropic.claude-code');
    view.action('locale:he',{});
    for (const invalid of ['locale:','locale:ar-LB','locale:__proto__','locale:ar,he','locale:he\n','locale:EN'])
      view.action(invalid);
    assert.equal(view.hint(),'fr');
    assert.deepEqual(view.preferences,[]);
    for (const locale of locales) {
      view.action('locale:'+locale);
      assert.equal(view.hint(),locale);
      assert.equal(view.messages.at(-1),format(locale,'welcome'));
    }
    assert.deepEqual(view.preferences,locales);
    assert.deepEqual(view.requests,[]);
    assert.deepEqual(view.opened,[]);
    assert.deepEqual(view.selections,[]);
    view.action('login'); await tick();
    assert.equal(view.requests[0].body.locale,'en');
    const {state}=view.requests[0].body;
    for (const locale of locales) {
      view.action('locale:'+locale);
      assert.equal(view.events.at(-1),'browser');
      assert.equal(view.messages.at(-1),format(locale,{key:'verifyWindow',window:state.slice(0,8).toUpperCase()}));
      assert.equal(view.requests.length,1);
      assert.equal(view.opened.length,1);
    }
    view.callback(state); await tick();
    assert.deepEqual(view.selections,[{firstAgent:'anthropic.claude-code',agentSelection:'anthropic.claude-code'}]);
    assert.equal(view.requests.filter(r=>r.url.endsWith('/redeem')).length,1);
  }
});

test('a read-only profile warns without preventing a language change or authorizing an action',async()=>{
  const view=await screen({hint:'0',savedLocale:'en',readOnly:true});
  view.action('locale:ar');
  assert.deepEqual(view.displayed.at(-1),{locale:'ar',temporary:true});
  assert.equal(view.messages.at(-1),format('ar','welcome'));
  assert.deepEqual(view.preferences,[]);
  assert.deepEqual(view.requests,[]);
});
