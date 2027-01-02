'use strict';
const {BrowserWindow, ipcMain} = require('electron');
const path = require('node:path');
const {format} = require('./update-text.js');

let activeDownload;
function downloadProgress() {
  return activeDownload?.snapshot();
}
function revealDownload() {
  if (!activeDownload) return false;
  activeDownload.reveal();
  return true;
}

function showUpdateProgress({version, bytes, unsigned, phase='connecting', locale='en'}) {
  // A previous result can be left open for reading. Never make it the
  // parent of a retry or leave a second result window in Alt+Tab.
  activeDownload?.dismissResult();
  const abort = new AbortController();
  // BrowserWindow.close() can complete after this call returns. The focused
  // window may still be the result that is about to be destroyed, taking
  // its child with it. Attach to a workbench only, even on a fast retry.
  const isEditor = win => win && !win.isDestroyed() && /\/workbench\.html(?:[?#]|$)/.test(win.webContents.getURL());
  const focused = BrowserWindow.getFocusedWindow?.();
  const parent = isEditor(focused) ? focused : BrowserWindow.getAllWindows?.().find(isEditor);
  const window = new BrowserWindow({title:format(locale,'title'),width:490,height:330,useContentSize:true,
    ...(parent ? {parent} : {}),
    minWidth:400,minHeight:290,show:true,autoHideMenuBar:true,
    icon:path.join(__dirname,'account-mark.png'),
    // Code - OSS restricts file: in its default workbench session. Keep this
    // app-owned view isolated, just like the account screen, without sharing cookies.
    webPreferences:{partition:'editorlm-update',preload:path.join(__dirname,'update-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  let state = {version, total:bytes, bytes:0, unsigned, phase, locale};
  let revealFile, restartAction;
  // Only the explicit Download action creates this window. Keep the consent
  // prompt over its owner and give the desktop back to native dialogs before
  // Save All, the Windows security check and the installer. Never poll focus.
  const windows = process.platform === 'win32';
  let handedOff = false;
  function updateOrder() {
    if (!windows || window.isDestroyed()) return;
    const onTop = !window.isMinimized() && !handedOff;
    if (window.isAlwaysOnTop() !== onTop) window.setAlwaysOnTop(onTop);
  }
  if (windows) {
    window.on('minimize', updateOrder);
    window.on('restore', updateOrder);
    updateOrder();
  }
  const close = () => { if (!window.isDestroyed()) window.close(); };
  const active = {
    dismissResult: () => { if (state.finished) close(); },
    snapshot: () => state.finished ? undefined : ({phase:state.phase, ...(state.phase === 'downloading' && state.total > 0 ?
      {percent:Math.min(100, Math.floor(state.bytes * 100 / state.total))} : {})}),
    reveal: () => {
      if (window.isDestroyed()) return;
      if (window.isMinimized?.()) window.restore();
      window.show?.();
      window.focus?.();
    },
  };
  activeDownload = active;
  const update = value => {
    if (state.finished || abort.signal.aborted) return;
    // Restore once after confirmation, before a save dialog or Windows prompt can appear.
    const revealAfterConfirmation = value.phase === 'saving' && state.phase !== 'saving';
    state = {...state, ...value};
    if (['saving','opening','waitingWindows'].includes(state.phase)) handedOff = true;
    else if (state.finished && restartAction) handedOff = false;
    if (!window.isDestroyed()) {
      updateOrder();
      const inProgress = ['checking','connecting','retrying','downloading','saving','verifying','opening','waitingWindows'].includes(state.phase);
      window.setProgressBar(inProgress ? (state.phase === 'downloading' ? state.bytes/state.total : 2) : -1);
      window.webContents.send('editorlm:update-status', state);
      if (revealAfterConfirmation) active.reveal();
    }
  };
  const finish = (phase, showFile, restart) => {
    if (state.finished || abort.signal.aborted) return;
    revealFile = showFile;
    restartAction = restart;
    update({phase, finished:true, canReveal:!!showFile, canRestart:!!restart});
    if (restart && !window.isMinimized?.()) active.reveal();
  };
  const owns = event => !window.isDestroyed() && activeDownload === active &&
    event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
  const cancel = event => { if (owns(event)) close(); };
  const reveal = event => {
    if (owns(event) && state.finished && revealFile) {
      revealFile();
      close();
    }
  };
  const restart = async event => {
    if (!owns(event) || !state.finished || !restartAction || abort.signal.aborted) return;
    const request = restartAction;
    restartAction = undefined;
    state.finished = false;
    update({phase:'saving', canRestart:false, component:true});
    try {
      const result = await request();
      if (abort.signal.aborted) return;
      if (result === 'requested') close();
      else finish(result, undefined, result === 'saveIncomplete' ? request : undefined);
    } catch { finish('restartFailed'); }
  };
  ipcMain.on('editorlm:update-restart', restart);
  ipcMain.on('editorlm:update-show-file', reveal);
  ipcMain.on('editorlm:update-close', cancel);
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  window.webContents.once('did-finish-load',()=>{
    update({});
    if (!window.isDestroyed() && !window.isMinimized?.() && !handedOff) active.reveal();
  });
  window.on('closed',()=>{
    if (activeDownload === active) activeDownload = undefined;
    abort.abort();
    ipcMain.removeListener('editorlm:update-restart',restart);
    ipcMain.removeListener('editorlm:update-close',cancel);
    ipcMain.removeListener('editorlm:update-show-file',reveal);
  });
  const ready = window.loadFile(path.join(__dirname,'update.html')).catch(error=>{abort.abort(Error('update_window_unavailable'));throw error;});
  return {window,ready,signal:abort.signal,update,finish,close};
}
module.exports = {showUpdateProgress,downloadProgress,revealDownload};
