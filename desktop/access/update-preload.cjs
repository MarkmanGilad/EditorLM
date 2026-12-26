const {contextBridge,ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('editorlmUpdate',{
  status:callback=>ipcRenderer.on('editorlm:update-status',(_event,state)=>callback(state)),
  showFile:()=>ipcRenderer.send('editorlm:update-show-file'),
  restart:()=>ipcRenderer.send('editorlm:update-restart'),
  close:()=>ipcRenderer.send('editorlm:update-close')
});
