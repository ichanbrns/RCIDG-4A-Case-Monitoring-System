const { app, BrowserWindow, dialog } = require('electron');
const path = require('path');
let logger;

if (!app || typeof app.whenReady !== 'function') {
  throw new Error(
    'Electron main process APIs are unavailable. Ensure ELECTRON_RUN_AS_NODE is not set and launch using Electron runtime.'
  );
}

let mainWindow;
let autoUpdater;

function setupAutoUpdater() {
  if (autoUpdater) return;

  try {
    // attempt to require electron-updater; guard in case of incompatibility
    ({ autoUpdater } = require('electron-updater'));
  } catch (err) {
    logger.warn('electron-updater is not available or failed to load; auto-update disabled', { error: String(err?.message || err) });
    autoUpdater = null;
    return;
  }

  autoUpdater.on('checking-for-update', () => logger.info('[updater] Checking for update...'));
  autoUpdater.on('update-available', (info) => logger.info('[updater] Update available', { version: info?.version || info }));
  autoUpdater.on('update-not-available', () => logger.info('[updater] No update available.'));
  autoUpdater.on('error', (err) => logger.error('[updater] Error', { error: String(err?.message || err) }));
  autoUpdater.on('download-progress', (p) => {
    logger.info('[updater] Downloading', { percent: Math.round(p.percent || 0) });
    // forward progress to renderer if available
    try { if (mainWindow && mainWindow.webContents) mainWindow.webContents.send('update-download-progress', p); } catch (e) {}
  });
  autoUpdater.on('update-downloaded', async () => {
    try {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'info',
        buttons: ['Install and Restart', 'Later'],
        defaultId: 0,
        cancelId: 1,
        title: 'Update Ready',
        message: 'A new version has been downloaded. Restart now to install it?'
      });
      if (response === 0 && autoUpdater && typeof autoUpdater.quitAndInstall === 'function') {
        autoUpdater.quitAndInstall();
      }
    } catch (e) {
      logger.error('Failed to prompt for update install', { error: String(e?.message || e) });
    }
  });
}

async function createMainWindow() {
  logger = require('./src/logger');
  let serverModule, server, origin;
  try {
    serverModule = require('./server');
    server = await serverModule.startServer(0, '127.0.0.1');
    origin = 'http://127.0.0.1:' + server.address().port;
    closeServerOnQuit(server);
  } catch (error) {
    if (error.code !== 'CMS_STORAGE_BUSY') throw error;
    const login = await require('./src/local-server').existingLogin(error.ownerPid);
    if (!login) throw error;
    origin = new URL(login).origin;
  }

  mainWindow = new BrowserWindow({
    icon: path.join(__dirname, 'public', 'cidg.ico'),
    width: 1280,
    height: 820,
    minWidth: 1024,
    minHeight: 700,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // Only the embedded server can redeem native file tickets.
      preload: server ? path.join(__dirname, 'preload.js') : undefined
    }
  });

  if (server) require('./src/upload-sources').registerSources(mainWindow, origin, require('electron').ipcMain);
  mainWindow.webContents.on('will-prevent-unload', event => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning', message: 'An attachment upload is still in progress.',
      detail: 'The upload is still being prepared. Wait for progress to begin before closing to enable automatic resumption.',
      buttons: ['Keep uploading', 'Leave anyway'], defaultId: 0, cancelId: 0
    });
    if (choice === 1) event.preventDefault();
  });
  if (server) await require('./src/desktop-backup').setupDesktopBackup(mainWindow, serverModule);
  await mainWindow.loadURL(origin + '/login.html');

  if (!app.isPackaged || !require('node:fs').existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return;
  setupAutoUpdater();
  try {
    if (autoUpdater && typeof autoUpdater.checkForUpdatesAndNotify === 'function') {
      // wire simple renderer notifications
      autoUpdater.on('update-available', (info) => {
        try { if (mainWindow && mainWindow.webContents) mainWindow.webContents.send('update-available', info); } catch (e) {}
      });
      autoUpdater.on('update-not-available', () => {
        try { if (mainWindow && mainWindow.webContents) mainWindow.webContents.send('update-not-available'); } catch (e) {}
      });

      autoUpdater.checkForUpdatesAndNotify().catch((err) => logger.error('Auto-update check failed', { error: String(err?.message || err) }));
    } else {
      logger.info('Auto-updater is not enabled for this runtime.');
    }
  } catch (err) {
    logger.error('Auto-update invocation failed', { error: String(err?.message || err) });
  }
}

function closeServerOnQuit(server) {
  // Let a write already in flight finish its checkpoint before closing SQLite.
  app.once('will-quit', event => {
    event.preventDefault();
    server.close();
    const timeout = setTimeout(() => app.quit(), 5000);
    require('./src/upload-batches').drain().then(() => {
      require('./src/db').db.close(() => {
        clearTimeout(timeout);
        setImmediate(() => app.quit());
      });
    });
  });
}

// Configure Chromium before Electron opens its profile or takes its instance lock.
process.env.APPDATA ||= app.getPath('appData');
process.env.SESSION_SECRET ||= require('node:crypto').randomBytes(32).toString('hex');
try {
  const profile = require('./src/storage').prepareDesktopProfile();
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
} catch (error) {
  dialog.showErrorBox('Storage startup error', error.message);
  app.exit(1);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.whenReady().then(createMainWindow).catch((err) => {
    (logger || console).error('Failed to initialize Electron app', { error: String(err?.message || err) });
    dialog.showErrorBox('Startup Error', String(err?.message || err));
    app.quit();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createMainWindow().catch((err) => {
      logger.error('Failed to re-open window', { error: String(err?.message || err) });
    });
  }
});
