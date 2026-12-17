// Run with Electron. Synthetic data is confined to a temporary storage root.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-upload-test-'));
app.setPath('userData', root);
process.env.CMS_STORAGE_ROOT = root;
process.env.DB_FILE = 'test.db';
process.env.NODE_ENV = 'test';

const fileCount = process.argv.includes('--multi') ? 32 : 1;
async function exercise(count) {
  const find = selector => document.querySelector(selector);
  const click = selector => find(selector).click();
  async function waitFor(check, message) {
    for (let i = 0; i < 300; i++) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error(message + ' ' + find('#formMessage').textContent + ' ' + find('#uploadError').textContent);
  }
  await waitFor(() => find('#casesBody td'), 'No test record');
  click('#casesBody td');
  await waitFor(() => find('#casePanelOverlay.open'), 'Record did not open');

  const chunk = new Blob([new Uint8Array(4 * 1024 ** 2).fill(37)]);
  const selection = Array.from({ length: count }, (_, i) =>
    new File(Array(768 / count).fill(chunk), 'large-' + i + '.pdf'));
  function choose(files) {
    const picker = find('#attachments');
    const data = new DataTransfer();
    files.forEach(f => data.items.add(f));
    picker.files = data.files;
    picker.dispatchEvent(new Event('change'));
  }
  choose([...selection, new File(['x'], 'extra.jpg')]);
  if (!find('#uploadError').textContent.includes('exceed')) throw Error('Accepted selection above limit');
  choose(selection);
  if (find('#uploadError').textContent) throw Error(find('#uploadError').textContent);

  const send = window.fetch.bind(window);
  let droppedChunk = false, droppedSave = false, responsive = false;
  window.fetch = async (url, options) => {
    const result = await send(url, options);
    if (url.includes('/upload-batches/') && url.endsWith('/0/0') && result.ok && !droppedChunk) {
      droppedChunk = true;
      throw new TypeError('Simulated lost chunk response');
    }
    // Check at 48 MiB so integer progress exceeds 0% even for 3 GiB.
    if (url.endsWith('/0/50331648') && !responsive) {
      const percent = find('#transferProgress').value;
      responsive = !find('#transferPanel').hidden && find('#casePanelOverlay').classList.contains('hidden') &&
        (await send('/api/cases')).ok && find('#transferAmount').textContent.includes('remaining') && percent > 0 && percent < 100;
    }
    if (url.startsWith('/api/cases/') && options?.method === 'PUT' && result.ok && !droppedSave) {
      droppedSave = true;
      throw new TypeError('Simulated lost final response');
    }
    return result;
  };
  click('#updateCaseBtn');
  await waitFor(() => find('#confirmRecord[open]'), 'No confirmation');
  click('#confirmRecordBtn');
  await waitFor(() => !find('#transferPanel').hidden, 'No transfer');
  while (!find('#transferPanel').hidden) await new Promise(resolve => setTimeout(resolve, 50));
  if (!responsive || !droppedChunk || !droppedSave || find('#transferProgress').value !== 100) {
    throw Error('Upload incomplete: ' + find('#formMessage').textContent);
  }
}

app.whenReady().then(async () => {
  const server = await require('../src/server').startServer(0);
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  const base = 'http://127.0.0.1:' + server.address().port;
  await win.loadURL(base + '/login.html');
  const post = (url, body) => win.webContents.executeJavaScript(
    'fetch(' + JSON.stringify(url) + ',{method:"POST",headers:{"Content-Type":"application/json"},body:' +
    JSON.stringify(JSON.stringify(body)) + '}).then(r=>r.ok)');
  assert.ok(await post('/api/login', { username: 'investigator', password: 'invest123' }));
  assert.ok(await post('/api/cases', { subject: 'Example', sender: 'Demo', priority_level: 'REFERRED',
    investigator_in_charge: 'Demo', datetime_received: '2026-01-01T12:00', nature_of_complaint: 'Example', status: 'On Going Investigation' }));
  await win.loadURL(base + '/index.html');
  await win.webContents.executeJavaScript('(' + exercise.toString() + ')(' + fileCount + ')');
  const { get } = require('../src/db');
  const attachments = JSON.parse((await get('SELECT attachments_json FROM referred_cases')).attachments_json);
  assert.equal(attachments.length, fileCount);
  assert.equal((await get("SELECT count(*) AS n FROM case_history WHERE action='UPDATE'")).n, 1);
  const expected = Buffer.alloc(65536, 37);
  for (const attachment of attachments) {
    const saved = path.join(root, 'uploads', path.basename(attachment.path));
    assert.equal(fs.statSync(saved).size, 3 * 1024 ** 3 / fileCount);
    for await (const bytes of fs.createReadStream(saved)) assert.ok(bytes.equals(expected.subarray(0, bytes.length)));
    fs.unlinkSync(saved);
  }
  console.log(fileCount + ' file(s), 3 GiB Electron transfer, dashboard access, byte verification and both lost responses passed.');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});

