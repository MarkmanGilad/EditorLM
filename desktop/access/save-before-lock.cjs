'use strict';

// Ask each workbench to use its own editor service. No document content or
// paths cross this channel. A slow save or a cancelled dialog keeps buffers alive.
const { randomUUID } = require('node:crypto');
const requestChannel = 'vscode:editorlmSaveBeforeLock';
const resultChannel = 'vscode:editorlmSavedBeforeLock';

function saveBeforeLock(ipcMain, windows, signal) {
  if (signal?.aborted) return Promise.resolve(false);
  return Promise.all(windows.map(win => new Promise(resolve => {
    const contents = win.webContents;
    const id = randomUUID();
    function finish(saved) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onClosed);
      ipcMain.removeListener(resultChannel, onResult);
      contents.removeListener('destroyed', onClosed);
      resolve(saved);
    }
    const onClosed = () => finish(false);
    function onResult(event, request, success) {
      if (event.sender === contents && event.senderFrame === contents.mainFrame && request === id) finish(success === true);
    }
    const timer = setTimeout(() => finish(false), 120000);
    ipcMain.on(resultChannel, onResult);
    contents.once('destroyed', onClosed);
    signal?.addEventListener('abort', onClosed, {once:true});
    try { contents.send(requestChannel, id); } catch { finish(false); }
  }))).then(results => results.every(Boolean));
}

module.exports = { saveBeforeLock };
