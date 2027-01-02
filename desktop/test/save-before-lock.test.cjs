const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { saveBeforeLock } = require('../access/save-before-lock.cjs');

function workbench() {
  const webContents = new EventEmitter();
  webContents.mainFrame = {};
  webContents.send = (channel, id) => {
    assert.equal(channel, 'vscode:editorlmSaveBeforeLock');
    webContents.request = id;
  };
  return {webContents};
}

test('wait for each original workbench and keep buffers alive after cancelled saves', async () => {
  const ipc = new EventEmitter(), first = workbench(), second = workbench();
  const resultChannel = 'vscode:editorlmSavedBeforeLock';
  const reply = (window, saved) => {
    const sender = window.webContents;
    ipc.emit(resultChannel, {sender, senderFrame:sender.mainFrame}, sender.request, saved);
  };
  let attempt = saveBeforeLock(ipc, [first, second]);
  reply(first, true);
  assert.equal(ipc.listenerCount(resultChannel), 1);
  reply(second, false);
  assert.equal(await attempt, false);
  attempt = saveBeforeLock(ipc, [first, second]);
  reply(first, true);
  reply(second, true);
  assert.equal(await attempt, true);
  assert.equal(ipc.listenerCount(resultChannel), 0);
  assert.equal(second.webContents.listenerCount('destroyed'), 0);
  attempt = saveBeforeLock(ipc, [first]);
  first.webContents.emit('destroyed');
  assert.equal(await attempt, false);
});

test('closing the updater stops pending save listeners before any workbench replies', async () => {
  const ipc = new EventEmitter(), first = workbench(), second = workbench(), controller = new AbortController();
  const pending = saveBeforeLock(ipc, [first, second], controller.signal);
  controller.abort();
  const count = ipc.listenerCount('vscode:editorlmSavedBeforeLock');
  // Ensure even a failed assertion does not leave two-minute timers behind.
  first.webContents.emit('destroyed');
  second.webContents.emit('destroyed');
  assert.equal(count, 0);
  assert.equal(await pending, false);
  const alreadyCancelled = workbench();
  const late = saveBeforeLock(ipc, [alreadyCancelled], controller.signal);
  alreadyCancelled.webContents.emit('destroyed');
  assert.equal(await late, false);
  assert.equal(alreadyCancelled.webContents.request, undefined);
});

test('a component restart requires every window, a current offer and a verified local archive', async () => {
  const {restartForComponents} = require('../access/save-before-lock.cjs');
  for (const mode of ['ok','none','declined','cancelled','revoked','changed','new window','closed','damaged','aborted']) {
    const ipcMain = new EventEmitter(), calls = [], controller = new AbortController();
    const make = n => {
      const webContents = Object.assign(new EventEmitter(), {mainFrame:{},send(channel,request,multiple,warning) {
        if (channel === 'vscode:editorlmRestartForComponents') { calls.push([n,request,multiple,warning]); return; }
        assert.equal(channel,'vscode:editorlmSaveBeforeLock');
        setImmediate(() => ipcMain.emit('vscode:editorlmSavedBeforeLock',
          {sender:webContents,senderFrame:webContents.mainFrame},request,mode !== 'declined' || n !== 2));
      }});
      return {id:n,webContents};
    };
    let list = mode === 'none' ? [] : [make(2),make(1)], active = mode !== 'revoked';
    const restartWarning = require('../access/update-text.js').format('es','restartFailed');
    const outcome = restartForComponents({ipcMain, folder:'/old/dir', signal:controller.signal, restartWarning,
      current:()=>active, editors:()=>[...list], verify:async()=>{
        if (mode === 'changed') active = false;
        if (mode === 'new window') list.push(make(3));
        if (mode === 'closed') list.shift();
        if (mode === 'aborted') controller.abort();
        return mode !== 'damaged';
      }});
    if (mode === 'cancelled') controller.abort();
    assert.equal(await outcome,mode==='ok'?'requested':
      mode==='damaged'?'componentInvalid':['revoked','changed','aborted'].includes(mode)?'offerChanged':'saveIncomplete',mode);
    assert.deepEqual(calls,mode === 'ok' ? [[1,'/old/dir',true,restartWarning]] : [],mode);
    assert.equal(ipcMain.listenerCount('vscode:editorlmSavedBeforeLock'),0);
  }
});

