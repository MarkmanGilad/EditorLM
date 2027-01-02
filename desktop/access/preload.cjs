const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('editorlmAccount', {
  locking: callback => ipcRenderer.on('editorlm:account-saving', callback),
  act: action => ipcRenderer.send('editorlm:account-action', action),
  status: callback => ipcRenderer.on('editorlm:account-status', (_event, message, phase, tasks, selective, locale, temporary) =>
    callback(message, phase, tasks, selective, locale, temporary))
});
