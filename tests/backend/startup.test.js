const { spawn, execFile } = require('node:child_process');
const runNode = require('node:util').promisify(execFile);
const { once } = require('node:events');
const path = require('node:path');
const request = require('supertest');

test('standalone server entry point serves the login page', async () => {
  const root = path.resolve(__dirname, '../..');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    windowsHide: true,
    env: {
      ...process.env,
      PORT: '0',
      LOG_LEVEL: 'info',
      CMS_STORAGE_ROOT: path.join(__dirname, '../.tmp-test-storage-startup'),
      DB_FILE: 'startup.db'
    }
  });
  const closed = once(child, 'close');
  let output = '';
  let timeout;
  try {
    const port = await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Startup timed out: ' + output)), 10000);
      child.stderr.on('data', chunk => { output += chunk; });
      child.stdout.on('data', chunk => {
        output += chunk;
        const match = output.match(/listening on port (\d+)/);
        if (match) resolve(match[1]);
      });
      closed.then(() => reject(new Error('Server exited early: ' + output)), reject);
    });
    await request('http://127.0.0.1:' + port).get('/login.html').expect(200, /loginForm/);
    if (process.platform === 'win32') {
      const { stdout } = await runNode(process.execPath, ['scripts/launch-local.js', '--check'], {
        cwd: root, windowsHide: true, timeout: 8000,
        env: { ...process.env, CMS_STORAGE_ROOT: path.join(__dirname, '../.tmp-test-storage-startup'), DB_FILE: 'startup.db' }
      });
      expect(stdout).toContain('Open http://127.0.0.1:' + port + '/login.html');
      await request('http://127.0.0.1:' + port).get('/login.html').expect(200);
    }
  } finally {
    clearTimeout(timeout);
    child.kill();
    await closed;
  }
}, 22000);

test('local launcher starts its own server when storage is free', async () => {
  const { stdout } = await runNode(process.execPath, ['scripts/launch-local.js', '--check'], {
    cwd: path.resolve(__dirname, '../..'), windowsHide: true, timeout: 10000,
    env: { ...process.env, PORT: '0', CMS_STORAGE_ROOT: path.join(__dirname, '../.tmp-test-storage-launcher'), DB_FILE: 'launcher.db' }
  });
  expect(stdout).toContain('Keep this window open');
  expect(stdout.trim()).toMatch(/200$/);
}, 15000);
