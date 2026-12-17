const { app, dialog } = require('electron');
const fs = require('node:fs/promises');
const { env } = require('./config');
const { db } = require('./db');
const { createBackup, prepareRestore, preserveCurrent, installStage, discardStage } = require('./backup');

async function setupDesktopBackup(window, serverModule) {
  let busy = false;
  window.on('close', event => { if (busy) event.preventDefault(); });
  const message = (message, detail, type = 'info') =>
    dialog.showMessageBox(window, { type, message, detail, buttons: ['OK'] });

  async function manual() {
    busy = true;
    let closed = false;
    try {
      const choice = await dialog.showMessageBox(window, {
        message: 'Backup & restore',
        detail: 'Active database: ' + env.dbPath + '\nDaily backups: ' + env.backupDir +
          '\n\nBackups include all accounts, cases, history and uploaded files. Keep a copy on a separate, protected drive.',
        buttons: ['Create backup…', 'Restore…', 'Cancel'], cancelId: 2
      });
      if (choice.response === 2) return;
      const restoring = choice.response === 1;
      const selected = await dialog.showOpenDialog(window, {
        title: restoring ? 'Select the backup folder containing manifest.json' : 'Choose where to save the backup folder',
        defaultPath: env.backupDir, properties: ['openDirectory', 'createDirectory']
      });
      if (selected.canceled) return;
      const folder = selected.filePaths[0];
      if (!restoring) {
        const saved = await createBackup(folder);
        await message('Backup created', saved);
        return;
      }
      const count = await prepareRestore(folder);
      const confirm = await dialog.showMessageBox(window, {
        type: 'warning', message: 'Replace all current records and attachments?',
        detail: folder + '\n\n' + count + ' cases including archived records. Only restore trusted backups. A safety backup will be saved first. The app will restart and require the restored login.',
        buttons: ['Cancel', 'Restore and restart'], cancelId: 0, defaultId: 0
      });
      if (confirm.response !== 1) return discardStage();
      const previous = await preserveCurrent();
      await new Promise((resolve, reject) => db.close(err => err ? reject(err) : resolve()));
      closed = true;
      installStage(previous.rescuePath);
      await message('Restore complete', (previous.warning ? 'Kept raw originals because the safety backup failed: ' +
        previous.warning + '\n' : '') + 'Previous data saved in ' + previous.folder);
    } catch (err) {
      if (!closed) discardStage();
      await message('Backup or restore failed', err.message, 'error');
    } finally {
      busy = false;
      if (closed) {
        app.relaunch();
        app.exit(0);
      }
    }
  }

  serverModule.app.locals.desktopBackup = manual;
  let lastDay;
  async function daily() {
    const date = new Date();
    const day = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    if (day === lastDay) return;
    try {
      await serverModule.withMaintenance(async () => {
        busy = true;
        try {
          await fs.mkdir(env.backupDir, { recursive: true });
          const prefix = 'CMS-daily-' + day + '-';
          const entries = await fs.readdir(env.backupDir, { withFileTypes: true });
          if (!entries.some(entry => entry.isDirectory() && entry.name.startsWith(prefix))) {
            await createBackup(env.backupDir, 'daily-' + day);
          }
          lastDay = day;
        } catch (err) {
          await message('Daily backup failed', err.message + '\nThe app will retry in an hour.', 'warning');
        } finally { busy = false; }
      });
    } catch { /* An active operation has priority. Retry on the next tick. */ }
  }
  await daily();
  const timer = setInterval(daily, 3600000);
  window.once('closed', () => clearInterval(timer));
}

module.exports = { setupDesktopBackup };
