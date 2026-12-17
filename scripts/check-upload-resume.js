// Run with Node. Independent Electron processes use a temporary storage root.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const os = require('node:os');
const chunk = 4 * 1024 ** 2;

if (!process.versions.electron) {
  const { execFileSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-resume-test-'));
  const env = { ...process.env, CMS_STORAGE_ROOT: root, DB_FILE: 'test.db', NODE_ENV: 'test' };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    if (process.argv.includes('--browser')) env.CHECK_BROWSER = '1';
    for (const phase of (env.CHECK_BROWSER ? ['start', 'resume'] : ['start', 'missing', 'resume'])) {
      try {
        execFileSync(require('electron'), [__filename, phase], { env, windowsHide: true, stdio: 'inherit', timeout: 60000 });
      } catch (error) {
        if (phase !== 'missing' || !fs.existsSync(path.join(root, 'forced-stop'))) throw error;
      }
    }
    assert.ok(fs.existsSync(path.join(root, 'verified')));
    console.log('Restart verification passed.');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
} else {
  const { app, BrowserWindow, ipcMain } = require('electron');
  const root = process.env.CMS_STORAGE_ROOT;
  assert.ok(path.basename(root).startsWith('cms-resume-test-'));
  const source = path.join(root, 'sample.pdf');
  app.setPath('userData', root);
  const first = process.argv.at(-1) === 'start';
  const missing = process.argv.at(-1) === 'missing';
  const browser = !!process.env.CHECK_BROWSER;
  const resumeOffset = browser || missing ? chunk : 2 * chunk;
  app.whenReady().then(async () => {
    const portFile = path.join(root, 'test-port');
    const server = await require('../src/server').startServer(browser && !first ? Number(fs.readFileSync(portFile)) : 0);
    fs.writeFileSync(portFile, String(server.address().port));
    const { get } = require('../src/db');
    const base = 'http://127.0.0.1:' + server.address().port;
    const win = new BrowserWindow({ show: false, webPreferences: {
      backgroundThrottling: false, preload: browser ? undefined : path.resolve(__dirname, '../preload.js')
    } });
    require('../src/upload-sources').registerSources(win, base, ipcMain);
    const execute = code => win.webContents.executeJavaScript(code);
    const wait = async code => {
      for (let i = 0; i < 200; i++) {
        if (await execute(code)) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw Error('Timeout ' + code + ': ' + await execute("document.body.innerText.slice(-900)"));
    };
    const post = (url, body) => execute('fetch(' + JSON.stringify(url) +
      ',{method:"POST",headers:{"Content-Type":"application/json"},body:' +
      JSON.stringify(JSON.stringify(body)) + '}).then(r=>r.ok)');
    await win.loadURL(base + '/login.html');
    assert.ok(await post('/api/login', { username: 'investigator', password: 'invest123' }));
    if (first) {
      fs.writeFileSync(source, Buffer.concat([Buffer.alloc(chunk, 7), Buffer.alloc(chunk, 29), Buffer.from('end')]));
      assert.ok(await post('/api/cases', { subject: 'Before', sender: 'Demo', priority_level: 'REFERRED',
        investigator_in_charge: 'Demo', datetime_received: '2026-01-01T12:00', nature_of_complaint: 'Example', status: 'On Going Investigation' }));
    } else {
      assert.deepEqual(JSON.parse((await get('SELECT offsets FROM pending_uploads')).offsets), [resumeOffset]);
      if (missing || browser) fs.renameSync(source, source + '.moved');
    }
    const requests = [];
    win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1/*'] }, (details, next) => {
      if (/\/api\/upload-batches\/[^/]+\/0\/\d+$/.test(details.url)) {
        requests.push(details.url);
        if ((first && requests.length === 2) || (missing && requests.length === 3)) return;
      }
      next({});
    });
    await win.loadURL(base + '/index.html');
    if (first) {
      await wait("!!document.querySelector('#casesBody td')");
      await execute("document.querySelector('#casesBody td').click()");
      await wait("!!document.querySelector('#casePanelOverlay.open')");
      const driver = win.webContents.debugger;
      driver.attach();
      const { root: document } = await driver.sendCommand('DOM.getDocument');
      const { nodeId } = await driver.sendCommand('DOM.querySelector', { nodeId: document.nodeId, selector: '#attachments-F4c' });
      await driver.sendCommand('DOM.setFileInputFiles', { nodeId, files: [source] });
      driver.detach();
      await wait("!!document.querySelector('#newAttachmentsList .attachment-item')");
      if (!browser) assert.ok(await execute('!!sourceTickets.get(pendingAttachments[0])'), 'Native file registration failed');
      await execute("document.querySelector('#subject').value='After restart';document.querySelector('#updateCaseBtn').click()");
      await wait("document.querySelector('#confirmRecord').open");
      await execute("document.querySelector('#confirmRecordBtn').click()");
      await wait("document.querySelector('#transferProgress').value === 49");
      assert.deepEqual(JSON.parse((await get('SELECT offsets FROM pending_uploads')).offsets), [chunk]);
      assert.equal((await get('SELECT subject FROM referred_cases')).subject, 'Before');
      console.log('Stopping after first acknowledged chunk.');
    } else if (missing) {
      await wait("!document.querySelector('#retryUpload').hidden");
      assert.ok(requests[0]?.endsWith('/0/' + chunk), await execute("document.querySelector('#transferNote').textContent"));
      assert.equal((await get('SELECT subject FROM referred_cases')).subject, 'Before');
      fs.renameSync(source + '.moved', source);
      await execute("document.querySelector('#retryUpload').click()");
      await wait("document.querySelector('#transferProgress').value === 99");
      console.log('Simulating unexpected shutdown after 8 MiB.');
      fs.writeFileSync(path.join(root, 'forced-stop'), 'ready');
      process.kill(process.pid, 'SIGKILL');
    } else {
      await wait("document.querySelector('#transferProgress').value === 100 && document.querySelector('#transferPanel').hidden");
      assert.ok(requests[0]?.endsWith('/0/' + resumeOffset));
      if (browser) fs.renameSync(source + '.moved', source);
      const row = await get('SELECT * FROM referred_cases');
      assert.equal(row.subject, 'After restart');
      const attachment = JSON.parse(row.attachments_json)[0];
      assert.equal(attachment.section, 'F4c');
      const stored = path.join(root, 'uploads', path.basename(attachment.path));
      assert.ok(fs.readFileSync(stored).equals(fs.readFileSync(source)));
      assert.equal((await get("SELECT count(*) AS n FROM case_history WHERE action='UPDATE'")).n, 1);
      assert.equal((await get('SELECT count(*) AS n FROM pending_uploads')).n, 0);
      fs.writeFileSync(path.join(root, 'verified'), 'ok');
      console.log('Automatically resumed at ' + resumeOffset + ' bytes after sign-in. Verified content and history.');
    }
    await new Promise(resolve => require('../src/db').db.close(resolve));
    setImmediate(() => app.exit(0));
  }).catch(error => { console.error(error); app.exit(1); });
}
