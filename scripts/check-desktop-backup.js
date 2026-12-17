// Run with Electron. Dialog choices are simulated, all storage is temporary.
const { app, dialog } = require('electron');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cms-desktop-test-'));
app.setPath('userData', root);
process.env.CMS_STORAGE_ROOT = root;
process.env.BACKUP_DIR = path.join(root, 'backups');
process.env.DB_FILE = 'test.db';
process.env.NODE_ENV = 'test';

app.whenReady().then(async () => {
  const request = require('supertest');
  const server = require('../src/server');
  const { runMigrations } = require('../src/migrations');
  const { run } = require('../src/db');
  const { setupDesktopBackup } = require('../src/desktop-backup');
  const window = new EventEmitter();
  await runMigrations();
  const messages = [];
  const choices = [0, 0, 1, 0, 1, 1, 0];
  const destinations = [root];
  dialog.showMessageBox = async (_, options) => {
    messages.push(options.message);
    return { response: choices.shift() };
  };
  dialog.showOpenDialog = async () => ({ filePaths: [destinations.shift()] });
  await setupDesktopBackup(window, server);
  assert.equal(fs.readdirSync(process.env.BACKUP_DIR).filter(n => n.startsWith('CMS-daily-')).length, 1);
  const agent = request.agent(server.app);
  const action = () => agent.post('/api/desktop-backup').set('X-CMS-Desktop', '1');
  await action().expect(401);
  await agent.post('/api/login').send({ username: 'admin', password: 'admin123' }).expect(200);
  await action().expect(200);
  assert.equal(messages.at(-1), 'Backup created');
  const folder = path.join(root, fs.readdirSync(root).find(n => n.startsWith('CMS-manual-')));
  destinations.push(folder, folder);
  await run("UPDATE users SET full_name='Temporary'");
  await action().expect(200);
  assert.equal(fs.existsSync(path.join(root, '.cms-restore')), false);
  let restarted = false;
  const exit = app.exit.bind(app);
  app.relaunch = () => { restarted = true; };
  app.exit = () => {};
  try {
    await action().expect(200);
    assert.equal(messages.at(-1), 'Restore complete');
    assert.ok(restarted);
    assert.ok(fs.readdirSync(process.env.BACKUP_DIR).some(n => n.startsWith('CMS-before-restore-')));
    window.emit('closed');
    console.log('Desktop backup, cancel, restore and restart request passed.');
  } finally {
    app.exit = exit;
  }
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
