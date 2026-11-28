'use strict';
const {BrowserWindow, ipcMain} = require('electron');
const path = require('node:path');

function showUpdateProgress({version, bytes, unsigned, phase='connecting'}) {
  const abort = new AbortController();
  const window = new BrowserWindow({title:'עדכון EditorLM',width:490,height:330,useContentSize:true,
    minWidth:400,minHeight:290,show:true,autoHideMenuBar:true,
    icon:path.join(__dirname,'account-mark.png'),
    // Code - OSS restricts file: in its default workbench session. Keep this
    // app-owned view isolated, just like the account screen, without sharing cookies.
    webPreferences:{partition:'editorlm-update',preload:path.join(__dirname,'update-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  let state = {version, total:bytes, bytes:0, unsigned, phase};
  const update = value => {
    state = {...state, ...value};
    if (!window.isDestroyed()) {
      const active = ['checking','connecting','downloading','verifying','opening'].includes(state.phase);
      window.setProgressBar(active ? (state.phase === 'downloading' ? state.bytes/state.total : 2) : -1);
      window.webContents.send('editorlm:update-status', state);
    }
  };
  const cancel = event => { if (!window.isDestroyed() && event.senderFrame === window.webContents.mainFrame) window.close(); };
  ipcMain.on('editorlm:update-close', cancel);
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  window.webContents.once('did-finish-load',()=>update({}));
  window.on('closed',()=>{abort.abort();ipcMain.removeListener('editorlm:update-close',cancel);});
  const ready = window.loadFile(path.join(__dirname,'update.html')).catch(error=>{abort.abort(Error('update_window_unavailable'));throw error;});
  return {window,ready,signal:abort.signal,update,close:()=>{if(!window.isDestroyed())window.close();}};
}
module.exports = {showUpdateProgress};
