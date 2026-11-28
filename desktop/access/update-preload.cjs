const {contextBridge,ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('editorlmUpdate',{
  status:callback=>ipcRenderer.on('editorlm:update-status',(_event,state)=>callback(state)),
  close:()=>ipcRenderer.send('editorlm:update-close')
});
