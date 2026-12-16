const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('updater', {
  onDownloadProgress: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('update-download-progress', (_event, progress) => cb(progress));
  },
  onUpdateAvailable: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('update-available', (_e, info) => cb(info));
  },
  onUpdateNotAvailable: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('update-not-available', () => cb());
  }
});
