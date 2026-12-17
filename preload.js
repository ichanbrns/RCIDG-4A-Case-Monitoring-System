const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('uploadSources', {
  capture: (id = 'attachments') => {
    const picker = document.getElementById(id);
    if (!(picker instanceof HTMLInputElement) || picker.type !== 'file') return [];
    return ipcRenderer.sendSync('cms:selected-files', Array.from(picker.files, file => file.path));
  }
});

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
