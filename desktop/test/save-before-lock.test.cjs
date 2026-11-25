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
