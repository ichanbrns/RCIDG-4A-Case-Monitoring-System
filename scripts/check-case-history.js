// Run with Electron. Use only an isolated temporary database and browser profile.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cms-record-test-'));
app.setPath('userData', root);
process.env.CMS_STORAGE_ROOT = root;
process.env.DB_FILE = 'test.db';
process.env.NODE_ENV = 'test';

async function exerciseRecords() {
  const find = selector => document.querySelector(selector);
  const click = selector => find(selector).click();
  async function waitFor(selector) {
    for (let i = 0; i < 100; i++) {
      if (find(selector)) return find(selector);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error('Missing ' + selector + ' ' + find('#formMessage').textContent + ' ' + find('#toast').textContent);
  }
  await waitFor('#casesBody td');
  click('#casesBody td');
  await waitFor('#casePanelOverlay.open');
  find('#control_no').value = ' two ';
  click('#updateCaseBtn');
  await waitFor('#confirmRecord[open]');
  click('#confirmRecordBtn');
  await waitFor('#control_no[aria-invalid]');
  find('#control_no').value = 'ONE';
  find('#subject').value = 'Updated example';
  click('#updateCaseBtn');
  await waitFor('#confirmRecord[open]');
  click('#confirmRecordBtn');
  await waitFor('#casePanelOverlay.hidden');
  click('#casesBody td');
  await waitFor('#casePanelOverlay.open');
  click('#historyBtn');
  await waitFor('#historyDialog[open]');
  if (!find('#historyEntries').textContent.includes('Updated example')) throw Error('History missing edit');
  click('#historyDialog button');
  click('#deleteCaseBtn');
  await waitFor('#confirmRecord[open]');
  click('#confirmRecordBtn');
  await waitFor('#casePanelOverlay.hidden');
  click('[data-view="archiveView"]');
  await waitFor('[data-view-case]');
  click('[data-view-case]');
  await waitFor('#casePanelOverlay.open');
  if (!find('#subject').disabled) throw Error('Archived case is editable');
  click('#restoreBtn');
  await waitFor('#restoreDialog[open]');
  click('#confirmRestore');
  await waitFor('#casePanelOverlay.hidden');
  await waitFor('#casesBody tr:nth-child(2)');
  if (find('[data-view-case]')) throw Error('Case still archived');
}

app.whenReady().then(async () => {
  const server = await require('../src/server').startServer(0);
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  const base = 'http://127.0.0.1:' + server.address().port;
  await win.loadURL(base + '/login.html');
  const post = (route, body) => win.webContents.executeJavaScript(
    'fetch(' + JSON.stringify(route) + ', { method:"POST",headers:{"Content-Type":"application/json"},body:' +
    JSON.stringify(JSON.stringify(body)) + '}).then(response => response.ok)');
  if (!await post('/api/login', { username: 'investigator', password: 'invest123' })) throw Error('Login failed');
  for (const control_no of ['TWO', 'ONE']) {
    if (!await post('/api/cases', { control_no, subject: 'Example', sender: 'Demo',
      priority_level: 'REFERRED', investigator_in_charge: 'Demo', datetime_received: '2026-01-01T12:00',
      nature_of_complaint: 'Example', status: 'On Going Investigation' })) throw Error('Setup failed');
    await new Promise(resolve => setTimeout(resolve, 1050));
  }
  await win.loadURL(base + '/index.html');
  await win.webContents.executeJavaScript('(' + exerciseRecords.toString() + ')()');
  console.log('Desktop duplicate prevention, history, archive and restore passed.');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
