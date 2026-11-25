const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('editorlmAccount', {
  act: action => ipcRenderer.send('editorlm:account-action', action),
  status: callback => ipcRenderer.on('editorlm:account-status', (_event, message) => callback(message))
});
