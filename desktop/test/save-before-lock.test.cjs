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
        on(event,call){assert.equal(event,'vscode:editorlmSaveBeforeLock');handler=call;},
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