test('the native restart keeps the workbench quit veto and drops the old component argument', async () => {
  const source = require('node:fs').readFileSync(require.resolve('../access/workbench-save.js'),'utf8');
  const listeners = new Map(), requests = [], warnings = [];
  const context = {
    EDITORLM_NATIVE_IPC:{on:(name,fn)=>listeners.set(name,fn)},
    nativeHostService:{async relaunch(options){requests.push(JSON.parse(JSON.stringify(options)));}},
    notificationService:{warn:text=>warnings.push(text)}
  };
  require('node:vm').runInNewContext(source+'\nvoid 0',context);
  const restart = listeners.get('vscode:editorlmRestartForComponents');
  await restart({},undefined);
  await restart({},'/old components/א');
  assert.deepEqual(requests,[{},{removeArgs:['--builtin-extensions-dir','/old components/א']}]);
  const path = '/tmp/דוגמה לשני חלונות';
  const uri = {scheme:'file',fsPath:path};
  const args = {_: [path]};
  context.nativeEnvironmentService = {args};
  context.contextService = {getWorkspace:()=>({folders:[{uri}]})};
  await restart({},'/old',true);
  assert.deepEqual(requests.pop(),{removeArgs:['--builtin-extensions-dir','/old',path]});
  await restart({},undefined,false);
  assert.deepEqual(requests.pop(),{});
  args['user-data-dir'] = path;
  await restart({},undefined,true);
  assert.deepEqual(requests.pop(),{});
  delete args['user-data-dir'];
  for (const values of [[path,'notes.md'],['/unrelated'],[]]) {
    args._ = values;
    await restart({},undefined,true);
    assert.deepEqual(requests.pop(),{});
  }
  args._ = [path];
  context.contextService = {getWorkspace:()=>({folders:[],configuration:uri})};
  await restart({},undefined,true);
  assert.deepEqual(requests.pop(),{removeArgs:[path]});
  const windowsFolder = 'C:\\Temp\\Project א';
  uri.fsPath = 'c:\\Temp\\Project א';
  args._ = [windowsFolder];
  await restart({},undefined,true);
  assert.deepEqual(requests.pop(),{removeArgs:[windowsFolder]});
  args._ = [windowsFolder.toLowerCase()];
  await restart({},undefined,true);
  assert.deepEqual(requests.pop(),{});
  uri.fsPath = path;
  args._ = [path];
  uri.scheme = 'vscode-remote';
  await restart({},undefined,true);
  assert.deepEqual(requests.pop(),{});
  context.nativeHostService.relaunch = async()=>{throw Error('request rejected');};
  await restart({},undefined);
  assert.equal(warnings.length,1);
  assert.match(warnings[0],/^Could not restart/);
  for (const lang of require('../access/languages.js').locales) {
    const warning = require('../access/update-text.js').format(lang,'restartFailed');
    await restart({},undefined,false,warning);
    assert.equal(warnings.at(-1),warning);
  }
});

test('one dirty Markdown preview and source save together without discarding genuine failures', async () => {
  const source = require('node:fs').readFileSync(require.resolve('../access/workbench-save.js'),'utf8');
  for (const mode of ['pair','unrelated','other-view','untitled','clean-preview','declined','threw','other-failed','remaining']) {
    const calls = [], replies = [];
    const input = (editorId, path, dirty=true) => ({groupId:1,editor:{
      editorId, resource:{scheme:mode==='untitled'?'untitled':'file',toString:()=>path}, isDirty:()=>dirty
    }});
    const uri = 'file:///folder/notes.md';
    const preview = input(mode==='other-view'?'other':'vscode.markdown.preview.editor',uri,mode!=='clean-preview');
    const text = input('default',mode==='unrelated'?uri+'x':uri);
    const other = input('default',uri+'.txt');
    let handler;
    const options = [];
    const context = {
      EDITORLM_NATIVE_IPC:{
        on(event,call){if(event==='vscode:editorlmSaveBeforeLock')handler=call;},
        send(...args){replies.push(args);}
      },
      editorService:{
        getEditors(){return [preview,other,text];},
        async save(inputs,opts){
          calls.push(inputs.length===1 && inputs[0]===text ? 'text' : 'unexpected');
          options.push(opts);
          if(mode==='threw') throw new Error('Write failed');
          return {success:mode!=='declined'};
        },
        async saveAll(opts){calls.push('all');options.push(opts);return {success:mode!=='other-failed'};}
      },
      workingCopyService:{hasDirty:mode==='remaining'}
    };
    require('node:vm').runInNewContext(source+'\nvoid 0',context);
    await handler({},'request');
    const first = !['unrelated','other-view','untitled','clean-preview'].includes(mode);
    const failed = ['declined','threw'].includes(mode);
    assert.deepEqual(calls,!first?['all']:failed?['text']:['text','all'],mode);
    assert.ok(options.every(o=>o.reason===1 && o.includeUntitled===true));
    assert.deepEqual(replies,[['vscode:editorlmSavedBeforeLock','request',
      !failed && mode!=='other-failed' && mode!=='remaining']],mode);
  }
});
