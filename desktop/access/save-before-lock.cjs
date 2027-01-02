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

// A renderer reload keeps the original --builtin-extensions-dir. Only the
// workbench may relaunch the application, after every editor accepted Save All.
async function restartForComponents({ipcMain, editors, current, verify, signal, folder, restartWarning}) {
  if (signal.aborted || !current()) return 'offerChanged';
  const windows = editors();
  if (!windows.length || !await saveBeforeLock(ipcMain, windows, signal)) return 'saveIncomplete';
  if (signal.aborted || !current()) return 'offerChanged';
  if (!await verify()) return 'componentInvalid';
  if (signal.aborted || !current()) return 'offerChanged';
  const open = editors();
  if (windows.length !== open.length || open.some(win => !windows.includes(win))) return 'saveIncomplete';
  // Keep Code's normal shutdown, workspace restoration and final close veto.
  // A window opened later via Open Folder has an empty CLI. Let the oldest
  // workbench recognize the original project argument, when present.
  const first = open.reduce((a, b) => b.id < a.id ? b : a);
  first.webContents.send('vscode:editorlmRestartForComponents', folder, open.length > 1, restartWarning);
  return 'requested';
}

module.exports = { saveBeforeLock, restartForComponents };
